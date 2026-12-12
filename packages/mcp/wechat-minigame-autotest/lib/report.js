// 测试报告：把一次运行（autoplay / explore）的摘要、异常堆栈、源码定位、
// 覆盖率、性能与截图合成单文件 HTML，并输出 JUnit XML 便于接入 CI。
const fs = require('fs')
const path = require('path')
const { clusterAnomalies } = require('./cluster')
const { comparePerf } = require('./perf')

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function xmlEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function fmtTime(iso) {
  if (!iso) return '-'
  try {
    const d = new Date(iso)
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  } catch (e) {
    return String(iso)
  }
}

const KIND_RULES = {
  onError: { level: 'high', reason: '运行时抛出了未捕获错误（wx.onError），通常是某个回调或计时器里的逻辑异常。' },
  jsException: { level: 'high', reason: '出现未捕获 JS 异常，检查 codeLocation 指向的函数与调用链。' },
  unhandledRejection: { level: 'high', reason: '存在未处理的 Promise 拒绝，检查异步请求/加载失败分支是否缺少 catch。' },
  consoleError: { level: 'medium', reason: '控制台输出了 error 级别日志，可能是被捕获但未正确处理的异常。' },
  networkError: { level: 'medium', reason: '网络请求返回非 2xx，检查接口地址、鉴权与弱网重试。' },
  networkFail: { level: 'medium', reason: '网络请求失败，检查域名白名单、证书与超时处理。' },
  socketError: { level: 'medium', reason: 'WebSocket 连接异常，检查长连接心跳与重连逻辑。' },
  frame_frozen: { level: 'high', reason: '帧号长时间不推进，主循环可能被阻塞（死循环/同步重计算）。' },
  screen_frozen: { level: 'high', reason: '画面连续多次未变化，可能是渲染停摆或逻辑卡死。' },
  black_screen: { level: 'high', reason: '画面近全黑，检查渲染初始化、资源加载与异常兜底。' },
  white_screen: { level: 'high', reason: '画面近全白，检查首屏渲染与适配层报错。' },
  score_regression: { level: 'medium', reason: '分数出现非重开导致的回退，检查计分状态是否被错误重置。' },
  restart_failed: { level: 'medium', reason: '点击重开后状态未恢复，检查重开按钮响应与场景重置逻辑。' },
  touch_not_received: { level: 'high', reason: '触摸事件没有被游戏收到，检查输入绑定与触控坐标偏移。' },
  state_unavailable: { level: 'high', reason: '无法读取游戏状态，上下文可能已销毁或游戏崩溃。' },
  memoryWarning: { level: 'medium', reason: '收到内存告警，检查纹理/音频等资源释放与对象池。' },
  visual_issue: { level: 'medium', reason: '视觉判定发现问题（多模态模型或启发式），检查对应区域的布局与素材。' },
  fatal: { level: 'high', reason: '测试过程发生致命错误，详见堆栈。' },
  consoleWarn: { level: 'low', reason: '控制台告警，通常代表即将失效的用法或可优化点；默认不判失败。' },
  resourceError: { level: 'medium', reason: '图片资源加载失败，可能是路径错误、CDN 不可达或域名未加白。' },
  audioError: { level: 'medium', reason: '音频创建或播放失败，检查音频格式、路径与解码能力。' },
  storageError: { level: 'medium', reason: '本地存储读写失败，检查键值合法性、容量与兜底逻辑。' },
  adError: { level: 'medium', reason: '广告组件报错，检查广告位 ID、初始化时机与失败兜底。' },
  loginError: { level: 'medium', reason: '登录失败或未返回 code，检查登录流程与游客态兜底。' },
  invariant_violation: { level: 'high', reason: '业务不变量在某步操作后被打破，说明状态管理存在缺陷。' },
  lifecycle_issue: { level: 'high', reason: '前后台/内存告警/音频中断等生命周期处理后出现异常。' },
  soak_heap_growth: { level: 'medium', reason: '长稳运行期间堆内存持续增长，疑似内存泄漏。' },
  soak_low_fps: { level: 'medium', reason: '长稳运行后帧率偏低，可能由对象泄漏或 GC 抖动导致。' },
  preflight_missing_api: { level: 'high', reason: '缺少必需 wx API 或基础库信息，低版本环境可能白屏或功能缺失。' },
  preflight_slow_start: { level: 'medium', reason: '首帧耗时过长，检查首包资源与同步初始化。' },
  checkpoint_mismatch: { level: 'medium', reason: '与命名视觉基线不一致，检查布局、素材与分辨率适配。' },
  emulate_layout_issue: { level: 'high', reason: '切换设备尺寸后画布读取异常，检查多分辨率适配。' },
  fuzz_deadzone: { level: 'low', reason: '存在连续点击无画面响应的区域，可能是可点区域过小或被遮挡。' },
  fuzz_action_failed: { level: 'medium', reason: '模糊测试的某次输入注入失败，检查输入链路或页面状态。' },
  screenshot_failed: { level: 'low', reason: '截图失败，会削弱画面级异常检测能力。' }
}

