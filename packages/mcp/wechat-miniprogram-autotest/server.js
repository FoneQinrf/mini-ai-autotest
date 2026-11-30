#!/usr/bin/env node
// 微信小程序自动化测试 MCP 服务（stdio，仅模拟器）
// 协议层：官方 SDK（@modelcontextprotocol/sdk）；参数校验：zod；automator 通道：ws；异常回源码行：source-map
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')
const { createHash } = require('crypto')
const net = require('net')
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js')
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js')
const { z } = require('zod')
const { Automator, norm, trim } = require('./lib/automator')
const { SourceMapper } = require('./lib/sourcemap')
const { runSteps, validateSteps, coverage, visit, flushHooks } = require('./lib/steps')
const { writeReport } = require('./lib/report')
const { LongShot } = require('./lib/longshot')
const { JsCoverage, debugVersion, NO_DEBUG_PORT } = require('./lib/jscov')

const SERVER_NAME = 'wechat-miniprogram-autotest-mcp-server'
const SERVER_VERSION = '0.4.0'
const CLI = process.env.WECHAT_DEVTOOLS_CLI || '/Applications/wechatwebdevtools.app/Contents/MacOS/cli'
const DEFAULT_PORT = 9420
const DEFAULT_DEBUG_PORT = 9222 // 开发者工具远程调试端口（JS 覆盖率用）
// 产物目录：环境变量显式指定优先；否则跟随被测工程，写到 <工程>/.wx-autotest/（attach 时确定）
// 隐藏目录方便 git 忽略（与小游戏包保持同一约定）；被安装进 node_modules（npx / npm i）
// 且没解析到工程时，回退写到当前工作目录
const ARTIFACTS_SUBDIR = '.wx-autotest'
let ARTIFACTS_DIR = process.env.WXMP_ARTIFACTS_DIR || path.join(/[\\/]node_modules[\\/]/.test(__dirname) ? process.cwd() : __dirname, 'artifacts')

// 测试产物会污染被测工程的 git 状态：目录未被忽略时自动补一行 .gitignore
function ensureGitIgnore(projectRoot) {
  try {
    const gi = path.join(projectRoot, '.gitignore')
    const entry = ARTIFACTS_SUBDIR + '/'
    // 目录名含点（.wx-autotest），拼进正则前转义，避免 . 匹配任意字符
    const esc = ARTIFACTS_SUBDIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (fs.existsSync(gi)) {
      const txt = fs.readFileSync(gi, 'utf8')
      if (!new RegExp('(^|\\n)\\s*' + esc + '/?\\s*(\\n|$)').test(txt)) {
        fs.appendFileSync(gi, (txt.endsWith('\n') ? '' : '\n') + '\n# AI 自动化测试产物\n' + entry + '\n')
      }
    } else if (fs.existsSync(path.join(projectRoot, '.git'))) {
      fs.writeFileSync(gi, '# AI 自动化测试产物\n' + entry + '\n')
    }
  } catch (e) {
    // .gitignore 只是提示性的，失败不影响测试
  }
}

function applyArtifactsDir(projectRoot) {
  if (process.env.WXMP_ARTIFACTS_DIR || !projectRoot || !fs.existsSync(projectRoot)) return
  const dir = path.join(projectRoot, ARTIFACTS_SUBDIR)
  if (ARTIFACTS_DIR === dir) return
  ARTIFACTS_DIR = dir
  try { fs.mkdirSync(ARTIFACTS_DIR, { recursive: true }) } catch (e) {}
  ensureGitIgnore(projectRoot)
}
const LIMIT = 25000      // 单次工具返回的字符上限
const MAX_STEPS = 200    // wxmp_run_steps 单批步骤数上限
const MAX_RECORDS = 2000 // 会话内异常 / 日志条数上限（超出丢最旧的）
const TRUNC_NOTE = '输出超过 25000 字符上限，已精简（去掉明细字段，只保留部分条目）。需要完整内容请缩小范围（分页、拆小批次），或用 wxmp_generate_report 生成报告后查看文件。'

// ---------- 项目识别 ----------
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch (e) { return null } }
const exists = (...p) => fs.existsSync(path.join(...p))

// 源码根：从小程序产物往上找同时有 package.json 与 src 的目录（读源码片段、解析 .map 用）
function findSrcRoot(mpRoot) {
  let d = mpRoot
  for (let i = 0; i < 6; i++) {
    if (exists(d, 'package.json') && exists(d, 'src')) return d
    const up = path.dirname(d)
    if (up === d) break
    d = up
  }
  return path.dirname(mpRoot)
}

// 接受源码目录（Taro / uni-app 根目录）或产物目录
function resolveProject(input) {
  const base = path.resolve(String(input || '').replace(/^~(?=$|\/)/, process.env.HOME))
  const cands = [base, path.join(base, 'dist/build/mp-weixin'), path.join(base, 'dist/dev/mp-weixin'), path.join(base, 'dist'), path.join(base, 'miniprogram')]
  const ideProject = cands.find((c) => exists(c, 'project.config.json'))
  if (!ideProject) throw new Error(`在 ${base} 及常见产物目录（dist、dist/build/mp-weixin…）下没找到 project.config.json。请先构建，并传入源码根目录或产物目录`)
  const pc = readJson(path.join(ideProject, 'project.config.json')) || {}
  let mpRoot = pc.miniprogramRoot ? path.resolve(ideProject, pc.miniprogramRoot) : ideProject
  if (!exists(mpRoot, 'app.json')) mpRoot = cands.find((c) => exists(c, 'app.json')) || mpRoot
  if (!exists(mpRoot, 'app.json')) throw new Error(`产物目录 ${mpRoot} 下没有 app.json，请先构建小程序`)
  const framework = exists(mpRoot, 'base.wxml') || exists(mpRoot, 'taro.js') ? 'taro'
    : exists(mpRoot, 'app.js') && exists(mpRoot, 'common/vendor.js') ? 'uni-app' : 'native'
  return { projectRoot: base, ideProject, mpRoot, srcRoot: findSrcRoot(mpRoot), framework }
}

function appPages(mpRoot) {
  const app = readJson(path.join(mpRoot, 'app.json')) || {}
  const pages = [...(app.pages || [])]
  for (const sp of [...(app.subPackages || []), ...(app.subpackages || [])]) for (const p of sp.pages || []) pages.push(norm(sp.root) + '/' + norm(p))
  return { pages: [...new Set(pages.map(norm))], tabs: (((app.tabBar || {}).list) || []).map((t) => norm(t.pagePath)), entry: norm(app.pages && app.pages[0]) }
}

