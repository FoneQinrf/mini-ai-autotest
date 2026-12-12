// automator 协议客户端：JSON-RPC over ws。
// 封装页面就绪等待、元素操作、mock 登记、异常钩子；规则全部来自实测（见 docs/可行性实测报告.md 第 4 节）。
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')
const WebSocket = require('ws')

// 可被取消的等待：signal 中止时抛 Cancelled（reason.message 说明原因：用户取消 / 总超时）
const sleep = (ms, signal) => new Promise((res, rej) => {
  if (signal && signal.aborted) { rej(new Cancelled(reasonOf(signal))); return }
  const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); res() }, ms)
  const onAbort = () => { clearTimeout(t); rej(new Cancelled(reasonOf(signal))) }
  if (signal) signal.addEventListener('abort', onAbort, { once: true })
})
const reasonOf = (signal) => { const r = signal && signal.reason; return typeof r === 'string' ? r : (r && r.message) || '已取消' }
const checkAbort = (signal) => { if (signal && signal.aborted) throw new Cancelled(reasonOf(signal)) }
const norm = (p) => String(p || '').replace(/^\//, '').split('?')[0]
const trim = (s, n = 300) => { const t = String(s === undefined || s === null ? '' : s); return t.length > n ? t.slice(0, n) + '…' : t }

// 页面级通道卡死：只能重开项目
class ChannelStuck extends Error {}
// 步骤断言失败（非通道问题）
class StepFail extends Error {}
// 调用被取消或超出总超时
class Cancelled extends Error {}
const isFatal = (e) => e instanceof ChannelStuck || e instanceof Cancelled

const INTERACTIVE_TAGS = ['button', 'input', 'textarea', 'switch', 'picker', 'slider', 'radio-group', 'checkbox-group', 'navigator', 'form', 'image']
const ATTR_NAMES = ['id', 'class', 'placeholder', 'value', 'type']

const HOOK_FN = `function () {
  var app = getApp()
  app.__wxmp = { errs: [], rej: [] }
  wx.onError(function (msg) { app.__wxmp.errs.push({ message: String(msg), at: Date.now() }) })
  wx.onUnhandledRejection(function (res) {
    var r = res.reason
    var message = r && r.message != null ? String(r.message) : (r && typeof r === 'object' ? JSON.stringify(r) : String(r))
    app.__wxmp.rej.push({ message: message, stack: String(r && r.stack || ''), at: Date.now() })
  })
  return 'hooked'
}`

class Automator {
  constructor() {
    this.ws = null
    this.seq = 0
    this.pending = new Map()
    this.events = new EventEmitter()
    this.dead = false
    this.pageTimeouts = 0
    this.inWait = false
    this.inflight = new Set() // 取 Error 对象属性中的请求
    this.mocks = new Map() // method -> spec（只恢复自己 mock 过的）
    this.errors = []       // {kind, message, stack, at, repeats}
    this.logs = []         // {type: warn|error, text, at, repeats}
    this.signal = null     // 执行用例期间绑定的中止信号（取消 / 总超时）
  }

  // 执行期间的可取消等待
  pause(ms) { return sleep(ms, this.signal) }

  async connect(port, timeout = 60000) {
    const t0 = Date.now()
    while (Date.now() - t0 < timeout) {
      try {
        this.ws = new WebSocket(`ws://127.0.0.1:${port}`)
        await new Promise((res, rej) => { this.ws.once('open', res); this.ws.once('error', rej) })
        this.ws.on('message', (d) => this._onMessage(d))
        this.ws.on('close', () => { this.dead = true; for (const p of this.pending.values()) { clearTimeout(p.t); p.rej(new ChannelStuck('连接已断开')) } this.pending.clear() })
        this.ws.on('error', () => {})
        return this
      } catch (e) {
        this.ws = null
        await sleep(1000)
      }
    }
    throw new Error('自动化端口未就绪: 127.0.0.1:' + port)
  }

  close() {
    try { this.ws && this.ws.close() } catch (e) { /* 忽略 */ }
    this.dead = true
  }

  _onMessage(d) {
    let m
    try { m = JSON.parse(d) } catch (e) { return }
    if (m.id && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)
      this.pending.delete(m.id)
      clearTimeout(p.t)
      if (m.error) p.rej(new Error((m.error && m.error.message) || 'automator error'))
      else p.res(m.result)
      return
    }
    if (m.method) this.events.emit('event', m.method, m.params || {})
  }

  send(method, params = {}, ms = 15000) {
    if (this.dead) return Promise.reject(new ChannelStuck('会话已失效'))
    return new Promise((res, rej) => {
      const id = 'c' + (++this.seq)
      const t = setTimeout(() => {
        if (!this.pending.delete(id)) return
        // 连续两次页面级命令超时 => 页面级通道卡死（实测：重开前无法恢复）
        if (!this.inWait && /^(Page|Element)\./.test(method) && ++this.pageTimeouts >= 2) {
          this.dead = true
          rej(new ChannelStuck('页面级通道无响应 (' + method + ')'))
        } else rej(new Error('timeout ' + method))
      }, ms)
      this.pending.set(id, { res, rej, t })
      try { this.ws.send(JSON.stringify({ id, method, params })) } catch (e) { clearTimeout(t); this.pending.delete(id); rej(new ChannelStuck(e.message)) }
    })
  }

  onEvent(fn) { this.events.on('event', fn); return () => this.events.off('event', fn) }

  // 启动后装钩子：wx.onError / onUnhandledRejection + 日志 + CDP console 事件
  async initHooks() {
    await this.send('App.enableLog').catch(() => null)
    await this.send('App.CDPEnable').catch(() => null)
    await this.send('App.callFunction', { functionDeclaration: HOOK_FN, args: [] })
    this.onEvent((method, p) => {
      if (method === 'App.exceptionThrown') this._pushError({ kind: 'exception', message: p.message, stack: p.stack })
      else if (method === 'App.CDPEvent') {
        // 报文形状：{domain:'Runtime', event:'consoleAPICalled', params:{type, args}}
        if (p.domain !== 'Runtime' || p.event !== 'consoleAPICalled') return
        const args = (p.params && p.params.args) || []
        const texts = []
        let hasError = false
        for (const a of args) {
          if (a.type === 'object' && a.className === 'Error') { texts.push(a.description || 'Error'); this._cdpError(a.objectId); hasError = true; continue }
          texts.push(a.value !== undefined ? String(a.value) : (a.description || a.type))
        }
        // console.error(err) 已经作为异常记录（真实消息经 CDP 取回），不再当日志重复一遍
        if (p.params.type === 'error' && hasError) return
        this._pushLog(p.params.type, texts.join(' '), 'cdp')
      } else if (method === 'App.logAdded') {
        const raw = p.args || []
        // 同一条 Error 在这个通道里只表现为 "error {}"，同样跳过
        if (p.type === 'error' && raw.length && raw.every((a) => a && typeof a === 'object' && JSON.stringify(a) === '{}')) return
        this._pushLog(p.type, raw.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '), 'log')
      }
    })
  }

  // 只保留 warn / error（info 与 [system] 系统日志是噪声）。
  // 同一条 console 输出会从 CDP 与 logAdded 两个通道各来一次（几乎同时）：只留一条；
  // 5s 内重复的相同日志合并成一条，重复次数记在 repeats 上
  _pushLog(type, text, src) {
    if ((type !== 'warn' && type !== 'error') || !String(text).trim()) return
    const t = trim(text, 500)
    const dup = [...this.logs].reverse().find((x) => x.type === type && x.text === t && Date.now() - x.at < 5000)
    if (dup) {
      if (dup.src !== src && Date.now() - dup.at < 1500) return
      dup.repeats = (dup.repeats || 1) + 1
      return
    }
    this.logs.push({ type, text: t, at: Date.now(), src })
  }

  // console.error(err) 里的 Error 对象只有类名，真实消息/堆栈要用 CDP 再取一次属性
  _cdpError(objectId) {
    if (objectId === undefined) return
    const p = this.send('App.CDPCommand', { domain: 'Runtime', method: 'getProperties', params: { objectId, ownProperties: true } }, 5000)
      .then((r) => {
        const props = r.result || r
        const get = (name) => { const x = (Array.isArray(props) ? props : []).find((k) => k.name === name); return x && x.value ? x.value.value : undefined }
        this._pushError({ kind: 'consoleError', message: get('message') || 'Error', stack: get('stack') || '' })
      })
      .catch(() => null)
    this.inflight.add(p)
    p.then(() => this.inflight.delete(p))
  }

  async settle() { while (this.inflight.size) await Promise.all([...this.inflight]) }

  // 同一个未处理异常会来两次：框架 console.error 的那条带 "MiniProgramError\n" 头，钩子那条在步骤结束才取出。
  // 按归一化消息在 5s 内去重（一个 tap 步骤最长约 2s），重复次数记在 repeats 上
  _pushError(e) {
    const key = String(e.message || '').replace(/^[A-Za-z]*Error\n/, '').replace(/^(Uncaught\s+)?[A-Za-z]*Error:\s*/, '').trim()
    const dup = [...this.errors].reverse().find((x) => x.key === key && Date.now() - x.at < 5000)
    if (dup) { dup.repeats = (dup.repeats || 1) + 1; if (e.stack && !dup.stack) dup.stack = e.stack; if (e.kind) { dup.kinds = dup.kinds || [dup.kind]; if (!dup.kinds.includes(e.kind)) dup.kinds.push(e.kind) } return }
    this.errors.push({ ...e, key, at: Date.now() })
  }

  // 取出并清空小程序内的钩子数组（异步异常只能从这里拿）
  async drainHooks() {
    const r = await this.send('App.callFunction', { functionDeclaration: 'function () { var a = getApp(); var h = a.__wxmp || { errs: [], rej: [] }; var out = { errs: h.errs, rej: h.rej }; a.__wxmp = { errs: [], rej: [] }; return out }', args: [] }).catch(() => ({ errs: [], rej: [] }))
    return r.result || { errs: [], rej: [] }
  }

  errorMark() { return this.errors.length }
  errorsSince(mark) { return this.errors.slice(mark) }

  // ---------- 页面 ----------

  async stack() { return (await this.send('App.getPageStack', {}, 5000)).pageStack }

  async top() { const st = await this.stack(); return st[st.length - 1] || null }

  // 等「页面栈满足条件 + 页面级命令可用」，再留出 webview 初始化时间（实测需要约 0.9s）
  async waitReady(pred = () => true, timeout = 15000) {
    const t0 = Date.now()
    let last = ''
    this.inWait = true
    try {
      while (Date.now() - t0 < timeout) {
        checkAbort(this.signal)
        try {
          const st = await this.stack()
          const p = st[st.length - 1]
          if (p && pred(p, st)) {
            await this.send('Page.getWindowProperties', { pageId: p.pageId, names: ['document.documentElement.scrollHeight'] }, 3000)
            await this.pause(1000)
            return p
          }
        } catch (e) { if (isFatal(e)) throw e; last = e.message }
        await this.pause(400)
      }
    } finally { this.inWait = false }
    throw new StepFail('页面未就绪: ' + last)
  }

  // 等应用启动出首页
  async waitApp(timeout = 20000) {
    const t0 = Date.now()
    while (Date.now() - t0 < timeout) {
      try { if ((await this.stack()).length) return this.waitReady() } catch (e) { /* 未启动 */ }
      await sleep(500)
    }
    throw new Error('小程序未启动（页面栈为空）')
  }

  async navigate(method, url) {
    const before = (await this.stack()).length
    const target = url ? norm(url) : null
    let lastErr
    for (let i = 0; i < 2; i++) {
      await this.send('App.callWxMethod', { method, args: url ? [{ url }] : [] })
      try { return await this.waitReady((p, st) => (target ? norm(p.path) === target : st.length < before), 8000) } catch (e) { if (isFatal(e)) throw e; lastErr = e }
    }
    throw new StepFail((lastErr && lastErr.message) + '；当前栈: ' + (await this.stack().catch(() => [])).map((p) => p.path).join(' > '))
  }

  async element(selector) {
    const p = await this.top()
    const el = await this.send('Page.getElement', { pageId: p.pageId, selector })
    return { pageId: p.pageId, path: norm(p.path), ...el }
  }

  async textOf(selector, opts) {
    const el = await this.locate(selector, opts)
    const r = await this.send('Element.getDOMProperties', { pageId: el.pageId, elementId: el.elementId, names: ['innerText'] })
    return r.properties[0] === undefined || r.properties[0] === null ? '' : String(r.properties[0])
  }

  async exists(selector, opts) { try { await this.locate(selector, opts); return true } catch (e) { if (isFatal(e)) throw e; return false } }

  // 带文本 / 序号的定位结果描述（target 字段用）
  locateLabel(selector, { text, index } = {}) { return selector + (text !== undefined ? `[text~="${text}"]` : '') + (index !== undefined ? `[${index}]` : '') }

  // 按 selector 取元素；selector 命中多个时用 text（文本包含）过滤，再用 index（从 0 起）取第 N 个
  async locate(selector, { text, index } = {}) {
    const p = await this.top()
    if (text === undefined && index === undefined) return { pageId: p.pageId, path: norm(p.path), ...(await this.send('Page.getElement', { pageId: p.pageId, selector })) }
    let list = (await this.send('Page.getElements', { pageId: p.pageId, selector })).elements || []
    if (text !== undefined) {
      const hits = []
      for (const e of list) {
        const t = await this.send('Element.getDOMProperties', { pageId: p.pageId, elementId: e.elementId, names: ['innerText'] }).catch(() => ({ properties: [] }))
        if (String(t.properties[0] === undefined || t.properties[0] === null ? '' : t.properties[0]).includes(String(text))) hits.push(e)
      }
      list = hits
    }
    const pick = index === undefined ? list[0] : list[index]
    if (!pick) throw new Error(`no such element: ${this.locateLabel(selector, { text, index })}（匹配到 ${list.length} 个）`)
    return { pageId: p.pageId, path: norm(p.path), ...pick }
  }

  // 触点：pageX/pageY/clientX/clientY 全带上，兼容两种取值口径
  static point(x, y) { return { identifier: 0, pageX: x, pageY: y, clientX: x, clientY: y } }

  // 派发一次触摸事件；touchend 时 touches 为空，坐标只在 changedTouches 里（与真实事件一致）
  touch(el, type, points) {
    const touches = type === 'touchend' ? [] : points
    return this.send('Element.' + type, { pageId: el.pageId, elementId: el.elementId, touches, changedTouches: points })
  }

  async offsetOf(el) {
    const o = await this.send('Element.getOffset', { pageId: el.pageId, elementId: el.elementId })
    const left = o.left == null ? (o.x || 0) : o.left
    const top = o.top == null ? (o.y || 0) : o.top
    return { left, top, width: o.width != null ? o.width : o.right != null ? o.right - left : null, height: o.height != null ? o.height : o.bottom != null ? o.bottom - top : null }
  }

  // 长按：优先用协议的 Element.longpress，未实现时退化为 touchstart → 等待 → touchend（实测开发者工具 2.02 未实现）
  async longpress(el, duration = 700) {
    const q = { pageId: el.pageId, elementId: el.elementId }
    const native = await this.send('Element.longpress', q, 3000).then(() => true, () => false)
    if (native) return { via: 'longpress', duration }
    const off = await this.offsetOf(el)
    const pt = Automator.point(off.left + 10, off.top + 10)
    await this.touch(el, 'touchstart', [pt])
    await this.pause(duration)
    await this.touch(el, 'touchend', [pt])
    return { via: 'touch', duration }
  }

  // 滑动：从元素中心出发，按方向移动 distance（CSS px），touchmove 分多次派发
  async swipe(el, { direction = 'up', distance = 80, duration = 300 } = {}) {
    const off = await this.offsetOf(el)
    const x0 = off.left + (off.width ? off.width / 2 : 10)
    const y0 = off.top + (off.height ? off.height / 2 : 10)
    const d = { up: [0, -distance], down: [0, distance], left: [-distance, 0], right: [distance, 0] }[direction]
    if (!d) throw new StepFail(`direction 只能是 up / down / left / right，实际 "${direction}"`)
    const steps = Math.max(2, Math.min(12, Math.round(duration / 30)))
    await this.touch(el, 'touchstart', [Automator.point(x0, y0)])
    for (let i = 1; i <= steps; i++) {
      await this.touch(el, 'touchmove', [Automator.point(x0 + (d[0] * i) / steps, y0 + (d[1] * i) / steps)])
      await this.pause(duration / steps)
    }
    await this.touch(el, 'touchend', [Automator.point(x0 + d[0], y0 + d[1])])
    return { direction, distance, duration, from: [Math.round(x0), Math.round(y0)], to: [Math.round(x0 + d[0]), Math.round(y0 + d[1])] }
  }

  async read(selector) {
    const el = await this.element(selector)
    const a = await this.send('Element.getAttributes', { pageId: el.pageId, elementId: el.elementId, names: ATTR_NAMES }).catch(() => ({ attributes: [] }))
    const t = await this.send('Element.getDOMProperties', { pageId: el.pageId, elementId: el.elementId, names: ['innerText'] }).catch(() => ({ properties: [] }))
    const off = await this.send('Element.getOffset', { pageId: el.pageId, elementId: el.elementId }).catch(() => ({}))
    return { tag: el.tagName, path: el.path, text: t.properties[0], id: a.attributes[0], className: a.attributes[1], placeholder: a.attributes[2], value: a.attributes[3], type: a.attributes[4], top: off.top }
  }

  // 点击；若触发了跳转，自动等新页面就绪
  async tap(selector, settleMs = 400) { return this.tapElement(await this.element(selector), settleMs) }

  async tapElement(el, settleMs = 400) {
    const before = await this.top()
    await this.send('Element.tap', { pageId: el.pageId, elementId: el.elementId })
    const t0 = Date.now()
    let moved = false
    while (Date.now() - t0 < 1500) {
      const p = await this.top()
      if (!p || p.pageId !== before.pageId) { moved = true; break }
      await this.pause(200)
    }
    if (moved) await this.waitReady()
    else await this.pause(settleMs)
    return moved
  }

  // 当前页可交互元素清单（按文档顺序）
  async inspect() {
    const p = await this.top()
    const out = []
    for (const tag of INTERACTIVE_TAGS) {
      let r
      try { r = await this.send('Page.getElements', { pageId: p.pageId, selector: tag }, 5000) } catch (e) { if (e instanceof ChannelStuck) throw e; continue }
      for (const e of r.elements || []) {
        const q = { pageId: p.pageId, elementId: e.elementId }
        const a = await this.send('Element.getAttributes', { ...q, names: ATTR_NAMES }).catch(() => ({ attributes: [] }))
        const t = await this.send('Element.getDOMProperties', { ...q, names: ['innerText'] }).catch(() => ({ properties: [] }))
        const off = await this.send('Element.getOffset', q).catch(() => ({}))
        const id = a.attributes[0]
        const classes = String(a.attributes[1] || '').split(/\s+/).filter(Boolean)
        const keys = [...(id ? ['#' + id] : []), ...classes.map((c) => '.' + c)]
        out.push({ tag, selector: keys[0] || null, keys, id, className: a.attributes[1] || '', text: trim(t.properties[0], 40), placeholder: a.attributes[2], value: a.attributes[3], type: a.attributes[4], top: Math.round(off.top) })
      }
    }
    out.sort((a, b) => a.top - b.top)
    return { path: norm(p.path), pageId: p.pageId, elements: out }
  }

  async screenshot(file) {
    const r = await this.send('App.captureScreenshot', {}, 20000)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, r.data, 'base64')
    return file
  }

  async callFunction(fn, args) {
    const r = await this.send('App.callFunction', { functionDeclaration: fn, args: args || [] })
    return r.result
  }

  // ---------- setData 统计 ----------
  // 基础库把 setData 定义成页面原型上的不可配置访问器（不能直接替换），框架的调用走 this.setData 的属性查找。
  // 做法：在「拥有 setData 的那层原型」和它的子原型之间插入一层，放一个同名包装函数——
  // 当前页面和之后新建的同类型页面都会被统计到（含页面挂载时的首次渲染）。两个框架一致。
  // 状态存 getApp().__wxmpSetData：drainHooks() 会整体替换 app.__wxmp，不能放那里。
  // 幂等：已处理过的子原型带标记；页面类型（构造函数）新出现时再调一次才会补上
  async installSetDataHook() {
    return this.callFunction(`function () {
      var app = getApp()
      if (!app.__wxmpSetData) app.__wxmpSetData = { n: 0, bytes: 0, max: 0, maxSeq: 0, pages: {}, installed: Date.now() }
      var pages = getCurrentPages(), done = 0
      for (var i = 0; i < pages.length; i++) {
        var p = pages[i], owner = p, child = p
        while (owner && !Object.prototype.hasOwnProperty.call(owner, 'setData')) owner = Object.getPrototypeOf(owner)
        while (child && Object.getPrototypeOf(child) !== owner) child = Object.getPrototypeOf(child)
        if (!owner || !child || child.__wxmpBelow) continue
        var orig = owner.setData
        var middle = Object.create(owner, { setData: { value: function (d, cb) {
          var st = getApp().__wxmpSetData
          st.n++
          try { var len = JSON.stringify(d).length; st.bytes += len; if (len > st.max) { st.max = len; st.maxSeq = st.n } } catch (e) {}
          var r = this && this.route
          if (r) st.pages[r] = (st.pages[r] || 0) + 1
          return orig.call(this, d, cb)
        }, writable: true, configurable: true } })
        Object.setPrototypeOf(child, middle)
        child.__wxmpBelow = true
        done++
      }
      return done
    }`)
  }

  // 累计计数快照；钩子没装上时返回 null。reset：清零「单次最大载荷」，之后读到的就是这一段内的最大值
  async setDataStat(reset) {
    const s = await this.callFunction('function (reset) { var a = getApp(); var s = a && a.__wxmpSetData; if (s && reset) { s.max = 0; s.maxSeq = s.n } return s ? { n: s.n, bytes: s.bytes, max: s.max, maxSeq: s.maxSeq, pages: s.pages } : null }', [!!reset]).catch(() => null)
    return s && typeof s.n === 'number' ? s : null
  }

  // ---------- wx API mock ----------
  // 统一用函数形式，调用参数会被记录到 getApp().__wxmpMockCalls，供 assertMockCalled 断言
  async mock(method, spec = {}) {
    const hasFn = typeof spec.function === 'string'
    if (!hasFn && spec.result === undefined && spec.reject === undefined) throw new Error('mock 需要提供 result / reject / function 之一')
    const delay = Number(spec.delay) || 0
    const body = hasFn
      ? `return (${spec.function}).call(this, opt)`
      : spec.reject !== undefined
        ? `return Promise.reject(${JSON.stringify(spec.reject)})`
        : delay ? `return new Promise(function (r) { setTimeout(function () { r(${JSON.stringify(spec.result)}) }, ${delay}) })` : `return ${JSON.stringify(spec.result)}`
    const fn = `function (opt) {
      var app = getApp()
  if (!app.__wxmpMockCalls) app.__wxmpMockCalls = []
  app.__wxmpMockCalls.push({ method: ${JSON.stringify(method)}, args: opt === undefined ? null : opt, at: Date.now() })
  ${body}
}`
    await this.send('App.mockWxMethod', { method, functionDeclaration: fn })
    this.mocks.set(method, spec)
    // 登记同步写进小程序实例：服务进程重启后还能把它找回来恢复
    await this.send('App.callFunction', { functionDeclaration: 'function (m) { var a = getApp(); a.__wxmpMocks = a.__wxmpMocks || {}; a.__wxmpMocks[m] = true; return 1 }', args: [method] }).catch(() => null)
  }

  // 之前的服务进程留在实例里的 mock：登记到本进程，restoreAll / reset 才能恢复干净
  async adoptMocks() {
    const list = await this.callFunction('function () { return Object.keys(getApp().__wxmpMocks || {}) }').catch(() => [])
    for (const m of list) if (!this.mocks.has(m)) this.mocks.set(m, { adopted: true })
    return list
  }

  // 实测：对没 mock 过的 API 执行 restore 会把 wx[method] 置成 undefined，所以只允许恢复自己 mock 过的
  async restore(method) {
    if (!this.mocks.has(method)) throw new Error(`${method} 没有被本工具 mock 过，不能 restore（对未 mock 的 API 执行 restore 会把它置为 undefined）`)
    await this.send('App.mockWxMethod', { method })
    this.mocks.delete(method)
    await this.send('App.callFunction', { functionDeclaration: 'function (m) { var a = getApp(); if (a.__wxmpMocks) delete a.__wxmpMocks[m]; return 1 }', args: [method] }).catch(() => null)
  }

  async restoreAll() {
    for (const m of [...this.mocks.keys()]) { try { await this.restore(m) } catch (e) { /* 忽略 */ } }
  }

  async mockCalls(method) {
    const all = await this.callFunction('function () { return (getApp().__wxmpMockCalls || []).slice() }')
    return method ? all.filter((c) => c.method === method) : all
  }

  async clearMockCalls() { await this.callFunction('function () { getApp().__wxmpMockCalls = []; return 1 }') }
}

module.exports = { Automator, ChannelStuck, StepFail, Cancelled, sleep, checkAbort, reasonOf, norm, trim }
