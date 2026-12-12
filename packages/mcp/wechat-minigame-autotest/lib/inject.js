// 故障注入与环境沙箱：在游戏上下文里临时替换 wx API / 时钟 / 存储，并统计监听器与定时器数量。
// 全部通过 CDP 求值实现，不改游戏源码；页面重载后注入自然失效，也可用 restore 主动还原。
// 注意：游戏若在启动时缓存了 wx API 的引用（如 const pay = wx.requestPayment），替换不会生效。
const fs = require('fs')
const path = require('path')

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

async function evalJSON(driver, expr) {
  const raw = await driver.eval(expr)
  return typeof raw === 'string' ? JSON.parse(raw) : raw
}

// 所有注入共用的页面内状态对象（小游戏运行时里 GameGlobal 即全局对象）
const ROOT_DECL = `const root = (typeof globalThis !== 'undefined') ? globalThis : GameGlobal`

// ---------- wx API 故障注入与沙箱 ----------
// spec: { apis:[], mode:'fail'|'success'|'throw'|'hang', errorMessage, delayMs, successData, fakeAd, result }
const INSTALL_WXAPI = (spec) => `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject || (root.__autoTestInject = { orig: {}, patched: [], calls: [] })
  const spec = ${JSON.stringify(spec)}
  if (typeof wx === 'undefined') return JSON.stringify({ ok: false, reason: 'no wx' })
  const missing = []
  const failed = []
  const safeArgs = (args) => {
    try {
      const s = JSON.stringify(args.length && args[0] !== undefined ? [args[0]] : [])
      return s.length > 400 ? s.slice(0, 400) + '…' : JSON.parse(s)
    } catch (e) { return ['[unserializable]'] }
  }
  const fakeAd = () => {
    const h = { load: [], error: [], close: [] }
    const emit = (k, data) => h[k].slice().forEach((f) => { try { f(data) } catch (e) {} })
    return {
      onLoad: (f) => h.load.push(f), offLoad: (f) => { h.load = h.load.filter((x) => x !== f) },
      onError: (f) => h.error.push(f), offError: (f) => { h.error = h.error.filter((x) => x !== f) },
      onClose: (f) => h.close.push(f), offClose: (f) => { h.close = h.close.filter((x) => x !== f) },
      load: () => Promise.resolve(),
      show: () => {
        setTimeout(() => {
          if (spec.result === 'fail') emit('error', { errCode: 1004, errMsg: 'no ad (sandbox)' })
          else emit('close', { isEnded: spec.result !== 'cancel' })
        }, spec.delayMs || 50)
        return Promise.resolve()
      },
      hide: () => {}, destroy: () => {}
    }
  }
  for (const name of spec.apis) {
    if (S.patched.indexOf(name) >= 0) continue
    const orig = wx[name]
    if (typeof orig !== 'function') { missing.push(name); continue }
    S.orig[name] = orig
    const mode = spec.mode
    const errMsg = spec.errorMessage || (name + ':fail injected')
    const okData = spec.successData || { errMsg: name + ':ok' }
    const handler = function () {
      const args = Array.prototype.slice.call(arguments)
      const opts = args[0] && typeof args[0] === 'object' ? args[0] : {}
      const rec = { api: name, mode, args: safeArgs(args), at: Date.now() }
      S.calls.push(rec)
      if (S.calls.length > 200) S.calls.shift()
      if (spec.fakeAd) { rec.result = 'fakeAd'; return fakeAd() }
      if (mode === 'throw') { rec.result = 'throw'; throw new Error(errMsg) }
      // 同步返回指定值（用于 getBatteryInfoSync 这类必须同步给结果的 API）
      if (mode === 'value') { rec.result = 'value'; return spec.value }
      const ok = mode === 'success'
      const finish = () => {
        if (ok && typeof opts.success === 'function') { try { opts.success(okData) } catch (e) {} }
        if (!ok && typeof opts.fail === 'function') { try { opts.fail({ errMsg }) } catch (e) {} }
        if (typeof opts.complete === 'function') { try { opts.complete(ok ? okData : { errMsg }) } catch (e) {} }
        rec.result = ok ? 'success' : mode
        // 记下回调给出的 errMsg，便于核对注入是否生效
        rec.errMsg = ok ? (okData && okData.errMsg) : errMsg
      }
      const hasCb = typeof opts.success === 'function' || typeof opts.fail === 'function' || typeof opts.complete === 'function'
      if (hasCb) {
        // 回调风格：按注入模式回调成功/失败；hang 模式永不回调
        if (mode !== 'hang') setTimeout(finish, spec.delayMs || 0)
        return
      }
      // Promise 风格（未传回调）：返回对应结果的 Promise
      if (mode === 'success') { rec.result = 'success'; return Promise.resolve(okData) }
      if (mode === 'fail') { rec.result = 'fail'; return Promise.reject({ errMsg }) }
      return new Promise(() => {})
    }
    try {
      wx[name] = handler
      S.patched.push(name)
    } catch (e) {
      delete S.orig[name]
      failed.push(name + ': ' + (e && e.message))
    }
  }
  return JSON.stringify({ ok: true, patched: S.patched, missing, failed })
})()`