function analyzeRun({ anomalies = [], coverage = null, perf = null, baseline = null, thresholds = {} } = {}) {
  const hypotheses = []
  const byKind = new Map()
  for (const a of anomalies) {
    if (!byKind.has(a.kind)) byKind.set(a.kind, [])
    byKind.get(a.kind).push(a)
  }
  for (const [kind, list] of byKind) {
    const rule = KIND_RULES[kind] || { level: 'low', reason: '未知异常类型，请结合堆栈人工确认。' }
    const locs = list
      .map((a) => a.codeLocation)
      .filter(Boolean)
      .slice(0, 5)
      .map((l) => `${l.file}:${l.line}:${l.column}`)
    hypotheses.push({
      kind,
      count: list.length,
      level: rule.level,
      confidence: locs.length ? 0.8 : 0.5,
      reason: rule.reason,
      locations: [...new Set(locs)]
    })
  }
  hypotheses.sort((a, b) => (b.level === 'high') - (a.level === 'high') || b.count - a.count)

  const coverageGaps = []
  if (coverage && Array.isArray(coverage.uncoveredFunctions)) {
    for (const u of coverage.uncoveredFunctions.slice(0, 10)) {
      coverageGaps.push({ file: u.file, line: u.line, name: u.name })
    }
  }

  // 同一错误的多次出现合并成聚类，并附带规则化修复建议
  const clusters = clusterAnomalies(anomalies)
  let perfRegression = null
  try {
    perfRegression = comparePerf(perf, baseline, thresholds)
  } catch (e) {
    perfRegression = { comparable: false, regressions: [], note: e.message }
  }

  return {
    generatedAt: new Date().toISOString(),
    hypotheses,
    clusters,
    coverageGaps,
    perf: perf || null,
    perfRegression,
    // 官方大盘评测口径（微信云测）对齐的达标判定：数据缺项时给 null 不判定
    standards: assessStandards(perf)
  }
}

// 对齐微信云测「大盘评测标准」的三个核心指标：启动耗时、帧率、内存增长。
// 阈值取云测公开口径的常见判定线（冷启动 5s / 平均 FPS≥30 / 长稳堆增长≤30%），可按项目调整。
function assessStandards(perf) {
  if (!perf) return null
  const out = {
    source: '微信云测大盘评测标准（对齐）',
    criteria: []
  }
  if (typeof perf.fpsAvg === 'number') {
    out.criteria.push({ name: '平均帧率', value: perf.fpsAvg, unit: 'fps', pass: perf.fpsAvg >= 30, threshold: '>= 30' })
  }
  const heapGrowth = typeof perf.heapUsedMaxMB === 'number' && typeof perf.heapUsedAvgMB === 'number' && perf.heapUsedAvgMB > 0
    ? Math.round(((perf.heapUsedMaxMB - perf.heapUsedAvgMB) / perf.heapUsedAvgMB) * 1000) / 10
    : null
  if (heapGrowth != null) {
    out.criteria.push({ name: '堆内存峰值增幅', value: heapGrowth, unit: '%', pass: heapGrowth <= 30, threshold: '<= 30' })
  }
  if (typeof perf.coldStartMs === 'number') {
    out.criteria.push({ name: '冷启动首帧', value: perf.coldStartMs, unit: 'ms', pass: perf.coldStartMs <= 5000, threshold: '<= 5000' })
  }
  if (!out.criteria.length) return null
  out.allPass = out.criteria.every((c) => c.pass)
  return out
}

function fileToDataUri(file) {
  try {
    if (!file || !fs.existsSync(file)) return null
    const ext = path.extname(file).slice(1).toLowerCase() || 'png'
    const mime = ext === 'jpg' ? 'jpeg' : ext
    return `data:image/${mime};base64,${fs.readFileSync(file).toString('base64')}`
  } catch (e) {
    return null
  }
}

