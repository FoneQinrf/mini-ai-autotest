// 本地录制回放：人工在模拟器里操作，录下触摸序列并导出为 replay 文件。
// 与 explore/autoplay 的「AI 乱点」互补——策划/测试自己玩关键路径，AI 负责回放与断言。
//
// 坐标空间：wx.onTouchStart 回传的 clientX/clientY 与游戏坐标（canvas CSS）存在引擎相关的
// 仿射变换（实测 Cocos 3.8 约为 game = 0.94 * client + offset）。录制开始时先派发两个
// 校准触摸测出逆变换，回放时坐标已换算成游戏坐标，可直接走 wxgame_replay / driver.tapGame。
const fs = require('fs')
const path = require('path')

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function parseMaybeJSON(raw) {
  if (raw == null) return null
  if (typeof raw === 'object') return raw
  try {
    return JSON.parse(String(raw))
  } catch (e) {
    return null
  }
}

// 页面内：安装触摸记录器（挂在 wx.onTouchStart/Move/End/Cancel）
const INSTALL_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const R = G.__autoTestRecorder || (G.__autoTestRecorder = { installed: false, events: [], startedAt: 0 })
  if (!R.installed) {
    R.installed = true
    R.events = []
    R.startedAt = Date.now()
    const push = (type, e) => {
      const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0])
      if (!t) return
      R.events.push({ t: Date.now(), type, x: t.clientX, y: t.clientY })
      if (R.events.length > 6000) R.events.splice(0, 3000) // 防长录制撑爆内存
    }
    try {
      if (typeof wx === 'undefined' || !wx.onTouchStart) return JSON.stringify({ ok: false, reason: 'no wx touch API' })
      wx.onTouchStart((e) => push('start', e))
      wx.onTouchMove((e) => push('move', e))
      wx.onTouchEnd((e) => push('end', e))
      if (wx.onTouchCancel) wx.onTouchCancel((e) => push('cancel', e))
    } catch (e) {
      return JSON.stringify({ ok: false, reason: String(e && e.message) })
    }
  }
  return JSON.stringify({ ok: true, installed: true, events: R.events.length, startedAt: R.startedAt })
})()`

// 页面内：读事件 + 探针最近一次触摸（校准用），并按需清空
const READ_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const R = G && G.__autoTestRecorder
  if (!R) return JSON.stringify({ ok: false, reason: '未开始录制' })
  const probe = (G && G.__autoTestProbe) || null
  return JSON.stringify({
    ok: true,
    events: R.events,
    startedAt: R.startedAt,
    probeTouch: (probe && probe.touches && probe.touches.length) ? probe.touches[probe.touches.length - 1] : null
  })
})()`

const CLEAR_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const R = G && G.__autoTestRecorder
  if (R) { R.events = []; R.startedAt = 0; R.installed = false }
  return JSON.stringify({ ok: true })
})()`

// 只清事件（保留已装的钩子，避免重复注册）：校准触摸不该出现在录制结果里
const RESET_EVENTS_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const R = G && G.__autoTestRecorder
  if (R) { R.events = []; R.startedAt = Date.now() }
  return JSON.stringify({ ok: true })
})()`

async function evalJSON(driver, expr) {
  return parseMaybeJSON(await driver.eval(expr))
}

// 双点校准：在游戏坐标 (30%,30%) 与 (70%,70%) 各派发一次触摸，读探针回传的 client 坐标，
// 解出 client→game 的仿射变换（每轴独立：scale + offset）
async function calibrateTransform(driver, L) {
  const g1 = { x: Math.round(L.gameW * 0.3), y: Math.round(L.gameH * 0.3) }
  const g2 = { x: Math.round(L.gameW * 0.7), y: Math.round(L.gameH * 0.7) }
  const readProbe = async () => {
    const r = await evalJSON(driver, READ_EXPR)
    return r && r.probeTouch ? r.probeTouch : null
  }
  await driver.tapGame(g1.x, g1.y).catch(() => null)
  await new Promise((r) => setTimeout(r, 250))
  const c1 = await readProbe()
  await driver.tapGame(g2.x, g2.y).catch(() => null)
  await new Promise((r) => setTimeout(r, 250))
  const c2 = await readProbe()
  if (!c1 || !c2 || !isFinite(c1.x) || !isFinite(c2.x) || (g1.x === g2.x) || (c1.x === c2.x) || (c1.y === c2.y)) {
    // 校准失败（探针无回传）：坐标不换算，回放可能偏移，调用方决定是否继续
    return { calibrated: false }
  }
  const sx = (g2.x - g1.x) / (c2.x - c1.x)
  const sy = (g2.y - g1.y) / (c2.y - c1.y)
  return {
    calibrated: true,
    sx, sy,
    ox: g1.x - sx * c1.x,
    oy: g1.y - sy * c1.y,
    probes: [c1, c2],
    anchors: [g1, g2]
  }
}

