// 网络监测：通过 CDP Network 域采集请求、HTTP 4xx/5xx 与 loadingFailed，
// 并支持弱网/离线模拟、资源加载失败注入（Fetch 域）、请求录制与确定性回放。只依赖 CDP，不改游戏代码。
const fs = require('fs')
const path = require('path')

// 回放时不能原样带回的响应头：body 已解码，长度与压缩头会对不上
const SKIP_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection'])
const MAX_BODY_CHARS = 1.5 * 1024 * 1024

class NetworkMonitor {
  constructor(driver, opts = {}) {
    this.driver = driver
    this.maxRecords = opts.maxRecords || 400
    this.records = new Map() // requestId -> record
    this.failures = []
    this.running = false
    this.throttle = null
    this._offs = []
    this.startedAt = null
    // 录制：请求/响应落盘，回放时用 Fetch.fulfillRequest 返回录制结果
    this.recording = false
    this.recorded = []
    // 注入：按 URL 正则让请求失败或变慢
    this.inject = null
    this.replay = null
    this.fetchOn = false
    this._offFetch = null
  }

  async start() {
    const cdp = this.driver.cdp
    // 开发者工具可能已启用 Network 域，重复 enable 在部分内核会报错，这里容错
    try {
      await cdp.send('Network.enable', {
        maxTotalBufferSize: 20 * 1024 * 1024,
        maxResourceBufferSize: 5 * 1024 * 1024
      })
    } catch (e) {
      if (!/already|enable/i.test(String((e && e.message) || e))) throw e
    }
    this._offs.push(cdp.on('Network.requestWillBeSent', (p) => this._onRequest(p)))
    this._offs.push(cdp.on('Network.responseReceived', (p) => this._onResponse(p)))
    this._offs.push(cdp.on('Network.loadingFailed', (p) => this._onFailed(p)))
    this._offs.push(cdp.on('Network.loadingFinished', (p) => this._onFinished(p)))
    this.running = true
    this.startedAt = new Date().toISOString()
    return { started: true, at: this.startedAt }
  }

  _onRequest(p) {
    if (!p || !p.requestId) return
    this.records.set(p.requestId, {
      requestId: p.requestId,
      url: (p.request && p.request.url) || '',
      method: (p.request && p.request.method) || 'GET',
      type: p.type || '',
      startedAt: Date.now(),
      status: null,
      ok: null
    })
    if (this.records.size > this.maxRecords) {
      const first = this.records.keys().next().value
      this.records.delete(first)
    }
  }

  _onResponse(p) {
    const rec = p && this.records.get(p.requestId)
    if (!rec) return
    const res = (p && p.response) || {}
    rec.status = res.status
    rec.mimeType = res.mimeType
    rec.fromDiskCache = !!res.fromDiskCache
    rec.dur = Date.now() - rec.startedAt
    rec.ok = res.status >= 200 && res.status < 400
    if (this.recording) {
      rec.resHeaders = res.headers || {}
      rec.resType = p.type || ''
    }
    if (!rec.ok) {
      this.failures.push({
        kind: 'networkError',
        url: rec.url,
        status: rec.status,
        method: rec.method,
        dur: rec.dur,
        at: new Date().toISOString()
      })
    }
  }

  _onFailed(p) {
    const rec = p && this.records.get(p.requestId)
    if (!rec) return
    rec.ok = false
    rec.error = (p && p.errorText) || 'loadingFailed'
    rec.dur = Date.now() - rec.startedAt
    // 主动取消（如页面卸载）不算失败
    if (p && p.canceled) return
    this.failures.push({
      kind: 'networkFail',
      url: rec.url,
      error: rec.error,
      method: rec.method,
      dur: rec.dur,
      at: new Date().toISOString()
    })
  }

