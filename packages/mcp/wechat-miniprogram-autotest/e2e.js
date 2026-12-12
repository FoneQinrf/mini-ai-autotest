// 端到端验证：与真实路径一致地调用工具（zod 校验 → handler → 返回体控制），在夹具上跑一遍 P0 能力。
// 用法：node e2e.js <项目目录> [label] [--coverage]   带 --coverage 时以 JS 精确覆盖率模式运行并追加覆盖率断言
const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const { __test, TOOLS, deliver } = require('./server')

const project = process.argv[2]
const covMode = process.argv.includes('--coverage')
const label = (process.argv[3] || 'fixture').replace(/^--/, '') || 'fixture'
if (!project) { console.error('用法: node e2e.js <项目目录> [label] [--coverage]'); process.exit(2) }

const MOCK_REQUEST = `function (opt) {
  var url = (opt && opt.url) || ''
  var data = {
    list: [
      { id: 1, title: 'Mock 条目 1', status: '启用' },
      { id: 2, title: 'Mock 条目 2', status: '停用' },
      { id: 3, title: 'Mock 条目 3', status: '启用' }
    ],
    detail: { id: 42, title: 'Mock 详情标题', desc: 'Mock 详情描述' }
  }
  if (url.indexOf('/list') > -1) {
    var kw = (opt.data && opt.data.keyword) || ''
    if (kw) data.list = data.list.filter(function (i) { return i.title.indexOf(kw) > -1 })
  }
  return new Promise(function (resolve) {
    var d = url.indexOf('/detail') > -1 ? data.detail : data
    setTimeout(function () { resolve({ statusCode: 200, data: d }) }, 100)
  })
}`

const checks = []
const check = (c, msg) => { checks.push(!!c); console.log(`${c ? '  ✓' : '  ✗ FAIL'} ${msg}`) }
const show = (name, r, n = 1800) => console.log(`\n== ${name}\n` + JSON.stringify(r, (k, v) => (k === 'detail' && typeof v === 'string' ? v.slice(0, 120) : v), 1).slice(0, n))
const row = (s) => `${s.i} ${s.action} ${String(s.target).slice(0, 30)} -> ${s.status} ${s.message || ''} ${s.exceptions && s.exceptions.length ? 'EXC ' + s.exceptions.map((e) => (e.expected ? '(预期) ' : '') + e.message + ' @ ' + (e.source ? e.source.file + ':' + e.source.line : '未映射')).join('; ') : ''}`
const brief = (r) => ({ ok: r.ok, summary: r.summary, steps: r.steps.map(row) })
const stepRows = (r) => r.steps.filter((s) => s.status !== 'PASS').map(row)

