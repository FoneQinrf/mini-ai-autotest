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

// ---------- CPU Profile：定位长帧对应的 JS 函数（官方云测 CPU Profile 的本地等价物） ----------
// 采样 → 自耗时 top-N → （可选）经 SourceResolver 反解回源码行；完整 .cpuprofile 落盘，
// 该文件可直接拖进 Chrome DevTools 的 Performance 面板做火焰图分析
async function profileCpu(driver, { seconds = 5, topN = 10, resolver = null, saveFile = null } = {}) {
  const cdp = driver.cdp
  await cdp.send('Profiler.enable', {}, 5000)
  try {
    await cdp.send('Profiler.setSamplingInterval', { interval: 1000 }, 5000) // 1ms 采样，短流程也够用
  } catch (e) {
    // 部分内核不支持调间隔，用默认
  }
  await cdp.send('Profiler.start', {}, 5000)
  await new Promise((r) => setTimeout(r, Math.max(1, seconds) * 1000))
  const r = await cdp.send('Profiler.stop', {}, 15000)
  const prof = r && r.profile
  if (!prof || !Array.isArray(prof.nodes) || !prof.samples || !prof.samples.length) {
    return { ok: false, reason: 'Profiler 未返回采样数据（内核可能不支持 Profiler 域）' }
  }

  // 自耗时 = 每个样本归属节点的时间片求和；单片超过 100ms 视为空闲挂起，不计入
  const selfUs = new Map()
  const deltas = prof.timeDeltas || []
  let totalMs = 0
  for (let i = 0; i < prof.samples.length; i++) {
    const dt = deltas[i] == null ? 0 : Math.min(deltas[i], 100000) // µs，封顶 100ms
    totalMs += dt / 1000
    const id = prof.samples[i]
    selfUs.set(id, (selfUs.get(id) || 0) + dt / 1000)
  }

  const nodesById = new Map()
  for (const n of prof.nodes) nodesById.set(n.id, n)
  // 引擎内部桶（idle/program/GC）不计入 top 榜单，单独汇总：定位业务代码时它们是噪音
  const BUCKETS = { '(idle)': 'idleMs', '(program)': 'programMs', '(garbage collector)': 'gcMs' }
  const bucketMs = {}
  const ranked = [...selfUs.entries()]
    .filter(([id]) => {
      const cf = (nodesById.get(id) || {}).callFrame || {}
      const fn = cf.functionName || ''
      if (BUCKETS[fn]) {
        bucketMs[BUCKETS[fn]] = round1((bucketMs[BUCKETS[fn]] || 0) + selfUs.get(id))
        return false
      }
      return true
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.max(1, topN))

  const top = []
  for (const [id, ms] of ranked) {
    const n = nodesById.get(id)
    const cf = (n && n.callFrame) || {}
    const fn = cf.functionName || '(anonymous)'
    const url = cf.url || ''
    const entry = {
      fn,
      file: url || '<anonymous>',
      line: (cf.lineNumber == null ? 0 : cf.lineNumber) + 1, // callFrame 是 0 基
      selfMs: round1(ms),
      selfPct: totalMs > 0 ? Math.round((ms / totalMs) * 1000) / 10 : null
    }
    // 反解回源码行：产物带内联 sourceMap 时能定位到原始工程文件
    if (resolver && url) {
      try {
        const res = await resolver.resolveFrame({ url, line: cf.lineNumber || 0, column: cf.columnNumber || 0, functionName: fn })
        if (res) {
          entry.sourceFile = res.file
          entry.sourceLine = res.line
          entry.mapped = !!res.mapped
        }
      } catch (e) {
        // 反解失败保留引擎坐标
      }
    }
    top.push(entry)
  }

  const out = {
    ok: true,
    seconds: Math.max(1, seconds),
    samples: prof.samples.length,
    totalMs: round1(totalMs),
    ...bucketMs,
    top
  }

  if (saveFile) {
    try {
      fs.mkdirSync(path.dirname(saveFile), { recursive: true })
      fs.writeFileSync(saveFile, JSON.stringify(prof))
      out.profileFile = saveFile
      out.profileNote = '完整 .cpuprofile 已落盘，可拖进 Chrome DevTools Performance 面板查看火焰图'
    } catch (e) {
      // 落盘失败不影响结果
    }
  }
  return out
}

module.exports = { PerfSampler, baselinePath, loadBaseline, saveBaseline, comparePerf, setCpuThrottle, getCpuThrottle, profileCpu }
