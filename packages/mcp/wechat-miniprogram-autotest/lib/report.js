// 测试报告：单文件 HTML + JUnit。视觉风格与 wechat-minigame-autotest 的报告保持一致。
const fs = require('fs')
const path = require('path')

const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const xmlEsc = (s) => esc(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
const fmtTime = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` }

function fileToDataUri(file) {
  try { return 'data:image/png;base64,' + fs.readFileSync(file).toString('base64') } catch (e) { return null }
}

function renderSnippet(sn) {
  if (!sn) return ''
  return `<pre class="snippet">${sn.lines.map((l) => `<div class="code-line${l.hit ? ' hit' : ''}"><span class="ln">${l.n}</span><span class="cd">${esc(l.text)}</span></div>`).join('')}</pre>`
}

function renderExceptions(list, ctx) {
  if (!list.length) return '<p class="muted">无</p>'
  return list.map((e) => {
    const s = e.source
    const loc = s && s.source
      ? `<div class="loc">源码位置：<a href="#" class="mono">${esc(s.source)}:${s.line}</a>${s.approx ? ' <span class="badge warn">前缀匹配，位置仅供参考</span>' : ''}（产物 ${esc(s.bundle)}:${s.bundleLine}:${s.bundleColumn}${s.candidates > 1 ? `，共 ${s.candidates} 处候选` : ''}）</div>${renderSnippet(s.snippet)}`
      : `<div class="loc muted">未映射到源码${ctx && ctx.mapperNote ? '：' + esc(ctx.mapperNote) : ''}</div>`
    return `<div class="anomaly"><header><span class="badge ${/exception|Error|onError/.test(e.kind + e.message) ? 'unhandledRejection' : 'consoleError'}">${esc(e.kind)}</span>${e.expected ? '<span class="badge ok">预期内（expectException）</span>' : ''}${e.repeats > 1 ? `<span class="badge">重复 ${e.repeats} 次</span>` : ''}<span class="time">${esc(fmtTime(new Date(e.at || Date.now())))}</span></header><div class="msg">${esc(e.message)}</div>${loc}${e.stack ? `<pre class="stack">${esc(e.stack.split('\n').slice(0, 6).join('\n'))}</pre>` : ''}</div>`
  }).join('')
}

function renderCases(cases, artifactsDir, embedAll) {
  if (!cases.length) return '<p class="muted">无</p>'
  const rows = cases.flatMap((c) => c.steps.map((s) => `<tr class="${s.status === 'PASS' ? '' : 'fail'}">
    <td>${esc(c.title)}</td><td>${s.i}</td><td class="mono">${esc(s.action)}</td><td class="mono">${esc(s.target)}</td>
    <td><span class="badge ${s.status === 'PASS' ? 'ok' : 'danger'}">${s.status}</span></td>
    <td class="mono">${esc(s.message || '')}${s.hint ? `<div class="muted">${esc(s.hint)}</div>` : ''}${(s.exceptions || []).length ? `<div class="muted">异常: ${s.exceptions.map((e) => esc(e.message)).join(' | ')}</div>` : ''}</td>
    <td class="mono detail">${esc(s.detail || '')}</td><td>${s.ms}ms</td>
    <td class="shot">${s.screenshot && (embedAll || s.status !== 'PASS') ? (() => { const u = fileToDataUri(path.join(artifactsDir, s.screenshot)); return u ? `<img src="${u}" loading="lazy"/>` : esc(s.screenshot) })() : (s.screenshot ? `<span class="muted">已截图</span>` : '')}</td>
  </tr>`)).join('')
  return `<table><thead><tr><th>用例</th><th>#</th><th>action</th><th>目标</th><th>状态</th><th>说明</th><th>实际</th><th>耗时</th><th>截图</th></tr></thead><tbody>${rows}</tbody></table>`
}