function renderCoverage(coverage) {
  if (!coverage || !coverage.totals || !coverage.files || !coverage.files.length) {
    return '<p class="muted">未采集覆盖率。</p>'
  }
  const t = coverage.totals
  const rows = coverage.files
    .slice()
    .sort((a, b) => b.totalFunctions - a.totalFunctions)
    .slice(0, 20)
    .map(
      (f) => `<tr>
        <td class="mono">${esc(f.file)}</td>
        <td>${f.coveredFunctions}/${f.totalFunctions}</td>
        <td>${f.functionPct}%</td>
        <td>${f.coveredLines}/${f.executableLines}</td>
        <td><span class="bar"><i style="width:${Math.min(100, f.linePct)}%"></i></span>${f.linePct}%</td>
        <td>${f.coveredBranches}/${f.totalBranches}</td>
        <td><span class="bar"><i style="width:${Math.min(100, f.branchPct)}%"></i></span>${f.branchPct}%</td>
      </tr>`
    )
    .join('')
  const gaps = (coverage.uncoveredFunctions || [])
    .slice(0, 15)
    .map(
      (u) => `<tr>
        <td class="mono">${esc(u.file)}</td>
        <td class="mono">${u.line}</td>
        <td>${esc(u.name)}</td>
      </tr>`
    )
    .join('')
  const branches = (coverage.partialBranches || [])
    .slice(0, 15)
    .map(
      (b) => `<tr>
        <td class="mono">${esc(b.file)}</td>
        <td class="mono">${b.line}:${b.column}</td>
        <td>${b.status === 'untaken' ? '未走过' : '部分走过'}</td>
        <td class="mono">${b.count}/${b.parentCount == null ? '-' : b.parentCount}</td>
        <td>${esc(b.fn)}</td>
      </tr>`
    )
    .join('')
  return `
    <div class="kpis small">
      <div class="kpi"><b>${t.functionPct}%</b><span>函数覆盖</span></div>
      <div class="kpi"><b>${t.coveredFunctions}/${t.totalFunctions}</b><span>已覆盖函数</span></div>
      <div class="kpi"><b>${t.linePct}%</b><span>行覆盖</span></div>
      <div class="kpi"><b>${t.branchPct}%</b><span>分支覆盖</span></div>
      <div class="kpi"><b>${coverage.scripts}</b><span>脚本数</span></div>
    </div>
    <h3>按文件</h3>
    <table><thead><tr><th>文件</th><th>函数</th><th>函数覆盖</th><th>行</th><th>行覆盖</th><th>分支</th><th>分支覆盖</th></tr></thead><tbody>${rows}</tbody></table>
    ${branches ? `<h3>未完整走过的分支</h3><table><thead><tr><th>文件</th><th>行列</th><th>状态</th><th>次数/父区间</th><th>所在函数</th></tr></thead><tbody>${branches}</tbody></table>` : ''}
    ${gaps ? `<h3>未覆盖函数（建议补测）</h3><table><thead><tr><th>文件</th><th>行</th><th>函数</th></tr></thead><tbody>${gaps}</tbody></table>` : ''}
  `
}

function renderSnippet(snippet) {
  if (!snippet || !snippet.lines) return ''
  const lines = snippet.lines
    .map(
      (l) => `<div class="code-line ${l.hit ? 'hit' : ''}"><span class="ln">${l.n}</span><span class="cd">${esc(l.text)}</span></div>`
    )
    .join('')
  return `<pre class="snippet">${lines}</pre>`
}

function renderAnomalies(anomalies, embedImages) {
  if (!anomalies || !anomalies.length) return '<p class="muted">本轮未检测到异常。</p>'
  return anomalies
    .map((a) => {
      const loc = a.codeLocation
      const locText = loc ? `${loc.file}:${loc.line}:${loc.column}` : a.url ? `${a.url}:${a.line}:${a.column}` : '未定位'
      const frames = (a.frames || [])
        .slice(0, 8)
        .map((f) => `<li><span class="mono">${esc(f.file)}:${f.line}:${f.column}</span>${f.functionName ? ' · ' + esc(f.functionName) : ''}</li>`)
        .join('')
      let shot = ''
      if (a.screenshot) {
        const uri = embedImages ? fileToDataUri(a.screenshot) : null
        shot = uri
          ? `<div class="shot"><img src="${uri}" alt="异常截图"/></div>`
          : `<p class="muted">截图：${esc(a.screenshot)}</p>`
      }
      return `<article class="anomaly">
        <header><span class="badge ${esc(a.kind)}">${esc(a.kind)}</span><span class="time">${fmtTime(a.at || a.t)}</span></header>
        <p class="msg">${esc(a.message || a.brief || '')}</p>
        <p class="loc">定位：<span class="mono">${esc(locText)}</span></p>
        ${renderSnippet(a.snippet)}
        ${frames ? `<details><summary>调用栈</summary><ul class="frames">${frames}</ul></details>` : ''}
        ${a.stack ? `<details><summary>原始堆栈</summary><pre class="stack">${esc(a.stack)}</pre></details>` : ''}
        ${shot}
      </article>`
    })
    .join('')
}

function renderTimeline(trace, run) {
  const items = []
  if (run && run.at) items.push({ t: run.at, text: `运行开始（${run.mode || 'autoplay'}）` })
  for (const e of trace || []) {
    if (e.count > 1) {
      items.push({ t: e.firstAt, text: `${e.kind} ×${e.count}：${(e.message || '').slice(0, 120)}` })
    } else {
      items.push({ t: e.at, text: `${e.kind}：${(e.message || '').slice(0, 120)}` })
    }
  }
  if (!items.length) return '<p class="muted">暂无事件。</p>'
  return `<ul class="timeline">${items
    .map((i) => `<li><span class="t">${fmtTime(i.t)}</span><span>${esc(i.text)}</span></li>`)
    .join('')}</ul>`
}

function renderAnalysis(analysis) {
  if (!analysis) return ''
  const text = typeof analysis === 'string' ? analysis : JSON.stringify(analysis, null, 2)
  return `<section><h2>AI 归因与建议</h2><div class="analysis">${esc(text).replace(/\n/g, '<br/>')}</div></section>`
}

