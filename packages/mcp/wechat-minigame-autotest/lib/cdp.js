// CDP 客户端：附着小游戏渲染页（gamePage.html），提供求值 / 截图 / 触摸注入 / 事件订阅
// 与具体游戏无关：上下文靠 GameGlobal 探测，状态读取交给上层表达式
const WebSocket = require('ws')
const http = require('http')
const path = require('path')

// 只认小游戏渲染页，避免连到开发者工具自身的 webview / 插件页。
// 地址形如 /game/gamePage.html（旧版）或 /game/s0/_sessionId/simulator-app-session-s0/gamePage.html（新版多会话）
const DEFAULT_MATCH = /\/gamePage\.html(?:[?#]|$)/

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function httpGetJSON(port, path, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout: timeoutMs }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (d) => (body += d))
      res.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (e) {
          reject(new Error('CDP 目标列表不是合法 JSON: ' + body.slice(0, 120)))
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error('连接 CDP 端口 ' + port + ' 超时')))
    req.on('error', reject)
  })
}

async function listTargets(port = 9222) {
  return httpGetJSON(port, '/json/list')
}

// 某个工程当前打开着的工程窗口目标（按工程窗口地址里的 projectpath 匹配）
function projectWindows(targets, projectRoot) {
  const root = path.resolve(projectRoot)
  return targets.filter((t) => {
    const p = t.type === 'page' ? parseProjectPath(t.url || '') : null
    return p && path.resolve(p) === root
  })
}

// 同一个工程同时开着多个窗口时，各窗口各有一份本地存储，会互相覆盖，写入的存档重启后读到的可能是旧值。
// 命令行 close 只能关掉最近打开的那个窗口，这里把该工程残留的工程窗口逐个关掉，返回关掉的数量
async function closeProjectWindows(projectRoot, { port = 9222, timeoutMs = 5000 } = {}) {
  let closed = 0
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const targets = await listTargets(port).catch(() => [])
    const win = projectWindows(targets, projectRoot)[0]
    if (!win || !win.webSocketDebuggerUrl) break
    await new Promise((resolve) => {
      const ws = new WebSocket(win.webSocketDebuggerUrl, { perMessageDeflate: false })
      const done = () => {
        try {
          ws.close()
        } catch (e) {
          // 忽略
        }
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      ws.once('open', () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: '(() => { setTimeout(() => window.close(), 10); return true })()', returnByValue: true } })))
      ws.on('message', (raw) => {
        let msg = null
        try {
          msg = JSON.parse(raw.toString())
        } catch (e) {
          return
        }
        if (!msg.id) return
        closed += 1
        clearTimeout(timer)
        done()
      })
      ws.once('error', () => {
        clearTimeout(timer)
        done()
      })
    })
    await sleep(1500)
  }
  return closed
}

// 工程窗口目标形如 file://.../electron-project.html?projectpath=%2FUsers%2Fxxx%2Fgame
// 解析出被测工程根目录，用于把产物写进被测工程
// 从工程窗口 URL 解析被测工程根目录。
// 多工程窗口同时打开时，按附着的 gamePage 会话号（/game/sN/）与工程窗口 devid=sN 配对，
// 保证产物目录跟着「实际测试的那个游戏」走；配对不上才回退第一个工程窗口。
function parseProjectPath(url) {
  const m = /electron-project\.html\?.*projectpath=([^&]+)/.exec(url || '')
  if (!m) return null
  try {
    const p = decodeURIComponent(m[1])
    if (p && p.startsWith('/')) return p
  } catch (e) {}
  return null
}