function renderCoverage(cov) {
  if (!cov) return ''
  const bar = (pct) => `<span class="bar"><i style="width:${pct || 0}%"></i></span>${pct === null || pct === undefined ? '-' : pct + '%'}`
  const pages = cov.pages.list.map((p) => `<span class="badge ${p.visited ? 'ok' : ''}" title="${p.path}">${esc(p.path.split('/').slice(0, -1).pop() || p.path)}${p.visited ? '' : ' · 未访问'}</span>`).join(' ')
  return `<h3>页面访问覆盖率 ${bar(cov.pages.visited ? Math.round((cov.pages.visited / cov.pages.defined) * 100) : 0)}（${cov.pages.visited}/${cov.pages.defined}）</h3><div>${pages}</div>
  <h3>元素交互覆盖率 ${bar(cov.elements.pct)}（${cov.elements.touched}/${cov.elements.reachable}）</h3>
  <p class="muted">口径：${esc(cov.note.elements)}。</p>
  ${cov.elements.untouched.length ? `<p class="muted">未交互：${cov.elements.untouched.map(esc).join('、')}</p>` : ''}
  ${cov.unselectable.length ? `<p class="muted">无 id/class、无法定位的元素（建议补 id）：${cov.unselectable.map(esc).join('、')}</p>` : ''}`
}

const fmtBytes = (n) => (n >= 1024 ? (n / 1024).toFixed(1) + 'KB' : n + 'B')

// setData 性能：每个用例的调用次数与数据量（JSON.stringify 的字符数，近似值）
function renderSetData(sd, cases) {
  if (!sd || !sd.cases) return '<p class="muted">未统计</p>'
  const rows = cases.filter((c) => c.setData).sort((a, b) => b.setData.bytes - a.setData.bytes).slice(0, 50).map((c) => `<tr>
    <td>${esc(c.title)}${c.rerun ? ` <span class="badge">第 ${c.rerun.n}/${c.rerun.total} 次</span>` : ''}</td><td>${c.setData.calls}</td><td class="mono">${fmtBytes(c.setData.bytes)}</td><td class="mono">${fmtBytes(c.setData.maxBytes)}</td>
    <td>${c.setData.partial ? '<span class="badge warn">部分</span> 用例不含 navigate，首页挂载前的调用未计入' : '完整'}</td>
  </tr>`).join('')
  return `<div>本次会话共 <b>${sd.cases}</b> 次用例执行，setData 调用 <b>${sd.calls}</b> 次，数据量合计 <b>${fmtBytes(sd.bytes)}</b>，单次最大载荷 <b>${fmtBytes(sd.maxBytes)}</b>。</div>
<h3>按数据量排序（前 50）</h3>
<table><thead><tr><th>用例</th><th>调用次数</th><th>数据量</th><th>单次最大</th><th>统计范围</th></tr></thead><tbody>${rows}</tbody></table>
<p class="muted">口径：包装页面原型上的 setData 计数；数据量 = JSON.stringify(data) 的字符数（近似）。单次载荷过大（经验上 &gt; 100KB）或调用次数过多，是 setData 性能问题的常见来源，可用微信开发者工具的「Trace / 调试器 → Memory」进一步确认。</p>`
}

// 重跑结果：rerun &gt; 1 的用例每次通过与否
function renderStability(st) {
  if (!st || !st.rerunCases) return '<p class="muted">本次没有重跑的用例（wxmp_run_steps / wxmp_run_scenario 传 rerun &gt; 1 时，这里给出每个用例各次执行的结果）</p>'
  const rows = st.cases.map((c) => `<tr>
    <td>${esc(c.title)}</td><td>${c.reruns}</td><td>${Math.round(c.passRate * 100)}%</td>
    <td>${c.runs.map((r) => `<span class="badge ${r.ok ? 'ok' : 'danger'}" title="${esc(r.isolation || '')}">第 ${r.run} 次 ${r.ok ? '通过' : '失败'}</span>`).join(' ')}</td>
    <td class="mono">${c.runs.filter((r) => !r.ok).map((r) => `第 ${r.run} 次：步骤 ${r.failedSteps.join('、')}`).join('；') || '-'}</td>
  </tr>`).join('')
  const mark = (n, cls) => `<span class="badge ${cls}">${n} 个</span>`
  return `<div>重跑检查 ${st.rerunCases} 个用例：${mark(st.stable, 'ok')} 每次都通过 · ${mark(st.flaky, 'warn')} 偶发失败 · ${mark(st.alwaysFailed, 'danger')} 每次都失败</div>
<table><thead><tr><th>用例</th><th>执行次数</th><th>通过率</th><th>各次执行</th><th>失败步骤</th></tr></thead><tbody>${rows}</tbody></table>
<p class="muted">偶发失败（通过率在 0 和 1 之间）的用例，多半依赖了未等待的异步渲染、随机数据、或上一次执行残留的状态；建议在操作后加 waitFor，并把用例依赖的 mock / storage 写进步骤开头。</p>`
}