// ---------- 开发者工具 CLI ----------
function cli(args, timeoutMs) {
  return new Promise((res, rej) => {
    let out = ''
    let c
    try { c = spawn(CLI, args) } catch (e) { rej(new Error('无法启动微信开发者工具 CLI: ' + e.message)); return }
    const timer = setTimeout(() => { try { c.kill() } catch (e) { /* 忽略 */ } rej(new Error(`cli ${args[0]} 超时（${timeoutMs}ms）。请确认微信开发者工具已安装、已登录，且「设置 → 安全设置 → 服务端口」已开启。\n${out}`)) }, timeoutMs)
    const collect = (d) => { out += d }
    c.stdout.on('data', collect)
    c.stderr.on('data', collect)
    c.on('error', (e) => { clearTimeout(timer); rej(new Error('无法启动微信开发者工具 CLI: ' + e.message)) })
    c.on('close', (code) => { clearTimeout(timer); code === 0 ? res(out) : rej(new Error(`cli ${args.join(' ')} 失败（退出码 ${code}）\n${out}`)) })
  })
}

// ---------- 会话与状态 ----------
let S = null // { ideProject, mpRoot, srcRoot, framework, port, pages, tabs, entry, auto, mapper, jsCoverage?, coverageError? }
let state = null // 跨多次 wxmp_run_steps 累积；生成报告不清空，只有 reset_session{clearRecords} 清空

function newState() {
  return { cases: [], exceptions: [], logs: [], seq: 0, cov: { pages: new Set(), elements: new Map(), unselectable: new Set(), lastPageId: null } }
}
function clearRecords() { state.cases = []; state.exceptions = []; state.logs = [] }
function ctxOf() {
  return { artifactsDir: ARTIFACTS_DIR, shotsDir: path.join(ARTIFACTS_DIR, 'shots'), auto: S.auto, mapper: S.mapper, appPages: S.pages, runSeq: ++state.seq, jsCoverage: !!S.jsCoverage, ...state.cov }
}
// 把通道里攒着的异常 / 日志收进会话记录（钩子里攒的异步异常也在这里取出）
async function absorbLogs() {
  await flushHooks(S.auto)
  const logs = S.auto.logs.splice(0, S.auto.logs.length)
  const errs = S.auto.errors.splice(0, S.auto.errors.length)
  for (const e of errs) state.exceptions.push(S.mapper ? S.mapper.resolve(e) : e)
  // 框架会把未处理异常再 console.error 一遍（带 MiniProgramError 头）：已作为异常记录，不重复当日志
  const seen = (l) => l.type === 'error' && state.exceptions.some((e) => e.message && e.message.length > 4 && l.text.indexOf(e.message) > -1)
  for (const l of logs) if (!seen(l)) state.logs.push(l)
  if (state.exceptions.length > MAX_RECORDS) state.exceptions.splice(0, state.exceptions.length - MAX_RECORDS)
  if (state.logs.length > MAX_RECORDS) state.logs.splice(0, state.logs.length - MAX_RECORDS)
}

async function open(auto) {
  await auto.waitApp(60000) // 开发者工具冷启动 + 首次编译可能要几十秒
  await auto.initHooks()
  await auto.callFunction('function (t) { getApp().__wxmpOwner = t; return t }', [ownerToken(S.ideProject)])
  await auto.adoptMocks() // 之前的服务进程留下的 mock：登记回来，restoreAll 才能恢复干净
  S.auto = auto
  S.mapper = new SourceMapper({ miniprogramRoot: S.mpRoot, projectRoot: S.srcRoot })
  const ctx = ctxOf()
  await visit(ctx).catch(() => null)
}

async function launch() {
  await cli(['auto', '--project', S.ideProject, '--auto-port', String(S.port)], 120000)
  const auto = new Automator()
  await auto.connect(S.port, 60000)
  return auto
}

// 等逻辑层被拦到并开上覆盖率；拦不到就关掉覆盖率、会话照常可用（返回里说明）
async function armCoverage() {
  const js = S.jsCoverage
  if (!js) return
  try { await js.waitLogic(90000); S.coverageError = null } catch (e) { js.close(); S.jsCoverage = null; S.coverageError = e.message }
}

async function recover() {
  if (S.auto) { try { S.auto.close() } catch (e) { /* 忽略 */ } }
  // 重建前先把已有的覆盖率数据收走（auto-attach 一直挂着，新逻辑层一出现就会重新开始统计）
  if (S.jsCoverage) await S.jsCoverage.snapshot().catch(() => null)
  await closeProject(S.ideProject, S.port)
  if (S.jsCoverage) await S.jsCoverage.waitProjectGone().catch(() => null)
  const auto = await launch()
  await armCoverage()
  await open(auto)
  state.cov.lastPageId = null
  await absorbLogs()
}

// 结束会话：断开通道与调试连接，再关项目窗口
async function shutdown(prev) {
  try { prev.auto && prev.auto.close() } catch (e) { /* 忽略 */ }
  if (prev.jsCoverage) prev.jsCoverage.close()
  S = null
  await closeProject(prev.ideProject, prev.port)
}

function portOpen(port) {
  return new Promise((res) => {
    const s = net.connect(port, '127.0.0.1')
    s.once('connect', () => { s.destroy(); res(true) })
    s.once('error', () => res(false))
    s.setTimeout(800, () => { s.destroy(); res(false) })
  })
}

// 关窗是异步的：必须等端口真正释放再重开，否则 cli auto 会接回还没关掉的应用实例（mock、页面状态残留）
async function closeProject(ideProject, port) {
  await cli(['close', '--project', ideProject], 30000).catch(() => null)
  const t0 = Date.now()
  while (port && Date.now() - t0 < 10000 && (await portOpen(port))) await new Promise((r) => setTimeout(r, 300))
}

// 活着的端口不一定是本项目（不同项目页面清单可能相同，关窗后端口还会残留一会儿）。
// 启动时向小程序注入项目令牌（项目路径哈希），复用前读回校验；对不上就重开
const ownerToken = (ideProject) => 'wxmp:' + createHash('sha1').update(ideProject).digest('hex').slice(0, 12)
// 注意 App.callFunction 的 result 是函数返回值的原样（不是参数数组）
const readOwner = (auto) => auto.callFunction('function () { var a = getApp(); return (a && a.__wxmpOwner) || null }').catch(() => null)

async function aliveAndOwned(port, ideProject) {
  const auto = new Automator()
  try {
    await auto.connect(port, 3000)
    await auto.send('Tool.getInfo', {}, 3000)
    // 让页面栈就绪（应用可能刚启动）
    for (let i = 0; i < 20 && !(await auto.stack().catch(() => [])).length; i++) await new Promise((r) => setTimeout(r, 500))
    if ((await readOwner(auto)) !== ownerToken(ideProject)) { auto.close(); return null }
    return auto
  } catch (e) { auto.close(); return null }
}

