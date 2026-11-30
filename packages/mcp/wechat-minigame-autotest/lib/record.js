// 本地录制回放：人工在模拟器里操作，录下触摸序列并导出为 replay 文件。
// 与 explore/autoplay 的「AI 乱点」互补——策划/测试自己玩关键路径，AI 负责回放与断言。
//
// 坐标空间：wx.onTouchStart 回传的 clientX/clientY 就是游戏收到的坐标（游戏坐标本身），
// 回放走 driver.tapGame（内部已做页面仿射映射与自动纠错），录制数据无需任何换算。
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

// 事件流 → 手势分类：tap（<500ms 且位移 <12px）、longPress（位移小但按得久）、drag（位移大）。
// 记录到的 clientX/clientY 本身就是游戏坐标（wx.onTouchStart 的回传即游戏收到的位置），
// 回放走 driver.tapGame（内部已做仿射映射并自动纠错），无需任何换算
function classifyActions(events) {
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
      const x = Math.round(cur.x0)
      const y = Math.round(cur.y0)
      if (cur.moved > 12) {
        actions.push({ type: 'drag', fromX: x, fromY: y, toX: Math.round(cur.lastX), toY: Math.round(cur.lastY), t: cur.t0 })
      } else if (dt >= 500 && e.type === 'end') {
        actions.push({ type: 'longPress', x, y, holdMs: Math.min(3000, dt), t: cur.t0 })
      } else if (e.type === 'end') {
        actions.push({ type: 'tap', x, y, t: cur.t0 })
      }
      // cancel 不生成动作（模拟器手势被打断）
      cur = null
    }
  }
  actions.forEach((a, i) => { a.i = i })
  return actions
}

async function startRecord(driver) {
  // 先完成触控映射纠错（可能派发 1~2 次探测触摸）：避免纠错过程被录进事件流
  await driver.ensureTapMapping().catch(() => null)
  const installed = await evalJSON(driver, INSTALL_EXPR)
  if (!installed || !installed.ok) {
    return { ok: false, reason: (installed && installed.reason) || '安装记录器失败' }
  }
  // 安装本身可能产生旧事件残留：清空，从现在开始录
  await evalJSON(driver, RESET_EVENTS_EXPR)
  return {
    ok: true,
    recording: true,
    hint: '现在在模拟器里人工操作；完成后 wxgame_record {action:"stop"} 导出（单 case 建议 60 步内，与官方录制插件一致）。回放坐标即游戏坐标，wxgame_replay 直接可用'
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
  const rec = r.events || []
  const actions = classifyActions(rec)
  const file = path.join(driver.artifactsDir, 'traces', 'record-' + stamp() + '.json')
  const data = {
    kind: 'record',
    at: new Date().toISOString(),
    events: rec.length,
    durationMs: rec.length ? rec[rec.length - 1].t - rec[0].t : 0,
    actions
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(data, null, 2))
  } catch (e) {
    return { ok: false, reason: '写入失败: ' + e.message }
  }
  await evalJSON(driver, CLEAR_EXPR)
  return {
    ok: true,
    actions: actions.length,
    events: rec.length,
    durationMs: data.durationMs,
    file,
    preview: actions.slice(0, 10),
    hint: actions.length ? '用 wxgame_replay {file:"' + path.relative(driver.artifactsDir, file) + '"} 回放；回放前可加 wxgame_trace 捕捉异常' : '录到了 0 个完整手势（只有 move 没有成对 start/end）'
  }
}

async function start(driver) {
  return startRecord(driver)
}

async function stop(driver) {
  return stopRecord(driver)
}

module.exports = { start, stop, statusRecord, classifyActions, stamp }
