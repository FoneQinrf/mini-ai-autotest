// 场景：把「前置 → 操作 → 断言」组织成一个 JSON 文件，一次跑完多个用例（不新增依赖，纯 JSON）。
// 文件格式：
//   { name, given?: [步骤], cases: [{ title, given?: [步骤], when: [步骤], then?: [步骤], rerun?: 重跑次数 }] }
// 每个用例的步骤 = 全局 given + 用例 given + when + then，与 wxmp_run_steps 的步骤 DSL 完全一致。
const { validateSteps } = require('./steps')

function loadScenario(file) {
  let text
  try { text = require('fs').readFileSync(file, 'utf8') } catch (e) { throw new Error(`读不到场景文件 ${file}：${e.message}`) }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')) } catch (e) { throw new Error(`场景文件 ${file} 不是合法 JSON（不支持注释）：${e.message}`) }
}

const isSteps = (v) => v === undefined || Array.isArray(v)

// 把场景编译成可执行的用例列表；任何一处写错都整体报错、不执行
// opts.only：只跑标题包含这些关键字的用例；opts.rerun：覆盖用例里的 rerun
function compile(scenario, { only, rerun } = {}) {
  if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) return { errors: ['场景文件顶层应为对象 {name, given, cases}'] }
  const errors = []
  if (!Array.isArray(scenario.cases) || !scenario.cases.length) errors.push('cases 应为非空数组')
  if (!isSteps(scenario.given)) errors.push('顶层 given 应为步骤数组')
  const base = scenario.given || []
  const keys = [].concat(only || []).map(String)
  let skipped = 0
  const cases = []
  for (const c of Array.isArray(scenario.cases) ? scenario.cases : []) {
    const at = `cases[${cases.length + skipped}]`
    if (!c || typeof c !== 'object' || Array.isArray(c)) { errors.push(`${at} 应为对象 {title, given, when, then}`); continue }
    if (typeof c.title !== 'string' || !c.title.trim()) { errors.push(`${at}.title 必填`); continue }
    if (keys.length && !keys.some((k) => c.title.includes(k))) { skipped++; continue }
    const label = `cases「${c.title}」`
    for (const k of ['given', 'when', 'then']) if (!isSteps(c[k])) errors.push(`${label}.${k} 应为步骤数组`)
    if (c.rerun !== undefined && !(Number.isInteger(c.rerun) && c.rerun >= 1 && c.rerun <= 10)) errors.push(`${label}.rerun 应为 1 ~ 10 的整数`)
    const steps = [...base, ...(c.given || []), ...(c.when || []), ...(c.then || [])]
    if (!steps.length) { errors.push(`${label} 没有任何步骤（given / when / then 至少给一个）`); continue }
    errors.push(...validateSteps(steps).map((e) => `${label}：${e}`))
    cases.push({ title: c.title, steps, rerun: rerun || c.rerun || 1 })
  }
  return errors.length ? { errors } : { name: scenario.name || '', cases, all: (scenario.cases || []).length }
}

module.exports = { loadScenario, compile }