function renderHypotheses(analysis) {
  if (!analysis || !analysis.hypotheses) return ''
  const rows = analysis.hypotheses
    .map(
      (h) => `<tr>
        <td><span class="badge ${esc(h.kind)}">${esc(h.kind)}</span></td>
        <td>${h.count}</td>
        <td>${h.level}</td>
        <td>${Math.round(h.confidence * 100)}%</td>
        <td>${esc(h.reason)}<div class="mono locs">${h.locations.map(esc).join('<br/>') || '-'}</div></td>
      </tr>`
    )
    .join('')
  const gaps = (analysis.coverageGaps || [])
    .map((g) => `<li><span class="mono">${esc(g.file)}:${g.line}</span> · ${esc(g.name)}</li>`)
    .join('')
  return `<section><h2>自动判异常</h2>
    <table><thead><tr><th>类型</th><th>次数</th><th>级别</th><th>置信度</th><th>判断依据 / 代码定位</th></tr></thead><tbody>${rows}</tbody></table>
    ${gaps ? `<h3>覆盖盲区</h3><ul class="gaps">${gaps}</ul>` : ''}
  </section>`
}

function renderClusters(analysis) {
  const clusters = (analysis && analysis.clusters) || []
  if (!clusters.length) return ''
  const rows = clusters
    .map((c) => {
      const loc = c.location ? `${c.location.file}:${c.location.line}` : '未定位'
      const fixes = (c.suggestions || [])
        .map((s) => `<li><b>${esc(s.title)}</b>：${esc(s.detail)}</li>`)
        .join('')
      return `<tr>
        <td><span class="badge ${esc(c.kind)}">${esc(c.kind)}</span><div class="mono locs">${esc(c.id)}</div></td>
        <td>${c.count}</td>
        <td>${esc(c.level)}</td>
        <td class="mono">${esc(loc)}</td>
        <td>${esc((c.messages || [])[0] || '')}${fixes ? `<ul class="fixes">${fixes}</ul>` : ''}</td>
      </tr>`
    })
    .join('')
  return `<section><h2>异常聚类与修复建议</h2>
    <p class="muted">同一类型、同一代码位置、消息相近的异常已合并，避免重复噪音。</p>
    <table><thead><tr><th>聚类</th><th>次数</th><th>级别</th><th>代码定位</th><th>消息 / 修复建议</th></tr></thead><tbody>${rows}</tbody></table>
  </section>`
}

function renderPerf(perf, regression) {
  if (!perf) return '<p class="muted">未采集性能数据。</p>'
  const kpis = [
    [perf.fpsAvg, '平均 FPS'],
    [perf.fpsMin, '最低 FPS'],
    [perf.fpsP5, 'FPS P5'],
    [perf.heapUsedAvgMB, '堆内存均值 MB'],
    [perf.heapUsedMaxMB, '堆内存峰值 MB'],
    [perf.fpsSamples, 'FPS 采样']
  ]
    .map(([k, v]) => `<div class="kpi"><b>${k == null ? '-' : esc(k)}</b><span>${esc(v)}</span></div>`)
    .join('')
  const regs = (regression && regression.regressions) || []
  const regList = regs.length
    ? `<h3>性能回退</h3><ul class="regressions">${regs
        .map((r) => `<li><span class="badge danger">${esc(r.metric)}</span> ${esc(r.message)}</li>`)
        .join('')}</ul>`
    : `<p class="muted">${esc((regression && regression.note) || '未发现性能回退。')}</p>`
  return `<div class="kpis small">${kpis}</div>${regList}`
}

function renderVisual(visual, embedImages) {
  if (!visual || !visual.length) return '<p class="muted">未执行视觉判定。</p>'
  return visual
    .map((v) => {
      const region = v.region
        ? `区域 (${v.region.x},${v.region.y}) ${v.region.width}×${v.region.height}`
        : '未给出区域'
      const uri = embedImages && v.screenshot ? fileToDataUri(v.screenshot) : null
      return `<article class="anomaly">
        <header><span class="badge ${v.severity === 'error' ? 'onError' : 'consoleError'}">${esc(v.severity || 'warn')}</span><span class="time">${esc(v.source || '')}</span></header>
        <p class="msg">${esc(v.title)}</p>
        <p class="loc">${esc(v.detail || '')}</p>
        <p class="mono">${esc(region)}</p>
        ${uri ? `<div class="shot"><img src="${uri}" alt="视觉判定截图"/></div>` : ''}
      </article>`
    })
    .join('')
}

function renderNetwork(net) {
  if (!net) return '<p class="muted">未采集网络数据。</p>'
  const kpis = [
    [net.total, '请求总数'],
    [net.failed, '失败请求'],
    [net.throttle ? `${net.throttle.latencyMs}ms` : '-', '模拟延迟'],
    [net.throttle && net.throttle.offline ? '离线' : net.throttle ? '限速' : '正常', '网络模式']
  ]
    .map(([k, v]) => `<div class="kpi ${v === '失败请求' && k > 0 ? 'danger' : ''}"><b>${esc(k)}</b><span>${esc(v)}</span></div>`)
    .join('')
  const failures = (net.failures || [])
    .slice(0, 30)
    .map(
      (f) => `<tr>
        <td><span class="badge ${esc(f.kind)}">${esc(f.kind)}</span></td>
        <td class="mono">${esc(f.url)}</td>
        <td>${f.status == null ? '-' : esc(f.status)}</td>
        <td>${esc(f.error || '')}</td>
        <td>${f.dur == null ? '-' : esc(f.dur) + 'ms'}</td>
      </tr>`
    )
    .join('')
  return `<div class="kpis small">${kpis}</div>
    ${failures ? `<h3>失败请求</h3><table><thead><tr><th>类型</th><th>URL</th><th>状态</th><th>错误</th><th>耗时</th></tr></thead><tbody>${failures}</tbody></table>` : '<p class="muted">未发现失败请求。</p>'}`
}