function applyTransform(tr, x, y) {
  if (!tr || !tr.calibrated || !isFinite(x) || !isFinite(y)) return { x, y }
  return {
    x: Math.round(tr.sx * x + tr.ox),
    y: Math.round(tr.sy * y + tr.oy)
  }
}

// 事件流 → 手势分类：tap（<500ms 且位移 <12px）、longPress（位移小但按得久）、drag（位移大）
function classifyActions(events, tr) {
  const actions = []
  let cur = null
  for (const e of events || []) {
    if (e.type === 'start') {
      cur = { t0: e.t, x0: e.x, y0: e.y, lastX: e.x, lastY: e.y, moved: 0 }
    } else if (e.type === 'move' && cur) {
      cur.moved = Math.max(cur.moved, Math.hypot(e.x - cur.x0, e.y - cur.y0))
      cur.lastX = e.x
      cur.lastY = e.y
    } else if ((e.type === 'end' || e.type === 'cancel') && cur) {
      const dt = e.t - cur.t0
      const from = applyTransform(tr, cur.x0, cur.y0)
      if (cur.moved > 12) {
        const to = applyTransform(tr, cur.lastX, cur.lastY)
        actions.push({ type: 'drag', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, t: cur.t0 })
      } else if (dt >= 500 && e.type === 'end') {
        actions.push({ type: 'longPress', x: from.x, y: from.y, holdMs: Math.min(3000, dt), t: cur.t0 })
      } else if (e.type === 'end') {
        actions.push({ type: 'tap', x: from.x, y: from.y, t: cur.t0 })
      }
      // cancel 不生成动作（模拟器手势被打断）
      cur = null
    }
  }
  actions.forEach((a, i) => { a.i = i })
  return actions
}

async function startRecord(driver, { calibrate = true } = {}) {
  const installed = await evalJSON(driver, INSTALL_EXPR)
  if (!installed || !installed.ok) {
    return { ok: false, reason: (installed && installed.reason) || '安装记录器失败' }
  }
  let tr = { calibrated: false }
  if (calibrate) {
    const L = await driver.layout({ refresh: true })
    tr = await calibrateTransform(driver, L)
  }
  // 校准触摸本身不进录制：清空事件，从现在开始录
  await evalJSON(driver, RESET_EVENTS_EXPR)
  return {
    ok: true,
    recording: true,
    calibration: tr.calibrated
      ? { calibrated: true, sx: Math.round(tr.sx * 1000) / 1000, sy: Math.round(tr.sy * 1000) / 1000, ox: Math.round(tr.ox), oy: Math.round(tr.oy) }
      : { calibrated: false, note: '双点校准未成功（探针无回传），回放坐标可能偏移' },
    hint: '现在在模拟器里人工操作；完成后 wxgame_record {action:"stop"} 导出（单 case 建议 60 步内，与官方录制插件一致）'
  }
}

async function statusRecord(driver) {
  const r = await evalJSON(driver, READ_EXPR)
  if (!r || !r.ok) return { recording: false }
  return { recording: true, events: r.events.length, startedAt: r.startedAt }
}

async function stopRecord(driver) {
  const r = await evalJSON(driver, READ_EXPR)
  if (!r || !r.ok) return { ok: false, reason: '未在录制状态' }
  // 用校准结果换算；stop 时无法重校准（会多出两次触摸），直接按 start 时保存的变换
  const rec = r.events || []
  // 校准信息由 start 时计算并挂在页面外（这里从 driver 内存取）
  const tr = driver.__recordTransform || null
  const actions = classifyActions(rec, tr)
  const file = path.join(driver.artifactsDir, 'traces', 'record-' + stamp() + '.json')
  const data = {
    kind: 'record',
    at: new Date().toISOString(),
    events: rec.length,
    durationMs: rec.length ? rec[rec.length - 1].t - rec[0].t : 0,
    calibration: tr || { calibrated: false },
    actions
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(data, null, 2))
  } catch (e) {
    return { ok: false, reason: '写入失败: ' + e.message }
  }
  await evalJSON(driver, CLEAR_EXPR)
  driver.__recordTransform = null
  return {
    ok: true,
    actions: actions.length,
    events: rec.length,
    durationMs: data.durationMs,
    calibrated: !!(tr && tr.calibrated),
    file,
    preview: actions.slice(0, 10),
    hint: actions.length ? '用 wxgame_replay {file:"' + path.relative(driver.artifactsDir, file) + '"} 回放；回放前可加 wxgame_trace 捕捉异常' : '录到了 0 个完整手势（只有 move 没有成对 start/end）'
  }
}

// start 时把变换存到 driver 上，stop 时取回
async function start(driver, opts) {
  const res = await startRecord(driver, opts)
  if (res.ok && res.calibration && res.calibration.calibrated) {
    const c = res.calibration
    driver.__recordTransform = { calibrated: true, sx: c.sx, sy: c.sy, ox: c.ox, oy: c.oy }
  } else {
    driver.__recordTransform = null
  }
  return res
}

async function stop(driver) {
  return stopRecord(driver)
}

module.exports = { start, stop, statusRecord, classifyActions, stamp }