const RESTORE_WXAPI = `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject
  if (!S || typeof wx === 'undefined') return JSON.stringify({ ok: true, restored: [] })
  const restored = []
  for (const n of S.patched) { try { wx[n] = S.orig[n]; restored.push(n) } catch (e) {} }
  S.patched = []; S.orig = {}
  return JSON.stringify({ ok: true, restored })
})()`

const CALLS_EXPR = `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject
  return JSON.stringify({ calls: S ? S.calls : [] })
})()`

const CLEAR_CALLS_EXPR = `(() => {
  ${ROOT_DECL}
  if (root.__autoTestInject) root.__autoTestInject.calls = []
  return JSON.stringify({ ok: true })
})()`

async function patchWxApis(driver, spec) {
  const res = await evalJSON(driver, INSTALL_WXAPI(spec))
  if (!res.ok) throw new Error('无法注入 wx API: ' + (res.reason || '未知原因'))
  return res
}

async function restoreWxApis(driver) {
  return evalJSON(driver, RESTORE_WXAPI)
}

async function listCalls(driver, { api, limit = 50 } = {}) {
  const { calls } = await evalJSON(driver, CALLS_EXPR)
  const list = api ? calls.filter((c) => c.api === api) : calls
  return { count: list.length, calls: list.slice(-limit) }
}

async function clearCalls(driver) {
  return evalJSON(driver, CLEAR_CALLS_EXPR)
}

// 沙箱预设：拦截支付/广告/分享/登录，不产生真实扣费与唤起
const SANDBOX = {
  pay: { apis: ['requestPayment'] },
  ad: { apis: ['createRewardedVideoAd', 'createInterstitialAd', 'createBannerAd'], fakeAd: true },
  share: { apis: ['shareAppMessage', 'showShareMenu', 'onShareAppMessage'] },
  login: { apis: ['login', 'checkSession'], successData: { code: 'sandbox-code', errMsg: 'login:ok' } }
}
SANDBOX.all = {
  apis: [...SANDBOX.pay.apis, ...SANDBOX.ad.apis, ...SANDBOX.share.apis, ...SANDBOX.login.apis],
  fakeAd: true
}

// kind: pay | ad | share | login | all；result: success | fail | cancel
function sandboxSpec(kind, result) {
  const preset = SANDBOX[kind] || SANDBOX.all
  const ok = result !== 'fail' && result !== 'cancel'
  const cancel = result === 'cancel'
  const errMsg = cancel ? 'requestPayment:fail cancel' : `${preset.apis[0]}:fail (sandbox ${result})`
  return {
    apis: preset.apis,
    mode: ok ? 'success' : 'fail',
    result: ok ? 'success' : result,
    fakeAd: !!preset.fakeAd,
    errorMessage: errMsg,
    // 沙箱内成功结果都带 sandbox 标记，便于断言区分真实与沙箱调用
    successData: withSandboxMark(preset.successData || { errMsg: `${preset.apis[0]}:ok` })
  }
}

