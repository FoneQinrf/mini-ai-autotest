// 通用小游戏驱动层：把「截图 → 找图 → 点击 → 状态断言」收敛成统一 API
//
// 坐标系说明（实测于微信开发者工具模拟器）：
//   - Page.captureScreenshot 拿到的画面就是游戏坐标系（如 414x736 @ dpr2）
//   - Input.dispatchTouchEvent 的坐标是页面坐标系，比游戏坐标系多一个固定偏移
//   - 偏移随模拟器窗口/设备变化，因此 attach 时注入探针并自动校准
const fs = require('fs')
const path = require('path')
const { CdpClient, sleep } = require('./cdp')
const { findTemplate, aHash, resizePng } = require('./matcher')

// 自动校准失败时的兜底偏移（iPhone 6/7/8 Plus 模拟器实测值）
const FALLBACK_OFFSET = { x: 26, y: 152 }
const FALLBACK_DPR = 2

// 产物目录名：产物默认写到被测工程下的 .wx-autotest/（隐藏目录，git 忽略一行即可；
// 同时也是导出的测试脚本 / 录制回放文件 / 节点树等全部测试产物的统一落脚点）
const ARTIFACTS_SUBDIR = '.wx-autotest'

// 测试产物会污染被测工程的 git 状态：目录未被忽略时自动补一行 .gitignore
function ensureGitIgnore(projectRoot) {
  try {
    const gi = path.join(projectRoot, '.gitignore')
    const entry = ARTIFACTS_SUBDIR + '/'
    // 目录名含点（.wx-autotest），拼进正则前转义，避免 . 匹配任意字符
    const esc = ARTIFACTS_SUBDIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (fs.existsSync(gi)) {
      const txt = fs.readFileSync(gi, 'utf8')
      if (!new RegExp('(^|\\n)\\s*' + esc + '/?\\s*(\\n|$)').test(txt)) {
        fs.appendFileSync(gi, (txt.endsWith('\n') ? '' : '\n') + '\n# AI 自动化测试产物\n' + entry + '\n')
      }
    } else if (fs.existsSync(path.join(projectRoot, '.git'))) {
      fs.writeFileSync(gi, '# AI 自动化测试产物\n' + entry + '\n')
    }
  } catch (e) {
    // .gitignore 只是提示性的，失败不影响测试
  }
}

// 运行时注入触摸探针：不改游戏源码，任何小游戏都可用
const INSTALL_PROBE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const P = G.__autoTestProbe || (G.__autoTestProbe = { count: 0, touches: [], bootedAt: Date.now(), installed: false })
  if (!P.installed && typeof wx !== 'undefined' && wx.onTouchStart) {
    P.installed = true
    try {
      wx.onTouchStart((e) => {
        const t = e.touches && e.touches[0]
        if (!t) return
        P.count += 1
        P.touches.push({ x: t.clientX, y: t.clientY, t: Date.now() })
        if (P.touches.length > 20) P.touches.shift()
      })
    } catch (err) {
      return JSON.stringify({ ok: false, reason: String(err && err.message) })
    }
  }
  return JSON.stringify({ ok: true, installed: !!P.installed, count: P.count })
})()`

// 通用状态读取：databus / __main.player / 探针 / 渲染探针，缺什么就返回 null，不抛错
const STATE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const out = { hasGameGlobal: !!G, hasDatabus: false }
  const R = (G && G.__autoTestRender) || (typeof globalThis !== 'undefined' ? globalThis.__autoTestRender : null)
  out.render = R ? { installed: !!R.installed, frames: R.frames | 0, fps: Math.round((R.fps || 0) * 10) / 10 } : null
  if (!G) return JSON.stringify(out)
  const d = G.databus || null
  if (d) {
    out.hasDatabus = true
    out.isGameOver = !!d.isGameOver
    out.score = (typeof d.score === 'number') ? d.score : null
    out.frame = (typeof d.frame === 'number') ? d.frame : null
    if (Array.isArray(d.bullets)) out.bullets = d.bullets.length
    if (Array.isArray(d.enemys)) out.enemys = d.enemys.length
  }
  const m = G.__main
  const p = (m && m.player) || null
  out.player = p ? { x: p.x, y: p.y, w: p.width, h: p.height, touched: !!p.touched } : null
  const probe = G.__autoTestProbe || G.__probe || null
  out.probe = probe ? {
    installed: !!probe.installed,
    count: probe.count | 0,
    lastTouch: probe.touches && probe.touches.length ? probe.touches[probe.touches.length - 1] : null
  } : null
  return JSON.stringify(out)
})()`