function renderFuzz(fuzz) {
  if (!fuzz) return '<p class="muted">未执行输入鲁棒性测试。</p>'
  const byType = Object.entries(fuzz.byType || {})
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`)
    .join('')
  const dead = (fuzz.deadZones || [])
    .slice(0, 20)
    .map((d) => `<tr><td>${esc(d.type)}</td><td class="mono">${d.x},${d.y}</td><td>${d.samples}</td></tr>`)
    .join('')
  const kpis = [
    [fuzz.actions, '输入次数'],
    [fuzz.seed, '随机种子'],
    [(fuzz.deadZones || []).length, '疑似死区'],
    [fuzz.anomalyCount, '异常']
  ]
    .map(([k, v]) => `<div class="kpi"><b>${esc(k)}</b><span>${esc(v)}</span></div>`)
    .join('')
  return `<div class="kpis small">${kpis}</div>
    <table><thead><tr><th>输入类型</th><th>次数</th></tr></thead><tbody>${byType || '<tr><td colspan="2" class="muted">无</td></tr>'}</tbody></table>
    ${dead ? `<h3>疑似点击死区（画面无变化）</h3><table><thead><tr><th>类型</th><th>坐标</th><th>重复</th></tr></thead><tbody>${dead}</tbody></table>` : ''}`
}

function renderStability(st) {
  if (!st) return '<p class="muted">未执行长稳测试。</p>'
  const kpis = [
    [st.fpsAvg, '平均 FPS'],
    [st.fpsMin, '最低 FPS'],
    [st.heapFirstMB, '起始堆 MB'],
    [st.heapLastMB, '结束堆 MB'],
    [st.heapGrowthPct == null ? '-' : st.heapGrowthPct + '%', '堆增长'],
    [st.restarts, '重启次数']
  ]
    .map(([k, v]) => `<div class="kpi${st.leakSuspected && v === '堆增长' ? ' danger' : ''}"><b>${esc(k == null ? '-' : k)}</b><span>${esc(v)}</span></div>`)
    .join('')
  const byKind = Object.entries(st.errors && st.errors.byKind ? st.errors.byKind : {})
    .map(([k, v]) => `<tr><td><span class="badge ${esc(k)}">${esc(k)}</span></td><td>${v}</td></tr>`)
    .join('')
  return `<div class="kpis small">${kpis}</div>
    ${st.leakSuspected ? `<p class="danger-text">堆内存增长超过阈值，疑似内存泄漏。</p>` : '<p class="muted">未发现明显内存增长。</p>'}
    ${byKind ? `<h3>错误累积</h3><table><thead><tr><th>类型</th><th>次数</th></tr></thead><tbody>${byKind}</tbody></table>` : ''}`
}

function renderLifecycle(list) {
  if (!list || !list.length) return '<p class="muted">未执行生命周期测试。</p>'
  const rows = list
    .map((r) => {
      const h = r.health || {}
      return `<tr>
        <td>${esc(r.event)}</td>
        <td>${r.called == null ? '-' : r.called}</td>
        <td>${h.readable ? '可读' : '<span class="danger-text">不可读</span>'}</td>
        <td>${h.frameAdvanced == null ? '-' : h.frameAdvanced ? '推进' : '停滞'}</td>
        <td>${h.blackScreen ? '<span class="danger-text">黑屏</span>' : '正常'}</td>
        <td>${(r.errors || []).length}</td>
      </tr>`
    })
    .join('')
  return `<table><thead><tr><th>事件</th><th>回调数</th><th>状态</th><th>帧</th><th>画面</th><th>回调异常</th></tr></thead><tbody>${rows}</tbody></table>`
}

function renderInvariants(run) {
  const items = Array.isArray(run.invariants) ? run.invariants : []
  const violations = (run.anomalies || []).filter((a) => a.kind === 'invariant_violation')
  if (!items.length && !violations.length) return ''
  const invRows = items
    .map(
      (i) => `<tr><td>${esc(i.name)}</td><td class="mono">${esc(i.expr)}</td><td>${esc(i.severity || 'high')}</td></tr>`
    )
    .join('')
  const vioRows = violations
    .map((v) => `<tr><td>${esc((v.brief || v.message || '').slice(0, 160))}</td><td class="mono">${esc(v.expr || '')}</td></tr>`)
    .join('')
  return `${invRows ? `<table><thead><tr><th>不变量</th><th>表达式</th><th>级别</th></tr></thead><tbody>${invRows}</tbody></table>` : ''}
    ${vioRows ? `<h3>违反记录</h3><table><thead><tr><th>说明</th><th>表达式</th></tr></thead><tbody>${vioRows}</tbody></table>` : '<p class="muted">未发现不变量违反。</p>'}`
}

function renderStateGraph(graph) {
  if (!graph) return ''
  const rows = (graph.topTransitions || [])
    .slice(0, 30)
    .map(
      (e) => `<tr>
        <td class="mono">${esc(String(e.from).slice(0, 80))}</td>
        <td class="mono">${esc(String(e.to).slice(0, 80))}</td>
        <td>${e.count}</td>
        <td class="mono">${esc(Object.keys(e.actions || {}).join(', '))}</td>
      </tr>`
    )
    .join('')
  return `<div class="kpis small">
      <div class="kpi"><b>${graph.nodeCount}</b><span>状态节点</span></div>
      <div class="kpi"><b>${graph.edgeCount}</b><span>转移边</span></div>
      <div class="kpi"><b>${(graph.deadEnds || []).length}</b><span>无出边状态</span></div>
    </div>
    ${rows ? `<table><thead><tr><th>从</th><th>到</th><th>次数</th><th>动作</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="muted">未形成状态转移。</p>'}`
}

function renderPreflight(pre) {
  if (!pre) return ''
  const kpis = [
    [pre.sdkVersion || '-', '基础库版本'],
    [pre.platform || '-', '平台'],
    [pre.firstFrameMs == null ? '-' : pre.firstFrameMs + 'ms', '首帧耗时'],
    [pre.firstPaintMs == null ? '-' : pre.firstPaintMs + 'ms', '首屏变化'],
    [(pre.apis && pre.apis.missing ? pre.apis.missing.length : 0), '缺失 API']
  ]
    .map(([k, v]) => `<div class="kpi"><b>${esc(k)}</b><span>${esc(v)}</span></div>`)
    .join('')
  const missing = (pre.apis && pre.apis.missing) || []
  const win = pre.windowInfo
  return `<div class="kpis small">${kpis}</div>
    ${missing.length ? `<p class="danger-text">缺少必需 API：<span class="mono">${esc(missing.join(', '))}</span></p>` : '<p class="muted">必需 wx API 全部可用。</p>'}
    ${win ? `<p class="mono">windowInfo: ${esc(JSON.stringify(win))}</p>` : ''}`
}

function renderCheckpoints(list) {
  if (!list || !list.length) return ''
  const rows = list
    .map(
      (c) => `<tr>
        <td>${esc(c.name)}</td>
        <td>${c.passed ? '一致' : '<span class="danger-text">不一致</span>'}</td>
        <td>${c.diffRatio == null ? '-' : c.diffRatio}</td>
        <td class="mono">${esc(c.diffFile || '-')}</td>
      </tr>`
    )
    .join('')
  return `<table><thead><tr><th>检查点</th><th>结果</th><th>差异比例</th><th>差异图</th></tr></thead><tbody>${rows}</tbody></table>`
}

function buildHtml(opts = {}) {
  const title = opts.title || '微信小游戏自动化测试报告'
  const run = opts.run || {}
  const trace = opts.trace || (run.trace || [])
  const anomalies = opts.anomalies || run.anomalies || []
  const coverage = opts.coverage || run.coverage || null
  const analysis = opts.analysis || null
  const visual = opts.visual || run.visual || []
  const embedImages = opts.embedImages !== false
  const perf = run.performance || {}
  const perfRegression = (analysis && analysis.perfRegression) || null
  const dur = run.durationMs ? (run.durationMs / 1000).toFixed(1) + 's' : '-'
  const kpis = [
    { k: dur, v: '时长' },
    { k: run.actions !== undefined ? run.actions : run.taps || 0, v: run.actions !== undefined ? '探索动作' : '操作次数' },
    { k: run.games !== undefined ? run.games : run.uniqueStates !== undefined ? run.uniqueStates : '-', v: run.games !== undefined ? '局数' : '独特状态' },
    { k: anomalies.length, v: '异常', danger: anomalies.length > 0 },
    { k: coverage && coverage.totals ? coverage.totals.linePct + '%' : '-', v: '行覆盖' },
    { k: perf.fpsAvg != null ? perf.fpsAvg : '-', v: '平均 FPS' },
    { k: perf.heapUsedAvgMB != null ? perf.heapUsedAvgMB + 'MB' : '-', v: '堆内存均值' }
  ]
    .map(
      (x) => `<div class="kpi ${x.danger ? 'danger' : ''}"><b>${esc(x.k)}</b><span>${esc(x.v)}</span></div>`
    )
    .join('')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(title)}</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#1c2128; --muted:#6b7280; --line:#e5e7eb; --brand:#2f6fed; --danger:#d93025; --warn:#b45309; --ok:#15803d; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; }
  .wrap { max-width: 1100px; margin: 0 auto; padding: 32px 20px 64px; }
  header.top { display:flex; justify-content:space-between; align-items:flex-end; gap:16px; border-bottom:2px solid var(--ink); padding-bottom:14px; margin-bottom:22px; }
  header.top h1 { font-size: 24px; margin:0; letter-spacing:.2px; }
  header.top .meta { color:var(--muted); font-size:12px; text-align:right; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(120px,1fr)); gap:12px; margin:18px 0 24px; }
  .kpis.small { margin:12px 0 16px; }
  .kpi { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; display:flex; flex-direction:column; gap:4px; }
  .kpi b { font-size:22px; font-weight:700; }
  .kpi span { color:var(--muted); font-size:12px; }
  .kpi.danger b { color:var(--danger); }
  section { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:20px 22px; margin:18px 0; }
  h2 { font-size:17px; margin:0 0 14px; }
  h3 { font-size:14px; margin:18px 0 8px; color:var(--muted); font-weight:600; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:600; background:#fafbfc; }
  .mono { font-family: ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:12px; }
  .muted { color:var(--muted); }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; background:#eef2ff; color:#3730a3; font-size:12px; font-weight:600; }
  .badge.black_screen, .badge.white_screen, .badge.frame_frozen, .badge.screen_frozen, .badge.onError, .badge.jsException, .badge.unhandledRejection, .badge.state_unavailable, .badge.touch_not_received, .badge.fatal, .badge.invariant_violation, .badge.lifecycle_issue, .badge.preflight_missing_api, .badge.emulate_layout_issue { background:#fee2e2; color:#991b1b; }
  .badge.consoleError, .badge.networkError, .badge.networkFail, .badge.socketError, .badge.memoryWarning, .badge.score_regression, .badge.restart_failed, .badge.visual_issue, .badge.resourceError, .badge.audioError, .badge.storageError, .badge.adError, .badge.loginError, .badge.soak_heap_growth, .badge.soak_low_fps, .badge.preflight_slow_start, .badge.checkpoint_mismatch, .badge.fuzz_action_failed { background:#fef3c7; color:#92400e; }
  .danger-text { color:var(--danger); font-weight:600; }
  .badge.danger { background:#fee2e2; color:#991b1b; }
  .fixes { margin:6px 0 0; padding-left:18px; }
  .fixes li { margin:3px 0; }
  .regressions { margin:6px 0; padding-left:18px; }
  .regressions li { margin:4px 0; }
  .anomaly { border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin:12px 0; background:#fff; }
  .anomaly header { display:flex; justify-content:space-between; align-items:center; gap:12px; }
  .anomaly .time { color:var(--muted); font-size:12px; }
  .anomaly .msg { margin:10px 0 6px; font-weight:500; }
  .anomaly .loc { margin:0 0 8px; font-size:13px; }
  pre.snippet { background:#0f172a; color:#e2e8f0; border-radius:8px; padding:12px 14px; overflow:auto; font-size:12px; line-height:1.55; margin:8px 0; }
  .code-line { display:flex; gap:12px; }
  .code-line .ln { color:#64748b; min-width:34px; text-align:right; user-select:none; }
  .code-line.hit { background:#1e3a8a; border-radius:4px; }
  .code-line.hit .cd { color:#fef08a; }
  pre.stack { background:#f8fafc; border:1px solid var(--line); border-radius:8px; padding:10px 12px; overflow:auto; font-size:12px; white-space:pre-wrap; }
  ul.frames { margin:6px 0 10px; padding-left:18px; }
  .shot img { max-width:100%; border:1px solid var(--line); border-radius:8px; margin-top:8px; }
  .timeline { list-style:none; margin:0; padding:0; }
  .timeline li { display:flex; gap:14px; padding:7px 0; border-bottom:1px dashed var(--line); }
  .timeline .t { color:var(--muted); font-size:12px; white-space:nowrap; min-width:140px; }
  .bar { display:inline-block; width:110px; height:7px; background:#eef1f5; border-radius:99px; overflow:hidden; margin-right:8px; vertical-align:middle; }
  .bar i { display:block; height:100%; background:var(--brand); }
  .analysis { white-space:normal; line-height:1.75; }
  .locs { color:var(--muted); margin-top:4px; }
  .gaps { margin:6px 0; padding-left:18px; }
  footer { color:var(--muted); font-size:12px; text-align:center; margin-top:28px; }
  details summary { cursor:pointer; color:var(--brand); font-size:13px; margin:4px 0; }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div><h1>${esc(title)}</h1><div class="muted">目标：${esc(run.target || '-')}</div></div>
    <div class="meta">生成时间 ${esc(fmtTime(new Date().toISOString()))}<br/>模式 ${esc(run.mode || 'autoplay')}</div>
  </header>
  <div class="kpis">${kpis}</div>
  ${run.preflight ? `<section><h2>上线前自检</h2>${renderPreflight(run.preflight)}</section>` : ''}
  ${run.network ? `<section><h2>网络监测</h2>${renderNetwork(run.network)}</section>` : ''}
  ${run.fuzz ? `<section><h2>输入鲁棒性</h2>${renderFuzz(run.fuzz)}</section>` : ''}
  ${run.stability ? `<section><h2>长稳与内存</h2>${renderStability(run.stability)}</section>` : ''}
  ${run.lifecycle ? `<section><h2>生命周期</h2>${renderLifecycle(run.lifecycle)}</section>` : ''}
  ${renderInvariants(run) ? `<section><h2>业务不变量</h2>${renderInvariants(run)}</section>` : ''}
  ${run.stateGraph ? `<section><h2>状态转移图</h2>${renderStateGraph(run.stateGraph)}</section>` : ''}
  ${run.checkpoints && run.checkpoints.length ? `<section><h2>视觉检查点</h2>${renderCheckpoints(run.checkpoints)}</section>` : ''}
  ${renderAnalysis(opts.analysisText || run.aiAnalysis)}
  ${renderHypotheses(analysis)}
  ${renderClusters(analysis)}
  <section><h2>性能与基线</h2>${renderPerf(perf, perfRegression)}</section>
  <section><h2>视觉判定</h2>${renderVisual(visual, embedImages)}</section>
  <section><h2>异常详情</h2>${renderAnomalies(anomalies, embedImages)}</section>
  <section><h2>覆盖率</h2>${renderCoverage(coverage)}</section>
  <section><h2>事件时间线</h2>${renderTimeline(trace, run)}</section>
  <section><h2>复现</h2>
    <p class="mono">${esc(run.reproduce || 'wxgame_attach → wxgame_autoplay / wxgame_explore')}</p>
    ${run.actionsFile ? `<p class="mono">动作序列：${esc(run.actionsFile)}</p><p class="mono">回放：wxgame_replay {file:"${esc(path.basename(run.actionsFile))}"}</p>` : ''}
    ${run.jsonl ? `<p class="mono">事件日志：${esc(run.jsonl)}</p>` : ''}
  </section>
  <footer>wechat-minigame-autotest · 单文件报告</footer>
</div>
</body>
</html>`
}

function buildJunit(opts = {}) {
  const run = opts.run || {}
  const anomalies = opts.anomalies || run.anomalies || []
  const coverage = opts.coverage || run.coverage || null
  const suiteName = opts.suiteName || 'wechat-minigame-autotest'
  const time = run.durationMs ? (run.durationMs / 1000).toFixed(3) : '0'
  const cases = anomalies
    .map((a) => {
      const loc = a.codeLocation || {}
      const name = `${a.kind}${loc.file ? ` @ ${loc.file}:${loc.line}` : ''}`
      const body = [a.message || '', a.stack || '', a.snippet ? a.snippet.lines.map((l) => `${l.n}: ${l.text}`).join('\n') : '']
        .filter(Boolean)
        .join('\n\n')
      return `<testcase classname="wxgame.anomaly" name="${xmlEsc(name)}" time="0"><failure message="${xmlEsc((a.message || a.kind || '').slice(0, 300))}">${xmlEsc(body)}</failure></testcase>`
    })
    .join('\n    ')
  const perfRegs = (opts.analysis && opts.analysis.perfRegression && opts.analysis.perfRegression.regressions) || []
  const perfCases = perfRegs
    .map(
      (r) =>
        `<testcase classname="wxgame.perf" name="${xmlEsc(r.metric)}" time="0"><failure message="${xmlEsc(r.message)}">${xmlEsc(
          JSON.stringify({ baseline: r.baseline, current: r.current, deltaPct: r.deltaPct })
        )}</failure></testcase>`
    )
    .join('\n    ')
  const total = anomalies.length + perfRegs.length
  const passCase = total
    ? ''
    : `<testcase classname="wxgame.run" name="no-anomaly" time="${time}"/>`
  const covProps = coverage && coverage.totals
    ? `<property name="coverage.functionPct" value="${coverage.totals.functionPct}"/><property name="coverage.linePct" value="${coverage.totals.linePct}"/>`
    : ''
  const perfProps = opts.run && opts.run.performance
    ? `<property name="perf.fpsAvg" value="${opts.run.performance.fpsAvg == null ? '' : opts.run.performance.fpsAvg}"/><property name="perf.heapUsedAvgMB" value="${opts.run.performance.heapUsedAvgMB == null ? '' : opts.run.performance.heapUsedAvgMB}"/>`
    : ''
  const net = run.network
  const netProps = net
    ? `<property name="network.total" value="${net.total || 0}"/><property name="network.failed" value="${net.failed || 0}"/>`
    : ''
  const pre = run.preflight
  const preProps = pre
    ? `<property name="preflight.firstFrameMs" value="${pre.firstFrameMs == null ? '' : pre.firstFrameMs}"/><property name="preflight.missingApis" value="${(pre.apis && pre.apis.missing ? pre.apis.missing.length : 0)}"/>`
    : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="${xmlEsc(suiteName)}" tests="${Math.max(1, total)}" failures="${total}" errors="0" time="${time}">
  <properties>${covProps}${perfProps}${netProps}${preProps}</properties>
  <testcase classname="wxgame.run" name="run-summary" time="${time}"/>
  ${passCase}
  ${cases}
  ${perfCases}
</testsuite>`
}

function writeReport(opts = {}) {
  const artifactsDir = opts.artifactsDir || path.join(/[\\/]node_modules[\\/]/.test(__dirname) ? process.cwd() : path.join(__dirname, '..'), 'artifacts')
  const reportsDir = path.join(artifactsDir, 'reports')
  fs.mkdirSync(reportsDir, { recursive: true })
  const p = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const stampStr = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  const base = opts.baseName || `report-${stampStr}`
  const htmlFile = path.isAbsolute(base) ? base + '.html' : path.join(reportsDir, base + '.html')
  const junitFile = path.isAbsolute(base) ? base + '.xml' : path.join(reportsDir, base + '.xml')

  const html = buildHtml(opts)
  const junit = buildJunit(opts)
  fs.writeFileSync(htmlFile, html)
  fs.writeFileSync(junitFile, junit)
  return { htmlFile, junitFile, anomalies: (opts.anomalies || (opts.run && opts.run.anomalies) || []).length }
}

module.exports = { writeReport, buildHtml, buildJunit, analyzeRun, KIND_RULES }
