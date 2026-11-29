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

  async textOf(selector) {
    const el = await this.element(selector)
    const r = await this.send('Element.getDOMProperties', { pageId: el.pageId, elementId: el.elementId, names: ['innerText'] })
    return r.properties[0] === undefined || r.properties[0] === null ? '' : String(r.properties[0])
  }

  async exists(selector) { try { await this.textOf(selector); return true } catch (e) { if (isFatal(e)) throw e; return false } }

  async read(selector) {
    const el = await this.element(selector)
    const a = await this.send('Element.getAttributes', { pageId: el.pageId, elementId: el.elementId, names: ATTR_NAMES }).catch(() => ({ attributes: [] }))
    const t = await this.send('Element.getDOMProperties', { pageId: el.pageId, elementId: el.elementId, names: ['innerText'] }).catch(() => ({ properties: [] }))
    const off = await this.send('Element.getOffset', { pageId: el.pageId, elementId: el.elementId }).catch(() => ({}))
    return { tag: el.tagName, path: el.path, text: t.properties[0], id: a.attributes[0], className: a.attributes[1], placeholder: a.attributes[2], value: a.attributes[3], type: a.attributes[4], top: off.top }
  }

  // 点击；若触发了跳转，自动等新页面就绪
  async tap(selector, settleMs = 400) {
    const before = await this.top()
    const el = await this.element(selector)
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