// 渲染探针：用 requestAnimationFrame（或 16ms 定时器）统计真实渲染帧率。
// 不依赖游戏是否暴露 databus.frame，因此对任何玩法都能给出 FPS。
const INSTALL_RENDER_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const root = G || (typeof globalThis !== 'undefined' ? globalThis : null)
  if (!root) return JSON.stringify({ ok: false, reason: 'no global' })
  const R = root.__autoTestRender || (root.__autoTestRender = {
    installed: false, frames: 0, fps: 0, startedAt: Date.now(), lastAt: 0
  })
  if (R.installed) return JSON.stringify({ ok: true, installed: true, frames: R.frames, fps: R.fps })
  R.installed = true
  const schedule = (fn) => {
    try {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn)
      else setTimeout(() => fn(Date.now()), 16)
    } catch (e) {
      setTimeout(() => fn(Date.now()), 16)
    }
  }
  const tick = (ts) => {
    try {
      R.frames += 1
      const now = (typeof ts === 'number') ? ts : Date.now()
      if (R.lastAt) {
        const dt = now - R.lastAt
        if (dt > 0 && dt < 2000) {
          const inst = 1000 / dt
          R.fps = R.fps ? R.fps * 0.9 + inst * 0.1 : inst
        }
      }
      R.lastAt = now
    } catch (e) {}
    schedule(tick)
  }
  schedule(tick)
  return JSON.stringify({ ok: true, installed: true, frames: 0, fps: 0 })
})()`

const RENDER_STATS_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const R = (G && G.__autoTestRender) || (typeof globalThis !== 'undefined' ? globalThis.__autoTestRender : null)
  if (!R) return JSON.stringify({ installed: false, frames: null, fps: null })
  return JSON.stringify({
    installed: !!R.installed,
    frames: R.frames | 0,
    fps: Math.round((R.fps || 0) * 10) / 10,
    startedAt: R.startedAt || null
  })
})()`

// 读取 canvas 尺寸 / 页面内位置 / 像素密度
// 注意：canvas.width 可能是物理像素（Cocos 等自管 DPR 的引擎），游戏坐标统一取 CSS 逻辑尺寸；
// rect 的 x/y 缺失（引擎 shim 未实现原点）时 origin=false，触控校准走探针路径
const LAYOUT_EXPR = `(() => {
  const c = (typeof GameGlobal !== 'undefined' && GameGlobal.canvas) || (typeof canvas !== 'undefined' ? canvas : null)
  if (!c) return JSON.stringify({ ok: false })
  let rect = null
  try { if (c.getBoundingClientRect) rect = c.getBoundingClientRect() } catch (e) {}
  const dpr = typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 0
  const cssW = rect && Number(rect.width) > 0 ? Number(rect.width) : (Number(c.width) > 0 && dpr > 0 ? c.width / dpr : c.width)
  const cssH = rect && Number(rect.height) > 0 ? Number(rect.height) : (Number(c.height) > 0 && dpr > 0 ? c.height / dpr : c.height)
  let x = null, y = null
  if (rect) {
    x = rect.x != null ? Number(rect.x) : (rect.left != null ? Number(rect.left) : null)
    y = rect.y != null ? Number(rect.y) : (rect.top != null ? Number(rect.top) : null)
  }
  return JSON.stringify({
    ok: true,
    gameW: cssW,
    gameH: cssH,
    rect: rect ? { x, y, width: Number(rect.width) || 0, height: Number(rect.height) || 0, origin: x != null && isFinite(x) && isFinite(y) } : null,
    dpr
  })
})()`

class GameDriver {
  constructor(opts = {}) {
    this.port = opts.port || Number(process.env.MINIGAME_CDP_PORT) || 9222
    // 产物目录优先级：attach 显式指定 > 环境变量 > 被测工程下 .wx-autotest/ > 包目录（或 node_modules 时的 cwd）
    this.explicitArtifactsDir = opts.artifactsDir ? path.resolve(opts.artifactsDir) : null
    this.artifactsDir =
      this.explicitArtifactsDir ||
      process.env.MINIGAME_ARTIFACTS_DIR ||
      path.join(/[\\/]node_modules[\\/]/.test(__dirname) ? process.cwd() : path.join(__dirname, '..'), 'artifacts')
    this.projectRoot = null // attach 时从开发者工具工程窗口解析，或由调用方显式传入
    this.client = null
    this._layout = null
    this._offset = null
  }

