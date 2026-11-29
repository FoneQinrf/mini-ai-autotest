#!/usr/bin/env node
// CI 入口：离开 MCP 会话直接跑一条完整流水线，按结果返回退出码。
//
// 用法：node ci.js --seconds 30 [--mode explore|autoplay] [--update-baseline]
//                  [--fps-drop 15] [--heap-grow 30] [--title "..."]
// 退出码：0 通过；1 有异常或性能回退；2 运行失败
const fs = require('fs')
const path = require('path')
const { GameDriver } = require('./lib/driver')
const { runSession } = require('./lib/pipeline')
const { baselinePath, saveBaseline } = require('./lib/perf')

function arg(name, def) {
  const i = process.argv.indexOf(name)
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1]
  return def
}

function flag(name) {
  return process.argv.includes(name)
}

async function main() {
  const seconds = Number(arg('--seconds', '30'))
  const mode = arg('--mode', 'explore')
  const title = arg('--title', '微信小游戏 CI 测试报告')
  const thresholds = {
    fpsDropPct: Number(arg('--fps-drop', '15')),
    heapGrowPct: Number(arg('--heap-grow', '30'))
  }

  const updateRequested = flag('--update-baseline')
  const driver = new GameDriver({})
  await driver.attach({ calibrate: true })
  const baselineFile = baselinePath(driver.artifactsDir)
  const hadBaseline = fs.existsSync(baselineFile)

  const bundle = await runSession(driver, {
    mode,
    seconds,
    thresholds,
    baselineFile,
    title,
    writeReport: true,
    onLog: (line) => process.stderr.write(line + '\n')
  })

  // 首次运行或显式 --update-baseline 时更新基线
  if (bundle.perf && (!hadBaseline || updateRequested)) {
    saveBaseline(baselineFile, bundle.perf, { mode, seconds, source: 'ci' })
  }

  // 主动更新基线时忽略性能回退，但仍要求没有功能异常
  const anomalyCount = (bundle.summary.anomalies || []).length
  const passed = bundle.passed || (updateRequested && anomalyCount === 0)

  const out = {
    passed,
    mode,
    exitCode: passed ? 0 : 1,
    anomalies: anomalyCount,
    clusters: (bundle.analysis.clusters || []).map((c) => ({
      id: c.id,
      kind: c.kind,
      count: c.count,
      location: c.location
    })),
    coverage: bundle.coverage && bundle.coverage.totals ? bundle.coverage.totals : null,
    perf: bundle.perf,
    perfBaseline: bundle.baseline ? bundle.baseline.performance : null,
    perfRegression: bundle.perfRegression,
    report: bundle.report,
    baselineFile,
    baselineUpdated: !hadBaseline || updateRequested
  }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n')
  process.stderr.write(
    `[ci] ${passed ? '通过' : '失败'} · 异常 ${anomalyCount} · 报告 ${bundle.report ? bundle.report.htmlFile : '-'}\n`
  )

  await driver.close()
  process.exit(passed ? 0 : 1)
}

main().catch((e) => {
  process.stderr.write('[ci] 运行失败: ' + (e && e.stack ? e.stack : e) + '\n')
  process.exit(2)
})
