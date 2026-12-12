// 多分辨率/设备模拟：用 CDP Emulation 调整视口与 DPR，并重新校准触控偏移。
// 用于验证布局适配、安全区与不同分辨率下的触控命中。
const { sleep } = require('./driver')

// 设备模拟生效后同步到 wx 的系统信息接口。注入状态与 wx API 故障注入共用同一个对象，
// 因此 wxgame_inject {action:"restore"} 也能一并还原这里的包装
const SYSINFO_APIS = ['getSystemInfoSync', 'getWindowInfo', 'getSystemInfo']
const SYSINFO_INSTALL = (m) => `(() => {
  const root = (typeof globalThis !== 'undefined') ? globalThis : GameGlobal
  if (typeof wx === 'undefined' || typeof wx.getSystemInfoSync !== 'function') return JSON.stringify({ ok: false, reason: 'no wx' })
  const S = root.__autoTestInject || (root.__autoTestInject = { orig: {}, patched: [], calls: [] })
  S.orig = S.orig || {}
  S.patched = S.patched || []
  const m = ${JSON.stringify(m)}
  const merge = (info) => {
    if (!info || typeof info !== 'object') return info
    const out = Object.assign({}, info, {
      windowWidth: m.width, windowHeight: m.height,
      screenWidth: m.width, screenHeight: m.height, pixelRatio: m.dpr
    })
    const sa = info.safeArea
    if (sa && typeof sa === 'object') {
      // 保留原来的上下左右内缩距离，按新窗口尺寸重算安全区矩形
      const bottomInset = Math.max(0, (info.windowHeight || m.height) - sa.bottom)
      const rightInset = Math.max(0, (info.windowWidth || m.width) - sa.right)
      out.safeArea = Object.assign({}, sa, {
        right: Math.max(sa.left, m.width - rightInset),
        bottom: Math.max(sa.top, m.height - bottomInset),
        width: m.width - sa.left - rightInset,
        height: m.height - sa.top - bottomInset
      })
    }
    return out
  }
  const patched = []
  const failed = []
  for (const name of ${JSON.stringify(SYSINFO_APIS)}) {
    if (typeof wx[name] !== 'function') continue
    // 重复同步时先卸掉上一层包装，保证 wrapper 里始终是原始实现
    if (S.patched.indexOf(name) >= 0) { wx[name] = S.orig[name]; S.patched.splice(S.patched.indexOf(name), 1) }
    const orig = wx[name]
    let wrapper
    if (name === 'getSystemInfo') {
      wrapper = function (opt) {
        const o = opt && typeof opt === 'object' ? opt : {}
        const w = Object.assign({}, o)
        if (typeof o.success === 'function') w.success = (res) => o.success(merge(res))
        if (typeof o.complete === 'function') w.complete = (res) => o.complete(merge(res))
        return orig.call(wx, w)
      }
    } else {
      wrapper = function () { return merge(orig.apply(wx, arguments)) }
    }
    try {
      wx[name] = wrapper
      if (wx[name] === wrapper) { S.orig[name] = orig; S.patched.push(name); patched.push(name) } else failed.push(name)
    } catch (e) { failed.push(name) }
  }
  return JSON.stringify({ ok: patched.length > 0, patched, failed })
})()`

// 把模拟的窗口尺寸与 DPR 同步到 wx.getSystemInfoSync / getWindowInfo / getSystemInfo
async function syncSysInfo(driver, metrics) {
  const raw = await driver.eval(SYSINFO_INSTALL({ width: Math.round(metrics.width), height: Math.round(metrics.height), dpr: metrics.dpr }))
  return typeof raw === 'string' ? JSON.parse(raw) : raw
}

async function restoreSysInfo(driver) {
  return driver.eval(`(() => {
    const root = (typeof globalThis !== 'undefined') ? globalThis : GameGlobal
    const S = root.__autoTestInject
    if (!S || typeof wx === 'undefined') return JSON.stringify({ restored: [] })
    const restored = []
    for (const name of ${JSON.stringify(SYSINFO_APIS)}) {
      const i = S.patched.indexOf(name)
      if (i < 0) continue
      try { wx[name] = S.orig[name]; restored.push(name) } catch (e) {}
      S.patched.splice(i, 1)
    }
    return JSON.stringify({ restored })
  })()`)
}

const PRESETS = {
  iphone6: { width: 375, height: 667, dpr: 2, mobile: true },
  iphone12: { width: 390, height: 844, dpr: 3, mobile: true },
  iphone14promax: { width: 430, height: 932, dpr: 3, mobile: true },
  pixel: { width: 412, height: 915, dpr: 2.625, mobile: true },
  ipad: { width: 768, height: 1024, dpr: 2, mobile: true },
  small: { width: 320, height: 568, dpr: 2, mobile: true },
  // 横屏：宽度大于高度，覆盖横版跑酷/射击/卡牌等玩法
  iphone12_landscape: { width: 844, height: 390, dpr: 3, mobile: true },
  iphone14promax_landscape: { width: 932, height: 430, dpr: 3, mobile: true },
  pixel_landscape: { width: 915, height: 412, dpr: 2.625, mobile: true },
  ipad_landscape: { width: 1024, height: 768, dpr: 2, mobile: true },
  small_landscape: { width: 568, height: 320, dpr: 2, mobile: true }
}