  // attach 后调用：优先级 explicitArtifactsDir > MINIGAME_ARTIFACTS_DIR > <被测工程>/.wx-autotest/ > 构造时默认
  // 工程根目录来源：attach 参数 > 开发者工具工程窗口解析 > MINIGAME_PROJECT_ROOT 环境变量
  applyArtifactsPolicy(projectRoot) {
    this.projectRoot = projectRoot || this.projectRoot || null
    if (this.explicitArtifactsDir || process.env.MINIGAME_ARTIFACTS_DIR) return
    const root =
      this.projectRoot || (this.client && this.client.projectPath) || process.env.MINIGAME_PROJECT_ROOT || null
    if (!root || !fs.existsSync(root)) return
    this.projectRoot = root // 解析结果回写，attach 返回里可见
    const dir = path.join(root, ARTIFACTS_SUBDIR)
    if (this.artifactsDir === dir) return
    this.artifactsDir = dir
    try { fs.mkdirSync(dir, { recursive: true }) } catch (e) {}
    ensureGitIgnore(root)
  }

  get cdp() {
    if (!this.client) throw new Error('驱动层未连接，请先调用 attach')
    return this.client
  }

  get connected() {
    return !!(this.client && !this.client.closed)
  }

  // 转发 CDP 事件：exception / consoleError
  on(event, fn) {
    this.cdp.on(event, fn)
    return this
  }

  async attach({
    calibrate = true,
    installProbe = true,
    installRender = true,
    contextExpr = null,
    calibratePoint = null,
    projectRoot = null
  } = {}) {
    await this.close()
    this.client = await CdpClient.attach({ port: this.port, contextExpr })
    await this.client.init({ contextExpr })
    this.applyArtifactsPolicy(projectRoot)
    if (installProbe) await this.installProbe().catch(() => null)
    if (installRender) await this.installRender().catch(() => null)
    if (calibrate) {
      await this.calibrate(calibratePoint ? { point: calibratePoint } : {}).catch(() => null)
    }
    return this
  }

  async close() {
    if (this.client) {
      this.client.close()
      this.client = null
    }
    this._layout = null
    this._offset = null
    this._calibration = null
  }

  async eval(expression) {
    return this.cdp.evaluate(expression)
  }

  // ---------- 运行时探针 ----------
  async installProbe() {
    const raw = await this.eval(INSTALL_PROBE_EXPR)
    return raw ? JSON.parse(raw) : { ok: false }
  }

  // 渲染探针：安装后可用 renderStats() 读真实 FPS，不依赖游戏自身帧号
  async installRender() {
    const raw = await this.eval(INSTALL_RENDER_EXPR)
    return parseMaybeJSON(raw) || { ok: false }
  }

  async renderStats() {
    let raw = null
    try {
      raw = await this.eval(RENDER_STATS_EXPR)
    } catch (e) {
      return { installed: false, frames: null, fps: null, error: e.message }
    }
    return parseMaybeJSON(raw) || { installed: false, frames: null, fps: null }
  }

