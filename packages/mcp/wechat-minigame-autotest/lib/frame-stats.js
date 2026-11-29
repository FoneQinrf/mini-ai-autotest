// 帧稳定性分析：用 requestAnimationFrame 记录每一帧的间隔，输出 P50/P95/P99 帧时间、
// 长帧（>33ms）占比与卡顿次数，并在检测到卡顿时截图留证。
// 与 perf 的区别：perf 只给平均/最低 FPS，这里能发现「平均 58 帧但每秒卡 2 次」。

const INSTALL_EXPR = `(() => {
  const root = (typeof GameGlobal !== 'undefined') ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : null)
  if (!root) return JSON.stringify({ ok: false, reason: 'no global' })
  if (root.__autoTestFrames) return JSON.stringify({ ok: true, installed: true })
  const F = (root.__autoTestFrames = { dts: new Float32Array(4096), idx: 0, n: 0, last: 0, hitches: [], max: 4096 })
  const tick = (ts) => {
    try {
      const now = (typeof ts === 'number') ? ts : Date.now()
      if (F.last) {
        const dt = now - F.last
        // 页面切到后台会产生超大间隔，不计入统计
        if (dt > 0 && dt < 2000) {
          F.dts[F.idx] = dt
          F.idx = (F.idx + 1) % F.max
          if (F.n < F.max) F.n += 1
          if (dt >= 50) {
            F.hitches.push({ t: Date.now(), dt: Math.round(dt * 10) / 10 })
            if (F.hitches.length > 200) F.hitches.shift()
          }
        }
      }
      F.last = now
    } catch (e) {}
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return JSON.stringify({ ok: true, installed: true })
})()`

// 在页面内直接算分位数，避免把整段帧间隔数组传回节点侧
const STATS_EXPR = `(() => {
  const root = (typeof GameGlobal !== 'undefined') ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : null)
  const F = root && root.__autoTestFrames
  if (!F) return JSON.stringify({ installed: false })
  const n = F.n
  const dts = new Array(n)
  for (let i = 0; i < n; i++) dts[i] = F.dts[i]
  dts.sort((a, b) => a - b)
  const pct = (p) => (n ? Math.round(dts[Math.min(n - 1, Math.floor((n - 1) * p))] * 10) / 10 : null)
  let over33 = 0, over50 = 0, over100 = 0, sum = 0
  for (let i = 0; i < n; i++) {
    const v = dts[i]
    sum += v
    if (v > 33.4) over33++
    if (v > 50) over50++
    if (v > 100) over100++
  }
  const res = JSON.stringify({
    installed: true,
    frames: n,
    frameMsAvg: n ? Math.round((sum / n) * 10) / 10 : null,
    frameMsP50: pct(0.5), frameMsP95: pct(0.95), frameMsP99: pct(0.99),
    frameMsMax: n ? Math.round(dts[n - 1] * 10) / 10 : null,
    over33ms: over33, over50ms: over50, over100ms: over100,
    longFrameRatio: n ? Math.round((over33 / n) * 1000) / 1000 : 0,
    hitches: F.hitches.slice(-30)
  })
  // 读取即清零，下一次采样从零开始
  F.idx = 0; F.n = 0; F.hitches = []
  return res
})()`

const HITCH_COUNT_EXPR = `(() => {
  const root = (typeof GameGlobal !== 'undefined') ? GameGlobal : (typeof globalThis !== 'undefined' ? globalThis : null)
  const F = root && root.__autoTestFrames
  if (!F) return JSON.stringify({ installed: false })
  return JSON.stringify({ installed: true, hitches: F.hitches.length, last: F.hitches.length ? F.hitches[F.hitches.length - 1] : null })
})()`

class FrameStats {
  constructor(driver, opts = {}) {
    this.driver = driver
    this.pollMs = opts.pollMs || 250
    this.maxShots = opts.maxShots === undefined ? 3 : opts.maxShots
    this.jankShots = []
    this.lastHitchCount = 0
  }

  async start() {
    const raw = await this.driver.eval(INSTALL_EXPR)
    const info = raw ? JSON.parse(raw) : { ok: false }
    if (!info.ok) throw new Error('帧探针安装失败: ' + (info.reason || '未知原因'))
    return info
  }

  // 采样 seconds 秒；期间轮询卡顿计数，出现新的卡顿时截图留证
  async sample(seconds) {
    const deadline = Date.now() + Math.max(1, seconds) * 1000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, this.pollMs))
      if (this.jankShots.length >= this.maxShots) continue
      let m = null
      try {
        m = JSON.parse(await this.driver.eval(HITCH_COUNT_EXPR))
      } catch (e) {
        continue
      }
      if (!m || !m.installed || m.hitches <= this.lastHitchCount) continue
      this.lastHitchCount = m.hitches
      const name = `shots/jank-${Date.now()}.png`
      try {
        const file = this.driver.saveArtifact(name, await this.driver.screenshot())
        this.jankShots.push({ file, hitch: m.last })
      } catch (e) {
        // 截图失败不影响统计
      }
    }
    return this.read()
  }

  async read() {
    const raw = await this.driver.eval(STATS_EXPR)
    return JSON.parse(raw)
  }

  // 把帧统计整理成带判定与异常的结果
  summarize(stats, seconds, opts = {}) {
    const longFrameRatioMax = opts.longFrameRatioMax === undefined ? 0.05 : opts.longFrameRatioMax
    const p99Max = opts.p99MaxMs === undefined ? 50 : opts.p99MaxMs
    const anomalies = []
    if (stats.frames < 10) {
      anomalies.push({ kind: 'frame_stats_unavailable', brief: `仅采集到 ${stats.frames} 帧，无法做帧稳定性判定` })
    } else {
      if (stats.longFrameRatio > longFrameRatioMax) {
        anomalies.push({
          kind: 'frame_jank',
          brief: `长帧（>33ms）占比 ${(stats.longFrameRatio * 100).toFixed(1)}%（阈值 ${(longFrameRatioMax * 100).toFixed(1)}%），共 ${stats.over33ms} 帧`,
          longFrameRatio: stats.longFrameRatio,
          over33ms: stats.over33ms
        })
      }
      if (stats.frameMsP99 > p99Max) {
        anomalies.push({ kind: 'frame_p99_high', brief: `P99 帧时间 ${stats.frameMsP99}ms（阈值 ${p99Max}ms）`, frameMsP99: stats.frameMsP99 })
      }
    }
    return {
      at: new Date().toISOString(),
      seconds,
      ...stats,
      // 每秒卡顿次数：>100ms 的帧按次数计
      stuttersPerSecond: stats.frames && seconds ? Math.round((stats.over100ms / seconds) * 100) / 100 : null,
      jankShots: this.jankShots,
      thresholds: { longFrameRatioMax, p99MaxMs: p99Max },
      passed: anomalies.length === 0,
      anomalyCount: anomalies.length,
      anomalies: anomalies.map((a) => ({ ...a, at: new Date().toISOString() }))
    }
  }
}

// 一步到位：安装探针 → 采样 → 汇总
async function measureFrames(driver, { seconds = 5, ...opts } = {}) {
  const stats = new FrameStats(driver, opts)
  await stats.start()
  const raw = await stats.sample(seconds)
  return stats.summarize(raw, seconds, opts)
}

module.exports = { FrameStats, measureFrames }
