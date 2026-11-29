// 上线前自检：必需 wx API、基础库版本、窗口信息、首帧/首屏耗时。
// 只做只读探测，不修改游戏；缺 API 或启动过慢会产出高优先级异常。
const { sleep } = require('./driver')

const DEFAULT_APIS = [
  'getSystemInfoSync',
  'getWindowInfo',
  'createCanvas',
  'createImage',
  'createInnerAudioContext',
  'onTouchStart',
  'onTouchMove',
  'onTouchEnd',
  'request',
  'login',
  'getStorageSync',
  'setStorageSync',
  'onShow',
  'onHide',
  'onError'
]

function parseMaybe(value) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch (e) {
    return value
  }
}

function checkApisExpr(apis) {
  return `(() => {
    if (typeof wx === 'undefined') return JSON.stringify({ ok: false, reason: 'wx 未定义' })
    const names = ${JSON.stringify(apis)}
    const out = { ok: true, has: {}, missing: [] }
    for (const n of names) {
      const has = typeof wx[n] === 'function'
      out.has[n] = has
      if (!has) out.missing.push(n)
    }
    try { out.system = wx.getSystemInfoSync ? wx.getSystemInfoSync() : null } catch (e) { out.systemError = String((e && e.message) || e) }
    try { out.windowInfo = wx.getWindowInfo ? wx.getWindowInfo() : null } catch (e) {}
    out.sdkVersion = (out.system && (out.system.SDKVersion || out.system.version)) || null
    out.platform = (out.system && out.system.platform) || null
    return JSON.stringify(out)
  })()`
}

async function measureFirstFrame(driver, timeoutMs) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    try {
      const s = await driver.state()
      // 有游戏帧号用帧号；没有则用渲染探针帧数，任意玩法都能测首帧
      const frames =
        s && typeof s.frame === 'number'
          ? s.frame
          : s && s.render && typeof s.render.frames === 'number'
            ? s.render.frames
            : null
      if (frames !== null && frames > 0) {
        return { firstFrameMs: Date.now() - t0, frame: frames, source: typeof s.frame === 'number' ? 'databus' : 'render' }
      }
    } catch (e) {
      // 启动过程中读取失败属正常
    }
    await sleep(100)
  }
  return { firstFrameMs: null, timeout: true }
}

// 游戏不暴露 frame 时，用画面哈希变化近似首屏渲染完成
async function measureFirstPaint(driver, timeoutMs) {
  let baseline = null
  try {
    baseline = driver.screenHash(await driver.screenshot()).hash
  } catch (e) {
    return { firstPaintMs: null, error: e.message }
  }
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    await sleep(120)
    try {
      const h = driver.screenHash(await driver.screenshot()).hash
      if (h && h !== baseline) return { firstPaintMs: Date.now() - t0 }
    } catch (e) {
      // 继续轮询
    }
  }
  return { firstPaintMs: null, timeout: true }
}

async function runPreflight(driver, opts = {}) {
  const apis = opts.apis || DEFAULT_APIS
  const timeoutMs = opts.firstFrameTimeoutMs || 10000
  const slowMs = opts.slowStartMs || 5000
  const t0 = Date.now()

  let apiInfo = null
  let apiError = null
  try {
    apiInfo = parseMaybe(await driver.eval(checkApisExpr(apis))) || null
  } catch (e) {
    apiError = e.message
  }

  let layout = null
  try {
    layout = await driver.layout({ refresh: true })
  } catch (e) {
    layout = null
  }

  const firstFrame = await measureFirstFrame(driver, timeoutMs)
  let firstPaint = { firstPaintMs: null, skipped: true }
  if (firstFrame.firstFrameMs == null && opts.paintCheck !== false) {
    firstPaint = await measureFirstPaint(driver, Math.min(timeoutMs, 4000))
  }

  const anomalies = []
  const at = new Date().toISOString()
  if (!apiInfo || apiInfo.ok === false) {
    anomalies.push({ at, kind: 'preflight_missing_api', brief: 'wx 环境不可用: ' + (apiError || (apiInfo && apiInfo.reason) || '未知原因') })
  } else {
    if (apiInfo.missing && apiInfo.missing.length) {
      anomalies.push({
        at,
        kind: 'preflight_missing_api',
        brief: '缺少必需 wx API: ' + apiInfo.missing.join(', '),
        missing: apiInfo.missing,
        severity: 'high'
      })
    }
    if (!apiInfo.sdkVersion) {
      anomalies.push({ at, kind: 'preflight_missing_api', brief: '未读到基础库版本 SDKVersion', severity: 'medium' })
    }
    if (!apiInfo.windowInfo) {
      anomalies.push({ at, kind: 'preflight_missing_api', brief: 'wx.getWindowInfo 不可用，无法校验窗口尺寸/安全区', severity: 'medium' })
    }
  }

  const bootMs = firstFrame.firstFrameMs != null ? firstFrame.firstFrameMs : firstPaint.firstPaintMs
  if (bootMs != null && bootMs > slowMs) {
    anomalies.push({ at, kind: 'preflight_slow_start', brief: `首帧耗时 ${bootMs}ms 超过 ${slowMs}ms`, bootMs, severity: 'medium' })
  }

  return {
    at: new Date().toISOString(),
    mode: 'preflight',
    durationMs: Date.now() - t0,
    ok: anomalies.length === 0,
    apis: apiInfo
      ? { present: Object.keys(apiInfo.has || {}).filter((k) => apiInfo.has[k]), missing: apiInfo.missing || [] }
      : { present: [], missing: apis, error: apiError },
    sdkVersion: apiInfo ? apiInfo.sdkVersion : null,
    platform: apiInfo ? apiInfo.platform : null,
    system: apiInfo ? apiInfo.system : null,
    windowInfo: apiInfo ? apiInfo.windowInfo : null,
    layout: layout ? { gameW: layout.gameW, gameH: layout.gameH, dpr: layout.dpr } : null,
    firstFrameMs: firstFrame.firstFrameMs,
    firstPaintMs: firstPaint.firstPaintMs,
    bootMs,
    anomalyCount: anomalies.length,
    anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
    anomalies
  }
}

module.exports = { runPreflight, DEFAULT_APIS }