  // 请求完成后抓取响应体（仅在录制中）
  async _onFinished(p) {
    if (!this.recording || !p || !p.requestId) return
    const rec = this.records.get(p.requestId)
    if (!rec || rec.status == null) return
    try {
      const r = await this.driver.cdp.send('Network.getResponseBody', { requestId: p.requestId }, 5000)
      if (!r || !r.body || r.body.length > MAX_BODY_CHARS) return
      this.recorded.push({
        url: rec.url,
        method: rec.method,
        status: rec.status,
        mimeType: rec.mimeType || '',
        headers: rec.resHeaders || {},
        type: rec.resType || rec.type || '',
        // 文本响应保留原文便于人工修改，二进制保留 base64
        ...(r.base64Encoded ? { body: r.body } : { text: r.body })
      })
    } catch (e) {
      // 部分响应（缓存/大文件/流式）拿不到 body，跳过
    }
  }

  // 弱网 / 离线模拟；下载上传单位 KB/s，0 表示不限速
  async emulate({ offline = false, latencyMs = 0, downloadKbps = 0, uploadKbps = 0 } = {}) {
    const params = {
      offline: !!offline,
      latency: latencyMs || 0,
      downloadThroughput: downloadKbps > 0 ? Math.floor((downloadKbps * 1024) / 8) : -1,
      uploadThroughput: uploadKbps > 0 ? Math.floor((uploadKbps * 1024) / 8) : -1,
      connectionType: offline ? 'none' : latencyMs > 0 ? 'cellular3g' : 'wifi'
    }
    await this.driver.cdp.send('Network.emulateNetworkConditions', params)
    this.throttle = { offline: !!offline, latencyMs: latencyMs || 0, downloadKbps: downloadKbps || 0, uploadKbps: uploadKbps || 0 }
    return this.throttle
  }

  // ---------- 录制 / 回放 ----------

  async startRecord() {
    if (!this.running) await this.start()
    this.recording = true
    this.recorded = []
    return { recording: true, startedAt: new Date().toISOString() }
  }