function renderJsCoverage(js, artifactsDir) {
  if (!js) return ''
  const pct = (x) => `${x.covered}/${x.total}（${x.pct}%）`
  const skipped = [js.skipped.dependencies && `依赖文件 ${js.skipped.dependencies} 个`, js.skipped.generated && `产物胶水代码 ${js.skipped.generated} 个`, js.skipped.unresolved && `对不上磁盘的虚拟模块 ${js.skipped.unresolved} 个`].filter(Boolean)
  const rows = js.files.map((f) => `<tr><td class="mono">${esc(f.file)}</td><td>${esc(pct(f.lines))}</td><td>${esc(pct(f.branches))}</td><td>${esc(pct(f.functions))}</td><td class="mono">${esc(f.uncoveredLines || '-')}</td></tr>`).join('')
  return `<h3>逐文件（${js.files.length} 个业务文件${skipped.length ? `；${esc(skipped.join('、'))}未列出` : ''}）</h3>
<table><thead><tr><th>文件（相对源码根目录）</th><th>行</th><th>分支</th><th>函数</th><th>未覆盖行</th></tr></thead><tbody>${rows}</tbody></table>
<p class="muted">带源码高亮的完整报告：<a href="${esc(path.relative(artifactsDir, path.resolve(artifactsDir, js.artifacts.html)))}">istanbul HTML</a> · <a href="${esc(js.artifacts.lcov)}">lcov.info</a>（相对 artifacts 目录）${js.rebuilds ? ` · 执行中逻辑层重建过 ${js.rebuilds} 次，重建前的数据已并入` : ''}</p>`
}

