// 网络模拟：走浏览器级 CDP 的 Network 域，挂在逻辑层目标上（wx.request 在逻辑层发起）。
// automator 通道的 App.CDPCommand 不支持 Network 域，所以必须有开发者工具的远程调试端口。
// 前置：开发者工具以 --remote-debugging-port=<port> 启动。
const { Cdp, isLogicTarget } = require('./cdp')

const NO_DEBUG = (port) => `网络模拟依赖开发者工具的远程调试端口 127.0.0.1:${port}：先完全退出微信开发者工具，再用调试模式启动：
open -a wechatwebdevtools --args --remote-debugging-port=${port}
模拟接口返回可以改用 mock 步骤（mock request），但那是替换返回值，不是真实网络。`

class NetworkEmulator {
  constructor({ port, log = () => {} }) {
    this.port = port
    this.log = log
    this.cdp = null   // 浏览器级连接（调试端口可用时才建立）
    this.targetId = null // 逻辑层目标
    this.sid = null      // 附着会话
    this.active = null   // 当前生效的 network 步骤参数；null 表示网络正常
    this.error = null    // 最近一次连不上调试端口的原因
  }

  // 调试端口可用时的浏览器级连接（scroll-view 滚动等也用它）
  async debug() {
    if (this.cdp && !this.cdp.closed) return this.cdp
    const cdp = new Cdp()
    await cdp.connect({ port: this.port })
    this.cdp = cdp
    return cdp
  }

  // 连接调试端口并找到本项目的逻辑层目标；失败时 this.error 说明原因
  async _ready() {
    if (this.cdp && !this.cdp.closed && this.targetId) return this.cdp
    let cdp
    try { cdp = await this.debug() } catch (e) { this.error = NO_DEBUG(this.port); throw new Error(this.error) }
    const logic = (await cdp.targets()).filter(isLogicTarget)
    if (logic.length !== 1) {
      this.error = logic.length ? '开发者工具里开着多个项目窗口，分不清哪个逻辑层是本项目的；请关闭其他项目后重试' : '没有找到小程序逻辑层目标（appservice），请确认项目已在开发者工具里打开'
      throw new Error(this.error)
    }
    this.targetId = logic[0].targetId
    this.error = null
    return cdp
  }

  // 在逻辑层目标上执行。始终用同一个附着会话：屏蔽列表等状态是按会话保存的，
  // 换一个新会话去清除，旧会话上的设置仍然生效
  async _run(fn) {
    const cdp = await this._ready()
    try { return await fn(cdp, this.sid || (this.sid = await cdp.attach(this.targetId))) } catch (e) {
      this.targetId = null
      this.sid = null
      const c2 = await this._ready()
      this.sid = await c2.attach(this.targetId)
      return fn(c2, this.sid)
    }
  }

  // spec 即 network 步骤的参数；返回生效的配置
  async apply(spec) {
    const { mode } = spec
    const conds = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }
    if (mode === 'offline') Object.assign(conds, { offline: true, downloadThroughput: 0, uploadThroughput: 0 })
    else if (mode === 'throttle') Object.assign(conds, {
      latency: spec.latencyMs || 0,
      downloadThroughput: spec.downloadKbps ? spec.downloadKbps * 1024 : -1,
      uploadThroughput: spec.uploadKbps ? spec.uploadKbps * 1024 : -1
    })
    const urls = mode === 'block' ? spec.block : []
    await this._run(async (cdp, sid) => {
      await cdp.send('Network.enable', {}, sid)
      await cdp.send('Network.emulateNetworkConditions', conds, sid)
      await cdp.send('Network.setBlockedURLs', { urls }, sid)
    })
    this.active = mode === 'online' ? null : { ...spec }
    this.log(`network ${mode}`)
    const detail = { mode, via: 'cdp' }
    if (mode === 'throttle') Object.assign(detail, { latencyMs: conds.latency, downloadKbps: spec.downloadKbps || null, uploadKbps: spec.uploadKbps || null })
    if (mode === 'block') detail.blocked = urls
    return detail
  }

  // 还原为正常网络
  async restore() {
    this.active = null
    if (!this.cdp || this.cdp.closed || !this.targetId) return false
    try {
      await this._run(async (cdp, sid) => {
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, sid)
        await cdp.send('Network.setBlockedURLs', { urls: [] }, sid)
      })
      return true
    } catch (e) { this.error = e.message; return false }
  }

  close() { this.active = null; if (this.cdp) this.cdp.close() }
}

module.exports = { NetworkEmulator, NO_DEBUG }
