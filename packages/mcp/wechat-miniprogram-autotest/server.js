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
const { Automator, norm, trim, sleep } = require('./lib/automator')
const { SourceMapper } = require('./lib/sourcemap')
const { runSteps, validateSteps, coverage, visit, flushHooks } = require('./lib/steps')
const { writeReport } = require('./lib/report')
const { LongShot } = require('./lib/longshot')
const { JsCoverage, debugVersion, NO_DEBUG_PORT } = require('./lib/jscov')
const { NetworkEmulator } = require('./lib/network')
const { loadScenario, compile } = require('./lib/scenario')
const behavior = require('./lib/behavior')
const design = require('./lib/design')
const kit = require('./lib/pagekit')
const { toCoverage, summarize } = require('./lib/jscov')

const SERVER_NAME = 'wechat-miniprogram-autotest-mcp-server'
const SERVER_VERSION = '0.7.0'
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
const MAX_RERUN = 10     // rerun 上限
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
  return { artifactsDir: ARTIFACTS_DIR, shotsDir: path.join(ARTIFACTS_DIR, 'shots'), auto: S.auto, mapper: S.mapper, appPages: S.pages, runSeq: ++state.seq, jsCoverage: !!S.jsCoverage, net: S.net, ...state.cov }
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
  if (prev.net) { await prev.net.restore().catch(() => null); prev.net.close() }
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
- 以上五个及 longpress / swipe / waitFor / assertText 可带 text?（文本包含）与 index?（从 0 起）缩小范围：selector 命中多个时先按 text 过滤再取第 index 个
- longpress {selector, duration?: 700}  长按（触发 longpress 事件）
- swipe {selector, direction?: up|down|left|right, distance?: 80, duration?: 300}  从元素中心滑动（派发 touchstart/touchmove/touchend）
- scroll {selector?, x?: 0, y?: 0}  滚动。不带 selector 是页面级滚动；带 selector 滚动该 scroll-view 内部（依赖开发者工具以 --remote-debugging-port 启动）
- network {mode: online|offline|throttle|block, latencyMs?, downloadKbps?, uploadKbps?, block?}  网络模拟（真实生效于 wx.request 等网络请求）。throttle 至少给 latencyMs/downloadKbps/uploadKbps 之一；block 必须给 block（URL 通配符数组）。依赖 --remote-debugging-port；用完切回 online
- back / wait {ms≤30000} / waitFor {selector, timeout?: 8000, gone?: true}（接口返回后才渲染的节点必加）
- assertText {selector, contains|equals|matches|missing|notEmpty 五选一}  断言渲染文本（推荐）
- assertExists {selector} / assertMissing {selector} / assertPage {path} / assertStorage {key, equals?}
- assertMockCalled {method, contains?: string, times?: number}  断言被 mock 的 wx API 的调用
- mock {method, result|reject|function 三选一, delay?} / restore {method} / restoreAll
- callFunction {fn, args?}  在小程序里执行 JS。uni-app 可用 getCurrentPages().pop().$vm 访问页面实例
- callWx {method, args?} / setStorage {key, value}
- callVm {selector, method, args?}  调用组件实例的方法（selector 为组件在页面上的 class/id）。仅 uni-app 支持；Taro 取不到组件实例，用 callFunction 代替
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
  cancelled: B.optional(), timedOut: B.optional(), recovered: B.optional(),
  passRate: N.optional(), reruns: N.optional(), failedRuns: z.array(N).optional(), runs: z.array(z.object({ run: N, ok: B, failed: N, isolation: STR.optional() })).optional(),
  setData: z.object({ calls: N, bytes: N, maxBytes: N, partial: B }).optional(), ...TAIL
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

const fmtBytes = (n) => (n >= 1024 ? (n / 1024).toFixed(1) + 'KB' : n + 'B')