;(async () => {
  const call = (name, args, extra) => __test.call(name, args, extra)
  const data = (r) => r.data

  // 参数校验先于一切：没连接时也应先报参数错误，且不会执行任何步骤
  let threw = ''
  try { await call('wxmp_run_steps', { title: '坏参数', steps: [{ action: 'assertText', selector: '#count' }, { action: 'tap', selector: '#inc', duration: 1 }, { action: 'network', mode: 'throttle' }] }) } catch (e) { threw = e.message }
  check(/steps\[0\]: assertText 必须且只能提供/.test(threw) && /steps\[1\].duration: tap 不支持该字段/.test(threw) && /steps\[2\]: throttle 至少提供/.test(threw), '步骤参数错误被逐条报出')
  show('参数校验', threw)

  const attach = data(await call('wxmp_attach_project', covMode ? { project, coverage: true } : { project }))
  show('attach', { framework: attach.framework, sourcemap: attach.sourcemap, pages: attach.pages, tabs: attach.tabs, page: attach.page, reused: attach.reused, jsCoverage: attach.jsCoverage, coverageError: attach.coverageError })
  check(attach.ok && ['taro', 'uni-app'].includes(attach.framework), `识别框架 ${attach.framework}`)
  check(attach.sourcemap.available, `sourcemap 可用（${attach.sourcemap.files} 个 .map）`)
  if (covMode) check(attach.jsCoverage === true && !attach.coverageError, 'JS 覆盖率已开启（逻辑层从启动起被拦到）')

  const insp = await call('wxmp_inspect_page', {})
  show('inspect (markdown)', insp.text)
  check(/^当前页面 /.test(insp.text) && /\| button \|/.test(insp.text), 'inspect 默认输出 markdown 表格')
  const page1 = data(await call('wxmp_inspect_page', { limit: 3 }))
  check(page1.items.length === 3 && page1.hasMore && page1.nextOffset === 3 && page1.total > 3, `inspect 分页（${page1.items.length}/${page1.total}，nextOffset=${page1.nextOffset}）`)
  const one = await call('wxmp_inspect_page', { selector: '#count', format: 'json' })
  check(one.text[0] === '{' && data(one).element && data(one).selector === '#count', 'inspect 单元素 + json 格式')

  const r1 = data(await call('wxmp_run_steps', { title: '首页计数器', steps: [
    { action: 'navigate', method: 'reLaunch', url: '/pages/index/index' },
    { action: 'assertText', selector: '#count', contains: '0' },
    { action: 'tap', selector: '#inc' },
    { action: 'tap', selector: '#inc' },
    { action: 'assertText', selector: '#count', contains: '2' },
    { action: 'tap', selector: '#double' },
    { action: 'assertText', selector: '#count', contains: '4' },
    { action: 'tap', selector: '.reset' },
    { action: 'assertText', selector: '#count', contains: '0' },
    { action: 'screenshot', name: `${label}-index` }
  ] }))
  show('run 首页计数器', brief(r1))
  check(r1.ok && r1.summary.steps === 10, `首页计数器 ${r1.summary.passed}/${r1.summary.steps}`)
  check(r1.coverage && r1.coverage.pages.visited >= 1 && r1.coverage.note.elements, '返回覆盖率与口径说明')

  // JS 覆盖率：此刻只访问过首页 —— 入口应已覆盖（自启动统计），其余页面的函数一个都没执行
  let mid = null
  if (covMode) {
    const js = data(await call('wxmp_generate_report', { title: `${label} · JS 覆盖率（首页之后）` })).summary.jsCoverage
    mid = js
    for (const f of (js && js.files) || []) console.log(`    行 ${f.lines.covered}/${f.lines.total} · 函数 ${f.functions.covered}/${f.functions.total}  ${f.file}`)
    // Taro 的入口 app.js 被 entry-cache 编译掉了，产物里没有它的 sourcemap；首页模块自启动就会加载，用它验证「从启动算」
    const entry = js && js.files.find((f) => f.file === 'src/pages/index/index.vue')
    check(js && js.fromStart === true && js.files.length >= 5, `报告带 JS 覆盖率（自启动统计，业务文件 ${(js && js.files.length) || 0} 个）`)
    check(entry && entry.lines.pct >= 30 && entry.functions.covered >= 4, `首页模块自启动起已覆盖（${entry ? entry.file + ' 行 ' + entry.lines.pct + '%，函数 ' + entry.functions.covered + '/' + entry.functions.total : '未找到'}）`)
    check(mid && mid.files.every((f) => /^(src\/)/.test(f.file)) && !mid.files.some((f) => /node_modules|dist\//.test(f.file)), '只列业务源码（src/ 下，不含依赖与产物）')
    const idle = ['form', 'list', 'detail'].map((p) => js && js.files.find((f) => f.file === `src/pages/${p}/index.vue`))
    check(idle.every((f) => f && f.functions.covered === 0 && f.lines.pct < 100), `没访问过的页面函数覆盖为 0（${idle.map((f) => (f ? f.functions.covered + '/' + f.functions.total + ' fn，行 ' + f.lines.pct + '%' : '缺')).join('；')}）`)
    check(js && ['html', 'lcov', 'json'].every((k) => fs.existsSync(path.join(project, '.wx-autotest', js.artifacts[k]))), 'istanbul HTML / lcov / coverage-final.json 已生成')
  }

  const r2 = data(await call('wxmp_run_steps', { title: '表单交互', steps: [
    { action: 'tap', selector: '#nav-form' },
    { action: 'assertPage', path: 'pages/form/index' },
    { action: 'tap', selector: '#submit' },
    { action: 'assertText', selector: '#form-error', equals: '姓名至少 2 个字' },
    { action: 'input', selector: '#name', value: '张三丰' },
    { action: 'tap', selector: '#submit' },
    { action: 'assertText', selector: '#form-error', equals: '请先同意协议' },
    { action: 'input', selector: '#remark', value: '备注内容' },
    { action: 'switch', selector: '#agree' },
    { action: 'trigger', selector: '#city', type: 'change', detail: { value: 2 } },
    { action: 'slide', selector: '#score', value: 60 },
    { action: 'trigger', selector: '#score', type: 'change', detail: { value: 60 } },
    { action: 'trigger', selector: '#gender', type: 'change', detail: { value: '女' } },
    { action: 'trigger', selector: '#hobbies', type: 'change', detail: { value: ['阅读', '音乐'] } },
    { action: 'tap', selector: '#submit' },
    { action: 'assertText', selector: '#form-result', equals: '提交成功: 张三丰 / 广州 / 60 / 女 / 阅读,音乐' },
    { action: 'screenshot', name: `${label}-form` },
    { action: 'back' },
    { action: 'assertPage', path: 'pages/index/index' }
  ] }))
  show('run 表单交互', brief(r2))
  check(r2.ok && r2.summary.steps === 19, `表单交互 ${r2.summary.passed}/${r2.summary.steps}`)

  const r3 = data(await call('wxmp_run_steps', { title: '列表搜索 + 详情（mock 接口）', steps: [
    { action: 'mock', method: 'request', function: MOCK_REQUEST },
    { action: 'tap', selector: '#nav-list' },
    { action: 'assertPage', path: 'pages/list/index' },
    { action: 'waitFor', selector: '#item-1' },
    { action: 'assertText', selector: '#item-1', contains: 'Mock 条目 1' },
    { action: 'input', selector: '#search', value: '条目 2' },
    { action: 'tap', selector: '#search-btn' },
    { action: 'waitFor', selector: '#item-1', gone: true },
    { action: 'assertMissing', selector: '#item-3' },
    { action: 'assertText', selector: '#item-2', contains: 'Mock 条目 2' },
    { action: 'tap', selector: '#item-2' },
    { action: 'assertPage', path: 'pages/detail/index' },
    { action: 'waitFor', selector: '#detail-title' },
    { action: 'assertText', selector: '#detail-title', contains: 'Mock 详情标题' },
    { action: 'assertStorage', key: 'last_detail_id', equals: '2' },
    { action: 'assertMockCalled', method: 'request', contains: '/detail' },
    { action: 'screenshot', name: `${label}-detail` },
    { action: 'mock', method: 'showModal', result: { confirm: true, cancel: false } },
    { action: 'tap', selector: '#show-modal' },
    { action: 'assertText', selector: '#modal-result', contains: 'confirm:false' },
    { action: 'restore', method: 'showModal' }
  ] }))
  show('run 列表搜索 + 详情', brief(r3))
  check(r3.ok && r3.summary.steps === 21, `列表搜索 + 详情 ${r3.summary.passed}/${r3.summary.steps}`)

  // request 的 mock 保持生效，巡检依赖接口的页面
  const sm = data(await call('wxmp_smoke_pages', { title: '页面巡检', pageParams: { 'pages/detail/index': 'id=42' } }))
  show('smoke', { ...brief(sm), pagesChecked: sm.pagesChecked })
  check(sm.ok && sm.summary.steps === 12 && sm.pagesChecked.length === 4, `页面巡检 ${sm.summary.passed}/${sm.summary.steps}`)

  const r4 = data(await call('wxmp_run_steps', { title: '异常捕获（预期异常）', steps: [
    { action: 'navigate', method: 'reLaunch', url: '/pages/index/index' },
    { action: 'tap', selector: '#throw', expectException: true },
    { action: 'tap', selector: '#async-throw', expectException: true },
    { action: 'tap', selector: '#log' }
  ] }))
  show('run 异常捕获', brief(r4))
  const exp = r4.steps.flatMap((s) => s.exceptions || [])
  check(r4.ok && exp.length === 2 && exp.every((e) => e.expected && e.source), `异常捕获 ${r4.summary.passed}/${r4.summary.steps}，两条预期异常都映射到源码`)
  for (const e of exp) console.log(`    ${e.kind} 「${e.message}」\n      源码 ${e.source.file}:${e.source.line}（产物 ${e.source.bundle}）\n      命中行: ${(e.source.code || '').trim().slice(0, 120)}`)
  check(exp.every((e) => e.source && /throw|Error|reject/i.test(e.source.code || '')), '源码行命中 throw/reject 语句（行号是源码行而不是产物行）')

  const r5 = data(await call('wxmp_run_steps', { title: '断言失败示例', steps: [
    { action: 'assertText', selector: '#count', contains: '999' },
    { action: 'tap', selector: '#not-exist' },
    { action: 'tap', selector: '#throw' }
  ] }))
  show('run 断言失败示例（应 3 个 FAIL）', stepRows(r5))
  check(r5.summary.failed === 3 && r5.steps.every((s) => s.screenshot), '断言失败示例 3 个 FAIL 且都自动截图')
  const md5 = await call('wxmp_run_steps', { title: 'markdown 输出', steps: [{ action: 'assertText', selector: '#count', notEmpty: true }, { action: 'assertText', selector: '#count', equals: '999' }] })
  console.log('\n== run (markdown)\n' + md5.text)
  check(/^\*\*markdown 输出\*\* — 2 步/.test(md5.text) && /\| FAIL \|/.test(md5.text) && /shots\/fail-[\w.-]+\.png/.test(md5.text), 'run 默认输出 markdown，含失败步骤截图路径')

  // 总超时：到点后当前步骤记为 ERROR 并停止后续步骤
  const to = data(await call('wxmp_run_steps', { title: '总超时', steps: Array.from({ length: 5 }, () => ({ action: 'wait', ms: 1000 })), timeoutMs: 1500 }))
  show('总超时', { summary: to.summary, timedOut: to.timedOut, cancelled: to.cancelled, last: to.steps[to.steps.length - 1] })
  check(to.timedOut === true && to.cancelled === false && to.steps.length < 5 && to.steps[to.steps.length - 1].status === 'ERROR' && /总超时/.test(to.steps[to.steps.length - 1].message), `总超时后停止（执行了 ${to.steps.length}/5 步）`)

  // 进度通知：客户端传了 progressToken 才发
  const notes = []
  await call('wxmp_run_steps', { title: '进度', steps: [{ action: 'wait', ms: 0 }, { action: 'wait', ms: 0 }, { action: 'wait', ms: 0 }] }, { _meta: { progressToken: 'tok-1' }, sendNotification: async (n) => notes.push(n.params) })
  check(notes.length === 3 && notes[2].progress === 3 && notes[2].total === 3 && notes[2].progressToken === 'tok-1', `进度通知 ${notes.length} 条，最后一条 ${notes.length ? notes[notes.length - 1].progress + '/' + notes[notes.length - 1].total : '-'}`)
  await call('wxmp_run_steps', { title: '无进度令牌', steps: [{ action: 'wait', ms: 0 }], format: 'json' })
  check(notes.length === 3, '客户端没传 progressToken 时不发通知')

  // 用户取消：外部 signal 中止后当前步骤记为 ERROR 并停止，该用例不计入报告
  const ac = new AbortController()
  const cancelling = call('wxmp_run_steps', { title: '用户取消', steps: [{ action: 'assertText', selector: '#count', contains: '' }, { action: 'wait', ms: 3000 }, { action: 'wait', ms: 3000 }, { action: 'tap', selector: '#inc' }] }, { signal: ac.signal })
  setTimeout(() => ac.abort('用户点了停止'), 900)
  const uc = data(await cancelling)
  const ucCase = __test.state().cases.find((c) => c.title === '用户取消')
  const afterCount = data(await call('wxmp_inspect_page', { selector: '#count', format: 'json' })).element.text
  show('用户取消', { summary: uc.summary, cancelled: uc.cancelled, timedOut: uc.timedOut, last: uc.steps[uc.steps.length - 1].message, countAfter: afterCount })
  check(uc.cancelled === true && uc.timedOut === false && uc.steps.length === 2 && uc.steps[1].status === 'ERROR' && /已中止: 用户点了停止/.test(uc.steps[1].message) && afterCount === '计数: 0', `用户取消后停止（执行了 ${uc.steps.length}/4 步，其后的 tap 没有执行）`)
  check(ucCase && ucCase.cancelled === true, '被取消的用例带 cancelled 标记')

  // ---------- 手势、文本定位、组件方法 ----------
  const isUni = attach.framework === 'uni-app'
  const g1 = data(await call('wxmp_run_steps', { title: '手势与文本定位', steps: [
    { action: 'navigate', method: 'reLaunch', url: '/pages/index/index' },
    { action: 'waitFor', selector: '#lp' },
    { action: 'longpress', selector: '#lp' },
    { action: 'assertText', selector: '#lp', contains: '长按区: 1' },
    { action: 'swipe', selector: '#pad', direction: 'right', distance: 90 },
    { action: 'assertText', selector: '#pad-log', contains: 'end:' },
    { action: 'scroll', selector: '#sv', y: 150 },
    { action: 'wait', ms: 600 },
    { action: 'assertText', selector: '#sv-pos', matches: '滚动位置: 150' },
    { action: 'tap', selector: 'button', text: '翻倍' },
    { action: 'tap', selector: '.pad', index: 1 },
    { action: 'waitFor', selector: 'button', text: '翻倍' },
    { action: 'scroll', y: 200 },
    { action: 'scroll', y: 0 }
  ] }))
  show('run 手势与文本定位', brief(g1))
  check(g1.ok && g1.summary.steps === 14, `手势与文本定位 ${g1.summary.passed}/${g1.summary.steps}`)
  check(g1.steps[2].detail.includes('"via":"touch"') && g1.steps[4].detail.includes('"to":[') && g1.steps[6].detail.includes('"hit":'), '长按 / 滑动 / scroll-view 滚动都真实生效')
  const vm = data(await call('wxmp_run_steps', { title: '组件方法 callVm', steps: [
    { action: 'callVm', selector: '.box-host', method: 'resetTo', args: [21] },
    { action: 'callVm', selector: '.box-host', method: 'double' }
  ] }))
  show('run callVm', brief(vm))
  if (isUni) check(vm.ok && /"result":"?42"?/.test(vm.steps[1].detail), `callVm 在 uni-app 上有返回值（${vm.steps[1].detail}）`)
  else check(vm.steps.every((s) => s.status === 'FAIL' && /Taro 不支持 callVm/.test(s.hint)), 'Taro 上 callVm 给出明确的「不支持」提示')

  // ---------- 网络模拟：请求打本地 http 服务，offline / block / throttle / online 依次切换 ----------
  const srv = http.createServer((req, res) => (req.url === '/big' ? res.end(Buffer.alloc(200 * 1024, 97)) : res.end('tiny-ok')))
  await new Promise((res) => srv.listen(0, '127.0.0.1', res))
  const origin = `http://127.0.0.1:${srv.address().port}`
  const REQ = (u) => `function () { return new Promise(function (resolve) { var t = Date.now(); wx.request({ url: ${JSON.stringify(u)}, timeout: 20000, success: function () { resolve({ ok: true, ms: Date.now() - t }) }, fail: function (e) { resolve({ ok: false, ms: Date.now() - t, err: String(e.errMsg) }) } }) }) }`
  // 前面的用例给 request 装了 mock：先还原，请求才真正走网络
  const net = data(await call('wxmp_run_steps', { title: '网络模拟', steps: [
    { action: 'restore', method: 'request' },
    { action: 'callFunction', fn: REQ(origin + '/tiny') },
    { action: 'network', mode: 'offline' },
    { action: 'callFunction', fn: REQ(origin + '/tiny') },
    { action: 'network', mode: 'block', block: ['*/big'] },
    { action: 'callFunction', fn: REQ(origin + '/big') },
    { action: 'callFunction', fn: REQ(origin + '/tiny') },
    { action: 'network', mode: 'throttle', downloadKbps: 60 },
    { action: 'callFunction', fn: REQ(origin + '/big') },
    { action: 'network', mode: 'online' },
    { action: 'callFunction', fn: REQ(origin + '/tiny') }
  ] }))
  srv.close()
  const rq = (i) => JSON.parse(JSON.parse(net.steps[i].detail).result)
  show('run 网络模拟', { steps: stepRows(net), results: net.steps.filter((s) => s.action === 'callFunction').map((s) => JSON.parse(s.detail)) })
  check(net.ok && rq(1).ok && !rq(3).ok && !rq(5).ok && rq(6).ok && rq(8).ms > rq(1).ms + 1000 && rq(10).ok, `网络模拟：offline 失败、block 只拦匹配的 URL、throttle 变慢（${rq(1).ms}ms -> ${rq(8).ms}ms）、online 恢复`)
  // 列表页：接口请求在离线下失败并渲染错误提示；还原 mock 与网络后恢复
  const lp = data(await call('wxmp_run_steps', { title: '列表页离线', steps: [
    { action: 'network', mode: 'offline' },
    // 请求失败在夹具里是未捕获的 Promise 拒绝：这是离线的预期表现
    { action: 'navigate', method: 'reLaunch', url: '/pages/list/index', expectException: true },
    { action: 'waitFor', selector: '#list-error', timeout: 8000 },
    { action: 'assertText', selector: '#list-error', contains: '加载失败' },
    { action: 'network', mode: 'online' },
    { action: 'mock', method: 'request', function: MOCK_REQUEST },
    { action: 'tap', selector: '#search-btn' },
    { action: 'waitFor', selector: '#item-1' },
    { action: 'assertText', selector: '#item-1', contains: 'Mock 条目 1' }
  ] }))
  show('run 列表页离线', brief(lp))
  check(lp.ok && lp.summary.steps === 9, `列表页离线失败、恢复后加载 ${lp.summary.passed}/${lp.summary.steps}`)

  // ---------- 重跑与 setData ----------
  const rr = data(await call('wxmp_run_steps', { title: '重跑稳定性', rerun: 3, steps: [
    { action: 'navigate', method: 'reLaunch', url: '/pages/index/index' },
    { action: 'waitFor', selector: '#inc' },
    { action: 'tap', selector: '#inc' },
    { action: 'tap', selector: '#inc' },
    { action: 'assertText', selector: '#count', contains: '计数: 2' }
  ] }))
  show('rerun', { ok: rr.ok, passRate: rr.passRate, reruns: rr.reruns, failedRuns: rr.failedRuns, runs: rr.runs, setData: rr.setData })
  check(rr.ok && rr.passRate === 1 && rr.reruns === 3 && rr.failedRuns.length === 0 && rr.runs[1].isolation === 'default', `rerun:3 全部通过（passRate ${rr.passRate}，每次重跑前重新隔离）`)
  check(rr.setData && rr.setData.calls > 0 && rr.setData.bytes > 0, `rerun 结果带 setData 统计（${rr.setData ? rr.setData.calls + ' 次 / ' + rr.setData.bytes + ' 字符' : '无'}）`)

  // ---------- 场景：同一份文件 ----------
  const scenarioFile = path.join(os.tmpdir(), `wxmp-scenario-${label}.json`)
  fs.writeFileSync(scenarioFile, JSON.stringify({
    name: '首页冒烟',
    given: [{ action: 'navigate', method: 'reLaunch', url: '/pages/index/index' }, { action: 'waitFor', selector: '#inc' }],
    cases: [
      { title: '加一后计数为 1', when: [{ action: 'tap', selector: '#inc' }], then: [{ action: 'assertText', selector: '#count', contains: '计数: 1' }] },
      { title: '长按触发 longpress', when: [{ action: 'longpress', selector: '#lp' }], then: [{ action: 'assertText', selector: '#lp', contains: '长按区: 1' }] },
      { title: '故意失败（验证失败路径）', when: [], then: [{ action: 'assertText', selector: '#count', contains: '计数: 99' }] }
    ]
  }))
  const sc = data(await call('wxmp_run_scenario', { file: scenarioFile }))
  show('scenario', { ok: sc.ok, summary: sc.summary, cases: sc.cases.map((c) => ({ title: c.title, ok: c.ok, passed: c.passed, firstFail: c.firstFail && c.firstFail.message, setData: c.setData })) })
  check(sc.summary.cases === 3 && sc.summary.passed === 2 && sc.summary.failed === 1 && sc.cases[2].firstFail.action === 'assertText', `场景执行 3 个用例（通过 ${sc.summary.passed}，失败 ${sc.summary.failed}，失败用例带首个失败步骤）`)
  const scOnly = data(await call('wxmp_run_scenario', { file: scenarioFile, only: '长按', rerun: 2 }))
  check(scOnly.summary.cases === 1 && scOnly.cases[0].reruns === 2 && scOnly.cases[0].passRate === 1, '场景 only 过滤 + rerun 覆盖')
  threw = ''
  try { await call('wxmp_run_scenario', { file: scenarioFile, only: '不存在的用例' }) } catch (e) { threw = e.message }
  check(/没有匹配到用例/.test(threw), 'only 没匹配到用例时给出明确提示')
  const badFile = path.join(os.tmpdir(), `wxmp-bad-${label}.json`)
  fs.writeFileSync(badFile, JSON.stringify({ name: 'x', cases: [{ title: 'a', when: [{ action: 'tap' }] }] }))
  threw = ''
  try { await call('wxmp_run_scenario', { file: badFile }) } catch (e) { threw = e.message }
  check(/tap 必填/.test(threw) && __test.state().cases.every((c) => c.title !== 'a'), '场景里写错的步骤整体报错、不执行')

  // 记录没被清：用例数应包含上面所有批次
  const casesBefore = __test.state().cases.length
  check(casesBefore >= 10, `会话记录累计 ${casesBefore} 个用例（生成报告前不清）`)

  const ex = data(await call('wxmp_list_exceptions', {}))
  show('exceptions (默认不含预期内)', { sessionAlive: ex.sessionAlive, unexpected: ex.unexpected, expectedHidden: ex.expectedHidden, exceptions: ex.exceptions.items.map((e) => `${e.kind} 「${e.message}」 ×${e.repeats || 1} @ ${e.source ? e.source.file + ':' + e.source.line : '未映射'}`), logs: ex.logs.items.map((l) => `${l.type} ${l.text.slice(0, 100)} ×${l.repeats || 1}`) })
  check(ex.exceptions.items.every((e) => !e.expected) && ex.expectedHidden >= 2, `默认过滤预期内异常（隐藏 ${ex.expectedHidden} 条）`)
  check(ex.logs.items.every((l) => l.type === 'warn' || l.type === 'error'), `日志只含 warn/error（${ex.logs.items.map((l) => l.type).join(',') || '无'}）`)
  check(ex.logs.items.every((l) => !/^\[system\]|^\{\}$|^Error$/.test(l.text)), '日志里没有系统噪声与 "Error {}" 重复项')
  const exAll = data(await call('wxmp_list_exceptions', { includeExpected: true }))
  check(exAll.exceptions.items.filter((e) => e.expected).length >= 2, 'includeExpected 能看到预期内异常')
  const exPage = data(await call('wxmp_list_exceptions', { limit: 2, includeExpected: true }))
  check(exPage.exceptions.items.length === 2 && exPage.exceptions.hasMore && exPage.exceptions.nextOffset === 2, 'exceptions 分页')
  const exNext = data(await call('wxmp_list_exceptions', { limit: 2, offset: 2, includeExpected: true }))
  check(exNext.exceptions.items.length >= 1 && exNext.exceptions.items[0].message + exNext.exceptions.items[0].expected !== exPage.exceptions.items[0].message + exPage.exceptions.items[0].expected, 'exceptions 翻页内容不同')
  check(!ex.logs.items.some((l) => /Promise reject|count 越界/.test(l.text)), '已作为异常记录的错误不在日志里重复出现')
  check(ex.logs.items.every((l) => !l.repeats), '两个通道上报的同一条日志只记一条（无 ×2）')

  // 报告可重复生成；默认不清记录
  const rep1 = data(await call('wxmp_generate_report', { title: `小程序自动化测试报告 · ${label}` }))
  const rep2 = data(await call('wxmp_generate_report', { title: `小程序自动化测试报告 · ${label}（二次）` }))
  show('report', { ...rep1, summary: { ...rep1.summary, coverage: undefined } })
  check(rep1.ok === false && fs.existsSync(rep1.htmlFile) && fs.existsSync(rep1.junitFile) && rep1.recordsCleared === false, `生成报告（${path.basename(rep1.htmlFile)}，${rep1.summary.steps} 步 / 失败 ${rep1.summary.failed} / 异常 ${rep1.summary.exceptions}）`)
  check(rep2.htmlFile !== rep1.htmlFile && __test.state().cases.length === casesBefore, '报告可重复生成且不清空记录')
  check(rep1.summary.steps === __test.state().cases.filter((c) => !c.cancelled).reduce((n, c) => n + c.steps.length, 0), '被用户取消的用例不计入报告')
  const html1 = fs.readFileSync(rep1.htmlFile, 'utf8')
  check(html1.includes('setData 性能') && html1.includes('重跑结果') && rep1.summary.stability.rerunCases >= 1 && rep1.summary.setData.calls > 0, `报告含 setData 性能与重跑结果两节（重跑用例 ${rep1.summary.stability.rerunCases} 个，setData ${rep1.summary.setData.calls} 次）`)
  if (covMode) {
    const js = rep1.summary.jsCoverage
    const grew = ['form', 'list', 'detail'].map((p) => [p, mid.files.find((f) => f.file === `src/pages/${p}/index.vue`), js && js.files.find((f) => f.file === `src/pages/${p}/index.vue`)])
    for (const f of (js && js.files) || []) console.log(`    行 ${f.lines.covered}/${f.lines.total} · 函数 ${f.functions.covered}/${f.functions.total}  ${f.file}  未覆盖 ${f.uncoveredLines}`)
    check(grew.every(([, a, b]) => b && b.functions.covered > a.functions.covered && b.lines.covered > a.lines.covered), `访问过的页面覆盖增长（${grew.map(([p, a, b]) => `${p} 函数 ${a.functions.covered}->${b ? b.functions.covered : '?'}`).join('，')}）`)
    check(js && js.rebuilds === 0 && js.fromStart, `执行全程逻辑层没有被重建（rebuilds=${js && js.rebuilds}）`)
    check(js && js.totals.lines.pct > mid.totals.lines.pct && js.totals.lines.pct < 100, `合计行覆盖 ${mid.totals.lines.pct}% -> ${js ? js.totals.lines.pct : '?'}%（有未覆盖代码，未虚高）`)
    check(fs.readFileSync(rep1.htmlFile, 'utf8').includes('JS 精确覆盖率') && /coverage\.js\.lines" value="\d+%/.test(fs.readFileSync(rep1.junitFile, 'utf8')), 'HTML / JUnit 报告里有 JS 覆盖率')
    const md = await call('wxmp_generate_report', { title: `${label} · JS 覆盖率（markdown）` })
    console.log('\n== report (markdown)\n' + md.text.slice(0, 1500))
    check(/^\| .*\.vue \| \d+\/\d+/m.test(md.text) && /istanbul HTML/.test(md.text), '报告 markdown 含逐文件覆盖率表')
  }

  const reset = data(await call('wxmp_reset_session', {}))
  show('reset', reset)
  check(reset.ok && reset.page === 'pages/index/index' && reset.recordsCleared === false && __test.state().cases.length === casesBefore, `reset 恢复环境但保留记录（还原 mock: ${reset.restored.join(',') || '无'}；用例 ${__test.state().cases.length}/${casesBefore}）`)
  const rep3 = data(await call('wxmp_generate_report', {}))
  check(rep3.summary.steps === rep1.summary.steps, 'reset 之后仍能生成同样的报告')

  const shot = data(await call('wxmp_capture_screenshot', { name: `${label}-now` }))
  check(fs.existsSync(path.join(attach.artifactsDir, shot.file)), `独立截图 ${shot.file}（产物落在 ${attach.artifactsDir}）`)

  // 返回体上限：用离线构造的超长结果验证 deliver 的精简与截断（不依赖模拟器）
  const runTool = TOOLS.find((t) => t.name === 'wxmp_run_steps')
  const big = { ok: true, title: 'big', summary: { steps: 100, passed: 100, failed: 0 }, steps: Array.from({ length: 100 }, (_, i) => ({ i: i + 1, action: 'callFunction', target: 'fn', status: 'PASS', message: '', detail: 'x'.repeat(600), ms: 1 })), coverage: { pages: { defined: 1, visited: 1 }, elements: { reachable: 1, touched: 1, pct: 100 }, note: {} } }
  for (const format of ['json', 'markdown']) {
    const r = deliver(runTool, { format }, big)
    const d = r.structuredContent
    check(r.content[0].text.length <= 25000 && d.truncated === true && d.steps[0].detail === undefined && /25000/.test(d.note) && r.content[0].text.length === (format === 'json' ? JSON.stringify(d) : runTool.markdown(d)).length, `${format} 超长结果被精简到 ${r.content[0].text.length} 字符并带截断提示`)
  }
  const small = deliver(runTool, { format: 'json' }, { ...big, steps: big.steps.slice(0, 2), summary: { steps: 2, passed: 2, failed: 0 } })
  check(small.structuredContent.truncated === undefined && small.structuredContent.steps[0].detail.length === 600, '未超长的结果原样返回')

  // reset 清记录：之后没有用例可出报告
  const reset2 = data(await call('wxmp_reset_session', { clearRecords: true }))
  check(reset2.recordsCleared === true && __test.state().cases.length === 0, 'reset{clearRecords} 才清空记录')
  threw = ''
  try { await call('wxmp_generate_report', {}) } catch (e) { threw = e.message }
  check(/还没有任何用例记录/.test(threw), '清空后生成报告给出明确提示')

  const closed = data(await call('wxmp_close_project', {}))
  check(closed.closed === true, '关闭项目')
  if (covMode) check(__test.session() === null, '关闭项目时调试连接一并断开')

  const bad = checks.filter((c) => !c).length
  console.log(`\nE2E ${label}: ${checks.length - bad}/${checks.length} 项通过`)
  process.exit(bad ? 1 : 0)
})().catch((e) => { console.error('E2E FAIL:', e && e.stack ? e.stack : e); process.exit(1) })
