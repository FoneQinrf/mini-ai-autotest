// 一条命令跑完的测试流水线：追踪 + 覆盖率 + 性能 + 探索/自动游玩 + 归因 + 报告。
// 供 wxgame_ci 工具与 ci.js 复用；返回结构化结果，passed 可直接映射为 CI 退出码。
const { SourceResolver } = require('./sourcemap')
const { Tracer } = require('./tracer')
const { CoverageCollector } = require('./coverage')
const { PerfSampler, baselinePath, loadBaseline, comparePerf } = require('./perf')
const { NetworkMonitor } = require('./network')
const { runExplore } = require('./explore')
const { runAutoplay } = require('./autoplay')
const { analyzeRun, writeReport } = require('./report')

async function runSession(driver, opts = {}) {
  const mode = opts.mode === 'autoplay' ? 'autoplay' : 'explore'
  const resolver = new SourceResolver(driver.cdp, {})
  await resolver.start().catch(() => null)
  const tracer = new Tracer(driver, { captureCdp: true })
  await tracer.start().catch(() => null)
  const coverage = new CoverageCollector(driver.cdp, { resolver })
  await coverage.start().catch(() => null)
  const perf = new PerfSampler(driver)
  await perf.start().catch(() => null)
  const network = new NetworkMonitor(driver)
  await network.start().catch(() => null)

  const common = {
    seconds: opts.seconds === undefined ? 20 : opts.seconds,
    intervalMs: opts.intervalMs,
    restartX: opts.restartX,
    restartY: opts.restartY,
    // 玩法适配：任意游戏都可通过表达式与动作画像接入，缺省时保持原有通用行为
    stateExpr: opts.stateExpr,
    playerExpr: opts.playerExpr,
    gameOverExpr: opts.gameOverExpr,
    actionProfile: opts.actionProfile,
    dragFrom: opts.dragFrom,
    swipeChance: opts.swipeChance,
    longPressChance: opts.longPressChance,
    tracer,
    resolver,
    perf,
    invariants: opts.invariants || null,
    strictWarnings: opts.strictWarnings === true,
    onLog: opts.onLog
  }

  let summary = null
  try {
    if (mode === 'autoplay') {
      summary = await runAutoplay(driver, {
        ...common,
        maxGames: opts.maxGames
      })
    } else {
      summary = await runExplore(driver, {
        ...common,
        maxActions: opts.maxActions,
        coverage,
        coverageGuided: opts.coverageGuided !== false
      })
    }
  } finally {
    const cap = await coverage.stop().catch(() => null)
    const netSummary = await network.stop().catch(() => null)
    if (summary) {
      try {
        summary.coverage = cap ? await coverage.summarize(cap) : null
      } catch (e) {
        summary.coverage = null
      }
      // 网络失败并入异常流，参与报告与 CI 判定（按 kind+url 去重）
      summary.network = netSummary
      if (!summary.anomalies) summary.anomalies = []
      const seen = new Set(summary.anomalies.map((a) => `${a.kind}|${a.url || ''}`))
      for (const f of (netSummary && netSummary.failures) || []) {
        const key = `${f.kind}|${f.url}`
        if (seen.has(key)) continue
        seen.add(key)
        summary.anomalies.push({
          at: f.at,
          t: Date.now(),
          kind: f.kind,
          brief: `${f.status || f.error || ''} ${f.url}`.trim(),
          message: `网络请求失败 ${f.status == null ? '' : f.status} ${f.url} ${f.error || ''}`.trim(),
          url: f.url,
          status: f.status,
          dur: f.dur
        })
      }
      summary.anomalyCount = summary.anomalies.length
      summary.anomalyKinds = [...new Set(summary.anomalies.map((a) => a.kind))]
      if (opts.invariants && typeof opts.invariants.list === 'function') {
        summary.invariants = opts.invariants.list()
      }
    }
  }
  if (!summary) summary = { mode, anomalies: [], anomalyCount: 0 }

  const anomalies = summary.anomalies || []
  const baseFile = opts.baselineFile || baselinePath(driver.artifactsDir)
  const baseline = loadBaseline(baseFile)
  const perfRegression = comparePerf(summary.performance, baseline, opts.thresholds || {})
  const analysis = analyzeRun({
    anomalies,
    coverage: summary.coverage,
    perf: summary.performance,
    baseline,
    thresholds: opts.thresholds || {}
  })

  let report = null
  if (opts.writeReport !== false) {
    report = writeReport({
      artifactsDir: driver.artifactsDir,
      title: opts.title,
      run: summary,
      anomalies,
      trace: summary.trace || [],
      coverage: summary.coverage,
      analysis,
      analysisText: opts.analysisText,
      embedImages: opts.embedImages !== false,
      baseName: opts.baseName,
      visual: opts.visual || []
    })
  }

  const warnings = summary.warnings || []
  const strictWarnFail = opts.strictWarnings === true && warnings.length > 0
  const passed =
    anomalies.length === 0 && (perfRegression.regressions || []).length === 0 && !strictWarnFail
  return {
    mode,
    summary,
    coverage: summary.coverage,
    analysis,
    perf: summary.performance,
    baseline,
    baselineFile: baseFile,
    perfRegression,
    report,
    passed,
    warnings,
    strictWarnings: opts.strictWarnings === true,
    _coverage: coverage,
    _tracer: tracer,
    _resolver: resolver
  }
}

module.exports = { runSession }