  // ---------- 触控偏移校准 ----------
  // 优先用 canvas 的页面矩形推导偏移（页面坐标 = 游戏坐标 + rect 原点），不产生任何触摸，
  // 避免在未知游戏首屏误点「开始/广告/购买」；拿不到矩形时才退回探针点击法。
  async calibrate({ x, y, mode = 'auto', point = null, settleMs = 200, maxAttempts = 3 } = {}) {
    // 重新校准前清空旧偏移，避免视口变化后沿用失效坐标
    this._offset = null
    let raw = null
    try {
      raw = JSON.parse(await this.eval(LAYOUT_EXPR))
    } catch (e) {
      raw = null
    }

    // 1) 矩形推导（默认路径）：要求矩形带有效原点；引擎 shim 缺 x/y（origin=false）时走探针
    if (raw && raw.rect && raw.rect.origin !== false && mode !== 'tap' && x === undefined && y === undefined) {
      this._offset = { x: raw.rect.x, y: raw.rect.y }
      this._calibration = {
        source: 'rect',
        calibrated: true,
        offset: { ...this._offset },
        rect: raw.rect,
        attempts: 0,
        note: '由 canvas 页面矩形推导，未产生触摸'
      }
      this._layout = null
      return this._calibration
    }

    // 2) 探针点击法：多个候选点重试，优先画布上部/中部等低风险区域
    const L = await this.layout({ refresh: true })
    const rect = raw && raw.rect ? raw.rect : null
    const ox = rect ? rect.x : 0
    const oy = rect ? rect.y : 0
    const candidates = []
    if (x !== undefined && y !== undefined) {
      candidates.push({ pageX: x, pageY: y })
    } else if (point && typeof point.x === 'number' && typeof point.y === 'number') {
      candidates.push({ pageX: point.x + ox, pageY: point.y + oy })
    } else {
      const gx = Math.round(L.gameW / 2)
      candidates.push(
        { pageX: ox + gx, pageY: oy + Math.round(L.gameH * 0.12) },
        { pageX: ox + gx, pageY: oy + Math.round(L.gameH * 0.5) },
        { pageX: ox + gx, pageY: oy + Math.round(L.gameH * 0.85) }
      )
    }

    let attempts = 0
    for (const p of candidates.slice(0, Math.max(1, maxAttempts))) {
      attempts += 1
      const before = await this.state().catch(() => null)
      const baseCount = before && before.probe ? before.probe.count : 0
      await this.cdp.tap(p.pageX, p.pageY)
      await sleep(settleMs)
      const after = await this.state().catch(() => null)
      const probe = after && after.probe
      if (!probe || !probe.lastTouch || probe.count <= baseCount) continue
      this._offset = { x: p.pageX - probe.lastTouch.x, y: p.pageY - probe.lastTouch.y }
      this._calibration = {
        source: 'tap',
        calibrated: true,
        offset: { ...this._offset },
        attempts,
        measuredTouch: probe.lastTouch,
        tappedAt: { x: p.pageX, y: p.pageY }
      }
      this._layout = null
      return this._calibration
    }

    // 3) 兜底：记录失败原因，布局仍使用内置兜底偏移
    this._calibration = {
      source: 'fallback',
      calibrated: false,
      offset: null,
      attempts,
      note: '触摸探针未回传坐标，暂用兜底偏移；可显式 wxgame_attach {calibratePoint:{x,y}} 重试'
    }
    return this._calibration
  }

  // 首次动作前自动确保已校准；矩形推导不会产生触摸，因此可安全地隐式调用
  async ensureCalibrated(opts = {}) {
    if (this._calibration && !opts.force) return this._calibration
    return this.calibrate(opts)
  }

  // ---------- 布局 ----------
  async layout({ refresh = false } = {}) {
    if (this._layout && !refresh) return this._layout
    let raw = null
    try {
      raw = JSON.parse(await this.eval(LAYOUT_EXPR))
    } catch (e) {
      raw = null
    }
    // 偏移可能是「rect 无原点」路径留下的 {x:undefined}：非有限值一律回退兜底，避免 NaN 坐标
    let offset = this._offset || FALLBACK_OFFSET
    if (!isFinite(offset.x) || !isFinite(offset.y)) offset = FALLBACK_OFFSET
    this._layout = {
      gameW: (raw && raw.gameW) || 414,
      gameH: (raw && raw.gameH) || 736,
      dpr: (raw && raw.dpr) || FALLBACK_DPR,
      offsetX: offset.x,
      offsetY: offset.y,
      canvasRect: raw && raw.rect
    }
    return this._layout
  }

  // ---------- 截图 ----------
  async screenshot(opts = {}) {
    const buf = await this.cdp.screenshot({ clip: opts.clip })
    const out = opts.scale && opts.scale !== 1 ? resizePng(buf, opts.scale) : buf
    if (opts.file) this.saveArtifact(opts.file, out)
    return out
  }

  // 按游戏坐标截取模板（clip 用的是页面 CSS 坐标，和游戏坐标一致）
  async captureTemplate(region, file) {
    return this.screenshot({ clip: region, file })
  }