function buildHtml(o) {
  const st = o.summary
  const sd = st.setData || null
  const kpis = [
    { k: st.steps, v: '步骤' }, { k: st.passed, v: '通过' }, { k: st.failed, v: '失败', danger: st.failed > 0 },
    { k: st.exceptions, v: '异常', danger: st.exceptions > 0 },
    { k: st.coverage && st.coverage.pages.defined ? Math.round((st.coverage.pages.visited / st.coverage.pages.defined) * 100) + '%' : '-', v: '页面访问' },
    { k: st.coverage && st.coverage.elements.pct != null ? st.coverage.elements.pct + '%' : '-', v: '元素交互' },
    { k: st.jsCoverage ? st.jsCoverage.totals.lines.pct + '%' : '-', v: 'JS 行覆盖' },
    { k: st.stability && st.stability.flaky ? st.stability.flaky : '-', v: '偶发失败', danger: st.stability && st.stability.flaky > 0 }
  ].map((x) => `<div class="kpi${x.danger ? ' danger' : ''}"><b>${esc(x.k)}</b><span>${esc(x.v)}</span></div>`).join('')
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(o.title)}</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#1c2128;--muted:#6b7280;--line:#e5e7eb;--danger:#d93025;--ok:#15803d;--warn:#b45309}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
.wrap{max-width:1280px;margin:0 auto;padding:32px 20px 64px}
header.top{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;border-bottom:2px solid var(--ink);padding-bottom:14px;margin-bottom:22px}
header.top h1{font-size:24px;margin:0}header.top .meta{color:var(--muted);font-size:12px;text-align:right}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:12px;margin:18px 0 24px}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;display:flex;flex-direction:column;gap:4px}
.kpi b{font-size:22px}.kpi span{color:var(--muted);font-size:12px}.kpi.danger b{color:var(--danger)}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:20px 22px;margin:18px 0}
h2{font-size:17px;margin:0 0 14px}h3{font-size:14px;margin:18px 0 8px;color:var(--muted);font-weight:600}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;background:#fafbfc}tr.fail td{background:#fff7f7}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;word-break:break-all}.muted{color:var(--muted)}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;background:#eef2ff;color:#3730a3;font-size:12px;font-weight:600;margin:0 4px 4px 0}
.badge.ok{background:#dcfce7;color:var(--ok)}.badge.danger{background:#fee2e2;color:#991b1b}.badge.warn{background:#fef3c7;color:#92400e}
.badge.unhandledRejection{background:#fee2e2;color:#991b1b}.badge.consoleError{background:#fef3c7;color:#92400e}
td.detail{max-width:320px;white-space:pre-wrap}td.shot img{width:150px;border:1px solid var(--line);border-radius:6px}
.anomaly{border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:12px 0;background:#fff}
.anomaly header{display:flex;justify-content:space-between;align-items:center;gap:12px}.anomaly .time{color:var(--muted);font-size:12px}
.anomaly .msg{margin:10px 0 6px;font-weight:500}.anomaly .loc{margin:0 0 8px;font-size:13px}
pre.snippet{background:#0f172a;color:#e2e8f0;border-radius:8px;padding:12px 14px;overflow:auto;font-size:12px;line-height:1.55;margin:8px 0}
.code-line{display:flex;gap:12px}.code-line .ln{color:#64748b;min-width:34px;text-align:right;user-select:none}
.code-line.hit{background:#1e3a8a;border-radius:4px}.code-line.hit .cd{color:#fef08a}
pre.stack{background:#f8fafc;border:1px solid var(--line);border-radius:8px;padding:10px 12px;overflow:auto;font-size:12px;white-space:pre-wrap}
.bar{display:inline-block;width:110px;height:7px;background:#eef1f5;border-radius:99px;overflow:hidden;margin-right:8px;vertical-align:middle}.bar i{display:block;height:100%;background:#2f6fed}
details pre{background:#f8fafc;border:1px solid var(--line);border-radius:8px;padding:10px 12px;overflow:auto;font-size:12px}
footer{color:var(--muted);font-size:12px;text-align:center;margin-top:28px}
</style></head><body><div class="wrap">
<header class="top"><div><h1>${esc(o.title)}</h1><div class="muted">被测：${esc(o.target)} · 框架：${esc(o.framework)} · ${esc(o.mode)}</div></div>
<div class="meta">生成时间 ${esc(fmtTime(new Date(o.at)))}<br/>结论：<b style="color:${st.failed ? 'var(--danger)' : 'var(--ok)'}">${st.failed ? 'FAIL' : 'PASS'}</b></div></header>
<div class="kpis">${kpis}</div>
<section><h2>测试步骤</h2>${renderCases(o.cases, o.artifactsDir, o.embedAll)}</section>
<section><h2>异常（${o.exceptions.length}${o.expectedExceptions ? `，其中预期内 ${o.expectedExceptions}` : ''}）</h2>${renderExceptions(o.exceptions, o)}</section>
<section><h2>setData 性能</h2>${renderSetData(sd, o.cases)}</section>
<section><h2>重跑结果</h2>${renderStability(st.stability)}</section>
<section><h2>访问覆盖率</h2>${renderCoverage(st.coverage) || '<p class="muted">未统计</p>'}
${st.jsCoverage ? `<h3>JS 精确覆盖率（V8 Profiler，${st.jsCoverage.fromStart ? '自启动累计' : '自开启统计时起'}）</h3><div>行 ${st.jsCoverage.totals.lines.pct}%（${st.jsCoverage.totals.lines.covered}/${st.jsCoverage.totals.lines.total}） · 分支 ${st.jsCoverage.totals.branches.pct}% · 函数 ${st.jsCoverage.totals.functions.pct}%</div>${renderJsCoverage(st.jsCoverage, o.artifactsDir)}` : `<p class="muted">JS 覆盖率：${esc(st.jsCoverageError || (st.coverage ? st.coverage.note.js : '未开启'))}</p>`}
${st.jsCoverage ? '' : `<p class="muted">说明：这里用「访问过的页面 / 交互过的元素」替代函数级覆盖；需要行 / 分支 / 函数覆盖率时，wxmp_attach_project 传 coverage: true。</p>`}</section>
${o.logs.length ? `<section><h2>console 日志（${o.logs.length}，warn/error）</h2><table>${o.logs.slice(0, 200).map((l) => `<tr><td><span class="badge ${l.type === 'error' ? 'consoleError' : 'warn'}">${esc(l.type)}</span></td><td class="mono">${esc(l.text)}</td></tr>`).join('')}</table></section>` : ''}
${o.mocks.length ? `<section><h2>接口 mock</h2><table>${o.mocks.map((m) => `<tr><td class="mono">${esc(m.method)}</td><td class="mono">${esc(m.spec)}</td><td>${m.calls} 次调用</td><td class="mono">${esc(m.lastArgs || '')}</td></tr>`).join('')}</table></section>` : ''}
<section><h2>复现</h2><details><summary>步骤 JSON（可直接传给 wxmp_run_steps.steps）</summary><pre>${esc(JSON.stringify(o.cases.map((c) => ({ title: c.title, steps: c.input })), null, 2))}</pre></details></section>
<footer>${esc(o.serverName)} · 单文件报告 · 仅模拟器</footer>
</div></body></html>`
}

function buildJunit(o) {
  const st = o.summary
  const cases = o.cases.flatMap((c) => c.steps.map((s) => {
    const body = [s.message || '', (s.exceptions || []).map((e) => (e.expected ? '[预期内] ' : '') + e.message + (e.source && e.source.source ? ` @ ${e.source.source}:${e.source.line}` : '')).join('\n'), s.detail || ''].filter(Boolean).join('\n')
    return s.status === 'PASS'
      ? `<testcase classname="wxmp.${xmlEsc(c.title)}" name="${xmlEsc(s.i + ' ' + s.action + ' ' + s.target)}" time="${(s.ms / 1000).toFixed(3)}"/>`
      : `<testcase classname="wxmp.${xmlEsc(c.title)}" name="${xmlEsc(s.i + ' ' + s.action + ' ' + s.target)}" time="${(s.ms / 1000).toFixed(3)}"><failure message="${xmlEsc((s.message || s.status).slice(0, 300))}">${xmlEsc(body)}</failure></testcase>`
  }))
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="${xmlEsc(o.title)}" tests="${st.steps}" failures="${st.failed}" errors="0" time="${(st.ms / 1000).toFixed(3)}">
  <properties><property name="framework" value="${xmlEsc(o.framework)}"/><property name="coverage.pages" value="${st.coverage ? st.coverage.pages.visited + '/' + st.coverage.pages.defined : ''}"/><property name="coverage.elements" value="${st.coverage && st.coverage.elements.pct != null ? st.coverage.elements.pct + '%' : ''}"/><property name="coverage.js.lines" value="${st.jsCoverage ? st.jsCoverage.totals.lines.pct + '%' : ''}"/><property name="coverage.js.branches" value="${st.jsCoverage ? st.jsCoverage.totals.branches.pct + '%' : ''}"/><property name="coverage.js.functions" value="${st.jsCoverage ? st.jsCoverage.totals.functions.pct + '%' : ''}"/></properties>
  ${cases.join('\n  ')}
</testsuite>`
}

function writeReport(o, reportsDir, baseName) {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  const origin = baseName || `wxmp-report-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  // 同一秒内重复生成不能互相覆盖：已存在就加序号
  let base = origin
  for (let n = 2; fs.existsSync(path.join(reportsDir, base + '.html')); n++) base = `${origin}-${n}`
  const htmlFile = path.join(reportsDir, base + '.html')
  const junitFile = path.join(reportsDir, base + '.xml')
  fs.mkdirSync(reportsDir, { recursive: true })
  fs.writeFileSync(htmlFile, buildHtml(o))
  fs.writeFileSync(junitFile, buildJunit(o))
  return { htmlFile, junitFile }
}

module.exports = { buildHtml, buildJunit, writeReport }