function withSandboxMark(data) {
  return { ...data, errMsg: `${String(data.errMsg || '').replace(/:ok$/, '')}:ok (sandbox)` }
}

// ---------- 时钟快进 ----------
// Date.now / new Date() / 定时器 / rAF 时间戳统一按倍率加速；切换倍率时以当前虚拟时间为基准，不跳变
const CLOCK_EXPR = (rate) => `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject || (root.__autoTestInject = {})
  const failed = []
  if (!S.clock) {
    const _Date = Date
    const _st = setTimeout
    const _si = setInterval
    const _raf = (typeof requestAnimationFrame === 'function') ? requestAnimationFrame : null
    const C = (S.clock = { rate: 1, baseReal: _Date.now(), baseFake: _Date.now(), original: { Date: _Date, setTimeout: _st, setInterval: _si, requestAnimationFrame: _raf } })
    const real = () => _Date.now()
    const fakeNow = () => C.baseFake + (real() - C.baseReal) * C.rate
    const FakeDate = function () {
      return arguments.length ? new _Date(...arguments) : new _Date(fakeNow())
    }
    FakeDate.prototype = _Date.prototype
    FakeDate.now = fakeNow
    FakeDate.parse = _Date.parse
    FakeDate.UTC = _Date.UTC
    const fastTimeout = function (fn, ms) {
      const args = Array.prototype.slice.call(arguments, 2)
      return _st(function () { fn.apply(null, args) }, (ms || 0) / C.rate)
    }
    const fastInterval = function (fn, ms) {
      const args = Array.prototype.slice.call(arguments, 2)
      return _si(function () { fn.apply(null, args) }, (ms || 0) / C.rate)
    }
    // 全局属性可能是只读的：赋值后回读校验，写不进去的记入 failed
    const patch = (name, value) => {
      try { root[name] = value } catch (e) {}
      if (root[name] !== value) failed.push(name)
    }
    patch('Date', FakeDate)
    patch('setTimeout', fastTimeout)
    patch('setInterval', fastInterval)
    // rAF 时间戳按倍率放大：每帧的逻辑步长变大，等于游戏逻辑快进（渲染仍是真实帧率）
    if (_raf) {
      patch('requestAnimationFrame', function (cb) {
        return _raf(function (ts) {
          const now = (typeof ts === 'number') ? ts : real()
          if (C.tsLast == null) { C.tsLast = now; C.tsFake = now }
          C.tsFake += (now - C.tsLast) * C.rate
          C.tsLast = now
          cb(C.tsFake)
        })
      })
    }
  }
  const C = S.clock
  const base = C.baseFake + (C.original.Date.now() - C.baseReal) * C.rate
  C.baseFake = base
  C.baseReal = C.original.Date.now()
  C.rate = ${Number(rate) > 0 ? Number(rate) : 1}
  return JSON.stringify({ ok: true, rate: C.rate, failed })
})()`

const CLOCK_STATUS = `(() => {
  ${ROOT_DECL}
  const C = root.__autoTestInject && root.__autoTestInject.clock
  if (!C) return JSON.stringify({ installed: false })
  const realMs = C.original.Date.now() - C.baseReal
  return JSON.stringify({ installed: true, rate: C.rate, realElapsedMs: Math.round(realMs), simulatedMs: Math.round(realMs * C.rate) })
})()`

const CLOCK_RESTORE = `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject
  const C = S && S.clock
  if (!C) return JSON.stringify({ ok: true, restored: false })
  const o = C.original
  for (const name of ['Date', 'setTimeout', 'setInterval', 'requestAnimationFrame']) {
    if (!o[name]) continue
    try { root[name] = o[name] } catch (e) {}
  }
  S.clock = null
  return JSON.stringify({ ok: true, restored: true })
})()`