function findProjectPath(targets, gamePageUrl) {
  const parse = parseProjectPath
  const session = gamePageUrl ? (/\/game\/s(\d+)\//.exec(gamePageUrl) || [])[1] : null
  if (session != null) {
    for (const t of targets) {
      const url = t.url || ''
      const sid = (/[?&](?:devid|winId)=s(\d+)\b/.exec(url) || [])[1]
      if (sid === session) {
        const p = parse(url)
        if (p) return p
      }
    }
  }
  for (const t of targets) {
    const p = parse(t.url || '')
    if (p) return p
  }
  return null
}

class CdpClient {
  constructor(ws, target, port, opts = {}) {
    this.ws = ws
    this.target = target
    this.port = port
    this.seq = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.contexts = new Map() // executionContextId -> context
    this.currentContextId = null // null 表示使用页面默认上下文
    this.closed = false
    // 自定义上下文评分表达式：返回数字分数或布尔值，便于非 GameGlobal 架构的游戏指定入口
    this.contextExpr = opts.contextExpr || null
    this.contextDiagnostics = null

    ws.on('message', (raw) => this._onMessage(raw))
    ws.on('close', () => {
      this.closed = true
      for (const [, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(new Error('CDP 连接已关闭'))
      }
      this.pending.clear()
    })
    ws.on('error', (e) => this.emit('transportError', e))
  }

  // 传入 projectRoot 时只附着该工程的渲染页：多个工程窗口同时打开时，「第一个渲染页」可能是别的游戏，
  // 工程重启期间（本工程的窗口还没出现）尤其容易附着到别的游戏上。找不到该工程的窗口时直接报错，不回退到别的游戏
  static async attach({ port = 9222, match = DEFAULT_MATCH, timeoutMs = 8000, contextExpr = null, projectRoot = null } = {}) {
    const targets = await listTargets(port)
    let target = null
    if (projectRoot) {
      const root = path.resolve(projectRoot)
      const sessions = new Set()
      for (const t of targets) {
        const url = t.url || ''
        const p = parseProjectPath(url)
        const sid = (/[?&](?:devid|winId)=s(\d+)\b/.exec(url) || [])[1]
        if (p && path.resolve(p) === root && sid != null) sessions.add(sid)
      }
      target = targets.find(
        (t) => t.webSocketDebuggerUrl && match.test(t.url || '') && sessions.has((/\/game\/s(\d+)\//.exec(t.url) || [])[1])
      )
      if (!target) {
        throw new Error(`工程 ${root} 的小游戏渲染页还没有出现：工程窗口可能尚未打开，或游戏还在启动`)
      }
    } else {
      target = targets.find((t) => t.webSocketDebuggerUrl && match.test(t.url || ''))
    }
    if (!target) {
      const brief = targets.map((t) => `${t.type} ${t.url}`).join('\n  ')
      throw new Error(
        `未找到小游戏渲染页。请确认微信开发者工具已用 --remote-debugging-port=${port} 启动并打开工程。当前目标:\n  ` + brief
      )
    }
    const ws = new WebSocket(target.webSocketDebuggerUrl, {
      perMessageDeflate: false,
      maxPayload: 128 * 1024 * 1024
    })
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 CDP WebSocket 超时')), timeoutMs)
      ws.once('open', () => {
        clearTimeout(timer)
        resolve()
      })
      ws.once('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
    })
    // 从开发者工具工程窗口目标里解析被测工程根目录（electron-project.html?projectpath=/xxx）
    // 按附着页的会话号配对，避免多工程窗口时产物写到别的工程
    const projectPath = findProjectPath(targets, target.url)
    const client = new CdpClient(ws, target, port, { contextExpr })
    client.projectPath = projectPath
    return client
  }
  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event).add(fn)
    return () => this.listeners.get(event) && this.listeners.get(event).delete(fn)
  }

  emit(event, payload) {
    const set = this.listeners.get(event)
    if (!set) return
    for (const fn of set) {
      try {
        fn(payload)
      } catch (e) {
        // 事件回调里的异常不能打断 CDP 消息处理
      }
    }
  }

  _onMessage(raw) {
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch (e) {
      return
    }

    if (msg.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new Error(msg.error.message || 'CDP 调用失败: ' + p.method))
      else p.resolve(msg.result)
      return
    }

    const method = msg.method
    if (!method) return
    const params = msg.params || {}

    // 维护执行上下文表：上下文可能因热重载/重建而失效
    if (method === 'Runtime.executionContextCreated') {
      this.contexts.set(params.context.id, params.context)
    } else if (method === 'Runtime.executionContextDestroyed') {
      const id = params.executionContextId
      this.contexts.delete(id)
      if (this.currentContextId === id) this.currentContextId = null
    } else if (method === 'Runtime.executionContextsCleared') {
      this.contexts.clear()
      this.currentContextId = null
    }

    this.emit(method, params)

    // 归一化成两类便于业务使用的事件
    if (method === 'Runtime.exceptionThrown') {
      this.emit('exception', params.exceptionDetails || {})
    } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      this.emit('consoleError', params)
    } else if (method === 'Log.entryAdded' && params.entry && params.entry.level === 'error') {
      this.emit('consoleError', params.entry)
    }
  }

  // ---------- 基础调用 ----------
  send(method, params = {}, timeoutMs = 10000) {
    if (this.closed) return Promise.reject(new Error('CDP 连接已关闭'))
    return new Promise((resolve, reject) => {
      const id = ++this.seq
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('CDP 调用超时: ' + method))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer, method })
      this.ws.send(JSON.stringify({ id, method, params }), (err) => {
        if (err) {
          this.pending.delete(id)
          clearTimeout(timer)
          reject(err)
        }
      })
    })
  }

  async init({ contextTimeoutMs = 10000, contextExpr = null } = {}) {
    if (contextExpr) this.contextExpr = contextExpr
    await this.send('Page.enable')
    await this.send('Runtime.enable')
    try {
      await this.send('Log.enable')
    } catch (e) {
      // 部分老版本内核无 Log 域，忽略
    }
    // 解除模拟器被遮挡时的渲染节流：窗口不在前台时 Electron 会把帧率压到 ~1fps，
    // Input.dispatchTouchEvent 随之超时。置前 + 焦点仿真后恢复正常，两命令都幂等
    try {
      await this.send('Page.bringToFront', {}, 3000)
      await this.send('Emulation.setFocusEmulationEnabled', { enabled: true }, 3000)
    } catch (e) {
      // 内核不支持时忽略
    }
    await this.waitGameContext(contextTimeoutMs)
    return this
  }

  // ---------- 执行上下文 ----------
  async _evalRaw(expression, contextId) {
    const params = { expression, returnByValue: true, awaitPromise: false }
    if (contextId != null) params.contextId = contextId
    const r = await this.send('Runtime.evaluate', params, 8000)
    if (r && r.exceptionDetails) {
      const d = r.exceptionDetails
      const text = (d.exception && d.exception.description) || d.text || '页面求值抛异常'
      throw new Error(text)
    }
    return r && r.result ? r.result.value : undefined
  }

  // 给执行上下文打分：真正的小游戏逻辑上下文里才有 databus / canvas / __main / 渲染循环，
  // 页面默认上下文虽然也有 GameGlobal（适配层网关），但读不到游戏状态，必须排除。
  // 同时兼容主流引擎全局变量（cc / Laya / egret / PIXI / BABYLON / Phaser / THREE），
  // 让没有 databus 的游戏也能选中正确的上下文。
  static CONTEXT_SCORE_EXPR = `(() => {
    var G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
    var s = 0
    if (G) {
      s += 1
      if (G.databus) s += 8
      if (G.canvas) s += 4
      if (G.__main) s += 2
      if (G.__autoTestProbe || G.__autoTestRender) s += 2
      // 开发者工具会给每个游戏页注入一份不完整的全局 PIXI，所以引擎只看挂在 GameGlobal 上的那一份
      var engines = ['cc', 'Laya', 'egret', 'BABYLON', 'Phaser', 'THREE']
      for (var i = 0; i < engines.length; i++) {
        try { if (G[engines[i]]) { s += 3; break } } catch (e) {}
      }
      try { if (G.PIXI && G.PIXI.Application) s += 3 } catch (e) {}
      // 游戏代码把应用实例（带 stage 与 renderer）挂在全局上，说明游戏代码在这个上下文里执行过
      try {
        var keys = Object.keys(G)
        if (keys.length < 500) {
          for (var k = 0; k < keys.length; k++) {
            var v = G[keys[k]]
            if (v && typeof v === 'object' && v.stage && v.renderer) { s += 6; break }
          }
        }
      } catch (e) {}
    }
    try {
      if (typeof wx !== 'undefined' && typeof wx.createCanvas === 'function') s += 1
      if (typeof document !== 'undefined' && document.getElementsByTagName) {
        var cs = document.getElementsByTagName('canvas')
        if (cs && cs.length) s += 2
      }
    } catch (e) {}
    return s
  })()`

  async _scoreContext(contextId) {
    try {
      const v = await this._evalRaw(this.contextExpr || CdpClient.CONTEXT_SCORE_EXPR, contextId)
      if (typeof v === 'number') return v
      if (v === true) return 1
      if (v && typeof v.score === 'number') return v.score
      return 0
    } catch (e) {
      return 0
    }
  }

  // 在所有执行上下文里选分数最高的作为游戏上下文，并保留候选诊断信息
  async _probeGameContext() {
    const candidates = [null, ...this.contexts.keys()]
    const scores = []
    let best = { id: null, score: 0 }
    for (const id of candidates) {
      const score = await this._scoreContext(id)
      scores.push({ id, score })
      if (score > best.score) best = { id, score }
    }
    this.contextDiagnostics = {
      chosen: { contextId: best.id, score: best.score },
      candidates: scores,
      custom: !!this.contextExpr
    }
    if (best.score <= 0) return false
    this.currentContextId = best.id
    this._contextScore = best.score
    return true
  }

  // 供 attach 诊断返回：当前选中上下文、候选分数与是否使用自定义表达式
  contextInfo() {
    return this.contextDiagnostics || {
      chosen: { contextId: this.currentContextId, score: this._contextScore || null },
      candidates: [],
      custom: !!this.contextExpr
    }
  }

  async waitGameContext(timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await this._probeGameContext()) return this.currentContextId
      await sleep(150)
    }
    throw new Error(
      '等待游戏上下文超时：未找到可读的游戏执行上下文。确认游戏已编译运行；' +
        '若游戏没有 GameGlobal.databus/canvas，可用 wxgame_attach 的 contextExpr 自定义上下文判定表达式'
    )
  }

  async evaluate(expression, { contextId = this.currentContextId, timeoutMs = 8000 } = {}) {
    try {
      return await this._evalRaw(expression, contextId)
    } catch (e) {
      // 上下文失效（热重载/游戏重启）时重建一次
      if (/Cannot find context|Cannot find default|Execution context was destroyed/i.test(e.message)) {
        await this.waitGameContext(5000)
        return await this._evalRaw(expression, this.currentContextId)
      }
      throw e
    }
  }

  // ---------- 截图 ----------
  async screenshot({ clip, format = 'png' } = {}) {
    const params = { format }
    if (clip) params.clip = { scale: 1, ...clip }
    const r = await this.send('Page.captureScreenshot', params, 20000)
    if (!r || !r.data) throw new Error('截图失败：未返回数据')
    return Buffer.from(r.data, 'base64')
  }

  // ---------- 触摸注入（坐标均为页面 CSS 像素） ----------
  _point(x, y, id = 1) {
    if (!isFinite(x) || !isFinite(y)) {
      // CDP 对 NaN 坐标只回笼统的 Invalid parameters；这里提前给出可定位的原因
      throw new Error('触控坐标无效（NaN）：通常由触控偏移校准失败导致，可重新 wxgame_attach 校准')
    }
    return { x, y, id, radiusX: 2, radiusY: 2, force: 1 }
  }

  // 多点触控：points 为 [{x,y,id?}]，同时按下，用于双指缩放/多指操作
  async touch(points, { holdMs = 80 } = {}) {
    const list = (points || []).map((p, i) => this._point(p.x, p.y, p.id == null ? i + 1 : p.id))
    if (!list.length) throw new Error('touch 至少需要一个触点')
    await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: list })
    await sleep(holdMs)
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  // 长按：按住指定时长后抬起，用于验证长按/蓄力类交互
  async longPress(x, y, { holdMs = 800 } = {}) {
    await this.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [this._point(x, y)]
    })
    await sleep(holdMs)
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  async tap(x, y, { holdMs = 80 } = {}) {
    await this.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [this._point(x, y)]
    })
    await sleep(holdMs)
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  async drag(from, to, { steps = 6, stepMs = 16 } = {}) {
    await this.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [this._point(from.x, from.y)]
    })
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      await this.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [this._point(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)]
      })
      await sleep(stepMs)
    }
    await sleep(40)
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  // 重载页面并等待游戏上下文重新就绪（用于验证重启恢复能力）
  async reload({ timeoutMs = 20000 } = {}) {
    this.contexts.clear()
    this.currentContextId = null
    await this.send('Page.reload', { ignoreCache: true }, timeoutMs).catch(() => null)
    await sleep(400)
    await this.waitGameContext(timeoutMs)
    return true
  }

  close() {
    if (this.closed) return
    this.closed = true
    try {
      this.ws.close()
    } catch (e) {
      // 忽略关闭异常
    }
  }
}

// 等待小游戏渲染页目标出现：页面重载后目标可能被销毁并重建，重建完成才能重新附着
async function waitForTarget({ port = 9222, match = DEFAULT_MATCH, timeoutMs = 12000, intervalMs = 400 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const targets = await listTargets(port)
      const hit = targets.find((t) => t.webSocketDebuggerUrl && match.test(t.url || ''))
      if (hit) return hit
    } catch (e) {
      // 端口暂时不可用，继续等
    }
    await sleep(intervalMs)
  }
  return null
}

module.exports = { CdpClient, listTargets, DEFAULT_MATCH, waitForTarget, sleep, projectWindows, closeProjectWindows }
