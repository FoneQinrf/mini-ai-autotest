// 浏览器级 CDP 小助手：连接开发者工具的远程调试端口（--remote-debugging-port），按会话（sessionId）收发命令并分发事件。
// automator 通道的 App.CDPCommand 只支持少数域（Network 等不支持），这些能力要走这里。
// 用法：
//   const cdp = new Cdp()
//   await cdp.connect({ port: 9222 })               // 连浏览器级端点
//   const sid = await cdp.attach(targetId)           // 附着到某个目标（flatten 模式）
//   await cdp.send('Runtime.evaluate', params, sid) // 在该目标里执行
//   cdp.on((method, params, sessionId) => {})        // 订阅事件
//   cdp.close()
const http = require('http')
const EventEmitter = require('events')
const WebSocket = require('ws')

const safeDecode = (s) => { try { return decodeURIComponent(s) } catch (e) { return s } }

function getJson(url, timeoutMs = 5000) {
  return new Promise((res, rej) => {
    const req = http.get(url, (r) => {
      let s = ''
      r.setEncoding('utf8')
      r.on('data', (d) => (s += d))
      r.on('end', () => { try { res(JSON.parse(s)) } catch (e) { rej(new Error('调试端口返回异常数据')) } })
    })
    req.on('error', (e) => rej(new Error(e && e.code === 'ECONNREFUSED' ? '调试端口未开启' : e.message)))
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
  })
}

// 调试端口不通时返回 null
const debugVersion = async (port) => { try { return await getJson(`http://127.0.0.1:${port}/json/version`, 3000) } catch (e) { return null } }

class Cdp {
  constructor() {
    this.ws = null
    this.seq = 0
    this.pending = new Map()
    this.events = new EventEmitter()
    this.closed = true
  }

  // url：直接连某个目标的调试地址；port：连浏览器级端点
  async connect({ url, port, timeoutMs = 10000 } = {}) {
    let wsUrl = url
    if (!wsUrl) {
      if (!port) throw new Error('connect 需要 url 或 port')
      const v = await debugVersion(port).catch(() => null)
      if (!v) throw new Error(`连不上开发者工具的远程调试端口 127.0.0.1:${port}`)
      wsUrl = v.webSocketDebuggerUrl
    }
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 })
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('连接调试目标超时')), timeoutMs)
      ws.once('open', () => { clearTimeout(t); res() })
      ws.once('error', (e) => { clearTimeout(t); rej(new Error('连接调试目标失败: ' + e.message)) })
    })
    this.ws = ws
    this.closed = false
    ws.on('message', (d) => this._on(d))
    ws.on('close', () => { this.closed = true; for (const p of this.pending.values()) { clearTimeout(p.t); p.rej(new Error('调试连接已断开')) } this.pending.clear() })
    ws.on('error', () => {})
    return this
  }

  _on(d) {
    let m
    try { m = JSON.parse(d) } catch (e) { return }
    if (m.id && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)
      this.pending.delete(m.id)
      clearTimeout(p.t)
      if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result)
      return
    }
    if (m.method) this.events.emit('event', m.method, m.params || {}, m.sessionId)
  }

  send(method, params = {}, sessionId, timeoutMs = 30000) {
    if (this.closed || !this.ws) return Promise.reject(new Error('调试连接已断开'))
    const id = ++this.seq
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error(`${method} 超时`)) }, timeoutMs)
      this.pending.set(id, { res, rej, t })
      const msg = sessionId ? { id, method, params, sessionId } : { id, method, params }
      this.ws.send(JSON.stringify(msg), (e) => { if (e) { clearTimeout(t); this.pending.delete(id); rej(e) } })
    })
  }

  // 订阅事件；返回取消订阅的函数
  on(fn) { this.events.on('event', fn); return () => this.events.off('event', fn) }

  // 全部目标（浏览器级命令）
  async targets() { return (await this.send('Target.getTargets')).targetInfos }

  // 附着到目标，返回 sessionId
  async attach(targetId) { return (await this.send('Target.attachToTarget', { targetId, flatten: true })).sessionId }

  async detach(sessionId) { await this.send('Target.detachFromTarget', { sessionId }).catch(() => null) }

  // 在目标里求值（按值返回）
  async evaluate(sessionId, expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)
    if (r.exceptionDetails) throw new Error('页面内求值异常: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || '').slice(0, 200))
    return r.result.value
  }

  close() {
    this.closed = true
    try { this.ws && this.ws.close() } catch (e) { /* 忽略 */ }
    for (const p of this.pending.values()) { clearTimeout(p.t); p.rej(new Error('调试连接已断开')) }
    this.pending.clear()
  }
}

// 小程序逻辑层（业务 JS 所在的 webview）与渲染层（页面 __pageframe__）的目标识别
const LOGIC_URL = /appservice\/.*mainframe/
const isLogicTarget = (t) => t.type === 'webview' && LOGIC_URL.test(safeDecode(t.url))
const isRenderTarget = (t, pagePath) => t.type === 'webview' && safeDecode(t.url).includes('__pageframe__/' + pagePath)

module.exports = { Cdp, getJson, debugVersion, safeDecode, LOGIC_URL, isLogicTarget, isRenderTarget }
