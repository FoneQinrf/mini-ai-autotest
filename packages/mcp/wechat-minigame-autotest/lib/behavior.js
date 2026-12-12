// 行为测试实施方案（小游戏）：扫描被测工程里的单元测试，结合运行时状态生成《行为测试实施方案》。
// 文档 = 给人审核的说明 + 一段可直接执行的用例 JSON（用例的 steps 写法与 wxgame_run 的步骤完全一致）。
// 流程：wxgame_plan_behavior 生成 → 用户审核、补充 → wxgame_run_behavior 按文档执行（必须 approved: true）。
const fs = require('fs')
const path = require('path')

const SKIP_DIR = /^(node_modules|dist|build|\.git|\.wx-autotest|coverage|library|temp)$/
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
    cases.push({ file, line: i + 1, title: m[6], fullTitle, skipped: !!m[2] || /\.skip\b/.test(mods), todo: /\.todo\b/.test(mods), each: /\.each\b/.test(mods) })
  }
  return cases
}

// 返回 { files: [{file, rel, cases}], cases: [...] }；一个测试文件都找不到时 files 为空数组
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
  return { files, cases: files.flatMap((f) => f.cases.map((c) => ({ ...c, rel: f.rel }))) }
}

// ---------- 方案文档 ----------
const cell = (v, n = 120) => String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, n)

// 参数：project（工程根），tests（scanUnitTests 的结果），runtime（{ stateExpr, gameW, gameH, hasDatabus }），planFile
function buildPlanMd({ project, tests, runtime, planFile }) {
  const active = tests.cases.filter((c) => !c.skipped)
  const cases = buildCases({ tests, runtime })
  const ready = cases.filter((c) => !isDraft(c)).length
  const lines = [
    `# 行为测试实施方案 · ${path.basename(project)}`, '',
    '> 本文档由 wxgame_plan_behavior 生成，**需要审核后才会执行**。可以直接修改本文档末尾的 JSON（补充操作步骤与断言、增删用例）。',
    `> 审核通过后调用 \`wxgame_run_behavior {file: "${planFile}", approved: true}\`。未获确认不会执行。`, '',
    '## 1. 范围', '',
    `- 工程：${project}`,
    `- 画布：${runtime.gameW} × ${runtime.gameH}（游戏坐标，与截图、节点坐标一致）`,
    `- 状态读取：${runtime.stateExpr ? `建议用 \`wxgame_state {expr: "${runtime.stateExpr}"}\` 读取游戏状态，断言写成 \`{type: "assert", expr: "..."}\`` : '未在 GameGlobal 上找到常见的状态对象（databus / store / state），需要审核时指定读取哪个全局变量'}`,
    tests.files.length
      ? `- 单元测试：${tests.files.length} 个文件，${tests.cases.length} 条用例（跳过或待办的 ${tests.cases.length - active.length} 条）`
      : '- 单元测试：**未发现单元测试**（查找规则：`*.test.*`、`*.spec.*`、`__tests__/` 目录）。本方案的用例只包含运行基线检查，需要补充业务用例。',
    '', '## 2. 单元测试清单', ''
  ]
  if (!tests.cases.length) lines.push('无。', '')
  else {
    lines.push('| 文件 | 行 | 用例 | 状态 |', '|---|---|---|---|')
    for (const c of tests.cases) lines.push(`| ${cell(c.rel, 80)} | ${c.line} | ${cell(c.fullTitle)} | ${c.skipped ? '跳过' : c.todo ? '待办' : c.each ? '参数化' : '有效'} |`)
    lines.push('')
  }
  lines.push(
    '## 3. 行为用例', '',
    '状态为「待补充」的用例由单元测试转换而来，操作步骤和预期结果需要审核时补齐（在 JSON 里填 `steps`）。每一步失败即停止该用例。', '',
    '| # | 用例 | 来源 | 状态 |', '|---|---|---|---|'
  )
  cases.forEach((c, i) => lines.push(`| ${i + 1} | ${cell(c.title)} | ${c.source ? `${cell(c.source.file, 60)}:${c.source.line}` : '-'} | ${isDraft(c) ? '待补充' : '可直接执行'} |`))
  lines.push(
    '', '## 4. 写步骤时可用的做法', '',
    '- 点击：`{type: "tap", x, y}`，坐标为游戏坐标；用 `wxgame_node_tree` / `wxgame_node_find` 取节点中心坐标，或用 `findImage` 找图后 `tap {use: "变量名"}`。',
    '- 等待：`{type: "waitFor", expr, timeoutMs}`；断言：`{type: "assert", expr, message}`，`expr` 在游戏上下文里求值，必须返回 true。',
    '- 每个用例的步骤从当前画面开始执行；用例之间需要重置游戏时，把重置操作写进该用例 `steps` 的开头。',
    '', '## 5. 审核要点', '',
    '- 单元测试转换来的用例要落到画面上：操作对应什么点击、预期对应哪条状态断言。纯函数类的单元测试没有对应的界面行为时，直接删除该用例。',
    '- 断言表达式要写成能从游戏全局对象读到的内容，例如 `GameGlobal.databus.score === 1`。',
    '- 修改后把文档末尾 JSON 里的用例视为最终版本；`steps` 为空的用例执行时会被跳过。',
    '', '## 6. 可执行用例（JSON）', '', '```json', JSON.stringify({ name: `行为测试 · ${path.basename(project)}`, cases }, null, 2), '```', ''
  )
  return { md: lines.join('\n'), cases }
}

// 用例分两类：运行基线（自动生成，可直接执行）和单元测试转换（待补充）
function buildCases({ tests, runtime }) {
  const base = [{ title: '【基线】运行 2 秒后游戏全局对象仍可读', steps: [{ type: 'sleep', ms: 2000 }, { type: 'assert', expr: 'typeof GameGlobal !== "undefined"', message: '游戏全局对象存在' }] }]
  if (runtime.hasDatabus) {
    base.push({
      title: '【基线】状态里的数值都是有限值',
      steps: [{ type: 'assert', expr: 'Object.keys(GameGlobal.databus).every(function (k) { var v = GameGlobal.databus[k]; return typeof v !== "number" || isFinite(v) })', message: '状态数值必须有限' }]
    })
  }
  const converted = tests.cases.filter((c) => !c.skipped && !c.todo).map((c) => ({ title: `【单元测试转换】${c.fullTitle}`, steps: [], source: { file: c.rel, line: c.line } }))
  return [...base, ...converted]
}

const isDraft = (c) => !(c.steps && c.steps.length)

// 从方案文档里取出用例 JSON；文档被改坏时给出明确报错
function parsePlan(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { throw new Error(`读不到方案文档 ${file}：${e.message}`) }
  const m = BLOCK_RE.exec(text)
  if (!m) throw new Error(`方案文档 ${file} 里没有 \`\`\`json 代码块，无法取得可执行用例。请用 wxgame_plan_behavior 重新生成`)
  let plan
  try { plan = JSON.parse(m[1]) } catch (e) { throw new Error(`方案文档 ${file} 里的用例 JSON 不是合法 JSON：${e.message}`) }
  if (!plan || !Array.isArray(plan.cases)) throw new Error(`方案文档 ${file} 的用例 JSON 应为 {name, cases: [...]}`)
  return plan
}

module.exports = { scanUnitTests, buildPlanMd, buildCases, isDraft, parsePlan }
