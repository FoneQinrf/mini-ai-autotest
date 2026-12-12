// 新版能力冒烟测试：trace → coverage → explore → replay → visual_check → report → analyze
// 与 smoke.js 一样，用裸 JSON-RPC 驱动 server.js，不依赖 MCP 客户端库。
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const SERVER = process.env.MCP_SERVER_FILE || path.join(__dirname, 'server.js')

function createClient() {
  const child = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''
  let seq = 0
  const pending = new Map()
  const logs = []

  child.stdout.on('data', (d) => {
    buf += d.toString()
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch (e) {
        logs.push('非 JSON 输出: ' + line.slice(0, 200))
        continue
      }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(new Error(msg.error.message))
        else p.resolve(msg.result)
      }
    }
  })
  child.stderr.on('data', (d) => logs.push(d.toString().trimEnd()))

  const request = (method, params = {}, timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`请求超时: ${method}`))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })

  const notify = (method, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  }

  return { child, request, notify, logs }
}

// outputSchema 工具默认双份返回（content 文本 + structuredContent）；按「文本优先、结构化兜底」读取
function textOf(result) {
  const block = (result.content || []).find((c) => c.type === 'text')
  if (block) return block.text
  return result.structuredContent ? JSON.stringify(result.structuredContent) : ''
}

function parseOf(result) {
  try {
    return JSON.parse(textOf(result))
  } catch (e) {
    return result.structuredContent || textOf(result) // content 为空时结果在 structuredContent
  }
}