// 需要一个已连接且活着的项目（要操作小程序的工具）
function ensure() {
  if (!S || !S.auto) throw new Error('尚未连接小程序，请先调用 wxmp_attach_project {project}')
  if (S.auto.dead) throw new Error('会话已失效，请调用 wxmp_attach_project 重新连接，然后从头执行用例')
}
// 只需要已有会话（读记录，不操作小程序）
function requireSession() {
  if (!S) throw new Error('还没有会话记录，请先调用 wxmp_attach_project {project}')
}

// 卡死后自动重开；返回 true 表示发生过重开
async function recovered() {
  if (!S.auto.dead) return false
  await recover()
  return true
}

// locate() 的结果：source = 展示用源码路径，line = 源码行，bundleLine = 产物行；没有 .map 时 source 为空
const briefExc = (e) => ({
  kind: e.kinds ? e.kinds.join('+') : e.kind, message: e.message, repeats: e.repeats > 1 ? e.repeats : undefined, expected: e.expected || undefined,
  source: e.source && e.source.source ? {
    file: e.source.source, line: e.source.line, approx: e.source.approx || undefined, candidates: e.source.candidates > 1 ? e.source.candidates : undefined,
    bundle: e.source.bundle + ':' + e.source.bundleLine,
    code: trim(e.source.snippet && e.source.snippet.lines.find((l) => l.hit).text, 160)
  } : null
})

async function afterRun(result, ctx) {
  await absorbLogs()
  if (await recovered()) { result.recovered = true; result.note = '执行中页面通道卡死，已自动重开项目；页面状态与 mock 已丢失，请从用例开头重新执行' }
  result.coverage = coverage(ctx)
  return result
}

// ---------- 步骤 DSL（写进 wxmp_run_steps 的描述） ----------
const STEP_FIELDS = `steps 每项 {action, ...参数}。通用字段：expectException: true（本步预期抛异常，只记录不判失败）、screenshot: true（通过时也截图）。
- navigate {method?: navigateTo|redirectTo|reLaunch|switchTab|navigateBack, url}  导航并等页面就绪（自动校验页面栈；除 navigateBack 外 url 必填）
- tap {selector, settleMs?}  点击；若触发跳转自动等新页面就绪
- input {selector, value}  仅 input/textarea
- switch {selector}  仅 switch
- trigger {selector, type?: change, detail?}  picker/radio-group/checkbox-group 等
- slide {selector, value}  仅 slider
- back / wait {ms≤30000} / waitFor {selector, timeout?: 8000, gone?: true}（接口返回后才渲染的节点必加）
- assertText {selector, contains|equals|matches|missing|notEmpty 五选一}  断言渲染文本（推荐）
- assertExists {selector} / assertMissing {selector} / assertPage {path} / assertStorage {key, equals?}
- assertMockCalled {method, contains?: string, times?: number}  断言被 mock 的 wx API 的调用
- mock {method, result|reject|function 三选一, delay?} / restore {method} / restoreAll
- callFunction {fn, args?}  在小程序里执行 JS。uni-app 可用 getCurrentPages().pop().$vm 访问页面实例
- callWx {method, args?} / setStorage {key, value}
- screenshot {name?}
参数写错（未知字段、缺必填、类型不对）整批不执行并逐条报错。选择器只支持 #id、.class、标签；[data-*] 与复杂 xpath 不可用。
任何步骤出现未预期的页面异常都会判 FAIL。
⚠ callFunction 与 mock.function 会在小程序里执行传入的任意 JS（任意代码执行风险），只对可信代码使用。`

// ---------- zod 基础 ----------
const B = z.boolean(), N = z.number(), STR = z.string()
const FORMAT = z.enum(['markdown', 'json']).optional().describe('输出格式，默认 markdown；需要程序处理时传 json')
const LIMIT_PARAM = z.number().int().min(1).max(200).optional().describe('每页条数，默认 50，最大 200')
const OFFSET_PARAM = z.number().int().min(0).optional().describe('偏移量，默认 0；上一页返回 nextOffset')
const TAIL = { truncated: B.optional(), note: STR.optional() }
const StepOut = z.object({
  i: N, action: STR, target: STR, status: z.enum(['PASS', 'FAIL', 'ERROR']), message: STR.optional(), hint: STR.optional(),
  detail: z.unknown().optional(), screenshot: STR.optional(), ms: N, exceptions: z.array(z.unknown()).optional()
})
const RunOut = {
  ok: B, title: STR, summary: z.object({ steps: N, passed: N, failed: N }), steps: z.array(StepOut), coverage: z.unknown().optional(),
  cancelled: B.optional(), timedOut: B.optional(), recovered: B.optional(), ...TAIL
}
const PageOut = { total: N, limit: N, offset: N, hasMore: B, nextOffset: N.nullable(), items: z.array(z.unknown()) }

// 分页
function paginate(list, limit, offset) {
  const l = Math.max(1, Math.min(limit, 200)), o = Math.max(0, offset)
  const items = list.slice(o, o + l)
  return { total: list.length, limit: l, offset: o, hasMore: o + l < list.length, nextOffset: o + l < list.length ? o + l : null, items }
}

// ---------- Markdown 渲染 ----------
const cell = (v, n = 200) => trim(v === undefined || v === null || v === '' ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v), n).replace(/\|/g, '\\|').replace(/\s+/g, ' ')
const covLine = (c) => (c ? `访问覆盖率：页面 ${c.pages.visited}/${c.pages.defined} · 元素 ${c.elements.touched}/${c.elements.reachable}${c.elements.pct === null ? '' : `（${c.elements.pct}%，仅统计已访问页面上可定位的元素）`}` : '')

function mdRun(r) {
  const head = [`**${r.title}** — ${r.summary.steps} 步 · 通过 ${r.summary.passed} · 失败 ${r.summary.failed}`]
  if (r.cancelled) head.push('已取消')
  if (r.timedOut) head.push('超出总超时')
  if (r.recovered) head.push('执行中重开过项目')
  const lines = [head.join(' · '), '', '| # | action | 目标 | 状态 | 说明 |', '|---|---|---|---|---|']
  for (const s of r.steps) {
    const exc = (s.exceptions || []).map((e) => `${e.expected ? '(预期) ' : ''}${e.message}${e.source ? ` @ ${e.source.file}:${e.source.line}` : ''}`).join('; ')
    const note = [s.message || s.detail || '', exc ? `异常: ${exc}` : '', s.hint ? `提示: ${s.hint}` : ''].filter(Boolean).join(' · ')
    lines.push(`| ${s.i} | ${s.action} | ${cell(s.target, 40)} | ${s.status} | ${cell(note, 400)} |`)
  }
  if (r.pagesChecked) lines.push('', `巡检页面（${r.pagesChecked.length}）：${r.pagesChecked.join('、')}`)
  const cov = covLine(r.coverage)
  if (cov) lines.push('', cov)
  const shots = r.steps.filter((s) => s.screenshot).map((s) => s.screenshot)
  if (shots.length) lines.push('', `截图（相对 artifacts 目录）：${shots.slice(0, 20).join('、')}${shots.length > 20 ? ` 等 ${shots.length} 张` : ''}`)
  if (r.note) lines.push('', `> ${r.note}`)
  return lines.join('\n')
}

