// 运行时异常追踪：把游戏内的 wx.onError / 未处理 Promise / 内存告警 / 网络失败
// 与 CDP 侧的未捕获异常、console error 统一成可去重、可归因的事件流。
//
// 注入的探针只写 GameGlobal.__autoTestTrace，不改游戏源码；重启后若全局被重建，
// sync() 会重新注入。CDP 事件默认不订阅，避免与 autoplay 自带的监听重复。
const INSTALL_TRACE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const T = G.__autoTestTrace || (G.__autoTestTrace = {
    events: [], net: [], seq: 0, installed: false, installedAt: Date.now()
  })
  // 版本号用于升级场景：旧版探针已安装时重新补齐新增钩子
  const TRACE_VERSION = 4
  if (T.installed && T.version === TRACE_VERSION) return JSON.stringify({ ok: true, installed: true, seq: T.seq })
  T.installed = true
  T.version = TRACE_VERSION
  T.installedAt = Date.now()
  const push = (kind, data) => {
    T.seq += 1
    const ev = { seq: T.seq, kind: kind, t: Date.now() }
    if (data) for (const k in data) ev[k] = data[k]
    T.events.push(ev)
    if (T.events.length > 300) T.events.shift()
  }
  try {
    if (typeof wx !== 'undefined' && wx.onError) {
      wx.onError((res) => {
        let message = ''
        let stack = ''
        if (res && typeof res === 'object') {
          message = res.message || ''
          stack = res.stack || ''
        } else {
          message = String(res)
        }
        push('onError', { message: message, stack: stack })
      })
    }
  } catch (e) {}
  try {
    if (typeof wx !== 'undefined' && wx.onUnhandledRejection) {
      wx.onUnhandledRejection((res) => {
        const reason = res && res.reason
        let message = ''
        let stack = ''
        if (reason && typeof reason === 'object') {
          message = reason.message || String(reason)
          stack = reason.stack || ''
        } else {
          message = String(reason)
        }
        push('unhandledRejection', { message: message, stack: stack })
      })
    }
  } catch (e) {}
  try {
    if (typeof wx !== 'undefined' && wx.onMemoryWarning) {
      wx.onMemoryWarning((res) => {
        push('memoryWarning', { level: res && res.level })
      })
    }
  } catch (e) {}
  // console.warn：默认只记录不判失败，由 strictWarnings 决定是否计入失败
  try {
    if (typeof console !== 'undefined' && console.warn) {
      const origWarn = console.warn
      console.warn = function () {
        try {
          const text = Array.prototype.map
            .call(arguments, (a) => {
              if (a instanceof Error) return a.message
              if (a && typeof a === 'object') {
                try { return JSON.stringify(a) } catch (e) { return String(a) }
              }
              return String(a)
            })
            .join(' ')
          push('consoleWarn', { message: text })
        } catch (e) {}
        return origWarn.apply(console, arguments)
      }
    }
  } catch (e) {}
  // 图片资源加载失败：拦截 onerror 赋值，保留游戏原有回调
  try {
    if (typeof wx !== 'undefined' && typeof wx.createImage === 'function') {
      const origCreateImage = wx.createImage
      wx.createImage = function () {
        const img = origCreateImage.apply(wx, arguments)
        try {
          let userHandler = null
          Object.defineProperty(img, 'onerror', {
            configurable: true,
            get() { return userHandler },
            set(fn) {
              userHandler = typeof fn === 'function'
                ? function (ev) {
                    push('resourceError', { url: img && img.src, message: 'image load failed' })
                    try { return fn.call(img, ev) } catch (e) {}
                  }
                : fn
            }
          })
        } catch (e) {}
        // 兜底：部分内核不触发被赋值的 onerror，用事件监听补一层
        try {
          if (typeof img.addEventListener === 'function') {
            img.addEventListener('error', function () {
              push('resourceError', { url: img && img.src, message: 'image load failed (event)' })
            })
          }
        } catch (e) {}
        return img
      }
    }
  } catch (e) {}
  // 音频播放失败
  try {
    if (typeof wx !== 'undefined' && typeof wx.createInnerAudioContext === 'function') {
      const origAudio = wx.createInnerAudioContext
      wx.createInnerAudioContext = function () {
        const ctx = origAudio.apply(wx, arguments)
        try {
          if (ctx && typeof ctx.onError === 'function') {
            const origOnError = ctx.onError
            ctx.onError = function (fn) {
              return origOnError.call(ctx, function (err) {
                push('audioError', { url: ctx.src, error: String((err && err.errMsg) || err) })
                try { if (typeof fn === 'function') return fn(err) } catch (e) {}
              })
            }
          }
        } catch (e) {}
        return ctx
      }
    }
  } catch (e) {}
  // 本地存储异常：同步接口抛错时记录并继续抛出，保持游戏原行为
  try {
    if (typeof wx !== 'undefined') {
      const wrapSync = (name) => {
        if (typeof wx[name] !== 'function') return
        const orig = wx[name]
        wx[name] = function () {
          try {
            return orig.apply(wx, arguments)
          } catch (err) {
            push('storageError', { api: name, error: String((err && err.message) || err) })
            throw err
          }
        }
      }
      wrapSync('getStorageSync')
      wrapSync('setStorageSync')
      wrapSync('removeStorageSync')
      const wrapAsync = (name) => {
        if (typeof wx[name] !== 'function') return
        const orig = wx[name]
        wx[name] = function (opts) {
          if (opts && typeof opts === 'object') {
            const oldFail = opts.fail
            opts.fail = function (err) {
              push('storageError', { api: name, error: String((err && err.errMsg) || err) })
              try { if (typeof oldFail === 'function') return oldFail(err) } catch (e) {}
            }
          }
          return orig.apply(wx, arguments)
        }
      }
      wrapAsync('setStorage')
      wrapAsync('getStorage')
    }
  } catch (e) {}
  // 广告组件错误
  try {
    if (typeof wx !== 'undefined') {
      const wrapAd = (name) => {
        if (typeof wx[name] !== 'function') return
        const orig = wx[name]
        wx[name] = function () {
          const ad = orig.apply(wx, arguments)
          try {
            if (ad && typeof ad.onError === 'function') {
              const origOnError = ad.onError
              ad.onError = function (fn) {
                return origOnError.call(ad, function (err) {
                  push('adError', { api: name, error: String((err && err.errMsg) || err) })
                  try { if (typeof fn === 'function') return fn(err) } catch (e) {}
                })
              }
            }
          } catch (e) {}
          return ad
        }
      }
      wrapAd('createBannerAd')
      wrapAd('createRewardedVideoAd')
      wrapAd('createInterstitialAd')
    }
  } catch (e) {}
  // 登录失败或未返回 code
  try {
    if (typeof wx !== 'undefined' && typeof wx.login === 'function') {
      const origLogin = wx.login
      wx.login = function (opts) {
        if (opts && typeof opts === 'object') {
          const oldSuccess = opts.success
          const oldFail = opts.fail
          opts.success = function (res) {
            if (!res || !res.code) push('loginError', { error: 'login success 但未返回 code' })
            try { if (typeof oldSuccess === 'function') return oldSuccess(res) } catch (e) {}
          }
          opts.fail = function (err) {
            push('loginError', { error: String((err && err.errMsg) || err) })
            try { if (typeof oldFail === 'function') return oldFail(err) } catch (e) {}
          }
        }
        return origLogin.apply(wx, arguments)
      }
    }
  } catch (e) {}
  try {
    if (typeof wx !== 'undefined' && typeof wx.request === 'function') {
      const origRequest = wx.request
      wx.request = function (opts) {
        const rec = { url: opts && opts.url, method: (opts && opts.method) || 'GET', t: Date.now(), status: null, ok: false }
        T.net.push(rec)
        if (T.net.length > 100) T.net.shift()
        if (opts && typeof opts === 'object') {
          const oldComplete = opts.complete
          const oldFail = opts.fail
          opts.complete = function (res) {
            rec.status = res && res.statusCode
            rec.ok = !!(rec.status >= 200 && rec.status < 400)
            rec.dur = Date.now() - rec.t
            if (!rec.ok) push('networkError', { url: rec.url, status: rec.status, dur: rec.dur })
            if (typeof oldComplete === 'function') {
              try { oldComplete(res) } catch (e) {}
            }
          }
          if (typeof oldFail === 'function') {
            opts.fail = function (err) {
              rec.error = String((err && err.errMsg) || err)
              rec.ok = false
              rec.dur = Date.now() - rec.t
              push('networkFail', { url: rec.url, error: rec.error })
              try { oldFail(err) } catch (e) {}
            }
          }
        }
        return origRequest.apply(wx, arguments)
      }
    }
  } catch (e) {}
  try {
    if (typeof wx !== 'undefined' && typeof wx.connectSocket === 'function') {
      const origSocket = wx.connectSocket
      wx.connectSocket = function (opts) {
        const rec = { url: opts && opts.url, t: Date.now(), type: 'socket' }
        T.net.push(rec)
        if (T.net.length > 100) T.net.shift()
        const sock = origSocket.apply(wx, arguments)
        try {
          if (sock && sock.onError) {
            sock.onError((err) => push('socketError', { url: rec.url, error: String((err && err.errMsg) || err) }))
          }
        } catch (e) {}
        return sock
      }
    }
  } catch (e) {}
  return JSON.stringify({ ok: true, installed: true, seq: T.seq })
})()`

const READ_TRACE_EXPR = `(() => {
  const T = (typeof GameGlobal !== 'undefined') ? GameGlobal.__autoTestTrace : null
  if (!T) return JSON.stringify({ ok: false, events: [], net: [] })
  return JSON.stringify({ ok: true, events: T.events || [], net: T.net || [], seq: T.seq || 0 })
})()`

// 从 "at fn (url:line:col)" 形式的堆栈文本里提取帧
function parseStackText(text) {
  const frames = []
  if (!text) return frames
  const re = /at\s+(?:(.+?)\s+\()?([^\s()]+):(\d+):(\d+)\)?/g
  let m
  while ((m = re.exec(text))) {
    frames.push({
      functionName: (m[1] || '').trim(),
      url: m[2],
      line: Number(m[3]),
      column: Number(m[4]),
      lineBase: 0
    })
  }
  return frames
}

function normalizeText(text) {
  return String(text || '')
    .replace(/https?:\/\/[^\s)]+:\d+:\d+/g, '<url>')
    .replace(/:\d+:\d+/g, ':<loc>')
    .slice(0, 400)
}

function basename(u) {
  if (!u) return ''
  const s = String(u).split('?')[0]
  const i = s.lastIndexOf('/')
  return i >= 0 ? s.slice(i + 1) : s
}

class Tracer {
  constructor(driver, opts = {}) {
    this.driver = driver
    this.captureCdp = opts.captureCdp === true
    this.maxEvents = opts.maxEvents || 500
    this._lastSeq = 0        // 已消费的注入事件序号
    this._cdpQueue = []      // CDP 侧待消费事件
    this._events = []        // 去重后的全量事件
    this._byFp = new Map()   // fingerprint -> event
    this._offs = []
    this.running = false
    this.startedAt = null
  }

  async start() {
    await this.driver.eval(INSTALL_TRACE_EXPR).catch(() => null)
    try {
      const buf = await this.driver.eval(READ_TRACE_EXPR)
      const data = buf ? JSON.parse(buf) : null
      // 从当前序号开始消费，避免把启动前的历史错误算进本轮
      if (data && typeof data.seq === 'number') this._lastSeq = data.seq
    } catch (e) {
      // 读取失败时从 0 开始
    }
    if (this.captureCdp) {
      this._offs.push(this.driver.on('exception', (details) => {
        this._cdpQueue.push(this._fromCdpException(details))
      }))
      this._offs.push(this.driver.on('consoleError', (payload) => {
        this._cdpQueue.push(this._fromCdpConsole(payload))
      }))
    }
    this.running = true
    this.startedAt = new Date().toISOString()
    return { started: true, cdp: this.captureCdp }
  }

  _fromCdpException(details) {
    const d = details || {}
    const ex = d.exception || {}
    const frames = ((d.stackTrace && d.stackTrace.callFrames) || []).map((f) => ({
      functionName: f.functionName || '',
      url: f.url || '',
      line: f.lineNumber,
      column: f.columnNumber,
      lineBase: 0
    }))
    return {
      kind: 'jsException',
      message: ex.description || d.text || '未捕获异常',
      stack: ex.description || '',
      frames,
      url: d.url,
      line: d.lineNumber,
      column: d.columnNumber,
      raw: d
    }
  }

  _fromCdpConsole(payload) {
    const p = payload || {}
    if (p.entry) {
      const st = p.entry.stackTrace
      const frames = ((st && st.callFrames) || []).map((f) => ({
        functionName: f.functionName || '',
        url: f.url || '',
        line: f.lineNumber,
        column: f.columnNumber,
        lineBase: 0
      }))
      return {
        kind: 'consoleError',
        message: p.entry.text || '',
        stack: '',
        frames,
        url: (frames[0] && frames[0].url) || p.entry.url,
        line: frames[0] ? frames[0].line : p.entry.lineNumber,
        raw: p.entry
      }
    }
    const text = (p.args || [])
      .map((a) => (a && (a.value !== undefined ? a.value : a.description || a.type)) || '')
      .join(' ')
    const st = p.stackTrace
    const frames = ((st && st.callFrames) || []).map((f) => ({
      functionName: f.functionName || '',
      url: f.url || '',
      line: f.lineNumber,
      column: f.columnNumber,
      lineBase: 0
    }))
    return {
      kind: 'consoleError',
      message: text,
      stack: '',
      frames,
      url: (frames[0] && frames[0].url) || null,
      line: frames[0] ? frames[0].line : null,
      raw: p
    }
  }

  _normalize(ev) {
    const rawMessage = ev.message || ''
    let stack = ev.stack || ''
    let frames = ev.frames && ev.frames.length ? ev.frames : parseStackText(stack)
    // 微信 wx.onError 会把堆栈直接拼在 message 里（stack 为空），这里兜底解析
    if (!frames.length && rawMessage) {
      const fromMsg = parseStackText(rawMessage)
      if (fromMsg.length) {
        frames = fromMsg
        if (!stack) stack = rawMessage
      }
    }
    // 展示用的 message 去掉内联堆栈部分，避免重复
    const cut = rawMessage.indexOf('\n    at ')
    const message = cut > 0 ? rawMessage.slice(0, cut).trim() : rawMessage
    const first = frames[0] || null
    return {
      kind: ev.kind,
      at: ev.at || new Date(ev.t || Date.now()).toISOString(),
      message,
      stack,
      frames,
      url: ev.url || (first && first.url) || null,
      line: ev.line !== undefined ? ev.line : first ? first.line : null,
      column: ev.column !== undefined ? ev.column : first ? first.column : null,
      network: ev.kind === 'networkError' || ev.kind === 'networkFail' || ev.kind === 'socketError'
        ? { url: ev.url, status: ev.status, error: ev.error }
        : null,
      mem: ev.kind === 'memoryWarning' ? { level: ev.level } : null,
      count: 1,
      firstAt: ev.at || new Date(ev.t || Date.now()).toISOString(),
      lastAt: ev.at || new Date(ev.t || Date.now()).toISOString(),
      raw: ev.raw || null
    }
  }

  _fingerprint(ev) {
    const f = (ev.frames && ev.frames[0]) || {}
    return [
      ev.kind,
      normalizeText(ev.message).replace(/\s+/g, ' ').trim(),
      basename(f.url || ev.url || ''),
      f.functionName || '',
      f.line === undefined || f.line === null ? '' : f.line
    ].join('|')
  }

  _ingest(raw) {
    const ev = this._normalize(raw)
    const key = (s) => normalizeText(s).replace(/\s+/g, ' ').trim()
    const evKey = key(ev.message)

    // 同一条错误常同时以 wx.onError 与 console.error 出现：
    // 若已有带堆栈的高优先级事件，则把 consoleError 计入其重复次数，不再单列
    if (ev.kind === 'consoleError' && evKey) {
      const dup = this._events.find(
        (o) =>
          (o.kind === 'onError' || o.kind === 'jsException' || o.kind === 'unhandledRejection') &&
          (key(o.stack).includes(evKey) || key(o.message).includes(evKey) || evKey.includes(key(o.message)))
      )
      if (dup) {
        dup.count += 1
        dup.lastAt = ev.lastAt
        return { event: dup, isNew: false }
      }
    }
    // 反过来：consoleError 先到时，用后续带堆栈的事件替换它，保留代码定位
    if ((ev.kind === 'onError' || ev.kind === 'jsException' || ev.kind === 'unhandledRejection') && evKey) {
      const idx = this._events.findIndex(
        (o) => o.kind === 'consoleError' && key(o.message) && (evKey.includes(key(o.message)) || key(o.message).includes(evKey))
      )
      if (idx >= 0) {
        const [removed] = this._events.splice(idx, 1)
        this._byFp.delete(this._fingerprint(removed))
      }
    }

    const fp = this._fingerprint(ev)
    const old = this._byFp.get(fp)
    if (old) {
      old.count += 1
      old.lastAt = ev.lastAt
      return { event: old, isNew: false }
    }
    this._byFp.set(fp, ev)
    this._events.push(ev)
    if (this._events.length > this.maxEvents) {
      const drop = this._events.shift()
      this._byFp.delete(this._fingerprint(drop))
    }
    return { event: ev, isNew: true }
  }

  // 拉取新增事件（注入缓冲 + CDP 队列），只返回首次出现的事件
  async sync() {
    const fresh = []
    try {
      const buf = await this.driver.eval(READ_TRACE_EXPR)
      const data = buf ? JSON.parse(buf) : null
      if (data && data.ok) {
        for (const ev of data.events || []) {
          if (ev.seq > this._lastSeq) {
            this._lastSeq = ev.seq
            const r = this._ingest(ev)
            if (r.isNew) fresh.push(r.event)
          }
        }
      } else {
        // 游戏整体重载导致 GameGlobal 被重建：重新注入并重置消费序号
        const r = await this.driver.eval(INSTALL_TRACE_EXPR).catch(() => null)
        if (r) {
          try {
            const info = JSON.parse(r)
            if (info && info.ok) this._lastSeq = 0
          } catch (e) {
            // 忽略解析失败
          }
        }
      }
    } catch (e) {
      // 游戏重启导致读取失败时，下次 sync 重新注入
    }
    const queue = this._cdpQueue
    this._cdpQueue = []
    for (const raw of queue) {
      if (!raw) continue
      const r = this._ingest(raw)
      if (r.isNew) fresh.push(r.event)
    }
    return fresh
  }

  all() {
    return this._events.slice()
  }

  stats() {
    return {
      total: this._events.length,
      byKind: this._events.reduce((acc, e) => {
        acc[e.kind] = (acc[e.kind] || 0) + e.count
        return acc
      }, {}),
      startedAt: this.startedAt,
      running: this.running
    }
  }

  async stop() {
    this.running = false
    const tail = await this.sync().catch(() => [])
    for (const off of this._offs) {
      try {
        off()
      } catch (e) {
        // 忽略解绑异常
      }
    }
    this._offs = []
    return { events: this.all(), stats: this.stats(), tail }
  }

  async reset() {
    this._lastSeq = 0
    this._events = []
    this._byFp.clear()
    this._cdpQueue = []
    try {
      await this.driver.eval(`(() => {
        const T = (typeof GameGlobal !== 'undefined') ? GameGlobal.__autoTestTrace : null
        if (T) { T.events = []; T.net = []; T.seq = 0 }
        return true
      })()`)
    } catch (e) {
      // 重置失败不阻塞
    }
    return { ok: true }
  }
}

module.exports = { Tracer, parseStackText, INSTALL_TRACE_EXPR, READ_TRACE_EXPR }
