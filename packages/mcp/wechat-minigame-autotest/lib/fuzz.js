// 输入鲁棒性测试：多点触控、连点、越界、长按、快速拖拽，
// 并做点击响应性（死区）检测。异常仍走 tracer 统一去重与定位。
const { sleep } = require('./driver')

const WARN_KINDS = new Set(['consoleWarn'])
const ANOMALY_COOLDOWN_MS = 2500

// 可复现的伪随机数：同一 seed 得到同一动作序列
function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

async function runFuzz(driver, opts = {}) {
  const seconds = opts.seconds ?? 15
  const maxActions = opts.maxActions ?? 0
  const intervalMs = opts.intervalMs ?? 120
  const seed = opts.seed == null ? Date.now() : opts.seed
  const checkResponse = opts.checkResponse !== false
  // 截图较慢，默认每 2 个动作抽检一次响应性，保证输入吞吐
  const responseEvery = Math.max(1, opts.responseEvery || 2)
  const flagDeadZones = opts.flagDeadZones === true
  const tracer = opts.tracer || null
  const log = opts.onLog || (() => {})
  const rng = mulberry32(seed)

  const anomalies = []
  const warnings = []
  const lastAt = new Map()
  const byType = {}
  const dead = new Map() // key -> {type,x,y,samples,lastChanged}
  const t0 = Date.now()

  const recordAnomaly = (kind, detail = {}, force = false) => {
    const now = Date.now()
    if (!force && now - (lastAt.get(kind) || 0) < ANOMALY_COOLDOWN_MS) return null
    lastAt.set(kind, now)
    const ev = { t: new Date().toISOString(), at: new Date().toISOString(), kind, ...detail }
    anomalies.push(ev)
    return ev
  }

  const captureHash = async () => {
    try {
      const shot = await driver.screenshot()
      return driver.screenHash(shot).hash
    } catch (e) {
      return null
    }
  }

  const L = await driver.layout({ refresh: true })
  const W = L.gameW
  const H = L.gameH
  const pick = (min, max) => Math.round(min + rng() * (max - min))
  const center = () => ({ x: pick(30, W - 30), y: pick(80, H - 80) })

  const actions = []
  let stateFailures = 0
  let i = 0
  const deadline = t0 + seconds * 1000

  try {
    log(`[fuzz] 开始 seed=${seed} canvas=${W}x${H}`)
    while (Date.now() < deadline && (maxActions === 0 || i < maxActions)) {
      let state
      try {
        state = await driver.state()
        stateFailures = 0
      } catch (e) {
        stateFailures++
        if (stateFailures >= 5) {
          recordAnomaly('state_unavailable', { brief: e.message })
          break
        }
        await sleep(300)
        continue
      }

      if (tracer) {
        let fresh = []
        try {
          fresh = await tracer.sync()
        } catch (e) {
          fresh = []
        }
        for (const ev of fresh) {
          if (WARN_KINDS.has(ev.kind) && !opts.strictWarnings) {
            warnings.push(ev)
            continue
          }
          recordAnomaly(ev.kind, { brief: ev.message, stack: ev.stack, frames: ev.frames, at: ev.at }, true)
        }
      }

      const r = rng()
      let type
      if (r < 0.26) type = 'tap'
      else if (r < 0.44) type = 'multiTouch'
      else if (r < 0.6) type = 'rapidTap'
      else if (r < 0.72) type = 'longPress'
      else if (r < 0.84) type = 'edgeTap'
      else if (r < 0.92) type = 'outOfBounds'
      else type = 'drag'
      byType[type] = (byType[type] || 0) + 1

      const doCheck = checkResponse && type !== 'drag' && i % responseEvery === 0
      const beforeHash = doCheck ? await captureHash() : null
      let point = center()
      let detail = {}

      try {
        if (type === 'tap') {
          await driver.tapGame(point.x, point.y)
        } else if (type === 'multiTouch') {
          const p2 = center()
          const a = driver.gameToPage(point.x, point.y)
          const b = driver.gameToPage(p2.x, p2.y)
          await driver.cdp.touch(
            [
              { x: a.x, y: a.y, id: 1 },
              { x: b.x, y: b.y, id: 2 }
            ],
            { holdMs: 60 }
          )
          detail = { second: { x: p2.x, y: p2.y } }
        } else if (type === 'rapidTap') {
          const times = 4 + Math.floor(rng() * 6)
          for (let k = 0; k < times; k++) {
            await driver.tapGame(point.x, point.y, { holdMs: 20 })
            await sleep(20)
          }
          detail = { times }
        } else if (type === 'longPress') {
          const holdMs = 500 + Math.floor(rng() * 900)
          const lp = driver.gameToPage(point.x, point.y)
          await driver.cdp.longPress(lp.x, lp.y, { holdMs })
          detail = { holdMs }
        } else if (type === 'edgeTap') {
          const corners = [
            { x: 6, y: 6 },
            { x: W - 6, y: 6 },
            { x: 6, y: H - 6 },
            { x: W - 6, y: H - 6 }
          ]
          point = corners[Math.floor(rng() * corners.length)]
          await driver.tapGame(point.x, point.y)
        } else if (type === 'outOfBounds') {
          point = { x: rng() < 0.5 ? -8 : W + 8, y: rng() < 0.5 ? -8 : H + 8 }
          await driver.tapGame(point.x, point.y)
        } else {
          const to = center()
          await driver.dragGame(point, to, { steps: 4, stepMs: 8 })
          detail = { to }
        }
      } catch (e) {
        // 越界点击被输入层拒绝属预期，不记为异常
        if (type !== 'outOfBounds') recordAnomaly('fuzz_action_failed', { brief: e.message, type }, true)
      }

      // 响应性：动作后画面不变则记为候选死区（信息级，不直接判失败）
      let changed = null
      if (doCheck && beforeHash) {
        await sleep(220)
        const afterHash = await captureHash()
        if (afterHash) changed = afterHash !== beforeHash
        if (changed === false) {
          const key = `${type}:${Math.round(point.x / 20)}:${Math.round(point.y / 20)}`
          const d = dead.get(key) || { type, x: point.x, y: point.y, samples: 0 }
          d.samples += 1
          dead.set(key, d)
        }
      }

      actions.push({ i, type, x: point.x, y: point.y, changed, ...detail })
      i += 1

      if (i % 20 === 0) log(`[fuzz] ${i} 次输入 · 异常 ${anomalies.length}`)
      await sleep(intervalMs)
    }
  } catch (e) {
    recordAnomaly('fatal', { brief: e.message, stack: e.stack }, true)
  }

  const deadZones = Array.from(dead.values())
    .filter((d) => d.samples >= 2)
    .sort((a, b) => b.samples - a.samples)
    .slice(0, 20)
  if (flagDeadZones && deadZones.length) {
    recordAnomaly('fuzz_deadzone', {
      brief: `${deadZones.length} 处点击无画面响应`,
      points: deadZones.slice(0, 10)
    })
  }

  return {
    at: new Date().toISOString(),
    mode: 'fuzz',
    seed,
    durationMs: Date.now() - t0,
    actions: actions.length,
    byType,
    deadZones,
    warningCount: warnings.length,
    warnings: warnings.slice(0, 30),
    anomalyCount: anomalies.length,
    anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
    anomalies,
    trace: tracer ? tracer.all() : []
  }
}

module.exports = { runFuzz }