function mdExceptions(r) {
  const e = r.exceptions, l = r.logs
  if (!e.items.length && !l.items.length) return '本次会话没有异常，也没有 warn/error 日志。'
  const out = [`**异常 ${e.total} 条**（显示 ${e.items.length} 条${e.hasMore ? `，还有更多，下一页 offset=${e.nextOffset}` : ''}）`]
  for (const x of e.items) out.push(`- [${x.kind}] ${x.message}${x.repeats ? ` ×${x.repeats}` : ''}${x.expected ? '（预期内）' : ''}${x.source ? ` — ${x.source.file}:${x.source.line}${x.source.approx ? '（前缀匹配，仅供参考）' : ''}\n  \`${x.source.code || ''}\`` : '（未映射到源码）'}`)
  if (l.items.length) {
    out.push('', `**warn/error 日志 ${l.total} 条**（显示 ${l.items.length} 条${l.hasMore ? `，还有更多，下一页 offset=${l.nextOffset}` : ''}）`)
    for (const x of l.items) out.push(`- [${x.type}] ${x.text}${x.repeats ? ` ×${x.repeats}` : ''}`)
  }
  if (r.expectedHidden) out.push('', `另有 ${r.expectedHidden} 条 expectException 标记为预期内的异常未列出（includeExpected: true 可查看）。`)
  if (r.note) out.push('', `> ${r.note}`)
  return out.join('\n')
}

function mdInspect(r) {
  if (r.selector) return `当前页面 ${r.path} · 元素 ${r.selector}：\n${JSON.stringify(r.element, null, 1)}`
  const lines = [`当前页面 ${r.path} · 可交互元素 ${r.total} 个（显示 ${r.items.length}${r.hasMore ? `，下一页 offset=${r.nextOffset}` : ''}）`, '', '| 标签 | 选择器 | 文本 | placeholder | 类型 |', '|---|---|---|---|---|']
  for (const x of r.items) lines.push(`| ${x.tag} | ${cell(x.selector || '(无 id/class，无法定位)', 60)} | ${cell(x.text)} | ${cell(x.placeholder, 40)} | ${cell(x.type, 20)} |`)
  lines.push('', '选择器只支持 #id、.class、标签；接口返回后才出现的元素要等渲染后再查。')
  if (r.note) lines.push('', `> ${r.note}`)
  return lines.join('\n')
}

function mdReport(r) {
  const s = r.summary
  const lines = [`**${r.title}**`, '', `- HTML：${r.htmlFile}`, `- JUnit：${r.junitFile}`, `- 步骤 ${s.steps} · 通过 ${s.passed} · 失败 ${s.failed} · 异常 ${s.exceptions} · 耗时 ${(s.ms / 1000).toFixed(1)}s`]
  const cov = covLine(s.coverage)
  if (cov) lines.push(`- ${cov}`)
  if (s.jsCoverage) lines.push(mdJsCoverage(s.jsCoverage))
  if (s.jsCoverageError) lines.push(`- ⚠ JS 覆盖率统计失败：${s.jsCoverageError}`)
  lines.push(`- 用例与异常记录${r.recordsCleared ? '已清空' : '仍保留，可继续执行后再次生成'}`)
  if (r.note) lines.push('', `> ${r.note}`)
  return lines.join('\n')
}

function mdJsCoverage(js) {
  const t = js.totals
  const skipped = [js.skipped.dependencies && `依赖文件 ${js.skipped.dependencies} 个`, js.skipped.generated && `产物胶水代码 ${js.skipped.generated} 个`, js.skipped.unresolved && `对不上磁盘的虚拟模块 ${js.skipped.unresolved} 个`].filter(Boolean).join('、')
  const lines = [`JS 覆盖率（V8 精确覆盖率，${js.fromStart ? '自启动累计' : '自开启统计时起'}）：行 ${t.lines.pct}%（${t.lines.covered}/${t.lines.total}） · 分支 ${t.branches.pct}% · 函数 ${t.functions.pct}%（业务文件 ${js.files.length} 个${skipped ? `；${skipped}未列出` : ''}）`,
    `  istanbul HTML：${js.artifacts.html} · lcov：${js.artifacts.lcov}`, '', '| 文件 | 行 | 分支 | 函数 | 未覆盖行 |', '|---|---|---|---|---|']
  for (const f of js.files.slice(0, 40)) lines.push(`| ${f.file} | ${f.lines.covered}/${f.lines.total}（${f.lines.pct}%） | ${f.branches.covered}/${f.branches.total}（${f.branches.pct}%） | ${f.functions.covered}/${f.functions.total}（${f.functions.pct}%） | ${f.uncoveredLines || '-'} |`)
  if (js.files.length > 40) lines.push('', `其余 ${js.files.length - 40} 个文件见 istanbul HTML`)
  if (js.rebuilds) lines.push('', `> 执行中逻辑层重建过 ${js.rebuilds} 次，重建前的数据已并入（取并集）`)
  return lines.join('\n')
}

// 精简版：超出上限时用（去掉明细与清单，只留结论性字段）
const covBrief = (c) => (c ? { pages: { defined: c.pages.defined, visited: c.pages.visited }, elements: { reachable: c.elements.reachable, touched: c.elements.touched, pct: c.elements.pct }, note: c.note } : undefined)
const jsBrief = (js) => (js ? { ...js, files: js.files.slice(0, 15).map((f) => ({ file: f.file, lines: f.lines.pct + '%', branches: f.branches.pct + '%', functions: f.functions.pct + '%', uncoveredLines: f.uncoveredLines })) } : undefined)
const shrinkReport = (r) => ({ ...r, summary: { ...r.summary, coverage: covBrief(r.summary.coverage), jsCoverage: jsBrief(r.summary.jsCoverage) } })
const shrinkRun = (r) => ({
  ok: r.ok, title: r.title, summary: r.summary, coverage: covBrief(r.coverage),
  steps: r.steps.map((s) => ({ i: s.i, action: s.action, target: s.target, status: s.status, message: s.message })),
  cancelled: r.cancelled, timedOut: r.timedOut, recovered: r.recovered, pagesChecked: r.pagesChecked
})
const shrinkPage = (p, n, map) => ({ ...p, items: p.items.slice(0, n).map(map) })
const shrinkExceptions = (r) => ({
  ...r,
  exceptions: shrinkPage(r.exceptions, 30, (e) => ({ ...e, source: e.source ? { file: e.source.file, line: e.source.line } : null })),
  logs: shrinkPage(r.logs, 30, (x) => ({ type: x.type, text: trim(x.text, 120) }))
})
const shrinkInspect = (r) => (r.selector ? r : shrinkPage(r, 30, (x) => ({ tag: x.tag, selector: x.selector, text: x.text })))

// ---------- 工具 ----------
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
// 默认：会改动小程序状态（页面、storage、mock）；openWorldHint 恒为 false（只连本机模拟器）
const RW = (o = {}) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...o })

const stepErrMsg = (errs) => '步骤参数有误，未执行任何步骤：\n' + errs.map((e) => '- ' + e).join('\n')

async function runCase({ title, steps, input, stopOnFail, timeoutMs }, extra) {
  ensure()
  const ctx = ctxOf()
  // 取消信号 = 客户端取消 或 总超时，二者任一触发都中止后续步骤
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error(`已达到总超时 ${timeoutMs}ms`)), timeoutMs)
  ctx.signal = extra && extra.signal ? AbortSignal.any([extra.signal, ctrl.signal]) : ctrl.signal
  S.auto.signal = ctx.signal
  const token = extra && extra._meta && extra._meta.progressToken
  const onProgress = token === undefined ? null : (done, total, r) => extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, total, message: `${r.i}. ${r.action} ${r.target} -> ${r.status}` } })
  let result
  try {
    const list = await runSteps(S.auto, ctx, steps, { stopOnFail, onProgress })
    // 被用户取消的用例没有结论：记录下来但报告不计入通过 / 失败
    const cancelled = !!(extra && extra.signal && extra.signal.aborted)
    state.cases.push({ title, at: Date.now(), steps: list, input: input || steps, cancelled })
    result = {
      ok: list.every((s) => s.status === 'PASS'), title,
      summary: { steps: list.length, passed: list.filter((s) => s.status === 'PASS').length, failed: list.filter((s) => s.status !== 'PASS').length },
      steps: list.map((s) => ({
        i: s.i, action: s.action, target: s.target, status: s.status, message: s.message, hint: s.hint, detail: s.detail, screenshot: s.screenshot, ms: s.ms,
        exceptions: (s.exceptions || []).map(briefExc)
      })),
      cancelled, timedOut: ctrl.signal.aborted
    }
  } finally { clearTimeout(timer); S.auto.signal = null }
  return afterRun(result, ctx)
}

const TOOLS = [
  {
    name: 'wxmp_attach_project',
    title: '连接小程序项目',
    description: '连接微信小程序并启动自动化会话（仅开发者工具模拟器）。传入源码根目录（Taro / uni-app）或构建产物目录，自动识别框架、读取 app.json 页面清单，并通过开发者工具 CLI 以自动化模式打开项目。project 与当前会话相同时复用；不同则关闭当前项目（未出报告的记录会丢失）。必须是每个测试流程的第一个调用。coverage: true 开启 JS 精确覆盖率（行/分支/函数，从启动开始统计，wxmp_generate_report 时输出；需要开发者工具以 --remote-debugging-port 启动，开启时会关闭并重开项目）。',
    annotations: RW({ destructiveHint: true, idempotentHint: true }),
    input: {
      project: z.string().min(1).describe('小程序源码根目录或产物目录的绝对路径，如 /work/mini-app'),
      port: z.number().int().min(1024).max(65535).optional().describe('自动化端口，默认 9420'),
      coverage: B.optional().describe('开启 JS 精确覆盖率（V8 Profiler，自启动累计），默认 false'),
      debugPort: z.number().int().min(1024).max(65535).optional().describe('开发者工具远程调试端口，默认 9222（仅 coverage: true 时使用）'),
      format: FORMAT
    },
    output: {
      ok: B, project: STR, miniprogramRoot: STR, sourceRoot: STR, framework: STR, port: N, pages: z.array(STR), tabs: z.array(STR), entry: STR,
      sourcemap: z.unknown().optional(), mocked: z.array(STR), reused: B, page: STR, artifactsDir: STR.optional().describe('测试产物目录（截图/报告/覆盖率），默认 <被测工程>/.wx-autotest/'),
      jsCoverage: B.optional().describe('JS 精确覆盖率是否已开启'), coverageError: STR.optional(), ...TAIL
    },
    handler: async (a) => {
      const want = resolveProject(a.project)
      applyArtifactsDir(want.projectRoot)
      const port = a.port || (S && S.port) || DEFAULT_PORT
      const debugPort = a.debugPort || DEFAULT_DEBUG_PORT
      if (S && S.ideProject === want.ideProject && port === S.port && !S.auto.dead && !!S.jsCoverage === !!a.coverage) {
        await visit(ctxOf()).catch(() => null)
        await absorbLogs().catch(() => null)
        return sessionInfo({ reused: true })
      }
      // 调试端口不通时先报错，不动现有会话
      if (a.coverage && !(await debugVersion(debugPort))) throw new Error(NO_DEBUG_PORT(debugPort))
      if (S) await shutdown(S)
      const app = appPages(want.mpRoot)
      S = { ...want, port, ...app, auto: null, mapper: null, jsCoverage: null, coverageError: null }
      state = newState()
      let auto, reused = false
      if (a.coverage) {
        // 要「从启动开始统计」：先挂上 auto-attach，再关窗重开（cli auto 重跑、⌘B 都不会让业务 bundle 重新执行）
        const js = new JsCoverage({ port: debugPort, ideProject: S.ideProject, log: (m) => process.stderr.write('[jscov] ' + m + '\n') })
        try { await js.connect() } catch (e) { S = null; throw e }
        S.jsCoverage = js
        await closeProject(S.ideProject, port)
        await js.waitProjectGone()
        await new Promise((r) => setTimeout(r, 5000)) // 关窗后立刻重开很慢
        auto = await launch()
        await armCoverage()
      } else {
        auto = await aliveAndOwned(port, S.ideProject)
        reused = !!auto
        if (!auto) { await closeProject(S.ideProject, port); auto = await launch() }
      }
      await open(auto)
      await absorbLogs()
      return sessionInfo({ reused })
    },
    markdown: (r) => {
      const sm = r.sourcemap || {}
      const lines = [`**已连接** ${r.project}`, '', `- 框架：${r.framework} · 产物：${r.miniprogramRoot} · 端口 ${r.port} · ${r.reused ? '复用已有会话' : '新开会话'}`, `- 当前页面：${r.page}`, `- 产物目录：${r.artifactsDir}`, `- 页面 ${r.pages.length} 个：${r.pages.join('、')}`, `- tabBar：${r.tabs.join('、') || '无'} · 入口 ${r.entry}`]
      if (!sm.available) lines.push(`- ⚠ ${sm.note}`)
      if (r.jsCoverage) lines.push('- JS 精确覆盖率：已开启（自启动累计），wxmp_generate_report 时输出')
      if (r.coverageError) lines.push(`- ⚠ JS 覆盖率未能开启：${r.coverageError}`)
      if (r.mocked.length) lines.push(`- 生效中的 mock：${r.mocked.join('、')}`)
      if (r.note) lines.push('', `> ${r.note}`)
      return lines.join('\n')
    },
    shrink: (r) => ({ ...r, pages: r.pages.slice(0, 50), tabs: r.tabs.slice(0, 20), note: (r.note ? r.note + ' ' : '') + '页面清单过长，只显示前 50 个' }),
  },
  {
    name: 'wxmp_inspect_page',
    title: '查看页面元素',
    description: '列出当前页面上的可交互元素（标签、可用选择器、文本、placeholder），用于写选择器和探索页面，写用例前先调用。传 selector 则返回单个元素的属性。结果分页（limit / offset）。',
    annotations: RO,
    input: { selector: STR.optional().describe('只看这个元素，如 "#submit"、".item-title"'), limit: LIMIT_PARAM, offset: OFFSET_PARAM, format: FORMAT },
    output: { path: STR, selector: STR.optional(), element: z.unknown().optional(), ...PageOut, ...TAIL },
    handler: async (a) => {
      ensure()
      try {
        if (a.selector) {
          const el = await S.auto.read(a.selector)
          return { path: el.path, selector: a.selector, element: el, ...paginate([el], 1, 0) }
        }
        const info = await S.auto.inspect()
        const items = info.elements.map(({ tag, selector, keys, text, placeholder, value, type, top }) => ({ tag, selector, keys, text, placeholder, value, type, top }))
        return { path: info.path, ...paginate(items, a.limit ?? 50, a.offset ?? 0) }
      } finally { await absorbLogs().catch(() => null); await recovered().catch(() => null) }
    },
    markdown: mdInspect,
    shrink: shrinkInspect,
  },
  {
    name: 'wxmp_run_steps',
    title: '批量执行测试步骤',
    description: '核心工具：按顺序批量执行测试步骤，每步给出 PASS/FAIL、实际值、异常与截图证据，结果计入会话记录与最终报告。步骤参数在执行前全量校验，写错则整批不执行。断言失败默认继续执行后续步骤（失败步骤自动截图）。单批最多 200 步、默认总超时 5 分钟，更长的用例拆成多批。\n\n' + STEP_FIELDS,
    annotations: RW(),
    input: {
      title: z.string().min(1).describe('用例名，写入报告'),
      steps: z.array(z.looseObject({ action: z.string().min(1) })).min(1).max(MAX_STEPS).describe('步骤数组，每项 {action, ...参数}'),
      stopOnFail: B.optional().describe('失败即停止后续步骤，默认 false'),
      timeoutMs: z.number().int().min(1000).max(1800000).optional().describe('整批步骤的总超时（毫秒），默认 300000'),
      format: FORMAT
    },
    output: RunOut,
    handler: async (a, extra) => {
      const errs = validateSteps(a.steps)
      if (errs.length) throw new Error(stepErrMsg(errs))
      return runCase({ title: a.title, steps: a.steps, stopOnFail: !!a.stopOnFail, timeoutMs: a.timeoutMs ?? 300000 }, extra)
    },
    markdown: mdRun,
    shrink: shrinkRun,
  },
  {
    name: 'wxmp_smoke_pages',
    title: '逐页冒烟巡检',
    description: '冒烟：逐个打开 app.json 里声明的页面（含分包），等待渲染、截图、检查是否抛异常，并统计页面访问覆盖率。需要参数的页面用 pageParams 补齐。依赖接口的页面请先用 wxmp_run_steps mock request（mock 在会话内持续生效），否则会因 request:fail 判 FAIL。',
    annotations: RW(),
    input: {
      title: STR.optional().describe('用例名，默认「页面巡检」'),
      only: z.array(STR).optional().describe('只巡检路径包含这些关键字的页面'),
      pageParams: z.record(STR, STR).optional().describe('页面 query，如 {"pages/detail/index": "id=42"}'),
      format: FORMAT
    },
    output: { ...RunOut, pagesChecked: z.array(STR) },
    handler: async (a, extra) => {
      ensure()
      const params = a.pageParams || {}
      let pages = S.pages
      if (a.only && a.only.length) pages = pages.filter((p) => a.only.some((k) => p.includes(k)))
      if (!pages.length) throw new Error('没有匹配的页面。可用页面见 wxmp_attach_project 返回的 pages')
      const steps = pages.flatMap((p) => {
        const q = params[p]
        const url = '/' + p + (q ? (q.startsWith('?') ? '' : '?') + q : '')
        return [
          { action: 'navigate', method: S.tabs.includes(p) ? 'switchTab' : 'reLaunch', url },
          { action: 'wait', ms: 800 },
          { action: 'screenshot', name: 'smoke-' + p.replace(/\//g, '_') }
        ]
      })
      const r = await runCase({ title: a.title || '页面巡检', steps, input: steps, stopOnFail: false, timeoutMs: Math.min(1800000, 60000 + pages.length * 30000) }, extra)
      return { ...r, pagesChecked: pages }
    },
    markdown: mdRun,
    shrink: shrinkRun,
  },
  {
    name: 'wxmp_list_exceptions',
    title: '列出异常与日志',
    description: '列出本次会话以来捕获的异常（同步异常、未处理的 Promise 异常；能映射时给出源码文件、行号与该行代码）以及 warn/error 日志。默认不含用 expectException 标记的预期内异常。分页（limit / offset，分别作用于异常与日志两个列表）。只读，不会清空记录；清空用 wxmp_reset_session {clearRecords: true}。',
    annotations: RO,
    input: { limit: LIMIT_PARAM, offset: OFFSET_PARAM, includeExpected: B.optional().describe('包含 expectException 标记的预期内异常，默认 false'), format: FORMAT },
    output: { sessionAlive: B, unexpected: N, expectedHidden: N, exceptions: z.unknown(), logs: z.unknown(), ...TAIL },
    handler: async (a) => {
      requireSession()
      let note
      try { await absorbLogs(); await recovered() } catch (e) { note = '自动重开项目失败：' + e.message + '。请调用 wxmp_attach_project 重新连接' }
      const all = state.exceptions
      const ex = a.includeExpected ? all : all.filter((e) => !e.expected)
      if (S.auto.dead) note = '会话已失效，以上是失效前的记录。继续测试请调用 wxmp_attach_project 重新连接'
      return {
        sessionAlive: !S.auto.dead,
        unexpected: all.filter((e) => !e.expected).length,
        expectedHidden: a.includeExpected ? 0 : all.length - ex.length,
        exceptions: paginate(ex.map(briefExc), a.limit ?? 50, a.offset ?? 0),
        logs: paginate(state.logs.map((l) => ({ type: l.type, text: l.text, repeats: l.repeats > 1 ? l.repeats : undefined })), a.limit ?? 50, a.offset ?? 0),
        note
      }
    },
    markdown: mdExceptions,
    shrink: shrinkExceptions,
  },
  {
    name: 'wxmp_generate_report',
    title: '生成测试报告',
    description: '把本次会话的全部用例、异常（含源码位置）、访问覆盖率、JS 精确覆盖率（attach 时 coverage: true 才有）、mock 记录生成单文件 HTML + JUnit 报告。可重复调用：每次生成新文件，默认不清空记录（可继续执行后再次生成）；clearRecords: true 在生成后清空。',
    annotations: RW({ destructiveHint: true }),
    input: {
      title: STR.optional().describe('报告标题，默认「小程序自动化测试报告 · <项目名>」'),
      embedAll: B.optional().describe('通过步骤的截图也内嵌进 HTML，默认只内嵌失败步骤'),
      clearRecords: B.optional().describe('生成后清空用例与异常记录，默认 false'),
      format: FORMAT
    },
    output: { ok: B, title: STR, htmlFile: STR, junitFile: STR, recordsCleared: B, summary: z.unknown(), ...TAIL },
    handler: async (a) => {
      requireSession()
      await absorbLogs()
      const cases = state.cases.filter((c) => !c.cancelled)
      if (!cases.length) throw new Error('还没有任何用例记录（被用户取消的用例不计入）。先执行 wxmp_run_steps / wxmp_smoke_pages；若刚执行过 wxmp_reset_session {clearRecords: true}，记录已被清空')
      const steps = cases.flatMap((c) => c.steps)
      const cov = coverage(ctxOf())
      const summary = {
        steps: steps.length, passed: steps.filter((s) => s.status === 'PASS').length, failed: steps.filter((s) => s.status !== 'PASS').length,
        exceptions: state.exceptions.filter((e) => !e.expected).length, expectedExceptions: state.exceptions.filter((e) => e.expected).length, ms: steps.reduce((n, s) => n + (s.ms || 0), 0), coverage: cov
      }
      if (S.jsCoverage) {
        // 取数会清零 V8 计数：这里取一次，与之前取过的按 max 合并（多次生成报告 = 累计并集）
        try { summary.jsCoverage = await S.jsCoverage.collect({ srcRoot: S.srcRoot, mpRoot: S.mpRoot, artifactsDir: ARTIFACTS_DIR, mapFileFor: (f) => S.mapper.mapFileFor(f) }) }
        catch (e) { summary.jsCoverageError = e.message }
      }
      const calls = await S.auto.mockCalls().catch(() => [])
      const mocks = [...S.auto.mocks.entries()].map(([method, spec]) => {
        const mine = calls.filter((c) => c.method === method)
        const briefSpec = spec.function ? 'function' : JSON.stringify(spec.reject !== undefined ? { reject: spec.reject } : { result: spec.result, delay: spec.delay })
        return { method, spec: briefSpec, calls: mine.length, lastArgs: mine.length ? trim(JSON.stringify(mine[mine.length - 1].args), 200) : '' }
      })
      const title = a.title || `小程序自动化测试报告 · ${path.basename(S.srcRoot)}`
      const files = writeReport({
        title, serverName: SERVER_NAME, target: S.srcRoot, framework: S.framework, mode: '模拟器', at: Date.now(), cases, exceptions: state.exceptions, expectedExceptions: summary.expectedExceptions,
        logs: state.logs, mocks, summary, artifactsDir: ARTIFACTS_DIR, embedAll: !!a.embedAll,
        mapperNote: S.mapper.available ? null : '产物里没有 .map'
      }, path.join(ARTIFACTS_DIR, 'reports'))
      if (a.clearRecords) clearRecords()
      return { ok: summary.failed === 0, title, htmlFile: files.htmlFile, junitFile: files.junitFile, recordsCleared: !!a.clearRecords, summary }
    },
    markdown: mdReport,
    shrink: shrinkReport,
  },
  {
    name: 'wxmp_reset_session',
    title: '恢复测试环境',
    description: '把小程序恢复到干净状态，便于执行下一个用例：还原本工具做过的全部 mock、回到首页（home=false 保留当前页面）。默认不清空用例与异常记录（报告不受影响）；clearRecords: true 才清空记录与 mock 调用记录。',
    annotations: RW({ idempotentHint: true }),
    input: {
      home: B.optional().describe('回到首页，默认 true'),
      clearRecords: B.optional().describe('同时清空用例、异常、日志与 mock 调用记录，默认 false'),
      format: FORMAT
    },
    output: { ok: B, restored: z.array(STR), page: STR.nullable(), recordsCleared: B, ...TAIL },
    handler: async (a) => {
      ensure()
      try {
        await absorbLogs()
        const restored = [...S.auto.mocks.keys()]
        await S.auto.restoreAll()
        let page = null
        if (a.home !== false) { page = norm((await S.auto.navigate('reLaunch', '/' + S.entry)).path); state.cov.lastPageId = null }
        await absorbLogs() // 回首页过程中产生的异常照常记录
        if (a.clearRecords) { clearRecords(); await S.auto.clearMockCalls().catch(() => null) }
        return { ok: true, restored, page, recordsCleared: !!a.clearRecords }
      } finally { await recovered().catch(() => null) }
    },
    markdown: (r) => [`**已恢复**${r.page ? `，当前页面 ${r.page}` : '（保留当前页面）'}`, `- 还原 mock：${r.restored.length ? r.restored.join('、') : '无'}`, `- 用例与异常记录：${r.recordsCleared ? '已清空' : '保留（默认）'}`].join('\n'),
  },
  {
    name: 'wxmp_capture_screenshot',
    title: '截取当前画面',
    description: '截取当前模拟器画面并保存为 PNG（产物目录 shots 下），返回文件路径。fullPage: true 时输出整页长图：把页面渲染层撑到整页高度一次渲染，分段平移截图后确定性拼接；状态栏/导航栏等固定区域不在长图里（纯页面内容）。适合长列表/长页面取证；需要开发者工具以 --remote-debugging-port 启动。适合探索阶段查看当前页面；用例里的截图证据用 wxmp_run_steps 的 screenshot 步骤。',
    annotations: { ...RO, idempotentHint: false },
    input: {
      name: STR.optional().describe('文件名（不含扩展名），默认 shot-<时间戳>；fullPage 默认 long-<时间戳>'),
      fullPage: B.optional().describe('整页长截图（纯页面内容，无状态栏/导航栏）。只覆盖页面级滚动；scroll-view 组件内滚动的内容不在长图里'),
      settleMs: N.optional().describe('fullPage 每段平移后等渲染的毫秒，默认 400；懒加载图多可调大'),
      maxHeight: N.optional().describe('fullPage 页面总高安全上限（CSS px），默认 30000，防超大长图'),
      format: FORMAT
    },
    output: { file: STR, width: N.optional(), height: N.optional(), segments: N.optional(), scrollHeight: N.optional(), viewport: N.optional(), ratio: N.optional(), note: STR.optional(), ...TAIL },
    handler: async (a) => {
      ensure()
      const base = a.name || (a.fullPage ? 'long-' : 'shot-') + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
      const file = path.join(ARTIFACTS_DIR, 'shots', String(base).replace(/[^\w.-]+/g, '_') + '.png')
      try {
        if (a.fullPage) {
          const ls = new LongShot({ auto: S.auto, ideProject: S.ideProject, port: DEFAULT_DEBUG_PORT, log: (m) => process.stderr.write('[longshot] ' + m + '\n') })
          const meta = await ls.capture({ file, settleMs: a.settleMs, maxHeight: a.maxHeight })
          return { file: path.relative(ARTIFACTS_DIR, meta.file), width: meta.width, height: meta.height, segments: meta.segments, scrollHeight: meta.scrollHeight, viewport: meta.viewport, ratio: meta.ratio, note: meta.note }
        }
        fs.mkdirSync(path.dirname(file), { recursive: true })
        await S.auto.screenshot(file)
        return { file: path.relative(ARTIFACTS_DIR, file) }
      } finally { await recovered().catch(() => null) }
    },
    markdown: (r) => r.segments
      ? `整页长截图已保存：${r.file}（${r.width}×${r.height}，${r.segments} 段拼接，页面总高 ${r.scrollHeight}px）`
      : `截图已保存：${r.file}（产物目录下）`,
  },
  {
    name: 'wxmp_close_project',
    title: '关闭项目',
    description: '关闭自动化会话并关闭开发者工具里的项目窗口。测试结束后调用；尚未生成报告的记录会丢失。',
    annotations: RW({ idempotentHint: true }),
    input: { format: FORMAT },
    output: { ok: B, closed: B, note: STR.optional(), ...TAIL },
    handler: async () => {
      if (!S) return { ok: true, closed: false, note: '没有活动会话' }
      await shutdown(S)
      return { ok: true, closed: true }
    },
    markdown: (r) => (r.closed ? '已关闭项目窗口与自动化会话。' : '没有活动会话，无需关闭。'),
  },
]
const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]))
const TOOL_NAMES = TOOLS.map((t) => t.name).join(', ')

async function sessionInfo(extra) {
  const page = norm((await S.auto.top().catch(() => ({ path: '' }))).path)
  return {
    ok: true,
    project: S.ideProject, miniprogramRoot: S.mpRoot, sourceRoot: S.srcRoot, framework: S.framework, port: S.port,
    pages: S.pages, tabs: S.tabs, entry: S.entry,
    sourcemap: { available: S.mapper.available, files: S.mapper.mapCount, note: S.mapper.available ? null : '产物里没有 .map，异常只能给消息。Taro：webpack chain 设 devtool source-map；uni-app：vite.config.js 加强制 sourcemap 的 post 插件并用 --sourcemap 构建' },
    mocked: [...S.auto.mocks.keys()],
    page,
    artifactsDir: ARTIFACTS_DIR,
    jsCoverage: !!S.jsCoverage,
    coverageError: S.coverageError || undefined,
    ...extra
  }
}

// 返回体控制：超过上限先换成精简版并提示，仍超长则硬截断
function deliver(tool, args, result) {
  const render = (o) => (args.format === 'json' ? JSON.stringify(o) : tool.markdown(o))
  let data = result
  let text = render(result)
  if (text.length > LIMIT) {
    data = { ...(tool.shrink ? tool.shrink(result) : result), truncated: true, note: [result.note, TRUNC_NOTE].filter(Boolean).join(' ') }
    text = render(data)
    if (text.length > LIMIT) text = text.slice(0, LIMIT - 30).replace(/\n[^\n]*$/, '') + '\n…[输出超长，已截断]'
  }
  return { content: [{ type: 'text', text }], structuredContent: data }
}

// ---------- MCP（官方 SDK，stdio） ----------
const INSTRUCTIONS =
  '微信小程序自动化测试工具（仅开发者工具模拟器，支持 Taro / uni-app / 原生）。\n' +
  `流程：wxmp_attach_project → wxmp_inspect_page 了解页面元素 → wxmp_run_steps 批量执行（导航/交互/断言，一次下发多步）→ wxmp_list_exceptions 查看异常 → wxmp_generate_report 生成 HTML+JUnit；用例之间用 wxmp_reset_session 恢复环境；结束后 wxmp_close_project。\n` +
  '冒烟用 wxmp_smoke_pages。异常回源码行自动完成（需产物含 sourcemap）。\n' +
  '需要 JS 行/分支/函数覆盖率时，wxmp_attach_project 传 coverage: true（开发者工具需以 --remote-debugging-port=9222 启动），之后 wxmp_generate_report 会带上逐文件覆盖率与 istanbul 报告；只做功能测试不要开。\n' +
  '关键规则：断言只看渲染文本（两个框架都读不到业务状态字段）；接口用 mock 拦截，只 restore 自己 mock 过的 API；页面跳转由工具自动等待就绪；' +
  'uni-app 可用 callFunction 经 getCurrentPages().pop().$vm 直接调页面方法。'

function buildServer() {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS })
  for (const t of TOOLS) {
    server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.input, outputSchema: t.output, annotations: t.annotations }, async (args, extra) => deliver(t, args, await t.handler(args, extra)))
  }
  return server
}

async function start() {
  process.stdin.on('end', () => { if (S && S.auto) { try { S.auto.close() } catch (e) { /* 忽略 */ } } process.exit(0) })
  await buildServer().connect(new StdioServerTransport())
  process.stderr.write(`[miniprogram-autotest] MCP 服务已启动（stdio），工具 ${TOOLS.length} 个\n`)
}

if (require.main === module) start().catch((e) => { process.stderr.write('[miniprogram-autotest] 启动失败: ' + (e && e.stack ? e.stack : e) + '\n'); process.exit(1) })

// 离线 / 端到端测试钩子：与真实路径一致（zod 校验 → handler → 返回体控制），只是不经过 stdio
module.exports = {
  TOOLS, SERVER_NAME, buildServer, deliver, start, LIMIT, MAX_STEPS,
  __test: {
    call: async (name, args, extra) => {
      const t = TOOL_MAP.get(name)
      if (!t) throw new Error('未知工具: ' + name + '，可用: ' + TOOL_NAMES)
      const parsed = z.object(t.input).parse(args || {})
      const r = await deliver(t, parsed, await t.handler(parsed, { signal: undefined, _meta: {}, sendNotification: async () => {}, ...extra }))
      return { text: r.content[0].text, data: r.structuredContent }
    },
    session: () => S, state: () => state, cli, resolveProject, appPages
  }
}