async function setClock(driver, rate) {
  return evalJSON(driver, CLOCK_EXPR(rate))
}

async function clockStatus(driver) {
  return evalJSON(driver, CLOCK_STATUS)
}

async function restoreClock(driver) {
  return evalJSON(driver, CLOCK_RESTORE)
}

// ---------- 存储（存档兼容与损坏容错） ----------
// spec: { mode, data, key, value }
const STORAGE_EXPR = (spec) => `(() => {
  const spec = ${JSON.stringify(spec)}
  if (typeof wx === 'undefined' || typeof wx.getStorageInfoSync !== 'function') return JSON.stringify({ ok: false, reason: 'no wx storage' })
  const out = { ok: true, mode: spec.mode }
  const all = () => {
    const o = {}
    const keys = wx.getStorageInfoSync().keys || []
    for (const k of keys) { try { o[k] = wx.getStorageSync(k) } catch (e) { o[k] = '[unreadable]' } }
    return o
  }
  try {
    if (spec.mode === 'get') out.data = all()
    else if (spec.mode === 'set') {
      out.keys = []
      for (const k of Object.keys(spec.data || {})) { wx.setStorageSync(k, spec.data[k]); out.keys.push(k) }
    } else if (spec.mode === 'corrupt') {
      // 不传 value 时按原值类型做「截断 / 类型错乱」，模拟存档损坏
      const keys = spec.key ? [spec.key] : (wx.getStorageInfoSync().keys || [])
      out.corrupted = []
      for (const k of keys) {
        let cur
        try { cur = wx.getStorageSync(k) } catch (e) { cur = undefined }
        const v = spec.value !== undefined ? spec.value
          : typeof cur === 'string' ? cur.slice(0, Math.max(0, cur.length >> 1)) + '{{{'
          : cur && typeof cur === 'object' ? '[object Object]'
          : typeof cur === 'number' ? 'NaN' : null
        wx.setStorageSync(k, v)
        out.corrupted.push({ key: k, from: typeof cur, to: typeof v })
      }
    } else if (spec.mode === 'clear') { wx.clearStorageSync() }
    else if (spec.mode === 'restore') {
      // 恢复到备份快照：备份之后新增的 key 一并删除，避免测试残留污染存档
      const wanted = spec.data || {}
      const removed = []
      for (const k of (wx.getStorageInfoSync().keys || [])) {
        if (!Object.prototype.hasOwnProperty.call(wanted, k)) { wx.removeStorageSync(k); removed.push(k) }
      }
      for (const k of Object.keys(wanted)) wx.setStorageSync(k, wanted[k])
      out.keys = Object.keys(wanted)
      out.removed = removed
    } else if (spec.mode === 'backup') { out.data = all(); out.count = Object.keys(out.data).length }
  } catch (e) {
    out.ok = false
    out.error = String((e && e.message) || e)
  }
  return JSON.stringify(out)
})()`

// 节点侧保存的最近一次存储备份（备份文件同时落盘）
let lastBackup = null

// 读取一份备份文件（JSON 对象）。不传 file 时取 traces 下最新的一份
function readBackupFile(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('备份文件不是存档对象: ' + file)
  return data
}

function latestBackupFile(artifactsDir) {
  const dir = path.join(artifactsDir, 'traces')
  if (!fs.existsSync(dir)) return null
  const list = fs.readdirSync(dir).filter((f) => /^storage-backup-.*\.json$/.test(f)).sort()
  return list.length ? path.join(dir, list[list.length - 1]) : null
}