  async stopRecord(file) {
    this.recording = false
    const entries = this.recorded
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ version: 1, at: new Date().toISOString(), entries }, null, 2))
    return { file, count: entries.length, bytes: fs.statSync(file).size }
  }

  // 回放：命中的请求直接返回录制结果，未命中的放行（strict=true 时判为失败）
  async startReplay(file, { strict = false } = {}) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const entries = Array.isArray(data) ? data : data.entries || []
    const exact = new Map()
    const loose = new Map()
    for (const e of entries) {
      const k = `${e.method} ${e.url}`
      if (!exact.has(k)) exact.set(k, e)
      // 忽略 query 的宽松键：录制 URL 有无 query 都登记，回放时 URL 带了时间戳也能命中
      const lk = `${e.method} ${e.url.split('?')[0]}`
      if (!loose.has(lk)) loose.set(lk, e)
    }
    await this._enableFetch()
    this.replay = { file, exact, loose, strict: !!strict, hits: 0, misses: [] }
    return { replaying: true, file, entries: entries.length, strict: !!strict }
  }

  // ---------- 资源加载失败注入 ----------

  // urlPattern 为正则（如 "\\.png(\\?|$)"）；mode=fail 直接失败（可用 errorReason 指定失败类型），
  // mode=slow 延迟 delayMs 后放行（模拟超时）。resourceType 如 Image / Media / Script / XHR
  async injectFail({ urlPattern = '.*', resourceType = null, mode = 'fail', delayMs = 0, errorReason = 'Failed' } = {}) {
    let pattern
    try {
      pattern = new RegExp(urlPattern)
    } catch (e) {
      throw new Error('urlPattern 不是合法正则: ' + e.message)
    }
    await this._enableFetch()
    this.inject = {
      urlPattern,
      pattern,
      resourceType: resourceType || null,
      mode: mode === 'slow' ? 'slow' : 'fail',
      delayMs: delayMs || 0,
      errorReason: errorReason || 'Failed',
      count: 0,
      samples: []
    }
    return { injected: true, urlPattern, resourceType: this.inject.resourceType, mode: this.inject.mode, delayMs: this.inject.delayMs, errorReason: this.inject.errorReason }
  }

  async _enableFetch() {
    if (this.fetchOn) return
    await this.driver.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
    this.fetchOn = true
    this._offFetch = this.driver.cdp.on('Fetch.requestPaused', (p) => this._onPaused(p))
  }

  async _disableFetch() {
    if (this._offFetch) this._offFetch()
    this._offFetch = null
    this.fetchOn = false
    this.inject = null
    this.replay = null
    try {
      await this.driver.cdp.send('Fetch.disable')
    } catch (e) {
      // 未启用时 disable 可能报错，忽略
    }
  }

  // Fetch 拦截到的请求必须被处理（continue/fulfill/fail），否则请求会一直挂起
  _onPaused(p) {
    const cdp = this.driver.cdp
    const id = p && p.requestId
    if (!id) return Promise.resolve()
    const url = (p.request && p.request.url) || ''
    const method = ((p.request && p.request.method) || 'GET').toUpperCase()
    const cont = () => cdp.send('Fetch.continueRequest', { requestId: id }).catch(() => null)
    const fail = (reason) => cdp.send('Fetch.failRequest', { requestId: id, errorReason: reason || 'Failed' }).catch(() => null)

    if (this.replay) {
      const key = `${method} ${url}`
      const q = url.indexOf('?')
      const hit = this.replay.exact.get(key) || (q > 0 ? this.replay.loose.get(`${method} ${url.slice(0, q)}`) : null)
      if (hit) {
        this.replay.hits += 1
        const body = hit.body || Buffer.from(hit.text || '', 'utf8').toString('base64')
        const responseHeaders = Object.entries(hit.headers || {})
          .filter(([name]) => !SKIP_HEADERS.has(String(name).toLowerCase()))
          .map(([name, value]) => ({ name: String(name), value: String(value) }))
        return cdp
          .send('Fetch.fulfillRequest', { requestId: id, responseCode: hit.status || 200, responseHeaders, body })
          .catch(() => null)
      }
      if (this.replay.misses.length < 50) this.replay.misses.push(key)
      if (this.replay.strict) return fail('Failed')
      return cont()
    }

    if (this.inject) {
      const inj = this.inject
      const typeOk = !inj.resourceType || p.resourceType === inj.resourceType
      if (typeOk && inj.pattern.test(url)) {
        inj.count += 1
        if (inj.samples.length < 30) inj.samples.push({ url, type: p.resourceType || '' })
        if (inj.mode === 'slow') {
          setTimeout(() => {
            cont()
          }, inj.delayMs)
          return Promise.resolve()
        }
        return fail(inj.errorReason)
      }
    }
    return cont()
  }

  // 恢复网络：解除弱网、失败注入与回放
  async restore() {
    this.throttle = null
    try {
      await this.driver.cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
        connectionType: 'wifi'
      })
    } catch (e) {
      // 恢复失败不阻塞
    }
    if (this.fetchOn) await this._disableFetch()
    return { restored: true, throttle: false, injection: false, replay: false }
  }

  list() {
    return Array.from(this.records.values())
  }

  clear() {
    this.records.clear()
    this.failures = []
    return { cleared: true }
  }

  summary() {
    const all = this.list()
    const byStatus = {}
    const byType = {}
    for (const r of all) {
      const t = r.type || 'other'
      byType[t] = (byType[t] || 0) + 1
      if (r.status != null) byStatus[r.status] = (byStatus[r.status] || 0) + 1
    }
    const slowest = all
      .filter((r) => typeof r.dur === 'number')
      .sort((a, b) => b.dur - a.dur)
      .slice(0, 10)
      .map((r) => ({ url: r.url, status: r.status, dur: r.dur, type: r.type }))
    const out = {
      startedAt: this.startedAt,
      total: all.length,
      failed: this.failures.length,
      failures: this.failures.slice(0, 60),
      byStatus,
      byType,
      slowest,
      throttle: this.throttle
    }
    if (this.inject) out.injection = { urlPattern: this.inject.urlPattern, resourceType: this.inject.resourceType, mode: this.inject.mode, count: this.inject.count, samples: this.inject.samples.slice(0, 10) }
    if (this.replay) out.replay = { file: this.replay.file, hits: this.replay.hits, misses: this.replay.misses.slice(0, 10), strict: this.replay.strict }
    if (this.recording) out.recording = true
    return out
  }

  async stop() {
    for (const off of this._offs) {
      try {
        off()
      } catch (e) {
        // 忽略解绑异常
      }
    }
    this._offs = []
    this.running = false
    this.recording = false
    return this.summary()
  }
}

module.exports = { NetworkMonitor }