async function apply(driver, opts = {}) {
  const preset = opts.preset ? PRESETS[String(opts.preset).toLowerCase()] : null
  if (opts.preset && !preset) {
    throw new Error('未知预设: ' + opts.preset + '（可选 ' + Object.keys(PRESETS).join(' / ') + '）')
  }
  const m = {
    width: opts.width || (preset && preset.width) || 375,
    height: opts.height || (preset && preset.height) || 667,
    dpr: opts.dpr || (preset && preset.dpr) || 2,
    mobile: opts.mobile === undefined ? (preset ? preset.mobile : true) : !!opts.mobile
  }
  await driver.cdp.send('Emulation.setDeviceMetricsOverride', {
    width: Math.round(m.width),
    height: Math.round(m.height),
    deviceScaleFactor: m.dpr,
    mobile: m.mobile,
    screenWidth: Math.round(m.width),
    screenHeight: Math.round(m.height)
  })
  await sleep(opts.settleMs || 400)

  // 视口变化会改变画布位置，重新注入探针并校准触控偏移
  await driver.installProbe().catch(() => null)
  const calibrated = await driver.calibrate().catch(() => null)
  const layout = await driver.layout({ refresh: true })

  let hash = null
  try {
    const shot = await driver.screenshot()
    const h = driver.screenHash(shot)
    hash = { hash: h.hash, mean: h.mean, std: h.std }
  } catch (e) {
    hash = null
  }

  const anomalies = []
  // 同步 wx 的系统信息，否则游戏按 wx.getWindowInfo 读到的仍是模拟前的窗口尺寸
  const sys = await syncSysInfo(driver, m).catch((e) => ({ ok: false, error: e.message }))
  if (sys && !sys.ok && !sys.error) anomalies.push({ at: new Date().toISOString(), kind: 'sysinfo_unsynced', brief: 'wx 的系统信息接口不可用，设备模拟的尺寸没有同步到 wx API' })
  if (sys && sys.failed && sys.failed.length) anomalies.push({ at: new Date().toISOString(), kind: 'sysinfo_unsynced', brief: 'wx 系统信息接口不可写，未同步：' + sys.failed.join(' / ') })
  if (hash && hash.mean != null && hash.mean < 8 && hash.std < 5) {
    anomalies.push({ at: new Date().toISOString(), kind: 'black_screen', brief: `切换到 ${m.width}x${m.height} 后画面近全黑`, mean: +hash.mean.toFixed(1), std: +hash.std.toFixed(1) })
  }
  if (layout.gameW <= 0 || layout.gameH <= 0) {
    anomalies.push({ at: new Date().toISOString(), kind: 'emulate_layout_issue', brief: '无法读取画布尺寸' })
  }

  return {
    applied: true,
    metrics: m,
    preset: opts.preset || null,
    layout: { gameW: layout.gameW, gameH: layout.gameH, dpr: layout.dpr },
    touchOffset: { x: layout.offsetX, y: layout.offsetY },
    calibrated: !!calibrated,
    screen: hash,
    sysInfo: sys && sys.patched ? { patched: sys.patched, failed: sys.failed || [] } : sys,
    anomalyCount: anomalies.length,
    anomalies
  }
}

async function restore(driver) {
  await restoreSysInfo(driver).catch(() => null)
  await driver.cdp.send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  await driver.installProbe().catch(() => null)
  const calibrated = await driver.calibrate().catch(() => null)
  const layout = await driver.layout({ refresh: true })
  return {
    restored: true,
    layout: { gameW: layout.gameW, gameH: layout.gameH, dpr: layout.dpr },
    touchOffset: { x: layout.offsetX, y: layout.offsetY },
    calibrated: !!calibrated
  }
}

function info(driver) {
  return { presets: PRESETS }
}