// 设备类 API 的模拟规格：返回若干份补丁规格（同步接口用 value，回调/Promise 接口用 success）
// 电量：level 0-100、charging；定位：经纬度；网络：wifi | 2g | 3g | 4g | 5g | none | unknown
function deviceSpec(kind, args = {}) {
  if (kind === 'battery') {
    const level = Math.max(0, Math.min(100, Number(args.level == null ? 20 : args.level)))
    const isCharging = args.charging === true
    return [
      { apis: ['getBatteryInfoSync'], mode: 'value', value: { level, isCharging } },
      { apis: ['getBatteryInfo'], mode: 'success', successData: { level, isCharging, errMsg: 'getBatteryInfo:ok' } }
    ]
  }
  if (kind === 'location') {
    const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)
    return [
      {
        apis: ['getLocation'],
        mode: 'success',
        successData: {
          latitude: num(args.latitude, 31.2304),
          longitude: num(args.longitude, 121.4737),
          speed: num(args.speed, 0),
          accuracy: num(args.accuracy, 30),
          altitude: 0,
          verticalAccuracy: 0,
          horizontalAccuracy: num(args.accuracy, 30),
          errMsg: 'getLocation:ok'
        }
      }
    ]
  }
  if (kind === 'network') {
    const type = ['wifi', '2g', '3g', '4g', '5g', 'none', 'unknown'].includes(args.networkType) ? args.networkType : 'wifi'
    return [{ apis: ['getNetworkType'], mode: 'success', successData: { networkType: type, errMsg: 'getNetworkType:ok' } }]
  }
  throw new Error('不支持的设备模拟类型: ' + kind + '（可选 battery | location | network）')
}

async function storageOp(driver, spec, opts = {}) {
  if (spec.mode === 'restore') {
    // 优先用指定文件，其次用本次会话里的备份，最后找 traces 下最新的备份文件
    const file = spec.file || (lastBackup && lastBackup.file) || latestBackupFile(opts.artifactsDir || '')
    if (!file || !fs.existsSync(file)) throw new Error('没有可用的存储备份：请先执行 {action:"storage", storageMode:"backup"}')
    const data = readBackupFile(file)
    const res = await evalJSON(driver, STORAGE_EXPR({ mode: 'restore', data }))
    return { ...res, restoredFrom: file, count: Object.keys(data).length }
  }
  const res = await evalJSON(driver, STORAGE_EXPR(spec))
  if (spec.mode === 'backup' && res.ok && opts.artifactsDir) {
    const file = path.join(opts.artifactsDir, 'traces', `storage-backup-${stamp()}.json`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(res.data, null, 2))
    lastBackup = { file, data: res.data, count: res.count }
    res.file = file
  }
  return res
}

// ---------- 监听器 / 定时器泄漏计数 ----------
// 包装所有 wx.onXxx / wx.offXxx 与 setTimeout / setInterval / clearTimeout / clearInterval，
// 维护「净注册的监听器数」与「活跃定时器数」；soak 期间持续上涨即可判定为泄漏
const LEAK_INSTALL = `(() => {
  ${ROOT_DECL}
  const S = root.__autoTestInject || (root.__autoTestInject = {})
  if (S.leak) return JSON.stringify({ ok: true, installed: true, already: true })
  if (typeof wx === 'undefined') return JSON.stringify({ ok: false, reason: 'no wx' })
  const L = (S.leak = { listeners: {}, onCalls: {}, pendingTimeouts: new Set(), pendingIntervals: new Set(), orig: {}, patched: [], failed: [] })
  for (const name of Object.keys(wx)) {
    if (!/^o(n|ff)[A-Z]/.test(name)) continue
    let orig
    try { orig = wx[name] } catch (e) { continue }
    if (typeof orig !== 'function') continue
    // 注意 offXxx 也以 on 开头，必须先判断 off
    const isOn = !/^off[A-Z]/.test(name)
    const base = name.slice(isOn ? 2 : 3)
    L.orig[name] = orig
    try {
      wx[name] = function () {
        L.onCalls[name] = (L.onCalls[name] || 0) + 1
        L.listeners[base] = Math.max(0, (L.listeners[base] || 0) + (isOn ? 1 : -1))
        return orig.apply(this, arguments)
      }
      L.patched.push(name)
    } catch (e) { L.failed.push(name) }
  }
  const _st = setTimeout, _si = setInterval, _ct = clearTimeout, _ci = clearInterval
  const timers = {
    setTimeout: function (fn, ms) {
      const args = Array.prototype.slice.call(arguments, 2)
      const id = _st(function () { L.pendingTimeouts.delete(id); fn.apply(null, args) }, ms)
      L.pendingTimeouts.add(id)
      return id
    },
    setInterval: function (fn, ms) {
      const args = Array.prototype.slice.call(arguments, 2)
      const id = _si(function () { fn.apply(null, args) }, ms)
      L.pendingIntervals.add(id)
      return id
    },
    clearTimeout: function (id) { L.pendingTimeouts.delete(id); _ct(id) },
    clearInterval: function (id) { L.pendingIntervals.delete(id); _ci(id) }
  }
  // 页面加载前已经注册的定时器不在统计内，计数从安装时刻开始
  for (const name of Object.keys(timers)) {
    L.orig[name] = root[name]
    try { root[name] = timers[name] } catch (e) { L.failed.push(name) }
    if (root[name] !== timers[name]) L.failed.push(name)
  }
  return JSON.stringify({ ok: true, installed: true, patched: L.patched.length, failed: L.failed })
})()`