async function main() {
  const client = createClient()
  const results = []
  const check = (name, ok, detail = '') => {
    results.push({ name, ok, detail })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  —  ' + detail : ''}`)
  }
  const call = async (name, args = {}, timeoutMs) => {
    const r = await client.request('tools/call', { name, arguments: args }, timeoutMs)
    if (r.isError) throw new Error(name + ' 返回失败: ' + textOf(r))
    return r
  }

  try {
    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'smoke2', version: '1.0.0' }
    })
    check('initialize', init.serverInfo && init.serverInfo.name === 'wechat-minigame-autotest', JSON.stringify(init.serverInfo))
    client.notify('notifications/initialized')

    const list = await client.request('tools/list')
    const names = list.tools.map((t) => t.name)
    const need = [
      'wxgame_attach',
      'wxgame_autoplay',
      'wxgame_trace',
      'wxgame_coverage',
      'wxgame_explore',
      'wxgame_replay',
      'wxgame_visual_check',
      'wxgame_report',
      'wxgame_analyze',
      'wxgame_visual_ai',
      'wxgame_perf',
      'wxgame_ci',
      'wxgame_preflight',
      'wxgame_network',
      'wxgame_fuzz',
      'wxgame_soak',
      'wxgame_lifecycle',
      'wxgame_invariants',
      'wxgame_checkpoint',
      'wxgame_emulate',
      'wxgame_node_tree',
      'wxgame_state_graph',
      'wxgame_node_find',
      'wxgame_node_tap',
      'wxgame_node_hittest',
      'wxgame_calibrate',
      'wxgame_record',
      'wxgame_export_minigametest'
    ]
    const missing = need.filter((n) => !names.includes(n))
    check(
      'tools/list 工具齐全',
      missing.length === 0 && names.length === 41,
      `${names.length} 个${missing.length ? '，缺: ' + missing.join(',') : ''}`
    )

    const attach = parseOf(await call('wxgame_attach'))
    check('wxgame_attach', attach.attached === true, `target=${attach.target}`)

    const traceStart = parseOf(await call('wxgame_trace', { action: 'start' }))
    check('wxgame_trace start', traceStart.started === true, `cdp=${traceStart.cdp}`)

    const covStart = parseOf(await call('wxgame_coverage', { action: 'start' }))
    check('wxgame_coverage start', covStart.started === true, covStart.at)

    const explore = parseOf(await call('wxgame_explore', { seconds: 8 }, 90000))
    check(
      'wxgame_explore',
      typeof explore.actions === 'number' && explore.actions > 0,
      `动作 ${explore.actions} 独特状态 ${explore.uniqueStates} 异常 ${explore.anomalyCount} 覆盖 ${explore.coverage && explore.coverage.totals ? explore.coverage.totals.linePct + '%' : '-'}`
    )

    const cov = parseOf(await call('wxgame_coverage', { action: 'stop' }))
    check(
      'wxgame_coverage stop',
      !!cov.totals && cov.totals.totalFunctions > 0,
      `函数 ${cov.totals ? cov.totals.coveredFunctions + '/' + cov.totals.totalFunctions : '-'} 行 ${cov.totals ? cov.totals.linePct + '%' : '-'} 文件 ${cov.files ? cov.files.length : 0}`
    )

    const traceStop = parseOf(await call('wxgame_trace', { action: 'stop' }))
    check('wxgame_trace stop', Array.isArray(traceStop.events), `事件 ${traceStop.events.length}`)

    const baseline = parseOf(await call('wxgame_visual_check', {}))
    check('wxgame_visual_check 建基线', !!baseline.baselineSaved, baseline.baselineSaved)

    const visual = parseOf(await call('wxgame_visual_check', { baseline: baseline.baselineSaved, ratioThreshold: 0.5 }))
    check(
      'wxgame_visual_check 对比',
      typeof visual.diffRatio === 'number',
      `差异 ${visual.diffRatio} 变化像素 ${visual.changedPixels} 差异图 ${visual.diffFile ? '已生成' : '无'}`
    )

    const report = parseOf(await call('wxgame_report', { title: 'smoke2 自动化测试报告', embedImages: true }, 30000))
    const htmlOk = report.htmlFile && fs.existsSync(report.htmlFile) && fs.statSync(report.htmlFile).size > 1000
    const xmlOk = report.junitFile && fs.existsSync(report.junitFile)
    check('wxgame_report', htmlOk && xmlOk, `HTML ${report.htmlFile} / JUnit ${report.junitFile}`)

    const analysis = parseOf(await call('wxgame_analyze'))
    check(
      'wxgame_analyze',
      Array.isArray(analysis.hypotheses) && Array.isArray(analysis.clusters),
      `假设 ${analysis.hypotheses.length} 聚类 ${analysis.clusters.length} 覆盖盲区 ${(analysis.coverageGaps || []).length}`
    )

    const perfBase = parseOf(await call('wxgame_perf', { action: 'baseline' }))
    check('wxgame_perf 保存基线', !!perfBase.saved, perfBase.saved)

    const perfCmp = parseOf(await call('wxgame_perf', { action: 'compare' }))
    check(
      'wxgame_perf 基线对比',
      perfCmp.comparable === true,
      `FPS ${perfCmp.performance ? perfCmp.performance.fpsAvg : '-'} 回退 ${(perfCmp.regressions || []).length} 条`
    )

    // ---- v2.2.0 官方测试工具对齐能力：节点树 / CPU Profile / 录制 / 云测脚本导出 ----
    const nodeTree = parseOf(await call('wxgame_node_tree', {}))
    check(
      'wxgame_node_tree 降级提示',
      nodeTree.available === true || (nodeTree.available === false && !!nodeTree.reason),
      nodeTree.available
        ? `source=${nodeTree.source} 节点 ${nodeTree.nodeCount}`
        : `reason=${nodeTree.reason}`
    )
    const nodeHit = parseOf(await call('wxgame_node_hittest', { x: 195, y: 400 }, 20000).catch(() => ({ content: [] })))
    if (nodeTree.available) {
      check('wxgame_node_hittest', typeof nodeHit.hit === 'boolean', `hit=${nodeHit.hit} node=${nodeHit.node ? nodeHit.node.path : '-'}`)
    }

    const cpuProf = parseOf(await call('wxgame_perf', { action: 'profile', seconds: 2, topN: 3 }, 30000))
    check(
      'wxgame_perf CPU Profile',
      cpuProf.ok === true && cpuProf.samples > 0 && Array.isArray(cpuProf.top),
      `样本 ${cpuProf.samples} top ${cpuProf.top.length} 条${cpuProf.profileFile ? ' 已落盘' : ''}`
    )

    const recStart = parseOf(await call('wxgame_record', { action: 'start' }))
    check('wxgame_record start', recStart.ok === true, '记录器已安装（坐标即游戏坐标，回放直接可用）')
    await call('wxgame_tap', { x: 100, y: 200 })
    await new Promise((r) => setTimeout(r, 300))
    const recStop = parseOf(await call('wxgame_record', { action: 'stop' }))
    const recFirst = (recStop.preview || [])[0]
    check(
      'wxgame_record 录制导出',
      recStop.ok === true && recStop.actions >= 1 && !!recStop.file && fs.existsSync(recStop.file),
      `动作 ${recStop.actions} 首动作 ${recFirst ? `(${recFirst.x},${recFirst.y}) 期望≈(100,200)` : '-'}`
    )

    const exportRes = parseOf(
      await call('wxgame_export_minigametest', {
        steps: [
          { type: 'nodeFind', path: 'main/Canvas/PageContainer', as: 'page1' },
          { type: 'tap', use: 'page1' },
          { type: 'tap', x: 100, y: 200 },
          { type: 'drag', fromX: 100, fromY: 500, toX: 300, toY: 500 },
          { type: 'assert', expr: 'score>0', message: '分数为正' },
          { type: 'sleep', ms: 500 }
        ],
        title: 'smoke2 导出'
      })
    )
    const exportCode = (exportRes.fullCode || '') + (exportRes.codePreview || '')
    check(
      'wxgame_export_minigametest',
      exportRes.mapped >= 4 && /findPath|c\.tap\(|c\.swipe\(/.test(exportCode),
      `映射 ${exportRes.mapped}/${exportRes.steps} 文件 ${exportRes.file ? path.basename(exportRes.file) : '未落盘(离线模式)'}`
    )

    const vai = parseOf(await call('wxgame_visual_ai', {}))
    check(
      'wxgame_visual_ai',
      typeof vai.issueCount === 'number' && !!vai.screenshot,
      `问题 ${vai.issueCount} 模型 ${vai.vision && vai.vision.configured ? '已配置' : '未配置(走启发式+agent)'}`
    )

    const ci = parseOf(await call('wxgame_ci', { seconds: 5, title: 'smoke2 CI 报告' }, 180000))
    check(
      'wxgame_ci',
      typeof ci.passed === 'boolean' && !!ci.report && fs.existsSync(ci.report.htmlFile),
      `通过 ${ci.passed} 异常 ${ci.anomalies} 报告 ${ci.report && ci.report.htmlFile}`
    )

    if (explore.actionsFile && fs.existsSync(explore.actionsFile)) {
      const replay = parseOf(await call('wxgame_replay', { file: explore.actionsFile, speed: 2 }, 90000))
      check(
        'wxgame_replay',
        replay.total > 0 && replay.replayed > 0,
        `回放 ${replay.replayed}/${replay.total} 用时 ${(replay.durationMs / 1000).toFixed(1)}s`
      )
    } else {
      check('wxgame_replay', false, 'explore 未产出动作文件')
    }

    // ---- v1.3.0 新增诊断能力 ----
    const pre = parseOf(await call('wxgame_preflight', { action: 'check' }))
    check(
      'wxgame_preflight',
      typeof pre.anomalyCount === 'number',
      `缺失 API ${(pre.apis && pre.apis.missing ? pre.apis.missing : []).length} 首帧 ${pre.firstFrameMs}ms SDK ${pre.sdkVersion}`
    )

    await call('wxgame_network', { action: 'start' })
    const net = parseOf(await call('wxgame_network', { action: 'get' }))
    check('wxgame_network 采集', typeof net.total === 'number', `请求 ${net.total} 失败 ${net.failed}`)
    await call('wxgame_network', { action: 'stop' })

    await call('wxgame_invariants', {
      action: 'set',
      name: 'score_num',
      expr: 'typeof GameGlobal.databus.score === "number"',
      message: '分数必须为数字'
    })
    const inv = parseOf(await call('wxgame_invariants', { action: 'check' }))
    check('wxgame_invariants 校验', inv.violations.length === 0, `检查 ${inv.checked} 违反 ${inv.violations.length}`)
    await call('wxgame_invariants', { action: 'clear' })

    const cpSave = parseOf(await call('wxgame_checkpoint', { action: 'save', name: 'smoke-main' }))
    const cpList = parseOf(await call('wxgame_checkpoint', { action: 'list' }))
    // 冒烟场景是动态游戏画面，这里用极宽松阈值只验证保存/对比链路，不判定视觉一致
    const cpCmp = parseOf(
      await call('wxgame_checkpoint', { action: 'compare', name: 'smoke-main', threshold: 255, ratioThreshold: 1 })
    )
    check(
      'wxgame_checkpoint 保存/对比',
      !!cpSave.saved && cpList.count > 0 && typeof cpCmp.diffRatio === 'number',
      `基线 ${cpList.count} 个，差异 ${cpCmp.diffRatio}`
    )

    const lcInstall = parseOf(await call('wxgame_lifecycle', { action: 'install' }))
    check('wxgame_lifecycle 安装钩子', !!lcInstall.installed, JSON.stringify(lcInstall.counts || {}))

    const em = parseOf(await call('wxgame_emulate', { action: 'apply', preset: 'iphone6' }))
    const emRestore = parseOf(await call('wxgame_emulate', { action: 'restore' }))
    check(
      'wxgame_emulate 切换/恢复',
      em.applied === true && emRestore.restored === true,
      `画布 ${em.layout && em.layout.gameW}x${em.layout && em.layout.gameH}`
    )

    const fuzz = parseOf(await call('wxgame_fuzz', { seconds: 3 }, 60000))
    check(
      'wxgame_fuzz',
      typeof fuzz.actions === 'number' && fuzz.actions > 0,
      `输入 ${fuzz.actions} 死区 ${(fuzz.deadZones || []).length} 异常 ${fuzz.anomalyCount}`
    )

    const soak = parseOf(await call('wxgame_soak', { seconds: 3, intervalMs: 200 }, 60000))
    check(
      'wxgame_soak',
      typeof soak.samples === 'number',
      `堆增长 ${soak.heapGrowthPct}% FPS ${soak.fpsAvg} 异常 ${soak.anomalyCount}`
    )

    const lcTrigger = parseOf(await call('wxgame_lifecycle', { action: 'trigger', event: 'hide' }))
    check(
      'wxgame_lifecycle 触发 hide',
      lcTrigger.simulated === true,
      `回调 ${lcTrigger.called} 状态可读 ${lcTrigger.health && lcTrigger.health.readable}`
    )

    // 受控异常：让主循环在原始 js/main.js 中抛错，验证 MCP 链路能定位源码行
    await call('wxgame_trace', { action: 'start' })
    try {
      await call('wxgame_eval', {
        expr: "(() => { if (GameGlobal.__main && GameGlobal.databus.isGameOver) GameGlobal.__main.start(); GameGlobal.databus.isGameOver = false; GameGlobal.databus.bullets = {}; return true })()"
      })
      await new Promise((r) => setTimeout(r, 1000))
      const traceStop = parseOf(await call('wxgame_trace', { action: 'stop' }))
      const located = (traceStop.events || []).find((e) => e.codeLocation)
      check(
        'wxgame_trace 源码定位',
        !!located,
        located ? `${located.kind} → ${located.codeLocation.file}:${located.codeLocation.line}:${located.codeLocation.column}` : '未捕获到可定位异常'
      )

      const clustered = parseOf(await call('wxgame_analyze'))
      const firstCluster = (clustered.clusters || [])[0]
      check(
        'wxgame_analyze 异常聚类',
        !!firstCluster && (firstCluster.suggestions || []).length > 0,
        firstCluster
          ? `${firstCluster.id} ${firstCluster.kind} ×${firstCluster.count} 建议 ${firstCluster.suggestions.length} 条`
          : '无聚类'
      )

      const anomalyReport = parseOf(await call('wxgame_report', { title: '异常定位验证' }))
      const html = fs.readFileSync(anomalyReport.htmlFile, 'utf8')
      check(
        'wxgame_report 聚类与定位',
        html.includes('异常聚类与修复建议') && !!located && html.includes(located.codeLocation.file),
        `聚类章节=true 定位=${located ? located.codeLocation.file : '-'}`
      )
    } finally {
      await call('wxgame_eval', {
        expr: "(() => { try { GameGlobal.databus.bullets = []; GameGlobal.databus.isGameOver = false; GameGlobal.__main.start(); } catch (e) {} return true })()"
      }).catch(() => null)
    }
  } catch (e) {
    check('smoke2', false, e.message)
  } finally {
    client.child.stdin.end()
    client.child.kill()
    if (client.logs.length) {
      console.log('\n--- server stderr ---')
      console.log(client.logs.join('\n').split('\n').slice(-20).join('\n'))
    }
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n== 新版能力冒烟测试：${results.length - failed.length}/${results.length} 通过 ==`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error('冒烟测试异常:', e && e.message)
  process.exit(1)
})