  // ---------- 触摸 ----------
  async tap(cssX, cssY, opts) {
    await this.cdp.tap(cssX, cssY, opts)
  }

  async drag(from, to, opts) {
    await this.cdp.drag(from, to, opts)
  }

  // 游戏坐标点击/拖拽/长按（首次动作前自动确保已校准，再叠加触控偏移）
  async tapGame(gx, gy, opts) {
    await this.ensureCalibrated()
    const L = await this.layout()
    await this.tap(gx + L.offsetX, gy + L.offsetY, opts)
  }

  async dragGame(from, to, opts) {
    await this.ensureCalibrated()
    const L = await this.layout()
    await this.drag(
      { x: from.x + L.offsetX, y: from.y + L.offsetY },
      { x: to.x + L.offsetX, y: to.y + L.offsetY },
      opts
    )
  }

  async longPressGame(gx, gy, opts = {}) {
    await this.ensureCalibrated()
    const L = await this.layout()
    await this.cdp.longPress(gx + L.offsetX, gy + L.offsetY, opts)
  }

  // ---------- 状态 ----------
  // 无参时返回通用状态；传入表达式时按表达式求值（JSON 字符串会自动解析）
  async state(expr) {
    const raw = await this.eval(expr || STATE_EXPR)
    return parseMaybeJSON(raw)
  }

  // ---------- 找图 ----------
  // 返回的 x/y/w/h 均为游戏坐标（与截图坐标一致）；scales 支持多尺度模板重试
  async findImage(template, opts = {}) {
    const tpl = Buffer.isBuffer(template) ? template : fs.readFileSync(template)
    const shot = opts.screen || (await this.screenshot())
    const L = await this.layout()
    const found = findTemplate(shot, tpl, { dpr: opts.dpr || L.dpr, scales: opts.scales })
    const threshold = opts.threshold === undefined ? null : opts.threshold
    return {
      ...found,
      centerX: found.x + found.w / 2,
      centerY: found.y + found.h / 2,
      matched: threshold === null ? found.score > 0.9 : found.score >= threshold
    }
  }

  // ---------- 断言 / 等待 ----------
  async assertState(expr, message) {
    const ok = await this.eval(expr)
    if (ok !== true) throw new Error('状态断言失败: ' + (message || expr))
    return true
  }

  // 轮询等待表达式返回 true，超时抛错
  async waitForExpr(expr, { timeout = 5000, interval = 100 } = {}) {
    const deadline = Date.now() + timeout
    let lastError = null
    for (;;) {
      try {
        if ((await this.eval(expr)) === true) return true
        lastError = null
      } catch (e) {
        lastError = e // 状态读取失败（如正在重启）时继续轮询
      }
      if (Date.now() >= deadline) {
        throw new Error('等待超时: ' + expr + (lastError ? '（' + lastError.message + '）' : ''))
      }
      await sleep(interval)
    }
  }

  // ---------- 工具 ----------
  // 解析写入路径并做保护：相对路径禁止 ..，绝对路径需显式开关
  artifactPath(name) {
    return safeWritePath(name, this.artifactsDir)
  }

  saveArtifact(name, buf) {
    const file = this.artifactPath(name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, buf)
    return file
  }

  screenHash(pngBuf) {
    return aHash(pngBuf)
  }
}

// 写入路径保护：产物只能落在 artifacts 目录内；相对路径不能包含 ..
// 绝对路径默认拒绝，需显式设置环境变量 MINIGAME_ALLOW_ABS_PATH=1 才允许
function safeWritePath(name, baseDir) {
  if (typeof name !== 'string' || !name) throw new Error('写入文件名不能为空')
  if (path.isAbsolute(name)) {
    if (process.env.MINIGAME_ALLOW_ABS_PATH !== '1') {
      throw new Error(
        `不允许写入绝对路径 ${name}：请改用相对 artifacts 目录的文件名，或设置环境变量 MINIGAME_ALLOW_ABS_PATH=1 显式开启`
      )
    }
    return name
  }
  if (name.split(/[\\/]+/).includes('..')) throw new Error('相对路径不能包含 ..: ' + name)
  return path.join(baseDir, name)
}

function parseMaybeJSON(value) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch (e) {
    return value
  }
}

module.exports = { GameDriver, sleep, FALLBACK_OFFSET, parseMaybeJSON, safeWritePath }