const LEAK_READ = `(() => {
  ${ROOT_DECL}
  const L = root.__autoTestInject && root.__autoTestInject.leak
  if (!L) return JSON.stringify({ installed: false })
  const listeners = {}
  for (const k of Object.keys(L.listeners)) if (L.listeners[k] > 0) listeners[k] = L.listeners[k]
  return JSON.stringify({ installed: true, listeners, timers: { timeout: L.pendingTimeouts.size, interval: L.pendingIntervals.size } })
})()`

const LEAK_RESTORE = `(() => {
  ${ROOT_DECL}
  const L = root.__autoTestInject && root.__autoTestInject.leak
  if (!L) return JSON.stringify({ ok: true, restored: [] })
  const restored = []
  for (const n of L.patched) { try { wx[n] = L.orig[n]; restored.push(n) } catch (e) {} }
  for (const name of ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval']) {
    try { root[name] = L.orig[name] } catch (e) {}
  }
  root.__autoTestInject.leak = null
  return JSON.stringify({ ok: true, restored })
})()`

async function installLeakCounters(driver) {
  const res = await evalJSON(driver, LEAK_INSTALL)
  if (!res.ok) throw new Error('无法安装泄漏计数: ' + (res.reason || '未知原因'))
  return res
}

async function readLeakCounters(driver) {
  return evalJSON(driver, LEAK_READ)
}

async function restoreLeakCounters(driver) {
  return evalJSON(driver, LEAK_RESTORE)
}

// 比较两次计数，列出净增长超过阈值的项
function diffLeakCounters(start, end, threshold = 20) {
  const out = []
  if (!start || !end || !start.installed || !end.installed) return out
  const names = new Set([...Object.keys(start.listeners), ...Object.keys(end.listeners)])
  for (const n of names) {
    const growth = (end.listeners[n] || 0) - (start.listeners[n] || 0)
    if (growth >= threshold) out.push({ kind: 'listener', name: n, start: start.listeners[n] || 0, end: end.listeners[n] || 0, growth })
  }
  for (const n of ['timeout', 'interval']) {
    const growth = (end.timers[n] || 0) - (start.timers[n] || 0)
    if (growth >= threshold) out.push({ kind: 'timer', name: n, start: start.timers[n] || 0, end: end.timers[n] || 0, growth })
  }
  return out
}

module.exports = {
  patchWxApis,
  restoreWxApis,
  listCalls,
  clearCalls,
  sandboxSpec,
  SANDBOX,
  setClock,
  clockStatus,
  restoreClock,
  storageOp,
  deviceSpec,
  latestBackupFile,
  installLeakCounters,
  readLeakCounters,
  restoreLeakCounters,
  diffLeakCounters
}
