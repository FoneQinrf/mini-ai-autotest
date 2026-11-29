// 多分辨率/设备模拟：用 CDP Emulation 调整视口与 DPR，并重新校准触控偏移。
// 用于验证布局适配、安全区与不同分辨率下的触控命中。
const { sleep } = require('./driver')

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
    anomalyCount: anomalies.length,
    anomalies
  }
}

async function restore(driver) {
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
      inner: { width: innerWidth, height: innerHeight }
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

module.exports = { apply, restore, info, safeArea, rotate, PRESETS }
