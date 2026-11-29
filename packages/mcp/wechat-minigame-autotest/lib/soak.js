// 长稳测试：持续运行并采样帧率与堆内存，检测内存增长趋势、错误累积与重启恢复。
const { sleep } = require('./driver')
const { PerfSampler } = require('./perf')

const WARN_KINDS = new Set(['consoleWarn'])
const ANOMALY_COOLDOWN_MS = 5000

function round1(n) {
  return Math.round(n * 10) / 10
}

async function runSoak(driver, opts = {}) {
  const seconds = opts.seconds ?? 60
  const intervalMs = opts.intervalMs ?? 200
  const sampleMs = opts.sampleMs ?? 2000
  const heapGrowPct = opts.heapGrowPct == null ? 25 : opts.heapGrowPct
  const fpsDropPct = opts.fpsDropPct == null ? 30 : opts.fpsDropPct
  const restartEveryMs = opts.restartEveryMs || 0
  // FPS 来源：auto 优先游戏帧号、其次渲染探针；probe 只看渲染探针（无 databus 的游戏）
  const fpsSource = opts.fpsSource || 'auto'
  // 重启方式：reload = Page.reload（可能拉不起游戏）；tap = 点击游戏内重开按钮
  const restartMode = opts.restartMode || 'reload'
  const restartX = opts.restartX
  const restartY = opts.restartY
  const tracer = opts.tracer || null
  const perf = opts.perf || new PerfSampler(driver)
  const log = opts.onLog || (() => {})

  const anomalies = []
  const warnings = []
  const byKind = {}
  const lastAt = new Map()
  const heaps = []
  const fpsSamples = []
  // 泄漏监控的基线与周期采样（在 try 外声明，汇总时要用）
  let leakStart = null
  const leakSamples = []
  const leakThreshold = opts.leakThreshold == null ? 50 : opts.leakThreshold
  let lastFrame = null
  let lastFrameAt = 0
  let fpsSourceUsed = null
  let stateFailures = 0
  let restarts = 0
  let restartFailures = 0
  let lastRestartAt = 0
  let lastSampleAt = 0
  const t0 = Date.now()
  const deadline = t0 + seconds * 1000

  const recordAnomaly = (kind, detail = {}, force = false) => {
    const now = Date.now()
    if (!force && now - (lastAt.get(kind) || 0) < ANOMALY_COOLDOWN_MS) return null
    lastAt.set(kind, now)
    // kind 放在最后：detail 里可能自带 kind（如泄漏项的 listener / timer）
    const ev = { t: new Date().toISOString(), at: new Date().toISOString(), ...detail, kind }
    anomalies.push(ev)
    return ev
  }

  const sampleHeap = async () => {
    try {
      const r = await driver.cdp.send('Performance.getMetrics', {}, 4000)
      const map = {}
      for (const m of (r && r.metrics) || []) map[m.name] = m.value
      const used = map.JSHeapUsedSize
      if (typeof used === 'number' && used > 0) heaps.push({ at: Date.now(), bytes: used })
    } catch (e) {
      // 单次采样失败忽略
    }
  }

  try {
    await perf.start().catch(() => null)
    await driver.installRender().catch(() => null)
    const layout = await driver.layout()
    // 监听器/定时器泄漏监控：安装计数包装，随堆内存一起周期采样
    if (opts.leakCheck) {
      const inject = require('./inject')
      await inject.installLeakCounters(driver).catch(() => null)
      leakStart = await inject.readLeakCounters(driver).catch(() => null)
    }
    log(`[soak] 开始 ${seconds}s，内存阈值 +${heapGrowPct}%，FPS 来源 ${fpsSource}，重启方式 ${restartMode}`)
    while (Date.now() < deadline) {
      let state = null
      try {
        state = await driver.state()
        stateFailures = 0
      } catch (e) {
        stateFailures++
        if (stateFailures >= 6) {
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
          byKind[ev.kind] = (byKind[ev.kind] || 0) + 1
          recordAnomaly(ev.kind, { brief: ev.message, stack: ev.stack, at: ev.at }, true)
        }
      }

      try {
        await perf.sample(state)
      } catch (e) {
        // 性能采样失败不阻塞
      }

      const now = Date.now()
      // FPS 采样：按来源选择游戏帧号（databus）或渲染探针帧数（任意玩法）
      let frameValue = null
      if (fpsSource === 'probe') {
        if (state && state.render && typeof state.render.frames === 'number') {
          frameValue = state.render.frames
          fpsSourceUsed = 'probe'
        }
      } else if (fpsSource === 'databus') {
        if (state && typeof state.frame === 'number') {
          frameValue = state.frame
          fpsSourceUsed = 'databus'
        }
      } else if (state && typeof state.frame === 'number') {
        frameValue = state.frame
        fpsSourceUsed = 'databus'
      } else if (state && state.render && typeof state.render.frames === 'number') {
        frameValue = state.render.frames
        fpsSourceUsed = 'probe'
      }
      // 状态里读不到渲染信息时，直接向渲染探针查询（兼容自定义上下文/表达式场景）
      if (frameValue === null && fpsSource !== 'databus') {
        const rs = await driver.renderStats().catch(() => null)
        if (rs && rs.installed && typeof rs.frames === 'number') {
          frameValue = rs.frames
          fpsSourceUsed = 'probe'
        }
      }
      if (frameValue !== null) {
        if (lastFrame !== null && frameValue > lastFrame) {
          const fps = ((frameValue - lastFrame) * 1000) / Math.max(1, now - lastFrameAt)
          if (fps > 0 && fps < 600) fpsSamples.push(round1(fps))
        }
        lastFrame = frameValue
        lastFrameAt = now
      }

      if (now - lastSampleAt >= sampleMs) {
        lastSampleAt = now
        await sampleHeap()
        if (opts.leakCheck) {
          const c = await require('./inject').readLeakCounters(driver).catch(() => null)
          // 页面重载后计数清零，只在连续可读的区间内比较
          if (c && c.installed) leakSamples.push({ at: now, ...c })
          else leakStart = null
          if (c && c.installed && !leakStart) leakStart = c
        }
      }

      // 周期性重启恢复：reload 重载页面，或 tap 点击游戏内重开按钮
      if (restartEveryMs > 0 && now - lastRestartAt >= restartEveryMs) {
        lastRestartAt = now
        try {
          if (restartMode === 'tap') {
            const rx = restartX === undefined ? layout.gameW / 2 : restartX
            const ry = restartY === undefined ? layout.gameH * 0.66 : restartY
            await driver.tapGame(rx, ry)
            await sleep(800)
          } else {
            await driver.cdp.reload({ timeoutMs: 20000 })
          }
          restarts += 1
          const after = await driver.state()
          if (restartMode !== 'tap' && (!after || after.hasGameGlobal === false)) {
            throw new Error('重启后无法读取游戏状态')
          }
        } catch (e) {
          restartFailures += 1
          recordAnomaly('restart_failed', { brief: '长稳期间重启失败: ' + e.message }, true)
        }
      }

      await sleep(intervalMs)
    }
  } catch (e) {
    recordAnomaly('fatal', { brief: e.message, stack: e.stack }, true)
  }

  const heapFirst = heaps.length ? heaps[0].bytes : null
  const heapLast = heaps.length ? heaps[heaps.length - 1].bytes : null
  const heapGrowthPct = heapFirst && heapLast != null ? round1(((heapLast - heapFirst) / heapFirst) * 100) : null
  const heapIncreases = heaps.reduce((n, h, idx) => (idx > 0 && h.bytes > heaps[idx - 1].bytes ? n + 1 : n), 0)
  const monotonicRatio = heaps.length > 1 ? heapIncreases / (heaps.length - 1) : 0

  if (heapGrowthPct != null && heapGrowthPct > heapGrowPct) {
    recordAnomaly('soak_heap_growth', {
      brief: `堆内存增长 ${heapGrowthPct}%（阈值 ${heapGrowPct}%）`,
      heapFirstMB: round1(heapFirst / 1048576),
      heapLastMB: round1(heapLast / 1048576),
      monotonicRatio: round1(monotonicRatio)
    })
  }

  const fpsAvg = fpsSamples.length ? round1(fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length) : null
  const fpsMin = fpsSamples.length ? Math.min(...fpsSamples) : null
  let performance = { fpsAvg, fpsMin, fpsSamples: fpsSamples.length }
  try {
    const ps = perf.summary()
    performance = { ...performance, ...ps, fpsAvg: ps.fpsAvg != null ? ps.fpsAvg : fpsAvg }
  } catch (e) {
    // 汇总失败保留基础字段
  }

  // 长稳期间 FPS 明显低于常规基线时提示
  if (fpsAvg != null && fpsAvg < 20) {
    recordAnomaly('soak_low_fps', { brief: `长稳平均 FPS 仅 ${fpsAvg}` }, true)
  }

  // 监听器/定时器净增长超过阈值即判定泄漏
  let listeners = null
  if (opts.leakCheck) {
    const leakEnd = leakSamples.length ? leakSamples[leakSamples.length - 1] : null
    const growth = leakStart && leakEnd ? require('./inject').diffLeakCounters(leakStart, leakEnd, leakThreshold) : []
    for (const g of growth) {
      // g 自带 kind（listener / timer），异常类型要放在后面覆盖
      recordAnomaly(
        'listener_leak',
        {
          ...g,
          brief: `${g.kind === 'timer' ? '定时器' : '监听器'} ${g.name} 长稳期间净增长 ${g.growth}（${g.start} → ${g.end}，阈值 ${leakThreshold}）`
        },
        true
      )
    }
    listeners = { installed: !!leakStart, samples: leakSamples.length, start: leakStart ? leakStart.listeners : null, end: leakEnd ? leakEnd.listeners : null, growth }
    // 判定完就撤掉计数包装，避免残留的 setTimeout / wx.onXxx 包装影响后续测试
    await require('./inject').restoreLeakCounters(driver).catch(() => null)
  }

  return {
    at: new Date().toISOString(),
    mode: 'soak',
    durationMs: Date.now() - t0,
    samples: heaps.length,
    fpsSamples: fpsSamples.length,
    fpsSource: fpsSourceUsed || fpsSource,
    fpsAvg,
    fpsMin,
    heapFirstMB: heapFirst == null ? null : round1(heapFirst / 1048576),
    heapLastMB: heapLast == null ? null : round1(heapLast / 1048576),
    heapGrowthPct,
    heapMonotonicRatio: round1(monotonicRatio),
    leakSuspected: heapGrowthPct != null && heapGrowthPct > heapGrowPct || (listeners ? listeners.growth.length > 0 : false),
    listeners,
    thresholds: { heapGrowPct, fpsDropPct },
    errors: { count: anomalies.length, byKind },
    restarts,
    restartFailures,
    restartMode,
    warningCount: warnings.length,
    warnings: warnings.slice(0, 30),
    performance,
    anomalyCount: anomalies.length,
    anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
    anomalies,
    trace: tracer ? tracer.all() : []
  }
}

module.exports = { runSoak }
