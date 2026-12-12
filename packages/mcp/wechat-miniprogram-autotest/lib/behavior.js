// 行为测试实施方案：扫描被测工程里的单元测试，结合页面清单生成《行为测试实施方案》。
// 文档 = 给人审核的说明 + 一段可直接执行的用例 JSON（场景文件格式，写法与 wxmp_run_scenario 相同）。
// 流程：wxmp_plan_behavior 生成 → 用户审核、补充 → wxmp_run_behavior 按文档执行（必须 approved: true）。
const fs = require('fs')
const path = require('path')

const SKIP_DIR = /^(node_modules|dist|build|\.git|\.wx-autotest|coverage|miniprogram_npm|unpackage)$/
const TEST_FILE = /(^|\/__tests__\/[^/]+|\.(test|spec))\.[cm]?[jt]sx?$/
const MAX_FILES = 200
const MAX_CASES = 300
const BLOCK_RE = /```json\s*\n([\s\S]*?)\n```/

// ---------- 单元测试扫描 ----------
function parseCases(file, text) {
  const cases = []
  const stack = [] // 未闭合的 describe：{ indent, title }
  const lines = text.split('\n')
  const re = /^(\s*)(x?)(describe|it|test)((?:\.\w+)*)\s*\(\s*(['"`])([^'"`]*)\5/
  for (let i = 0; i < lines.length && cases.length < MAX_CASES; i++) {
    const m = re.exec(lines[i])
    if (!m) continue
    const mods = m[4] || ''
    if (m[3] === 'describe') {
      if (m[2]) continue // xdescribe 整块跳过：内部的用例不再登记
      while (stack.length && stack[stack.length - 1].indent >= m[1].length) stack.pop()
      stack.push({ indent: m[1].length, title: m[6] })
      continue
    }
    const fullTitle = [...stack.map((s) => s.title), m[6]].join(' › ')
    const skipped = !!m[2] || /\.skip\b/.test(mods)
    cases.push({ file, line: i + 1, title: m[6], fullTitle, skipped, todo: /\.todo\b/.test(mods), each: /\.each\b/.test(mods) })
  }
  return cases
}

// 返回 { files: [{file, cases}], cases: [...] }；一个测试文件都找不到时 files 为空数组
function scanUnitTests(root) {
  const files = []
  const walk = (dir, depth) => {
    if (depth > 12 || files.length >= MAX_FILES) return
    let names
    try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return }
    for (const n of names) {
      const p = path.join(dir, n.name)
      if (n.isDirectory()) { if (!SKIP_DIR.test(n.name) && !n.name.startsWith('.')) walk(p, depth + 1); continue }
      const rel = path.relative(root, p).split(path.sep).join('/')
      if (!TEST_FILE.test(rel) || /(config|setup|teardown)/i.test(n.name)) continue
      let cases = []
      try { cases = parseCases(p, fs.readFileSync(p, 'utf8')) } catch (e) { /* 读不了的文件跳过 */ }
      files.push({ file: p, rel, cases })
    }
  }
  if (root && fs.existsSync(root)) walk(root, 0)
  files.sort((a, b) => a.rel.localeCompare(b.rel))
  return { files, cases: files.flatMap((f) => f.cases) }
}

// ---------- 方案文档 ----------
const cell = (v, n = 120) => String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, n)

// 参数：project / framework（写进概要），tests（scanUnitTests 的结果），pages（参与页面的清单），
// pageEls（{ 页面: [{tag, selector, text}] }），isTab（页面是否 tabBar 页），planFile
function buildPlanMd({ project, framework, tests, pages, pageEls, isTab, planFile }) {
  const active = tests.cases.filter((c) => !c.skipped)
  const lines = [
    `# 行为测试实施方案 · ${path.basename(project)}`, '',
    '> 本文档由 wxmp_plan_behavior 生成，**需要审核后才会执行**。可以直接修改本文档末尾的 JSON（补充操作步骤与预期结果、增删用例）。',
    `> 审核通过后调用 \`wxmp_run_behavior {file: "${planFile}", approved: true}\`。未获确认不会执行。`, '',
    '## 1. 范围', '',
    `- 工程：${project}（${framework}）`,
    `- 页面：${pages.join('、') || '无'}`,
    tests.files.length
      ? `- 单元测试：${tests.files.length} 个文件，${tests.cases.length} 条用例（跳过或待办的 ${tests.cases.length - active.length} 条）`
      : '- 单元测试：**未发现单元测试**（查找规则：`*.test.*`、`*.spec.*`、`__tests__/` 目录）。本方案的用例只包含页面基线检查，需要补充业务用例。',
    '', '## 2. 单元测试清单', ''
  ]
  if (!tests.cases.length) lines.push('无。', '')
  else {
    lines.push('| 文件 | 行 | 用例 | 状态 |', '|---|---|---|---|')
    for (const c of tests.cases) lines.push(`| ${cell(path.relative(project, c.file), 80)} | ${c.line} | ${cell(c.fullTitle)} | ${c.skipped ? '跳过' : c.todo ? '待办' : c.each ? '参数化' : '有效'} |`)
    lines.push('')
  }
  lines.push('## 3. 行为用例', '', '状态为「待补充」的用例由单元测试转换而来，只有前置步骤，操作和预期结果需要审核时补齐（在 JSON 里填 `when` 和 `then`）。', '', '| # | 用例 | 页面 | 来源 | 状态 |', '|---|---|---|---|---|')
  const cases = buildCases({ tests, pages, isTab })
  cases.forEach((c, i) => lines.push(`| ${i + 1} | ${cell(c.title)} | ${c.page || '-'} | ${c.source ? `${cell(path.relative(project, c.source.file), 60)}:${c.source.line}` : '-'} | ${c.draft ? '待补充' : '可直接执行'} |`))
  lines.push('', '## 4. 页面可交互元素', '', '写操作步骤时从这里取选择器。')
  for (const p of pages) {
    const els = (pageEls && pageEls[p]) || []
    lines.push('', `**${p}**${els.length ? '' : '（未能读取）'}`, els.length ? '| 标签 | 选择器 | 文本 |' : '', els.length ? '|---|---|---|' : '')
    for (const e of els.slice(0, 40)) lines.push(`| ${cell(e.tag, 20)} | ${cell(e.selector, 60)} | ${cell(e.text, 40)} |`)
    if (els.length > 40) lines.push(`| … | 其余 ${els.length - 40} 个见 wxmp_inspect_page | |`)
  }
  lines.push('', '## 5. 审核要点', '',
    '- 单元测试转换来的用例是否对应到了正确的页面，对应不上的要指定页面或删除。',
    '- 每条用例的预期结果要写成能落到页面上的断言（渲染出的文本、页面路径、元素是否存在）。断言读不到页面实例上的业务字段。',
    '- 依赖接口的页面，先在用例的 `given` 里用 `mock` 步骤替换 `request` 等接口。',
    '- 修改后把文档末尾 JSON 里的用例视为最终版本；`when` 和 `then` 都为空的用例执行时会被跳过。',
    '', '## 6. 可执行用例（JSON）', '', '```json', JSON.stringify({ name: `行为测试 · ${path.basename(project)}`, given: [], cases }, null, 2), '```', '')
  return lines.join('\n')
}

// 用例分两类：页面基线（打开页面不报异常，可直接执行）和单元测试转换（待补充）
function pageOfTest(test, pages) {
  const rel = test.rel || path.relative('/', test.file)
  for (const p of pages) if (rel.includes(p)) return p
  const key = p => p.split('/').filter(Boolean).slice(-1)[0]
  for (const p of pages) if (key(p) !== 'index' && test.fullTitle.toLowerCase().includes(key(p).toLowerCase())) return p
  return null
}

function buildCases({ tests, pages, isTab }) {
  const nav = (p) => [{ action: 'navigate', method: isTab && isTab(p) ? 'switchTab' : 'reLaunch', url: '/' + p }]
  const base = pages.map((p) => ({ title: `【基线】打开页面 ${p} 不报异常`, page: p, given: nav(p), when: [{ action: 'wait', ms: 800 }], then: [{ action: 'assertPage', path: p }] }))
  const converted = tests.cases.filter((c) => !c.skipped && !c.todo).map((c) => {
    const page = pageOfTest({ ...c, rel: path.relative('/', c.file) }, pages)
    return { title: `【单元测试转换】${c.fullTitle}`, page, source: { file: c.file, line: c.line }, given: page ? nav(page) : [], when: [], then: [] }
  })
  return [...base, ...converted]
}

const isDraft = (c) => !(c.when && c.when.length) && !(c.then && c.then.length)

// 从方案文档里取出用例 JSON；文档被改坏时给出明确报错
function parsePlan(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { throw new Error(`读不到方案文档 ${file}：${e.message}`) }
  const m = BLOCK_RE.exec(text)
  if (!m) throw new Error(`方案文档 ${file} 里没有 \`\`\`json 代码块，无法取得可执行用例。请用 wxmp_plan_behavior 重新生成`)
  let plan
  try { plan = JSON.parse(m[1]) } catch (e) { throw new Error(`方案文档 ${file} 里的用例 JSON 不是合法 JSON：${e.message}`) }
  return plan
}

module.exports = { scanUnitTests, buildPlanMd, buildCases, isDraft, parsePlan }