function mdRun(r) {
  const head = [`**${r.title}** — ${r.summary.steps} 步 · 通过 ${r.summary.passed} · 失败 ${r.summary.failed}`]
  if (r.cancelled) head.push('已取消')
  if (r.timedOut) head.push('超出总超时')
  if (r.recovered) head.push('执行中重开过项目')
  if (r.reruns) head.push(`重跑 ${r.reruns} 次 · 通过率 ${Math.round(r.passRate * 100)}%${r.failedRuns && r.failedRuns.length ? ` · 失败于第 ${r.failedRuns.join('、')} 次` : ''}${r.runs && r.runs.some((x) => x.isolation === 'off') ? ' · 未隔离' : ''}`)
  if (r.setData) head.push(`setData ${r.setData.calls} 次 / ${fmtBytes(r.setData.bytes)}${r.setData.partial ? '（首页挂载前的未计入）' : ''}`)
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
  if (s.stability && s.stability.rerunCases) lines.push(`- 重跑稳定性：${s.stability.rerunCases} 个用例 · 稳定 ${s.stability.stable} · 偶发失败 ${s.stability.flaky} · 稳定失败 ${s.stability.alwaysFailed}`)
  if (s.setData && s.setData.cases) lines.push(`- setData：${s.setData.calls} 次 / ${fmtBytes(s.setData.bytes)}，单次最大 ${fmtBytes(s.setData.maxBytes)}${s.setData.partial ? '（首页挂载前的未计入）' : ''}`)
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

// 重跑稳定性：按同一次 runCase 的各次执行分组
function stabilityOf(cases) {
  const groups = new Map()
  for (const c of cases) if (c.group !== undefined) groups.set(c.group, [...(groups.get(c.group) || []), c])
  const list = [...groups.values()].map((g) => ({
    title: g[0].title, reruns: g.length,
    passRate: +(g.filter((c) => c.steps.every((s) => s.status === 'PASS')).length / g.length).toFixed(2),
    runs: g.map((c) => ({ run: c.rerun.n, ok: c.steps.every((s) => s.status === 'PASS'), isolation: c.isolation || undefined, failedSteps: c.steps.filter((s) => s.status !== 'PASS').map((s) => s.i) }))
  }))
  const all = cases.map((c) => c.setData).filter(Boolean)
  return {
    stability: { rerunCases: list.length, stable: list.filter((x) => x.passRate === 1).length, flaky: list.filter((x) => x.passRate > 0 && x.passRate < 1).length, alwaysFailed: list.filter((x) => x.passRate === 0).length, cases: list },
    setData: { cases: all.length, calls: all.reduce((n, x) => n + x.calls, 0), bytes: all.reduce((n, x) => n + x.bytes, 0), maxBytes: all.reduce((n, x) => Math.max(n, x.maxBytes), 0), partial: all.some((x) => x.partial) }
  }
}

// 精简版：超出上限时用（去掉明细与清单，只留结论性字段）
const covBrief = (c) => (c ? { pages: { defined: c.pages.defined, visited: c.pages.visited }, elements: { reachable: c.elements.reachable, touched: c.elements.touched, pct: c.elements.pct }, note: c.note } : undefined)
const jsBrief = (js) => (js ? { ...js, files: js.files.slice(0, 15).map((f) => ({ file: f.file, lines: f.lines.pct + '%', branches: f.branches.pct + '%', functions: f.functions.pct + '%', uncoveredLines: f.uncoveredLines })) } : undefined)
const shrinkReport = (r) => ({ ...r, summary: { ...r.summary, coverage: covBrief(r.summary.coverage), jsCoverage: jsBrief(r.summary.jsCoverage), stability: r.summary.stability && { ...r.summary.stability, cases: r.summary.stability.cases.map((c) => ({ title: c.title, reruns: c.reruns, passRate: c.passRate })) } } })
const shrinkRun = (r) => ({
  ok: r.ok, title: r.title, summary: r.summary, coverage: covBrief(r.coverage),
  passRate: r.passRate, reruns: r.reruns, failedRuns: r.failedRuns, runs: r.runs && r.runs.map((x) => ({ run: x.run, ok: x.ok, failed: x.failed })),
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

// 重跑前的隔离：还原全部 mock 与网络状态、回到入口页。isolation 为步骤数组时改为执行这些步骤
async function isolate(isolation) {
  if (Array.isArray(isolation)) { await runSteps(S.auto, ctxOf(), isolation, {}); return 'steps' }
  if (S.net && S.net.active) await S.net.restore()
  await S.auto.restoreAll()
  await S.auto.navigate('reLaunch', '/' + S.entry)
  state.cov.lastPageId = null
  return 'default'
}

const mapSteps = (list) => list.map((s) => ({
  i: s.i, action: s.action, target: s.target, status: s.status, message: s.message, hint: s.hint, detail: s.detail, screenshot: s.screenshot, ms: s.ms,
  exceptions: (s.exceptions || []).map(briefExc)
}))

// 一个用例；rerun > 1 时重复执行，每次重跑前重新隔离（isolation !== false）
// 第一个失败步骤：场景结果里只带这一点，完整步骤看报告
const firstFail = (steps) => { const f = steps.find((s) => s.status !== 'PASS'); return f ? { i: f.i, action: f.action, target: f.target, status: f.status, message: f.message, hint: f.hint } : undefined }
const ScenarioOut = {
  ok: B, scenario: STR, file: STR,
  cases: z.array(z.object({ title: STR, ok: B, steps: N, passed: N, failed: N, passRate: N.optional(), reruns: N.optional(), failedRuns: z.array(N).optional(), firstFail: z.unknown().optional(), setData: z.unknown().optional() })),
  summary: z.object({ cases: N, passed: N, failed: N, rerunCases: N }), coverage: z.unknown(), ...TAIL
}
const mdScenario = (r) => {
  const s = r.summary
  const pct = (x) => (x === undefined ? '-' : Math.round(x * 100) + '%')
  const lines = [`**场景${r.scenario ? `「${r.scenario}」` : ''}**：${s.cases} 个用例 · 通过 ${s.passed} · 失败 ${s.failed}${s.rerunCases ? ` · 其中重跑检查 ${s.rerunCases} 个` : ''}`, '', '| 用例 | 结果 | 步骤 | 通过率 | setData 次数 | 首个失败 |', '|---|---|---|---|---|---|']
  for (const c of r.cases) {
    const f = c.firstFail
    lines.push(`| ${c.title} | ${c.ok ? 'PASS' : 'FAIL'} | ${c.passed}/${c.steps} | ${c.reruns ? pct(c.passRate) + `（${c.reruns} 次）` : '-'} | ${c.setData ? c.setData.calls : '-'} | ${f ? `${f.i}. ${f.action} ${f.target}：${f.message}` : ''} |`)
  }
  return lines.join('\n')
}
const shrinkScenario = (r) => ({ ...r, cases: r.cases.map((c) => ({ title: c.title, ok: c.ok, steps: c.steps, failed: c.failed, passRate: c.passRate, reruns: c.reruns, firstFail: c.firstFail ? { i: c.firstFail.i, action: c.firstFail.action, message: c.firstFail.message } : undefined })) })

const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const PNG_WIDTH = (buf) => buf.length > 20 && buf.readUInt32BE(0) === 0x89504e47 ? buf.readUInt32BE(16) : 0 // PNG 的宽度在文件头第 16 字节

// 页面内容区相对屏幕顶部的距离：自定义导航栏时为 0，否则是状态栏高度 + 导航栏高度（44）
function navOffsetY(mpRoot, pagePath) {
  const app = readJson(path.join(mpRoot, 'app.json')) || {}
  const pg = readJson(path.join(mpRoot, pagePath + '.json')) || {}
  if ((pg.navigationStyle || (app.window && app.window.navigationStyle)) === 'custom') return 0
  let sb = 0
  try {
    // 小程序函数的返回值可能被序列化成字符串，最多解两层
    let r = S.auto.callFunction('function () { var w = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync(); return JSON.stringify({ statusBarHeight: w.statusBarHeight }) }')
    for (let i = 0; i < 2 && typeof r === 'string'; i++) r = JSON.parse(r)
    sb = (r && r.statusBarHeight) || 0
  } catch (e) { /* 读不到状态栏高度时用常见值 */ }
  return (sb || 47) + 44
}

const mdDesign = (r) => {
  if (!r.summary) {
    const im = r.image || {}
    return [`**设计图比对（图片，仅供参考）** ${r.design.source}`, '', `- 页面：${r.page}`, `- 像素差异：${im.diffRatio != null ? (im.diffRatio * 100).toFixed(2) + '%（' + im.changedPixels + ' 像素）' : im.error || '未比较'}${im.boundingBox ? `，差异区域 x=${im.boundingBox.x} y=${im.boundingBox.y} 宽${im.boundingBox.width} 高${im.boundingBox.height}` : ''}`, im.diffFile ? `- 差异图：${im.diffFile}` : '', '', `> ${r.note || ''}`].filter((l) => l !== '').join('\n')
  }
  const s = r.summary
  const lines = [`**设计图比对** ${r.design.frame ? `「${r.design.frame.name}」${r.design.frame.width}×${r.design.frame.height} · ` : ''}${r.ok ? '通过' : '存在差异'}`, '', `- 页面：${r.page} · 缩放 ${r.scale.toFixed(2)} · 纵向偏移 ${r.offsetY}`, `- 还原度评分 **${s.score}**/100：位置与尺寸 ${s.compared ? s.passed + '/' + s.compared : '0/0'} 通过 · 文本 ${s.textRate == null ? '-' : s.textRate + '%'} · 字体颜色与字号 ${s.styleRate == null ? '-' : s.styleRate + '%'} · 未对应图层 ${s.unmatched} 个`]
  if (r.globalOffset) lines.push(`- 多数图层整体偏移 x=${r.globalOffset.x} y=${r.globalOffset.y}（已单独剔除，不计入失败）`)
  if (r.unmatched.length) lines.push(`- 未对应的图层：${r.unmatched.slice(0, 30).join('、')}${r.unmatched.length > 30 ? ' 等' : ''}`)
  lines.push('', '| 图层 | 设计位置 | 实际位置 | 偏差 | 尺寸偏差 | 文本 | 结果 |', '|---|---|---|---|---|---|---|')
  for (const x of r.rows.slice(0, 40)) {
    const d = x.design, rt = x.runtime
    const size = [x.dw == null ? null : '宽' + (x.dw > 0 ? '+' : '') + x.dw, x.dh == null ? null : '高' + (x.dh > 0 ? '+' : '') + x.dh].filter((v) => v != null).join(' ')
    const text = x.text ? (x.text.ok ? '一致' : `不一致（实际「${x.text.actual}」）`) : ''
    lines.push(`| ${x.layer} | ${d.x},${d.y} | ${rt.x},${rt.y} | ${x.dx >= 0 ? '+' : ''}${x.dx}, ${x.dy >= 0 ? '+' : ''}${x.dy} | ${size || '-'} | ${text} | ${x.ok ? 'PASS' : 'FAIL'} |`)
  }
  if (r.rows.length > 40) lines.push(`| …另有 ${r.rows.length - 40} 层 | | | | | | |`)
  if (r.note) lines.push('', `> ${r.note}`)
  return lines.join('\n')
}
const shrinkDesign = (r) => (r.rows ? { ...r, rows: r.rows.slice(0, 30).map((x) => ({ layer: x.layer, dx: x.dx, dy: x.dy, ok: x.ok, text: x.text && x.text.ok ? undefined : x.text })), unmatched: r.unmatched.slice(0, 30) } : r)

// ---------- 单页测试 / 性能检查 / 页面遍历 / 表单 fuzz ----------
const MOCK_ITEM = z.object({
  method: STR.optional().describe('wx API 方法名，不带 wx. 前缀，默认 request'),
  url: STR.optional().describe('请求地址包含该子串时才生效（仅对带 url 参数的 API 有意义）。不匹配的请求会被拒绝'),
  result: z.unknown().optional().describe('固定返回值，如 {statusCode: 200, data: {...}}'),
  reject: z.unknown().optional().describe('让 API 失败的返回值，如 {errMsg: "request:fail"}'),
  function: STR.optional().describe('返回值的函数字符串 (opt) => {...}，opt 是调用参数（任意代码执行，只对可信代码使用）'),
  delay: N.optional().describe('返回前的延迟毫秒，默认 0；只对 result 生效')
}).refine((m) => [m.result, m.reject, m.function].filter((v) => v !== undefined).length === 1, { message: 'result / reject / function 必须且只能提供一个' })
const MOCKS = z.array(MOCK_ITEM).max(20).optional().describe('接口 mock：执行前生效，结束后恢复（只恢复本工具设置的）')
// 统一用 reLaunch：要的是「重新打开」。switchTab 切到当前所在的 tab 页不会重新打开，测到的是旧状态
const navStep = (page) => ({ action: 'navigate', method: 'reLaunch', url: '/' + page })

// 打开该页期间新增的覆盖行，按源码文件归属到页面目录；共享代码单独计数、不归到页面
async function pageJsCoverage(entries, page) {
  const cov = await toCoverage(entries, async (e) => e.source, { srcRoot: S.srcRoot, mpRoot: S.mpRoot, mapFileFor: (f) => S.mapper.mapFileFor(f) })
  const s = summarize(cov.final, cov.lineMap, S.srcRoot, S.mpRoot)
  const mine = (f) => { const rel = f.file.replace(/^src\//, ''); return rel === page || rel.startsWith(page + '.') || rel.startsWith(page + '/') }
  const files = s.files.filter((f) => mine(f))
  const shared = s.files.filter((f) => !mine(f))
  const sum = (list, k) => ({ covered: list.reduce((n, f) => n + f[k].covered, 0), total: list.reduce((n, f) => n + f[k].total, 0) })
  const totals = Object.fromEntries(['lines', 'branches', 'functions'].map((k) => { const t = sum(files, k); return [k, { ...t, pct: t.total ? Math.round((100 * t.covered) / t.total) : 100 }] }))
  return {
    files: files.map((f) => ({ file: f.file, lines: f.lines, branches: f.branches, functions: f.functions, uncoveredLines: f.uncoveredLines })),
    totals,
    shared: { files: shared.length, linesCovered: shared.reduce((n, f) => n + f.lines.covered, 0) },
    note: '只统计打开该页面（含 steps）期间新执行的代码；页面目录下的源文件计入覆盖率，共享代码（utils、store 等）无法归属到单个页面，只给出文件数与覆盖行数；代码在本会话里执行过时，分支数可能偏少'
  }
}

async function runCase({ title, steps, input, stopOnFail, timeoutMs, rerun, isolation }, extra) {
  ensure()
  const ctx = ctxOf()
  // 取消信号 = 客户端取消 或 总超时，二者任一触发都中止后续步骤
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error(`已达到总超时 ${timeoutMs}ms`)), timeoutMs)
  ctx.signal = extra && extra.signal ? AbortSignal.any([extra.signal, ctrl.signal]) : ctrl.signal
  S.auto.signal = ctx.signal
  const token = extra && extra._meta && extra._meta.progressToken
  const onProgress = token === undefined ? null : (done, total, r) => extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, total, message: `${r.i}. ${r.action} ${r.target} -> ${r.status}` } })
  const total = Math.max(1, Math.min(MAX_RERUN, rerun || 1))
  const runs = []
  let result
  try {
    for (let n = 1; n <= total; n++) {
      let iso = null
      if (n > 1) {
        if (isolation === false) iso = 'off'
        else iso = await isolate(isolation).then((v) => v, (e) => 'failed: ' + e.message)
      }
      const stat = {}
      const list = await runSteps(S.auto, ctx, steps, { stopOnFail, onProgress, stat })
      // 被用户取消的用例没有结论：记录下来但报告不计入通过 / 失败
      const cancelled = !!(extra && extra.signal && extra.signal.aborted)
      state.cases.push({ title, at: Date.now(), steps: list, input: input || steps, cancelled, group: total > 1 ? ctx.runSeq : undefined, rerun: total > 1 ? { n, total } : undefined, isolation: iso, setData: stat.setData || undefined })
      runs.push({ ok: list.every((s) => s.status === 'PASS'), list, stat: stat.setData || null, cancelled, isolation: iso, summary: { steps: list.length, passed: list.filter((s) => s.status === 'PASS').length, failed: list.filter((s) => s.status !== 'PASS').length } })
      // 通道已死或被取消：重跑没有意义
      if (cancelled || ctrl.signal.aborted || list.some((s) => s.status === 'ERROR')) break
    }
    // 单次执行：原样返回。重跑：全部通过才算通过；有失败时返回第一次失败那次的步骤，作为不稳定证据
    const pick = total === 1 ? runs[0] : runs.find((r) => !r.ok && !r.cancelled) || runs[runs.length - 1]
    const avg = (f) => Math.round(runs.reduce((a, r) => a + f(r), 0) / runs.length)
    result = {
      summary: pick.summary, ok: pick.ok, title, steps: mapSteps(pick.list), cancelled: pick.cancelled, timedOut: ctrl.signal.aborted,
      setData: runs.some((r) => r.stat) ? {
        calls: avg((r) => (r.stat ? r.stat.calls : 0)), bytes: avg((r) => (r.stat ? r.stat.bytes : 0)),
        maxBytes: runs.reduce((m, r) => Math.max(m, r.stat ? r.stat.maxBytes : 0), 0), partial: runs.some((r) => r.stat && r.stat.partial)
      } : undefined
    }
    if (total > 1) {
      const passed = runs.filter((r) => r.ok).length
      Object.assign(result, {
        ok: passed === total, passRate: +(passed / total).toFixed(2), reruns: runs.length,
        failedRuns: runs.map((r, i) => (r.ok ? null : i + 1)).filter((v) => v !== null),
        runs: runs.map((r, i) => ({ run: i + 1, ok: r.ok, failed: r.summary.failed, isolation: r.isolation || undefined }))
      })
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
      const debugPort = a.debugPort || (S && S.port === port && S.debugPort) || DEFAULT_DEBUG_PORT
      if (S && S.ideProject === want.ideProject && port === S.port && !S.auto.dead && !!S.jsCoverage === !!a.coverage) {
        await visit(ctxOf()).catch(() => null)
        await absorbLogs().catch(() => null)
        return sessionInfo({ reused: true })
      }
      // 调试端口不通时先报错，不动现有会话
      if (a.coverage && !(await debugVersion(debugPort))) throw new Error(NO_DEBUG_PORT(debugPort))
      if (S) await shutdown(S)
      const app = appPages(want.mpRoot)
      S = { ...want, port, debugPort, ...app, auto: null, mapper: null, jsCoverage: null, coverageError: null, net: null }
      // 网络模拟（network 步骤）与 scroll-view 滚动用的调试连接；活动状态记在会话的 net 字段
      S.net = new NetworkEmulator({ port: debugPort, log: (m) => process.stderr.write('[net] ' + m + '\n') })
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
    description: '核心工具：按顺序批量执行测试步骤，每步给出 PASS/FAIL、实际值、异常与截图证据，结果计入会话记录与最终报告。步骤参数在执行前全量校验，写错则整批不执行。断言失败默认继续执行后续步骤（失败步骤自动截图）。单批最多 200 步、默认总超时 5 分钟，更长的用例拆成多批。rerun 可重复执行多次检查稳定性（每次重跑前重新隔离），结果里带 setData 调用次数与数据量。\n\n' + STEP_FIELDS,
    annotations: RW(),
    input: {
      title: z.string().min(1).describe('用例名，写入报告'),
      steps: z.array(z.looseObject({ action: z.string().min(1) })).min(1).max(MAX_STEPS).describe('步骤数组，每项 {action, ...参数}'),
      stopOnFail: B.optional().describe('失败即停止后续步骤，默认 false'),
      rerun: z.number().int().min(1).max(MAX_RERUN).optional().describe('重复执行次数，默认 1；大于 1 时返回 passRate、failedRuns 与每次的结果，全部通过才算通过'),
      isolation: z.union([B, z.array(z.looseObject({ action: z.string().min(1) })).max(MAX_STEPS)]).optional().describe('重跑前如何隔离，默认 true（还原全部 mock 与网络状态、回到首页）。false 关闭；传步骤数组则改为执行这些步骤。用例依赖的 mock 要写进步骤里'),
      timeoutMs: z.number().int().min(1000).max(1800000).optional().describe('整批步骤的总超时（毫秒，含重跑），默认 300000'),
      format: FORMAT
    },
    output: RunOut,
    handler: async (a, extra) => {
      const errs = validateSteps(a.steps)
      if (errs.length) throw new Error(stepErrMsg(errs))
      return runCase({ title: a.title, steps: a.steps, stopOnFail: !!a.stopOnFail, timeoutMs: a.timeoutMs ?? 300000, rerun: a.rerun, isolation: a.isolation }, extra)
    },
    markdown: mdRun,
    shrink: shrinkRun,
  },
  {
    name: 'wxmp_run_scenario',
    title: '执行场景用例集',
    description: '按场景文件批量执行用例：文件把「前置 → 操作 → 断言」组织成 given / when / then，全局 given 对每个用例生效，每个用例的步骤 = 全局 given + 用例 given + when + then（步骤写法与 wxmp_run_steps 相同，执行前全量校验，写错则一个都不执行）。场景文件是纯 JSON：{name, given:[步骤], cases:[{title, given, when, then, rerun}]}。适合回归：一份文件反复跑，配合 rerun 检查稳定性。',
    annotations: RW(),
    input: {
      file: STR.describe('场景文件绝对路径（JSON）'),
      only: z.union([STR, z.array(STR)]).optional().describe('只执行标题包含这些关键字的用例'),
      rerun: z.number().int().min(1).max(MAX_RERUN).optional().describe('每个用例的重复执行次数，覆盖用例里的 rerun；默认用例里的 rerun，没有则为 1'),
      timeoutMs: z.number().int().min(1000).max(1800000).optional().describe('每个用例的总超时（毫秒，含重跑），默认 300000'),
      format: FORMAT
    },
    output: ScenarioOut,
    handler: async (a, extra) => {
      ensure()
      const scenario = compile(loadScenario(a.file), { only: a.only, rerun: a.rerun })
      if (scenario.errors) throw new Error(stepErrMsg(scenario.errors))
      if (!scenario.cases.length) throw new Error(`only 没有匹配到用例（共 ${scenario.all} 个）。可用的用例标题：${compile(loadScenario(a.file)).cases.map((c) => `「${c.title}」`).join('')}`)
      const cases = []
      for (const c of scenario.cases) {
        const r = await runCase({ title: c.title, steps: c.steps, input: c.steps, stopOnFail: false, timeoutMs: a.timeoutMs ?? 300000, rerun: c.rerun, isolation: true }, extra)
        cases.push({ title: c.title, ok: r.ok, ...r.summary, passRate: r.passRate, reruns: r.reruns, failedRuns: r.failedRuns, firstFail: firstFail(r.steps), setData: r.setData })
      }
      return { ok: cases.every((c) => c.ok), scenario: scenario.name, file: a.file, cases, summary: { cases: cases.length, passed: cases.filter((c) => c.ok).length, failed: cases.filter((c) => !c.ok).length, rerunCases: cases.filter((c) => (c.reruns || 1) > 1).length }, coverage: coverage(ctxOf()) }
    },
    markdown: mdScenario,
    shrink: shrinkScenario,
  },
  {
    name: 'wxmp_plan_behavior',
    title: '生成行为测试实施方案',
    description: '生成《行为测试实施方案》：扫描工程里的单元测试，逐页打开页面采集可交互元素，产出一份含可执行用例 JSON 的 Markdown 文档。每条用例分三类：页面基线（打开页面不报异常，可直接执行）、单元测试转换（操作与预期待补充）。文档需要用户审核后才能执行（见 wxmp_run_behavior）。',
    annotations: RW(),
    input: {
      pages: z.array(STR).optional().describe('只采集这些页面的元素（默认 app.json 里的全部页面，最多 30 个）'),
      inspectPages: B.optional().describe('是否逐页打开页面采集可交互元素，默认 true（会依次打开各页面再回到当前页）；传 false 则文档里不含元素清单'),
      format: FORMAT
    },
    output: {
      ok: B, file: STR, project: STR, framework: STR, pages: z.array(STR),
      unitTests: z.object({ files: N, cases: N, active: N }), cases: z.object({ total: N, ready: N, draft: N }),
      pageElements: z.record(STR, N.nullable()), note: STR, ...TAIL
    },
    handler: async (a) => {
      ensure()
      // 采集元素要逐页打开页面：期间产生的日志和异常不属于测试结果，采集完还原记录
      const keep = { exc: state.exceptions.length, logs: state.logs.length }
      const tests = behavior.scanUnitTests(S.srcRoot)
      let pages = a.pages ? S.pages.filter((p) => a.pages.includes(p)) : S.pages
      const pageEls = {}
      try {
        if (a.inspectPages !== false) {
          const start = await S.auto.top().catch(() => null)
          for (const p of pages.slice(0, 30)) {
            try {
              await S.auto.navigate(S.tabs.includes(p) ? 'switchTab' : 'reLaunch', '/' + p)
              await sleep(600)
              const info = await S.auto.inspect()
              pageEls[p] = info.elements.filter((e) => e.selector).map((e) => ({ tag: e.tag, selector: e.selector, text: e.text }))
            } catch (e) { pageEls[p] = null }
          }
          if (start) await S.auto.navigate('reLaunch', '/' + norm(start.path)).catch(() => null)
        }
      } finally { state.exceptions.length = keep.exc; state.logs.length = keep.logs }
      const planFile = path.join(ARTIFACTS_DIR, 'plans', 'behavior-plan-' + stamp() + '.md')
      const md = behavior.buildPlanMd({ project: S.projectRoot, framework: S.framework, tests, pages, pageEls, isTab: (p) => S.tabs.includes(p), planFile })
      fs.mkdirSync(path.dirname(planFile), { recursive: true })
      fs.writeFileSync(planFile, md)
      const plan = behavior.parsePlan(planFile)
      const ready = plan.cases.filter((c) => !behavior.isDraft(c)).length
      return {
        ok: true, file: planFile, project: S.projectRoot, framework: S.framework, pages,
        unitTests: { files: tests.files.length, cases: tests.cases.length, active: tests.cases.filter((c) => !c.skipped).length },
        cases: { total: plan.cases.length, ready, draft: plan.cases.length - ready },
        pageElements: Object.fromEntries(pages.map((p) => [p, pageEls[p] ? pageEls[p].length : null])),
        note: '方案已生成，需要用户审核。把用例清单和待补充项展示给用户；用户确认或补充后调用 wxmp_run_behavior {file, approved: true} 执行。未获确认不要执行。'
      }
    },
    markdown: (r) => {
      const lines = [`**行为测试实施方案已生成**：${r.file}`, '', `- 工程：${r.project}（${r.framework}）`, `- 单元测试：${r.unitTests.files} 个文件 · ${r.unitTests.cases} 条用例${r.unitTests.files ? '' : '（未发现单元测试）'}`, `- 行为用例：${r.cases.total} 条，可直接执行 ${r.cases.ready} 条，待补充 ${r.cases.draft} 条`, `- 已采集元素的页面：${Object.values(r.pageElements).filter((n) => n != null).length} / ${r.pages.length}`]
      if (r.note) lines.push('', `> ${r.note}`)
      return lines.join('\n')
    },
  },
  {
    name: 'wxmp_run_behavior',
    title: '执行行为测试方案',
    description: '按审核通过的《行为测试实施方案》执行行为测试。必须先由用户审核方案，再带 approved: true 调用；步骤写法与 wxmp_run_steps 相同，执行前全量校验。待补充的用例（没有操作也没有预期）会被跳过。结果计入会话记录与最终报告。',
    annotations: RW(),
    input: {
      file: STR.describe('方案文档路径（wxmp_plan_behavior 返回的 file）'),
      approved: z.boolean().describe('用户已审核通过方案。必须为 true 才会执行'),
      only: z.union([STR, z.array(STR)]).optional().describe('只执行标题包含这些关键字的用例'),
      rerun: z.number().int().min(1).max(MAX_RERUN).optional().describe('每个用例的重复执行次数，覆盖用例里的 rerun；默认 1'),
      timeoutMs: z.number().int().min(1000).max(1800000).optional().describe('每个用例的总超时（毫秒，含重跑），默认 300000'),
      format: FORMAT
    },
    output: { ...ScenarioOut, skipped: z.array(STR).optional(), plan: STR.optional() },
    handler: async (a, extra) => {
      if (a.approved !== true) throw new Error('未获确认：行为测试方案需要用户审核通过后才能执行。请把方案内容给用户确认，确认后带 approved: true 重新调用')
      ensure()
      const plan = behavior.parsePlan(a.file)
      const runnable = plan.cases.filter((c) => !behavior.isDraft(c))
      const skipped = plan.cases.filter(behavior.isDraft).map((c) => c.title)
      if (!runnable.length) throw new Error('方案里没有可执行的用例：所有用例都缺少操作（when）和预期（then）。请在方案文档的 JSON 里补充后再执行')
      // 方案文档的结构与场景文件相同（given / cases）；draft 用例没有步骤，先剔除再编译
      const scenario = compile({ ...plan, cases: runnable }, { rerun: a.rerun })
      if (scenario.errors) throw new Error(stepErrMsg(scenario.errors))
      const only = a.only ? [].concat(a.only) : null
      const picked = only ? scenario.cases.filter((c) => only.some((k) => c.title.includes(k))) : scenario.cases
      if (!picked.length) throw new Error(`only 没有匹配到用例（共 ${scenario.cases.length} 个可执行）。可用的用例标题：${scenario.cases.map((c) => `「${c.title}」`).join('')}`)
      const cases = []
      for (const c of picked) {
        const r = await runCase({ title: c.title, steps: c.steps, input: c.steps, stopOnFail: true, timeoutMs: a.timeoutMs ?? 300000, rerun: c.rerun, isolation: true }, extra)
        cases.push({ title: c.title, ok: r.ok, ...r.summary, passRate: r.passRate, reruns: r.reruns, failedRuns: r.failedRuns, firstFail: firstFail(r.steps), setData: r.setData })
      }
      return { ok: cases.every((c) => c.ok), scenario: plan.name || '行为测试', file: a.file, cases, skipped: skipped.length ? skipped : undefined, summary: { cases: cases.length, passed: cases.filter((c) => c.ok).length, failed: cases.filter((c) => !c.ok).length, rerunCases: cases.filter((c) => (c.reruns || 1) > 1).length }, coverage: coverage(ctxOf()) }
    },
    markdown: (r) => mdScenario(r) + (r.skipped && r.skipped.length ? `\n\n**已跳过 ${r.skipped.length} 条待补充的用例**（没有操作和预期，不执行）` : ''),
    shrink: (r) => ({ ...shrinkScenario(r), skipped: r.skipped && r.skipped.slice(0, 20) }),
  },
  {
    name: 'wxmp_compare_design',
    title: '设计图还原度比对',
    description: '设计图还原度测试：把设计稿与当前页面比对。design 传 Pencil 设计稿（.pen）时，按图层名（#id / .class）或文本把设计图层对应到页面元素，逐层比对位置、尺寸、文本、字体颜色与字号，给出还原度评分；design 传图片（PNG 路径或 URL）时，与当前截图做像素差异（仅供参考）。需要开发者工具以远程调试端口（默认 9222）启动。design 为必填，来源由用户提供。',
    annotations: RO,
    input: {
      // design 在 schema 里不设为必填：这样缺失时返回下面这句可操作的提示（来源要向用户要），而不是参数校验错误
      design: STR.optional().describe('设计稿来源（必填）：.pen 文件绝对路径、PNG 图片路径或可直接下载的图片地址'),
      frame: STR.optional().describe('设计稿里作为画布的根图层 id 或名称（.pen 有多个画板时使用）；默认取第一个带尺寸的图层'),
      page: STR.optional().describe('设计稿对应的页面路径（如 pages/index/index）：传入时先打开该页面再比对；不传则比对当前页面'),
      offsetY: z.union([z.number(), z.literal('auto')]).optional().describe('页面内容相对设计稿的纵向偏移（像素）：默认 auto（自定义导航栏为 0，否则为状态栏高度 + 导航栏 44）；内容区整体下移不同时传实际值'),
      offsetX: N.optional().describe('页面内容相对设计稿的横向偏移（像素），默认 0'),
      tolerance: N.optional().describe('位置与尺寸允许的偏差（像素），默认 2'),
      format: FORMAT
    },
    output: {
      ok: B, design: z.unknown(), page: STR, scale: N, offsetY: N, summary: z.object({ compared: N, passed: N, failed: N, unmatched: N, textRate: N.nullable(), styleRate: N.nullable(), score: N }).nullable(), globalOffset: z.unknown().nullable(), rows: z.array(z.unknown()), unmatched: z.array(STR), image: z.unknown().optional(), note: STR.optional(), ...TAIL
    },
    handler: async (a) => {
      if (!a.design) throw new Error(design.NO_DESIGN)
      ensure()
      try {
        if (a.page) {
            // 设计稿对应哪个页面由调用方指定：先打开该页面再比对
            await S.auto.navigate(S.tabs.includes(norm(a.page)) ? 'switchTab' : 'reLaunch', '/' + norm(a.page))
            await sleep(800)
          }
          const des = await design.loadDesign(a.design)
        const top = await S.auto.top()
        if (!top) throw new Error('当前没有打开的页面，无法比对设计图')
        const pagePath = norm(top.path)
        const shotFile = path.join(ARTIFACTS_DIR, 'shots', 'design-' + stamp() + '.png')
        await S.auto.screenshot(shotFile)
        const shotBuf = fs.readFileSync(shotFile)
        const base = { design: { source: des.source, kind: des.kind, frame: des.frame || null }, page: pagePath }
        if (des.kind === 'image') {
          const offsetY = a.offsetY == null || a.offsetY === 'auto' ? navOffsetY(S.mpRoot, pagePath) : a.offsetY
          // 截图是按设备像素比放大的：偏移量要乘上「截图像素 / 页面 CSS 像素」；量不到页面宽度时按模拟器常见的 375 估算
          const cssW = await design.measure({ port: S.debugPort || DEFAULT_DEBUG_PORT, ideProject: S.ideProject, pagePath, selectors: [] }).then((rt) => rt.innerWidth, () => 375)
          const density = shotBuf.readUInt32BE(16) / cssW
          // 设计图可能从屏幕顶部画起（含状态栏），也可能只画内容区：两种对齐方式都算，取差异小的，并说明用的是哪种
          const top = design.imageDiff(des.image, shotBuf, 0)
          const content = design.imageDiff(des.image, shotBuf, Math.round(offsetY * density))
          const diff = !content.error && content.diffRatio < top.diffRatio ? { ...content, alignment: 'content' } : { ...top, alignment: 'top' }
          const diffFile = path.join(ARTIFACTS_DIR, 'diffs', 'design-diff-' + stamp() + '.png')
          if (diff.diffBuffer) { fs.mkdirSync(path.dirname(diffFile), { recursive: true }); fs.writeFileSync(diffFile, diff.diffBuffer) }
          return { ...base, ok: !diff.error, scale: shotBuf.readUInt32BE(16) / PNG_WIDTH(des.image), offsetY, summary: null, globalOffset: null, rows: [], unmatched: [], image: { diffRatio: diff.diffRatio, changedPixels: diff.changedPixels, compared: diff.compared, boundingBox: diff.boundingBox, alignment: diff.alignment, skippedTop: diff.diffRatio === top.diffRatio ? 0 : Math.round(offsetY * density), screenshot: shotFile, diffFile: diff.diffBuffer ? diffFile : undefined, referenceOnly: true }, note: '图片比对只作参考：像素差异受状态栏与导航栏、字体渲染和动态内容影响，不能作为还原度的结论。' }
        }
        const selectorOf = (l) => (l.name && /^[.#][\w-]+$/.test(l.name) ? l.name : null)
        const rt = await design.measure({ port: S.debugPort || DEFAULT_DEBUG_PORT, ideProject: S.ideProject, pagePath, selectors: [...new Set(des.layers.map(selectorOf).filter(Boolean))] })
        const offsetY = a.offsetY == null || a.offsetY === 'auto' ? navOffsetY(S.mpRoot, pagePath) : a.offsetY
        const offsetX = a.offsetX || 0
        const res = design.compareLayers(des, rt, { offsetX, offsetY, tolerance: a.tolerance ?? 2 })
        const passed = res.rows.filter((r) => r.ok).length
        const textOk = res.rows.filter((r) => r.text).every((r) => r.text.ok)
        const score = Math.round(60 * (res.summary.compared ? passed / res.summary.compared : 0) + 25 * ((res.summary.textRate == null ? 100 : res.summary.textRate) / 100) + 15 * ((res.summary.styleRate == null ? 100 : res.summary.styleRate) / 100))
        const out = { ...base, ok: passed === res.rows.length && textOk, scale: res.scale, offsetY, summary: { ...res.summary, failed: res.rows.length - passed, score }, globalOffset: res.globalOffset, rows: res.rows, unmatched: res.unmatched, note: res.rows.length ? undefined : '设计图层没有对应到当前页面的任何元素：请确认小程序停在设计稿对应的页面，并且元素的 id / class（或文本）与设计图层名一致（用 wxmp_inspect_page 查看）。' }
        return out
      } finally { await absorbLogs().catch(() => null); await recovered().catch(() => null) }
    },
    markdown: mdDesign,
    shrink: shrinkDesign,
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
    description: '把本次会话的全部用例、异常（含源码位置）、访问覆盖率、JS 精确覆盖率（attach 时 coverage: true 才有）、setData 性能、重跑稳定性（rerun > 1 的用例）、mock 记录生成单文件 HTML + JUnit 报告。可重复调用：每次生成新文件，默认不清空记录（可继续执行后再次生成）；clearRecords: true 在生成后清空。',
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
        exceptions: state.exceptions.filter((e) => !e.expected).length, expectedExceptions: state.exceptions.filter((e) => e.expected).length, ms: steps.reduce((n, s) => n + (s.ms || 0), 0), coverage: cov,
        ...stabilityOf(cases)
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
    description: '把小程序恢复到干净状态，便于执行下一个用例：还原本工具做过的全部 mock 和网络模拟（离线 / 节流 / 屏蔽）、回到首页（home=false 保留当前页面）。clearStorage: true 同时清空本地缓存。默认不清空用例与异常记录（报告不受影响）；clearRecords: true 才清空记录与 mock 调用记录。',
    annotations: RW({ idempotentHint: true }),
    input: {
      home: B.optional().describe('回到首页，默认 true'),
      clearStorage: B.optional().describe('清空本地缓存（wx.clearStorageSync），默认 false'),
      clearRecords: B.optional().describe('同时清空用例、异常、日志与 mock 调用记录，默认 false'),
      format: FORMAT
    },
    output: { ok: B, restored: z.array(STR), networkRestored: B, storageCleared: B, page: STR.nullable(), recordsCleared: B, ...TAIL },
    handler: async (a) => {
      ensure()
      try {
        await absorbLogs()
        const restored = [...S.auto.mocks.keys()]
        const networkRestored = S.net ? await S.net.restore() : false
        await S.auto.restoreAll()
        let page = null
        if (a.home !== false) { page = norm((await S.auto.navigate('reLaunch', '/' + S.entry)).path); state.cov.lastPageId = null }
        await absorbLogs() // 回首页过程中产生的异常照常记录
        if (a.clearStorage) await S.auto.send('App.callWxMethod', { method: 'clearStorageSync', args: [] })
        if (a.clearRecords) { clearRecords(); await S.auto.clearMockCalls().catch(() => null) }
        return { ok: true, restored, networkRestored, storageCleared: !!a.clearStorage, page, recordsCleared: !!a.clearRecords }
      } finally { await recovered().catch(() => null) }
    },
    markdown: (r) => [`**已恢复**${r.page ? `，当前页面 ${r.page}` : '（保留当前页面）'}`, `- 还原 mock：${r.restored.length ? r.restored.join('、') : '无'}`, `- 网络模拟：${r.networkRestored ? '已还原为正常网络' : '无'}`, `- 本地缓存：${r.storageCleared ? '已清空' : '保留'}`, `- 用例与异常记录：${r.recordsCleared ? '已清空' : '保留（默认）'}`].join('\n'),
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
    name: 'wxmp_test_page',
    title: '单页测试（mock + 页面 JS 行覆盖率）',
    description: '只测一个页面：先设置接口 mock，打开该页面，执行给定的步骤，最后给出该页面的 JS 行覆盖率（只统计打开该页期间新执行的代码，按页面目录下的源文件归属；共享代码不归到页面）。mock 在执行前生效、结束后恢复（只恢复本工具设置的，会话里原有的 mock 保留）。页面 JS 行覆盖率需要 wxmp_attach_project 传 coverage: true，否则结果里 jsCoverage 为空并说明原因。步骤写法与 wxmp_run_steps 相同。',
    annotations: RW(),
    input: {
      page: z.string().min(1).describe('页面路径，可带 query，如 "pages/list/index" 或 "pages/detail/index?id=42"'),
      mocks: MOCKS,
      steps: z.array(z.looseObject({ action: z.string().min(1) })).max(MAX_STEPS).optional().describe('打开页面后执行的步骤（写法与 wxmp_run_steps 相同），可省略'),
      restoreMocks: B.optional().describe('结束后恢复本工具设置的 mock，默认 true'),
      timeoutMs: z.number().int().min(1000).max(1800000).optional().describe('总超时（毫秒），默认 300000'),
      format: FORMAT
    },
    output: {
      ...RunOut, page: STR, mocked: z.array(STR), mockCalls: z.record(STR, N),
      jsCoverage: z.unknown().nullable(), coverageError: STR.optional(), ...TAIL
    },
    handler: async (a, extra) => {
      ensure()
      const { page } = kit.pageUrl(a.page)
      if (!S.pages.includes(page)) throw new Error(`页面 ${page} 不在 app.json 的页面清单里。可用页面：${S.pages.join('、')}`)
      const mocks = a.mocks || []
      const pre = new Set([...S.auto.mocks.keys()])
      const before = await S.auto.mockCalls().catch(() => [])
      const steps = [...kit.mockSteps(mocks), navStep(page), ...(a.steps || [])]
      if (S.jsCoverage) await S.jsCoverage.openWindow()
      let r
      try { r = await runCase({ title: `单页测试 ${page}`, steps, input: steps, stopOnFail: false, timeoutMs: a.timeoutMs ?? 300000 }, extra) } finally {
        if (a.restoreMocks !== false) for (const m of new Set(mocks.map((m) => m.method || 'request'))) if (!pre.has(m)) await S.auto.restore(m).catch(() => null)
      }
      let jsCoverage = null, coverageError
      if (S.jsCoverage) {
        try { jsCoverage = await pageJsCoverage(await S.jsCoverage.closeWindow(), page) } catch (e) { coverageError = e.message }
      } else coverageError = '未开启 JS 精确覆盖率：wxmp_attach_project 传 coverage: true 后再调用（需要开发者工具以 --remote-debugging-port 启动）'
      const after = await S.auto.mockCalls().catch(() => [])
      const mockCalls = {}
      for (const m of new Set(mocks.map((m) => m.method || 'request'))) mockCalls[m] = after.filter((c) => c.method === m).length - before.filter((c) => c.method === m).length
      return { ...r, page, mocked: [...new Set(mocks.map((m) => m.method || 'request'))], mockCalls, jsCoverage, coverageError }
    },
    markdown: (r) => {
      const lines = [mdRun(r), '', `**页面 JS 行覆盖率（${r.page}，只算打开该页期间新执行的代码）**`]
      const js = r.jsCoverage
      if (!js) lines.push(`- ⚠ ${r.coverageError}`)
      else if (!js.files.length) lines.push(`- 没有找到页面目录对应的源文件（页面路径 ${r.page}）`)
      else {
        lines.push(`- 行 ${js.totals.lines.covered}/${js.totals.lines.total}（${js.totals.lines.pct}%） · 分支 ${js.totals.branches.covered}/${js.totals.branches.total}（${js.totals.branches.pct}%） · 函数 ${js.totals.functions.covered}/${js.totals.functions.total}（${js.totals.functions.pct}%）`, '', '| 文件 | 行 | 分支 | 函数 | 未覆盖行 |', '|---|---|---|---|---|')
        for (const f of js.files.slice(0, 20)) lines.push(`| ${f.file} | ${f.lines.covered}/${f.lines.total}（${f.lines.pct}%） | ${f.branches.covered}/${f.branches.total}（${f.branches.pct}%） | ${f.functions.covered}/${f.functions.total}（${f.functions.pct}%） | ${f.uncoveredLines || '-'} |`)
        lines.push('', `- 同期执行的共享代码：${js.shared.files} 个文件，覆盖 ${js.shared.linesCovered} 行（不归到本页面）`)
      }
      if (r.mocked.length) lines.push('', `mock 调用次数：${r.mocked.map((m) => `${m} ${r.mockCalls[m] || 0}`).join('、')}`)
      return lines.join('\n')
    },
    shrink: (r) => ({ ...shrinkRun(r), jsCoverage: r.jsCoverage ? { ...r.jsCoverage, files: r.jsCoverage.files.slice(0, 10).map((f) => ({ file: f.file, lines: f.lines.pct + '%', uncoveredLines: f.uncoveredLines })) } : null }),
  },
  {
    name: 'wxmp_check_perf',
    title: '性能检查（与基线比较）',
    description: '打开同一个页面若干次，统计 setData 调用次数、数据量、单次最大数据量，以及页面路由耗时、首次渲染耗时、首屏时间（来自 wx.getPerformance），取中位数与基线比较；超过阈值时 ok 为 false 并列出超标指标。阈值优先取 thresholds 里的绝对值，否则为基线上浮 tolerance%。首次使用传 updateBaseline: true 生成基线。数值来自开发者工具模拟器（桌面环境），不能代表真机；启动耗时在模拟器里取不到，不在统计范围内。',
    annotations: RW(),
    input: {
      page: STR.optional().describe('页面路径，可带 query；默认入口页'),
      repeats: z.number().int().min(1).max(10).optional().describe('重复打开次数，取中位数，默认 3'),
      baseline: STR.optional().describe('基线文件路径（JSON），默认 <产物目录>/perf-baseline.json'),
      updateBaseline: B.optional().describe('用本次结果更新基线（该页面在基线文件里的记录被替换），默认 false'),
      tolerance: N.optional().describe('允许比基线高出百分比，默认 20'),
      thresholds: z.object({
        setDataCalls: N.optional(), setDataBytes: N.optional(), setDataMaxBytes: N.optional(),
        routeMs: N.optional(), firstRenderMs: N.optional(), firstScreenMs: N.optional()
      }).optional().describe('绝对阈值（上限）：setDataCalls 次、setDataBytes / setDataMaxBytes 字节、routeMs / firstRenderMs / firstScreenMs 毫秒；优先于基线'),
      format: FORMAT
    },
    output: {
      ok: B, page: STR, repeats: N, metrics: z.array(z.object({ key: STR, name: STR, unit: STR, values: z.array(N.nullable()), median: N.nullable(), baseline: N.nullable(), limit: N.nullable(), status: z.enum(['PASS', 'FAIL', 'no-baseline', 'n/a']) })),
      failed: z.array(STR), baselineFile: STR, baselineUpdated: B, pageError: STR.optional(), note: STR, ...TAIL
    },
    handler: async (a, extra) => {
      ensure()
      const { page } = kit.pageUrl(a.page || S.entry)
      if (!S.pages.includes(page)) throw new Error(`页面 ${page} 不在 app.json 的页面清单里。可用页面：${S.pages.join('、')}`)
      const runs = []
      let pageError
      for (let n = 0; n < (a.repeats ?? 3); n++) {
        const stat = {}
        const list = await runSteps(S.auto, ctxOf(), [navStep(page)], { stat })
        if (list[0].status !== 'PASS') { pageError = `页面 ${page} 打开失败：${list[0].message}`; break }
        runs.push({ setData: stat.setData, perf: await S.auto.callFunction(kit.PERF_FN, [page]).catch(() => null) })
      }
      if (!runs.length) throw new Error(pageError)
      const baselineFile = a.baseline ? path.resolve(a.baseline) : path.join(ARTIFACTS_DIR, 'perf-baseline.json')
      const base = kit.readBaseline(baselineFile)
      const prev = base && base.pages && base.pages[page]
      const metrics = kit.judge(runs, prev || null, a.thresholds, a.tolerance ?? 20)
      const failed = metrics.filter((m) => m.status === 'FAIL').map((m) => m.name)
      let baselineUpdated = false
      if (a.updateBaseline) {
        const values = Object.fromEntries(metrics.filter((m) => m.median !== null).map((m) => [m.key, m.median]))
        kit.writeBaseline(baselineFile, page, values)
        baselineUpdated = true
        // 刚写入的就是基线：表里按新基线显示，而不是「没有基线」
        for (const m of metrics) { m.baseline = values[m.key] ?? null; if (m.status === 'no-baseline') m.status = 'PASS' }
      }
      const note = [
        pageError,
        !prev && !baselineUpdated && metrics.some((m) => m.status === 'no-baseline') ? `没有找到页面 ${page} 的基线：需要比较时先传 updateBaseline: true 生成基线` : '',
        metrics.some((m) => m.status === 'n/a') ? 'n/a 表示模拟器里没有取到这项数值（基础库不支持 wx.getPerformance 或页面没有对应条目）' : ''
      ].filter(Boolean).join('；')
      return { ok: !failed.length, page, repeats: runs.length, metrics, failed, baselineFile, baselineUpdated, pageError, note }
    },
    markdown: (r) => {
      const fmt = (m, v) => (v === null ? '-' : m.unit === 'bytes' ? fmtBytes(v) : v + m.unit)
      const lines = [`**性能检查 ${r.page}** — 重复 ${r.repeats} 次，取中位数 — ${r.ok ? '通过' : '超标：' + r.failed.join('、')}`, '', '| 指标 | 各次 | 中位数 | 基线 | 阈值 | 结果 |', '|---|---|---|---|---|---|']
      for (const m of r.metrics) lines.push(`| ${m.name} | ${m.values.map((v) => fmt(m, v)).join(' / ')} | ${fmt(m, m.median)} | ${fmt(m, m.baseline)} | ${fmt(m, m.limit)} | ${m.status === 'PASS' ? '通过' : m.status === 'FAIL' ? '超标' : m.status} |`)
      lines.push('', `- 基线文件：${r.baselineFile}${r.baselineUpdated ? '（已更新）' : ''}`)
      if (r.note) lines.push('', `> ${r.note}`)
      return lines.join('\n')
    }
  },
  {
    name: 'wxmp_explore_pages',
    title: '遍历页面生成场景',
    description: '自动点遍页面上的可点击元素：从指定页面出发，逐个点击元素，点击后发生跳转的再继续点下一层（最多 maxDepth 层）。每条路径都从重新打开页面开始执行，把没有报错的路径写成场景文件（给 wxmp_run_scenario 执行，断言为停留在目标页面）；报错的路径单独列出。有外部副作用的操作（支付、删除、退出登录等）默认跳过。遍历会真实点击页面元素并可能改动本地缓存；依赖接口的页面请先 mock，否则会因 request:fail 被记为报错。',
    annotations: RW(),
    input: {
      pages: z.array(STR).optional().describe('出发页面（默认 app.json 里的全部页面）'),
      maxDepth: z.number().int().min(1).max(5).optional().describe('最多点几层，默认 2'),
      maxPaths: z.number().int().min(1).max(500).optional().describe('最多执行多少条路径，默认 80；超出部分不再遍历（结果里 truncated 为 true）'),
      tags: z.array(STR).optional().describe('要点击的标签，默认 button / navigator / image / switch / picker'),
      skip: STR.optional().describe('正则：选择器或文本命中的元素不点，替换默认规则'),
      file: STR.optional().describe('场景文件输出路径（JSON），默认 <产物目录>/scenarios/explore-<时间戳>.json'),
      timeoutMs: z.number().int().min(1000).max(3600000).optional().describe('遍历的总时限（毫秒），默认 900000'),
      format: FORMAT
    },
    output: {
      ok: B, file: STR, pages: z.array(STR), settings: z.unknown(), summary: z.object({ paths: N, cases: N, failed: N, pageErrors: N, skipped: N }),
      cases: z.array(z.object({ title: STR, page: STR })), failures: z.array(z.object({ path: STR, reason: STR, file: STR.optional(), line: N.optional() })),
      pageErrors: z.array(z.object({ page: STR, reason: STR })), skipped: z.array(STR), ...TAIL
    },
    handler: async (a, extra) => {
      ensure()
      const pages = a.pages ? S.pages.filter((p) => a.pages.includes(p)) : S.pages
      if (!pages.length) throw new Error('pages 没有匹配到页面。可用页面见 wxmp_attach_project 返回的 pages')
      const maxDepth = a.maxDepth ?? 2, maxPaths = a.maxPaths ?? 80
      const skip = new RegExp(a.skip || kit.DEFAULT_SKIP)
      const tags = a.tags || kit.DEFAULT_TAGS
      const deadline = Date.now() + (a.timeoutMs ?? 900000)
      const file = a.file ? path.resolve(a.file) : path.join(ARTIFACTS_DIR, 'scenarios', 'explore-' + stamp() + '.json')
      const cases = [], failures = [], pageErrors = [], skipped = []
      // 广度优先：先把所有页面的单次点击跑完，再跑第二层
      const queue = pages.map((p) => ({ page: p, taps: [], depth: 0 }))
      let ran = 0, truncated = false
      while (queue.length) {
        if (ran >= maxPaths || Date.now() > deadline || (extra && extra.signal && extra.signal.aborted)) { truncated = true; break }
        const node = queue.shift()
        const steps = [navStep(node.page), ...node.taps]
        const list = await runSteps(S.auto, ctxOf(), steps, {})
        ran++
        const bad = list.find((s) => s.status !== 'PASS')
        const last = list[list.length - 1]
        const label = node.page + (node.taps.length ? ' › ' + node.taps.map(kit.stepLabel).join(' › ') : '')
        const exc = bad && (bad.exceptions || []).find((e) => !e.expected)
        const src = (e) => (e && e.source ? { file: e.source.file, line: e.source.line } : undefined)
        if (node.taps.length) {
          if (bad) failures.push({ path: label, reason: bad.message, ...(src(exc) || {}) })
          else cases.push({ title: `【遍历】${label}`, page: kit.detailOf(last).page || node.page, when: steps, then: [{ action: 'assertPage', path: kit.detailOf(last).page || node.page }] })
        } else if (bad) pageErrors.push({ page: node.page, reason: bad.message })
        // 展开下一层：这一步没报错，且当前是「刚进入的新页面」（出发页，或点击后发生了跳转；原地不动的点击，页面元素与上一层相同）
        if (bad || node.depth >= maxDepth || !(node.depth === 0 || kit.detailOf(last).navigated)) continue
        const info = await S.auto.inspect()
        const els = info.elements.filter((e) => tags.includes(e.tag) && e.selector)
        const seen = new Set()
        for (const el of els) {
          const t = kit.locateStep('tap', els, el)
          const k = JSON.stringify(t)
          if (seen.has(k)) continue
          seen.add(k)
          if (skip.test(el.selector + ' ' + (el.text || ''))) { skipped.push(node.page + ' ' + kit.stepLabel(t) + (el.text ? `(${el.text})` : '')); continue }
          queue.push({ page: node.page, taps: [...node.taps, t], depth: node.depth + 1 })
        }
      }
      if (extra && extra.signal && extra.signal.aborted) truncated = true
      await absorbLogs().catch(() => null)
      const scenario = { name: '自动遍历', given: [], cases: cases.map(({ title, when, then }) => ({ title, when, then })) }
      if (cases.length) {
        const c = compile(scenario)
        if (c.errors) throw new Error('生成的场景文件没有通过校验（工具内部问题，请反馈给维护者）：\n' + c.errors.join('\n'))
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, JSON.stringify(scenario, null, 2))
      }
      const summary = { paths: ran, cases: cases.length, failed: failures.length, pageErrors: pageErrors.length, skipped: skipped.length }
      return {
        ok: !failures.length && !pageErrors.length, file, pages, settings: { maxDepth, maxPaths, tags, skip: skip.source }, summary, cases: [...cases], failures, pageErrors, skipped, truncated,
        coverage: coverage(ctxOf()),
        note: [cases.length ? '场景文件已生成：可用 wxmp_run_scenario {file} 执行，用例只有操作与「停留在目标页面」的断言，业务断言需要手工补充。' : '没有生成场景文件：所有路径都报错或被跳过。', truncated ? '达到 maxPaths 或时限，遍历提前结束，还有元素没有点到。' : '', '遍历后小程序停在最后一条路径的页面上；需要干净状态用 wxmp_reset_session。'].filter(Boolean).join(' ')
      }
    },
    markdown: (r) => {
      const s = r.summary
      const lines = [`**页面遍历** ${r.pages.join('、')} — 执行 ${s.paths} 条路径 · 可用 ${s.cases} 条 · 报错 ${s.failed} 条 · 页面打不开 ${s.pageErrors} 个 · 跳过 ${s.skipped} 个元素${r.truncated ? ' · 提前结束' : ''}`, '', `- 场景文件：${r.file}`]
      if (r.pageErrors.length) { lines.push('', '**打开就报错的页面（没有遍历）**'); for (const p of r.pageErrors) lines.push(`- ${p.page}：${cell(p.reason, 160)}`) }
      if (r.failures.length) { lines.push('', '**报错的路径（没有写入场景）**'); for (const f of r.failures.slice(0, 30)) lines.push(`- ${f.path}：${cell(f.reason, 140)}${f.file ? ` @ ${f.file}:${f.line}` : ''}`) }
      if (r.cases.length) { lines.push('', '**写入场景的路径**'); for (const c of r.cases.slice(0, 40)) lines.push(`- ${c.title.replace(/^【遍历】/, '')} → ${c.page}`) }
      if (r.skipped.length) lines.push('', `跳过的元素：${r.skipped.slice(0, 20).join('、')}${r.skipped.length > 20 ? ` 等 ${r.skipped.length} 个` : ''}`)
      lines.push('', `> ${r.note}`)
      return lines.join('\n')
    },
    shrink: (r) => ({ ...r, cases: r.cases.slice(0, 30), failures: r.failures.slice(0, 20), pageErrors: r.pageErrors.slice(0, 10), skipped: r.skipped.slice(0, 10) }),
  },
  {
    name: 'wxmp_fuzz_form',
    title: '表单输入 fuzz',
    description: '表单健壮性测试：在表单页的每个输入框里依次输入边界与异常值（超长文本、特殊字符、空值、纯空白、数值与日期边界、SQL 与路径、不可见字符、emoji），每次输入后可点击提交按钮，检查页面是否抛异常。每种输入执行一遍，结果按「输入框 × 输入值」给出 PASS/FAIL 与异常位置。只覆盖 input / textarea；选择器、开关等只能给定固定值。通过只说明没有报异常，输入是否被正确处理仍需断言。',
    annotations: RW(),
    input: {
      page: z.string().min(1).describe('表单页路径，可带 query'),
      fields: z.array(STR).optional().describe('输入框选择器；默认自动找出页面上的 input / textarea'),
      submit: z.union([STR, z.literal(false)]).optional().describe('提交按钮选择器；默认自动找文本为「提交 / 保存」的按钮，传 false 不点提交'),
      payloads: z.array(STR).max(30).optional().describe('自定义输入值列表，替换默认的 10 种'),
      timeoutMs: z.number().int().min(1000).max(1800000).optional().describe('每种输入的总超时（毫秒），默认 300000'),
      format: FORMAT
    },
    output: {
      ok: B, page: STR, fields: z.array(STR), submit: STR.nullable(), summary: z.object({ payloads: N, cases: N, passed: N, failed: N }), results: z.array(z.object({ payload: STR, field: STR, status: z.enum(['PASS', 'FAIL', 'ERROR']), message: STR.optional(), file: STR.optional(), line: N.optional() })), note: STR, ...TAIL
    },
    handler: async (a, extra) => {
      ensure()
      const { page } = kit.pageUrl(a.page)
      if (!S.pages.includes(page)) throw new Error(`页面 ${page} 不在 app.json 的页面清单里。可用页面：${S.pages.join('、')}`)
      await runSteps(S.auto, ctxOf(), [navStep(page)], {})
      const info = await S.auto.inspect()
      const els = info.elements
      const inputs = a.fields ? a.fields.map((s) => ({ selector: s, text: '', tag: 'input' })) : els.filter((e) => /^(input|textarea)$/.test(e.tag) && e.selector)
      if (!inputs.length) throw new Error(`页面 ${page} 上没有找到输入框（input / textarea）。可用 wxmp_inspect_page 查看元素后用 fields 指定`)
      const inputsAll = els.filter((e) => /^(input|textarea)$/.test(e.tag) && e.selector)
      const fieldSteps = inputs.map((f) => kit.locateStep('input', a.fields ? inputs : inputsAll, f))
      const submit = a.submit === false ? null : a.submit ? { action: 'tap', selector: a.submit } : kit.pickSubmit(els)
      const payloads = a.payloads ? a.payloads.map((v, i) => ({ name: `自定义输入 ${i + 1}`, value: v })) : kit.DEFAULT_PAYLOADS
      const results = []
      for (const p of payloads) {
        const steps = [navStep(page), ...fieldSteps.map((f) => ({ ...f, value: p.value })), ...(submit ? [submit] : [])]
        const r = await runCase({ title: `【fuzz】${p.name}`, steps, input: steps, stopOnFail: false, timeoutMs: a.timeoutMs ?? 300000 }, extra)
        const rows = [[{ field: '(打开页面)' }, r.steps[0]], ...fieldSteps.map((f, i) => [{ field: kit.stepLabel(f) }, r.steps[1 + i]])]
        if (submit) rows.push([{ field: '(点击提交)' }, r.steps[r.steps.length - 1]])
        for (const [{ field }, s] of rows) {
          const exc = (s.exceptions || []).find((e) => !e.expected)
          results.push({ payload: p.name, field, status: s.status, message: s.message || undefined, ...(exc && exc.source ? { file: exc.source.file, line: exc.source.line } : {}) })
        }
      }
      const bad = results.filter((x) => x.status !== 'PASS')
      return {
        ok: !bad.length, page, fields: fieldSteps.map(kit.stepLabel), submit: submit ? kit.stepLabel(submit) : null,
        summary: { payloads: payloads.length, cases: payloads.length, passed: payloads.length - new Set(bad.map((b) => b.payload)).size, failed: new Set(bad.map((b) => b.payload)).size }, results,
        note: ['只检查是否抛异常与步骤能否执行；输入是否被正确处理（校验提示、保存结果）需要另外写断言。', '空值用例依赖 input 步骤的 value 为空字符串。'].join(' ')
      }
    },
    markdown: (r) => {
      const badRows = r.results.filter((x) => x.status !== 'PASS')
      const verdict = r.ok ? '全部通过，没有抛异常' : '发现 ' + badRows.length + ' 项异常'
      const submitNote = r.submit || '未点击（页面上没有找到提交按钮，或 submit: false）'
      const lines = ['**表单 fuzz ' + r.page + '** — 输入框 ' + r.fields.length + ' 个 × 输入值 ' + r.summary.payloads + ' 种 — ' + verdict, '',
        '- 输入框：' + r.fields.join('、'), '- 提交按钮：' + submitNote, '', '| 输入值 | 位置 | 结果 | 说明 |', '|---|---|---|---|']
      for (const x of badRows.slice(0, 40)) lines.push(`| ${x.payload} | ${x.field} | ${x.status} | ${cell([x.message, x.file ? `@ ${x.file}:${x.line}` : ''].filter(Boolean).join(' '), 200)} |`)
      if (badRows.length > 40) lines.push(`| …另有 ${badRows.length - 40} 项 | | | |`)
      lines.push('', `> ${r.note}`)
      return lines.join('\n')
    },
    shrink: (r) => ({ ...r, results: r.results.filter((x) => x.status !== 'PASS').slice(0, 30) }),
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