// 安全区检查：读取胶囊按钮与安全区，换算到游戏坐标，并可检查指定元素是否被遮挡
// elements: [{ name, x, y, w, h }]（游戏坐标）
async function safeArea(driver, opts = {}) {
  const raw = await driver.eval(`(() => {
    const r = (f) => { try { return f() } catch (e) { return null } }
    const info = r(() => (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()))
    // 小游戏运行时的 document 是适配层，没有 querySelector；主画布要从 GameGlobal.canvas / canvas 取
    const c = r(() => (typeof GameGlobal !== 'undefined' && GameGlobal.canvas) || (typeof canvas !== 'undefined' ? canvas : null))
    const rect = c && c.getBoundingClientRect ? r(() => c.getBoundingClientRect()) : null
    return JSON.stringify({
      menuButton: r(() => wx.getMenuButtonBoundingClientRect()),
      window: info ? {
        windowWidth: info.windowWidth, windowHeight: info.windowHeight,
        screenWidth: info.screenWidth, screenHeight: info.screenHeight,
        pixelRatio: info.pixelRatio, statusBarHeight: info.statusBarHeight, safeArea: info.safeArea
      } : null,
      canvas: c ? {
        left: rect ? rect.left : 0,
        top: rect ? rect.top : 0,
        width: rect ? rect.width : c.width,
        height: rect ? rect.height : c.height
      } : null,
      // 小游戏上下文里的 innerWidth / innerHeight 恒为 1，实际视口以画布的页面尺寸为准
      inner: c && rect && rect.width > 1 ? { width: rect.width, height: rect.height } : { width: innerWidth, height: innerHeight }
    })
  })()`)
  const info = typeof raw === 'string' ? JSON.parse(raw) : raw
  const c = info.canvas
  // 页面坐标 → 游戏坐标：按画布 CSS 尺寸与游戏逻辑尺寸的比例换算
  let toGame = null
  if (c && c.width > 0 && c.height > 0) {
    const L = await driver.layout({ refresh: true })
    const sx = L.gameW / c.width
    const sy = L.gameH / c.height
    toGame = (r) => ({ x: (r.left - c.left) * sx, y: (r.top - c.top) * sy, w: r.width * sx, h: r.height * sy })
  }
  const round = (r) => (r ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v * 10) / 10])) : null)
  const menuGame = info.menuButton && toGame ? round(toGame(info.menuButton)) : null
  const checks = []
  const anomalies = []
  if (info.window && (Math.abs(info.window.windowWidth - info.inner.width) > 2 || Math.abs(info.window.windowHeight - info.inner.height) > 2)) {
    checks.push({
      level: 'warn',
      brief: `wx 上报窗口 ${info.window.windowWidth}x${info.window.windowHeight} 与实际视口 ${info.inner.width}x${info.inner.height} 不一致（设备模拟的尺寸没有同步到 wx API）`
    })
  }
  const sa = info.window && info.window.safeArea
  const insets = sa && info.window
    ? {
        top: sa.top,
        bottom: Math.max(0, info.window.windowHeight - sa.bottom),
        left: sa.left,
        right: Math.max(0, info.window.windowWidth - sa.right)
      }
    : null
  for (const el of opts.elements || []) {
    if (!menuGame || typeof el.x !== 'number') continue
    const overlap = el.x < menuGame.x + menuGame.w && el.x + (el.w || 0) > menuGame.x && el.y < menuGame.y + menuGame.h && el.y + (el.h || 0) > menuGame.y
    if (overlap) {
      const brief = `元素 ${el.name || `(${el.x},${el.y})`} 与胶囊按钮区域重叠，在刘海屏上会被遮挡`
      anomalies.push({ at: new Date().toISOString(), kind: 'safe_area_overlap', brief })
    }
    checks.push({ level: overlap ? 'error' : 'ok', name: el.name || null, overlap: !!overlap })
  }
  return {
    menuButton: { page: round(info.menuButton), game: menuGame },
    safeArea: round(sa),
    insets,
    window: info.window,
    viewport: info.inner,
    canvas: c,
    checks,
    anomalyCount: anomalies.length,
    anomalies
  }
}

// 运行中切换到横竖屏互换的尺寸，并触发 wx.onWindowResize
// 不传 preset 时按当前画布尺寸宽高互换；checkpoint 可选，传入则在旋转后与该检查点对比
async function rotate(driver, opts = {}) {
  const before = await driver.layout({ refresh: true })
  const target = opts.preset
    ? PRESETS[String(opts.preset).toLowerCase()]
    : { width: before.gameH, height: before.gameW, dpr: before.dpr }
  if (!target) throw new Error('未知预设: ' + opts.preset + '（可选 ' + Object.keys(PRESETS).join(' / ') + '）')
  const applied = await apply(driver, { ...target, settleMs: opts.settleMs })
  // 通知游戏窗口尺寸变化（相当于玩家转屏）
  const lifecycle = require('./lifecycle')
  const resize = lifecycle.trigger(driver, 'windowResize', { settleMs: 0, observeMs: 200 }).catch((e) => ({ ok: false, error: e.message }))
  let checkpointResult = null
  if (opts.checkpoint) {
    checkpointResult = await require('./checkpoint').compare(driver, opts.checkpoint).catch((e) => ({ passed: false, error: e.message }))
  }
  return {
    rotated: true,
    from: { gameW: before.gameW, gameH: before.gameH },
    metrics: applied.metrics,
    layout: applied.layout,
    touchOffset: applied.touchOffset,
    resizeEvent: await resize,
    checkpoint: checkpointResult,
    anomalyCount: applied.anomalyCount,
    anomalies: applied.anomalies
  }
}

module.exports = { apply, restore, info, safeArea, rotate, syncSysInfo, restoreSysInfo, PRESETS }
