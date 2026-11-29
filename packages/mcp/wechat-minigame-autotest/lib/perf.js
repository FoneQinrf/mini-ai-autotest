// 性能采样与基线对比：FPS 由游戏帧号增量估算，堆内存来自 CDP Performance.getMetrics。
// 基线文件默认是 artifacts/perf-baseline.json，可用于 CI 判断性能是否回退。
const fs = require('fs')
const path = require('path')

function round1(n) {
  return Math.round(n * 10) / 10
}

function percentile(sorted, p) {
  if (!sorted.length) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))
  return sorted[idx]
}

class PerfSampler {
  constructor(driver, opts = {}) {
    this.driver = driver
    this.heapIntervalMs = opts.heapIntervalMs || 2000
    this.maxSamples = opts.maxSamples || 400
    this.fpsSamples = []
    this.heaps = []
    this.lastFrame = null
    this.lastFrameAt = 0
    this.lastHeapAt = 0
    this.cdpOk = false
    this.startedAt = null
  }

  async start() {
    this.startedAt = new Date().toISOString()
    try {
      await this.driver.cdp.send('Performance.enable')
      this.cdpOk = true
    } catch (e) {
      this.cdpOk = false
    }
    return { started: true, heap: this.cdpOk, at: this.startedAt }
  }

  // 每次轮询调用：用帧号增量估算 FPS，并按间隔抓取堆内存
  // 帧号优先取游戏自身 frame，没有时回退渲染探针帧数，保证任意玩法都能算 FPS
  async sample(state) {
    const now = Date.now()
    const frameValue =
      state && typeof state.frame === 'number'
        ? state.frame
        : state && state.render && typeof state.render.frames === 'number'
          ? state.render.frames
          : null
    if (frameValue !== null) {
      if (this.lastFrame !== null && frameValue > this.lastFrame) {
        const fps = ((frameValue - this.lastFrame) * 1000) / Math.max(1, now - this.lastFrameAt)
        if (fps > 0 && fps < 600) {
          this.fpsSamples.push(round1(fps))
          if (this.fpsSamples.length > this.maxSamples) this.fpsSamples.shift()
        }
      }
      this.lastFrame = frameValue
      this.lastFrameAt = now
    }
    if (this.cdpOk && now - this.lastHeapAt >= this.heapIntervalMs) {
      this.lastHeapAt = now
      try {
        const r = await this.driver.cdp.send('Performance.getMetrics', {}, 4000)
        const map = {}
        for (const m of (r && r.metrics) || []) map[m.name] = m.value
        const used = map.JSHeapUsedSize
        if (typeof used === 'number' && used > 0) {
          this.heaps.push(used)
          if (this.heaps.length > this.maxSamples) this.heaps.shift()
        }
      } catch (e) {
        // 单次采样失败忽略
      }
    }
  }

  summary() {
    const fps = this.fpsSamples.slice().sort((a, b) => a - b)
    const fpsAvg = fps.length ? round1(fps.reduce((a, b) => a + b, 0) / fps.length) : null
    const heaps = this.heaps.slice().sort((a, b) => a - b)
    const heapAvg = heaps.length ? heaps.reduce((a, b) => a + b, 0) / heaps.length : null
    return {
      fpsAvg,
      fpsMin: fps.length ? fps[0] : null,
      fpsP5: percentile(fps, 0.05),
      fpsP95: percentile(fps, 0.95),
      fpsSamples: fps.length,
      heapUsedAvgMB: heapAvg == null ? null : round1(heapAvg / 1048576),
      heapUsedMaxMB: heaps.length ? round1(heaps[heaps.length - 1] / 1048576) : null,
      heapSamples: heaps.length,
      sampledAt: new Date().toISOString(),
      startedAt: this.startedAt
    }
  }
}

function baselinePath(artifactsDir) {
  return path.join(artifactsDir, 'baselines', 'perf-baseline.json')
}

function loadBaseline(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return data && data.performance ? data : null
  } catch (e) {
    return null
  }
}

function saveBaseline(file, performance, meta = {}) {
  const data = {
    at: new Date().toISOString(),
    ...meta,
    performance: performance || null
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2))
  return file
}

// 当前性能 vs 基线：FPS 下降超过阈值、堆内存增长超过阈值都算回退
function comparePerf(current, baseline, opts = {}) {
  const fpsDropPct = opts.fpsDropPct === undefined ? 15 : opts.fpsDropPct
  const heapGrowPct = opts.heapGrowPct === undefined ? 30 : opts.heapGrowPct
  const regressions = []
  const base = baseline && baseline.performance ? baseline.performance : null
  if (!current) {
    return { comparable: false, regressions, thresholds: { fpsDropPct, heapGrowPct }, note: '当前运行没有性能数据' }
  }
  if (!base) {
    return {
      comparable: false,
      regressions,
      thresholds: { fpsDropPct, heapGrowPct },
      note: '尚无性能基线，可用 wxgame_perf {action:"baseline"} 保存'
    }
  }
  if (current.fpsAvg != null && base.fpsAvg != null && base.fpsAvg > 0) {
    const drop = ((base.fpsAvg - current.fpsAvg) / base.fpsAvg) * 100
    if (drop > fpsDropPct) {
      regressions.push({
        metric: 'fpsAvg',
        baseline: base.fpsAvg,
        current: current.fpsAvg,
        deltaPct: round1(drop),
        level: 'high',
        message: `平均 FPS 从 ${base.fpsAvg} 降到 ${current.fpsAvg}（-${round1(drop)}%）`
      })
    }
  }
  if (current.heapUsedAvgMB != null && base.heapUsedAvgMB != null && base.heapUsedAvgMB > 0) {
    const grow = ((current.heapUsedAvgMB - base.heapUsedAvgMB) / base.heapUsedAvgMB) * 100
    if (grow > heapGrowPct) {
      regressions.push({
        metric: 'heapUsedAvgMB',
        baseline: base.heapUsedAvgMB,
        current: current.heapUsedAvgMB,
        deltaPct: round1(grow),
        level: 'medium',
        message: `平均堆内存从 ${base.heapUsedAvgMB}MB 涨到 ${current.heapUsedAvgMB}MB（+${round1(grow)}%）`
      })
    }
  }
  return {
    comparable: true,
    regressions,
    thresholds: { fpsDropPct, heapGrowPct },
    baselineAt: baseline.at || null,
    baselineMode: baseline.mode || null
  }
}

// 低端机模拟：把 CPU 降速 rate 倍（常用 4 / 6），模拟器性能好，不降速会掩盖低端机卡顿；rate=1 恢复
async function setCpuThrottle(driver, rate) {
  const r = Math.max(1, Math.min(20, Number(rate) || 1))
  await driver.cdp.send('Emulation.setCPUThrottlingRate', { rate: r })
  return { cpuThrottleRate: r, throttled: r > 1 }
}

// 当前 CPU 降速倍率（读不到时按未降速处理）
async function getCpuThrottle(driver) {
  try {
    const res = await driver.cdp.send('Emulation.getCPUThrottlingRate')
    return { cpuThrottleRate: (res && res.rate) || 1 }
  } catch (e) {
    return { cpuThrottleRate: 1 }
  }
}

module.exports = { PerfSampler, baselinePath, loadBaseline, saveBaseline, comparePerf, setCpuThrottle, getCpuThrottle }
