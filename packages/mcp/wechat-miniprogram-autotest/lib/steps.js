// 步骤 DSL：AI 一次下发多步，这里先做全量参数校验，再逐步执行并给出每步的状态/证据。
// 断言只针对渲染结果（两个框架的 Page.getData 都拿不到业务字段名）。
const path = require('path')
const { ChannelStuck, StepFail, Cancelled, sleep, checkAbort, reasonOf, norm, trim } = require('./automator')

const NAV_METHODS = ['navigateTo', 'redirectTo', 'reLaunch', 'switchTab', 'navigateBack']
const INPUT_TAG = /^(input|textarea)$/
const COMMON = ['action', 'expectException', 'screenshot'] // 所有 action 都可带的字段
const RANGES = { ms: [0, 30000], timeout: [100, 60000], settleMs: [0, 10000], times: [0, 1000000], delay: [0, 120000] }

function assert(cond, msg) { if (!cond) throw new StepFail(msg) }
const brief = (v, n = 300) => trim(typeof v === 'string' ? v : JSON.stringify(v), n)

// ---------- 参数校验（执行前全量校验，任何一个步骤写错都不开始执行） ----------
const isStr = (v) => typeof v === 'string' || typeof v === 'number'
const isFn = (v) => typeof v === 'string' && /^\s*(function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(v)
const TYPES = {
  string: { ok: isStr, msg: '应为字符串' },
  number: { ok: (v) => typeof v === 'number' && Number.isFinite(v), msg: '应为数字' },
  int: { ok: (v) => Number.isInteger(v), msg: '应为整数' },
  boolean: { ok: (v) => typeof v === 'boolean', msg: '应为 true/false' },
  array: { ok: (v) => Array.isArray(v), msg: '应为数组' },
  selector: { ok: (v) => typeof v === 'string' && /^(#[\w-]+|\.[\w-]+|[a-zA-Z][\w-]*)$/.test(v), msg: '只支持 #id、.class 或标签名（不支持 [data-*]、xpath、后代选择器）' },
  wxMethod: { ok: (v) => typeof v === 'string' && /^[A-Za-z_$][\w$]*$/.test(v), msg: '应为 wx API 方法名，如 request、login（不带 wx. 前缀）' },
  function: { ok: isFn, msg: '应为函数字符串，如 "function () { return 1 }"' },
  regex: { ok: (v) => { try { new RegExp(v); return typeof v === 'string' } catch (e) { return false } }, msg: '不是合法的正则表达式' },
}

// 每个 action：required 必填；optional 可选；types 字段类型；oneOf 必须且只能提供一个
const SPEC = {
  navigate: { required: [], optional: ['method', 'url'], types: { method: 'string', url: 'string' }, check: (s, at) => (s.method === 'navigateBack' || s.url !== undefined ? [] : [`${at}: navigate 除 navigateBack 外必须提供 url`]) },
  tap: { required: ['selector'], optional: ['settleMs'], types: { selector: 'selector', settleMs: 'number' } },
  input: { required: ['selector', 'value'], optional: [], types: { selector: 'selector', value: 'string' } },
  switch: { required: ['selector'], optional: [], types: { selector: 'selector' } },
  trigger: { required: ['selector'], optional: ['type', 'detail'], types: { selector: 'selector', type: 'string' } },
  slide: { required: ['selector', 'value'], optional: [], types: { selector: 'selector', value: 'number' } },
  back: { required: [], optional: [] },
  wait: { required: ['ms'], optional: [], types: { ms: 'int' } },
  waitFor: { required: ['selector'], optional: ['timeout', 'gone'], types: { selector: 'selector', timeout: 'int', gone: 'boolean' } },
  assertText: { required: ['selector'], optional: ['contains', 'equals', 'matches', 'missing', 'notEmpty'], oneOf: ['contains', 'equals', 'matches', 'missing', 'notEmpty'], types: { selector: 'selector', contains: 'string', equals: 'string', missing: 'string', matches: 'regex', notEmpty: 'boolean' } },
  assertExists: { required: ['selector'], optional: [], types: { selector: 'selector' } },
  assertMissing: { required: ['selector'], optional: [], types: { selector: 'selector' } },
  assertPage: { required: ['path'], optional: [], types: { path: 'string' } },
  assertStorage: { required: ['key'], optional: ['equals'], types: { key: 'string' } },
  assertMockCalled: { required: ['method'], optional: ['contains', 'times'], types: { method: 'wxMethod', contains: 'string', times: 'int' } },
  callFunction: { required: ['fn'], optional: ['args'], types: { fn: 'function', args: 'array' } },
  callWx: { required: ['method'], optional: ['args'], types: { method: 'wxMethod', args: 'array' } },
  setStorage: { required: ['key', 'value'], optional: [], types: { key: 'string' } },
  mock: { required: ['method'], optional: ['result', 'reject', 'function', 'delay'], oneOf: ['result', 'reject', 'function'], types: { method: 'wxMethod', function: 'function', delay: 'number' } },
  restore: { required: ['method'], optional: [], types: { method: 'wxMethod' } },
  restoreAll: { required: [], optional: [] },
  screenshot: { required: [], optional: ['name'], types: { name: 'string' } },
}

function validateStep(s, i) {
  const at = `steps[${i}]`
  if (!s || typeof s !== 'object' || Array.isArray(s)) return [`${at} 应为对象`]
  const spec = SPEC[s.action]
  if (!spec) return [`${at}: 未知 action "${s.action}"，可用: ${Object.keys(SPEC).join(' / ')}`]
  const errs = []
  const fields = [...spec.required, ...spec.optional]
  const allowed = [...COMMON, ...fields]
  for (const k of Object.keys(s)) if (!allowed.includes(k)) errs.push(`${at}.${k}: ${s.action} 不支持该字段（可用字段: ${[...COMMON, ...fields].filter((k) => k !== 'action').join(', ') || '无'}）`)
  for (const k of spec.required) if (s[k] === undefined || s[k] === '') errs.push(`${at}.${k}: ${s.action} 必填`)
  if (spec.oneOf) {
    const hit = spec.oneOf.filter((k) => s[k] !== undefined)
    if (hit.length !== 1) errs.push(`${at}: ${s.action} 必须且只能提供 ${spec.oneOf.join(' / ')} 之一${hit.length ? '' : '（不带比较条件会被判为参数错误，不会静默通过）'}`)
  }
  if (s.action === 'navigate' && s.method !== undefined && !NAV_METHODS.includes(s.method)) errs.push(`${at}.method: 只能是 ${NAV_METHODS.join(' / ')}`)
  if (s.notEmpty === false) errs.push(`${at}.notEmpty: 要断言非空请写 true；断言为空请用 assertMissing`)
  for (const k of fields) {
    const v = s[k]
    if (v === undefined) continue
    const t = spec.types && spec.types[k]
    if (t && !TYPES[t].ok(v)) errs.push(`${at}.${k}: ${TYPES[t].msg}`)
    const r = RANGES[k]
    if (r && !(v >= r[0] && v <= r[1])) errs.push(`${at}.${k}: 取值范围 ${r[0]} ~ ${r[1]}`)
  }
  for (const k of ['expectException', 'screenshot']) if (s[k] !== undefined && typeof s[k] !== 'boolean') errs.push(`${at}.${k}: 应为 true/false`)
  if (spec.check) errs.push(...spec.check(s, at))
  return errs
}

// 返回全部步骤的参数错误；空数组表示通过
function validateSteps(steps) {
  const errs = []
  if (!Array.isArray(steps)) return ['steps 应为数组']
  if (!steps.length) errs.push('steps 至少 1 步')
  steps.forEach((s, i) => errs.push(...validateStep(s, i)))
  return errs
}

// ---------- 执行 ----------
async function shot(ctx, name) {
  const file = path.join(ctx.shotsDir, String(name).replace(/[^\w.-]+/g, '_') + '.png')
  return path.relative(ctx.artifactsDir, await ctx.auto.screenshot(file))
}

// 页面变化后登记一次页面与元素清单，用于访问覆盖率
async function visit(ctx) {
  const p = await ctx.auto.top()
  if (p.pageId === ctx.lastPageId) return
  ctx.lastPageId = p.pageId
  const key = norm(p.path)
  ctx.pages.add(key)
  const info = await ctx.auto.inspect().catch(() => null)
  if (!info) return
  const known = ctx.elements.get(key) || new Map()
  for (const el of info.elements) {
    if (!el.selector) { ctx.unselectable.add(key + ' ' + el.tag + (el.text ? `(${el.text})` : '')); continue }
    if (!known.has(el.selector)) known.set(el.selector, { tag: el.tag, selector: el.selector, text: el.text, touched: false })
  }
  ctx.elements.set(key, known)
}

// 记录「这个元素被操作过」：选择器可能写成 id 或 class，按元素的全部 key 匹配
function touch(ctx, pathKey, keys) {
  for (const item of (ctx.elements.get(pathKey) || new Map()).values()) if (keys.includes(item.selector)) item.touched = true
}

async function keysOf(auto, el) {
  const a = await auto.send('Element.getAttributes', { pageId: el.pageId, elementId: el.elementId, names: ['id', 'class'] })
  return [...(a.attributes[0] ? ['#' + a.attributes[0]] : []), ...String(a.attributes[1] || '').split(/\s+/).filter(Boolean).map((c) => '.' + c)]
}

// 取元素 + 校验标签 + 登记访问，再执行操作
async function withElement(auto, ctx, s, tagRe, fn) {
  const el = await auto.element(s.selector)
  if (tagRe && !tagRe.test(el.tagName)) throw new StepFail(`${s.selector} 是 <${el.tagName}>，该 action 不适用`)
  touch(ctx, el.path, await keysOf(auto, el))
  return fn(el)
}

const valueOf = (auto, el, name = 'value') => auto.send('Element.getProperties', { pageId: el.pageId, elementId: el.elementId, names: [name] }).then((r) => r.properties[0])

const HANDLERS = {
  async navigate(auto, ctx, s) {
    const method = s.method || 'navigateTo'
    assert(NAV_METHODS.includes(method), `method 只能是 ${NAV_METHODS.join('/')}`)
    const p = await auto.navigate(method, s.url)
    return { path: norm(p.path), query: p.query || {}, depth: (await auto.stack()).length }
  },
  async tap(auto, ctx, s) {
    const navigated = await withElement(auto, ctx, s, null, (el) => auto.tap(s.selector, s.settleMs))
    return { navigated, page: norm((await auto.top()).path) }
  },
  async input(auto, ctx, s) {
    return withElement(auto, ctx, s, INPUT_TAG, async (el) => {
      await auto.send('Element.callFunction', { pageId: el.pageId, elementId: el.elementId, functionName: el.tagName + '.input', args: [String(s.value)] })
      await auto.pause(300)
      return { value: await valueOf(auto, el) }
    })
  },
  async switch(auto, ctx, s) {
    return withElement(auto, ctx, s, /^switch$/, async (el) => {
      await auto.send('Element.callFunction', { pageId: el.pageId, elementId: el.elementId, functionName: 'switch.tap', args: [] })
      await auto.pause(400)
      return { checked: await valueOf(auto, el, 'checked') }
    })
  },
  async trigger(auto, ctx, s) {
    const detail = s.detail === undefined ? {} : s.detail
    return withElement(auto, ctx, s, null, async (el) => {
      await auto.send('Element.triggerEvent', { pageId: el.pageId, elementId: el.elementId, type: s.type || 'change', detail })
      await auto.pause(400)
      return { type: s.type || 'change', detail }
    })
  },
  async slide(auto, ctx, s) {
    return withElement(auto, ctx, s, /^slider$/, async (el) => {
      await auto.send('Element.callFunction', { pageId: el.pageId, elementId: el.elementId, functionName: 'slider.slideTo', args: [Number(s.value)] })
      await auto.pause(400)
      return { value: await valueOf(auto, el) }
    })
  },
  async back(auto) { return { path: norm((await auto.navigate('navigateBack')).path) } },
  async wait(auto, ctx, s) { await auto.pause(s.ms); return { ms: s.ms } },

  async waitFor(auto, ctx, s) {
    const ms = s.timeout === undefined ? 8000 : s.timeout
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      const has = await auto.exists(s.selector)
      if (s.gone ? !has : has) return { selector: s.selector, waitedMs: Date.now() - t0 }
      await auto.pause(300)
    }
    throw new StepFail(s.gone ? `元素 ${s.selector} 在 ${ms}ms 内仍存在` : `元素未出现: ${s.selector}（${ms}ms）`)
  },

  async assertText(auto, ctx, s) {
    const text = await auto.textOf(s.selector)
    const actual = `实际「${trim(text, 120)}」`
    if (s.contains !== undefined) assert(text.indexOf(String(s.contains)) > -1, `期望包含「${s.contains}」，${actual}`)
    else if (s.missing !== undefined) assert(text.indexOf(String(s.missing)) === -1, `期望不包含「${s.missing}」，${actual}`)
    else if (s.equals !== undefined) assert(text.trim() === String(s.equals).trim(), `期望等于「${s.equals}」，${actual}`)
    else if (s.matches !== undefined) assert(new RegExp(s.matches).test(text), `期望匹配 /${s.matches}/，${actual}`)
    else assert(text.trim().length > 0, `元素 ${s.selector} 文本为空`)
    return { selector: s.selector, text: trim(text, 200) }
  },
  async assertExists(auto, ctx, s) { assert(await auto.exists(s.selector), `元素不存在: ${s.selector}`); return { selector: s.selector } },
  async assertMissing(auto, ctx, s) { assert(!(await auto.exists(s.selector)), `元素仍存在: ${s.selector}`); return { selector: s.selector } },
  async assertPage(auto, ctx, s) {
    const want = norm(s.path); const got = norm((await auto.top()).path)
    assert(got === want, `期望页面 ${want}，实际 ${got}`)
    return { path: got }
  },
  async assertStorage(auto, ctx, s) {
    const r = await auto.send('App.callWxMethod', { method: 'getStorageSync', args: [s.key] })
    if (s.equals !== undefined) assert(JSON.stringify(r.result) === JSON.stringify(s.equals), `storage ${s.key} 期望 ${JSON.stringify(s.equals)}，实际 ${JSON.stringify(r.result)}`)
    return { key: s.key, value: brief(r.result) }
  },
  async assertMockCalled(auto, ctx, s) {
    const all = await auto.mockCalls(s.method)
    const matched = s.contains === undefined ? all : all.filter((c) => JSON.stringify(c.args).indexOf(String(s.contains)) > -1)
    if (s.times !== undefined) assert(matched.length === s.times, `${s.method} 期望调用 ${s.times} 次，实际 ${matched.length} 次`)
    else assert(matched.length > 0, `${s.method} 未被调用`)
    return { method: s.method, times: matched.length, lastArgs: matched.length ? brief(matched[matched.length - 1].args, 300) : undefined }
  },

  // ⚠ 任意代码执行：fn 在小程序上下文里原样运行
  async callFunction(auto, ctx, s) { return { result: brief(await auto.callFunction(s.fn, s.args), 800) } },
  async callWx(auto, ctx, s) { return { result: brief((await auto.send('App.callWxMethod', { method: s.method, args: s.args || [] })).result, 500) } },
  async setStorage(auto, ctx, s) { await auto.send('App.callWxMethod', { method: 'setStorageSync', args: [s.key, s.value] }); return { key: s.key, value: s.value } },
  async mock(auto, ctx, s) { await auto.mock(s.method, s); return { method: s.method, mocked: [...auto.mocks.keys()] } },
  async restore(auto, ctx, s) { await auto.restore(s.method); return { method: s.method, mocked: [...auto.mocks.keys()] } },
  async restoreAll(auto) { const list = [...auto.mocks.keys()]; await auto.restoreAll(); return { restored: list } },
  async screenshot(auto, ctx, s, r) { return { screenshot: await shot(ctx, s.name || `shot-${ctx.runSeq}-${r.i}`) } },
}
Object.keys(HANDLERS).forEach((a) => { if (!SPEC[a]) throw new Error('缺少 ' + a + ' 的参数定义') })

function targetOf(s) { return s.selector || s.path || s.url || s.method || s.name || s.key || s.fn || '' }

// 把小程序内钩子攒的异常取出来放进错误队列（异步异常只能从这里拿）
async function flushHooks(auto) {
  const hooks = await auto.drainHooks().catch(() => ({ errs: [], rej: [] }))
  for (const e of hooks.rej) auto._pushError({ kind: 'unhandledRejection', message: e.message, stack: e.stack })
  for (const e of hooks.errs) auto._pushError({ kind: 'onError', message: e.message })
  await auto.settle() // 等 CDP 取 Error 属性的请求回来，避免漏掉同步异常
}

// 异常归属：钩子里攒的在本步结束时取出；expectException 为真时只记录不判失败
async function collect(auto, ctx, mark) {
  await flushHooks(auto)
  return auto.errorsSince(mark).map((e) => (ctx.mapper ? ctx.mapper.resolve(e) : e))
}

async function runSteps(auto, ctx, steps, opts = {}) {
  const errs = validateSteps(steps)
  if (errs.length) throw new Error('步骤参数有误，未执行任何步骤：\n' + errs.map((e) => '- ' + e).join('\n'))
  const signal = ctx.signal || null
  const out = []
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    const t0 = Date.now()
    const r = { i: i + 1, action: s.action, target: targetOf(s), status: 'PASS', detail: null, message: '', screenshot: '', ms: 0 }
    let cancelled = false
    // 之前步骤遗留的不算到本步
    await auto.drainHooks().catch(() => null)
    const mark = auto.errorMark()
    try {
      checkAbort(signal)
      r.detail = brief(await HANDLERS[s.action](auto, ctx, s, r), 600)
    } catch (e) {
      r.status = 'FAIL'
      r.message = e.message
      if (e instanceof ChannelStuck) { r.status = 'ERROR'; r.message = '通道卡死: ' + e.message; r.hint = '需要 wxmp_attach_project 重新开会话，然后从头执行用例' }
      else if (e instanceof Cancelled) cancelled = true
      else if (/no such element|not found|未出现|不存在/i.test(e.message)) r.hint = '用 wxmp_inspect_page 查看当前页面的可用选择器；接口返回后才渲染的节点前面加 waitFor'
    }
    await sleep(200)
    await visit(ctx).catch(() => null)
    r.exceptions = await collect(auto, ctx, mark)
    // 预期中的异常（expectException）只作为证据记录，不算会话级异常
    if (s.expectException) for (const e of r.exceptions) e.expected = true
    if (!cancelled && r.exceptions.some((e) => !e.expected) && r.status === 'PASS') { r.status = 'FAIL'; r.message = '页面抛出异常: ' + r.exceptions.find((e) => !e.expected).message }
    // 被取消（用户取消 / 总超时）的步骤可能执行到一半，状态不可信：统一记为 ERROR 并停止
    if (cancelled || (signal && signal.aborted)) { r.status = 'ERROR'; r.message = '已中止: ' + reasonOf(signal) }
    if (r.status !== 'PASS' && !r.screenshot) r.screenshot = await shot(ctx, `fail-${ctx.runSeq}-${i + 1}`).catch(() => '')
    else if (s.screenshot === true && !r.screenshot) r.screenshot = await shot(ctx, `step-${ctx.runSeq}-${i + 1}`).catch(() => '')
    r.ms = Date.now() - t0
    out.push(r)
    if (opts.onProgress) await opts.onProgress(i + 1, steps.length, r).catch(() => null)
    if (r.status === 'ERROR' || (r.status !== 'PASS' && opts.stopOnFail)) break
  }
  return out
}

function coverage(ctx) {
  const defined = ctx.appPages || []
  const visited = [...ctx.pages]
  const elements = []
  for (const [p, m] of ctx.elements) for (const el of m.values()) elements.push({ page: p, ...el })
  const touched = elements.filter((e) => e.touched).length
  return {
    pages: { defined: defined.length, visited: visited.filter((p) => defined.includes(p)).length, list: defined.map((p) => ({ path: p, visited: visited.includes(p) })) },
    elements: {
      reachable: elements.length, touched, pct: elements.length ? Math.round((touched / elements.length) * 100) : null,
      untouched: elements.filter((e) => !e.touched).map((e) => e.page + ' ' + e.selector + (e.text ? `(${e.text})` : ''))
    },
    unselectable: [...ctx.unselectable],
    note: {
      pages: '分母 = app.json 声明的页面（含分包）；visited = 本次会话打开过的页面',
      elements: '分母 = 已访问页面上、带 id 或 class 的可交互元素；未访问的页面与没有选择器的元素不计入。这个比例只说明「看得到的元素里交互过多少」，不是代码覆盖率',
      js: ctx.jsCoverage
        ? 'JS 精确覆盖率已开启（V8 Profiler，自启动累计）：行 / 分支 / 函数在 wxmp_generate_report 时输出'
        : '未开启 JS 精确覆盖率：wxmp_attach_project 传 coverage: true 可开启（需要开发者工具带 --remote-debugging-port 启动）'
    }
  }
}

module.exports = { runSteps, validateSteps, validateStep, flushHooks, coverage, visit, NAV_METHODS, ACTIONS: Object.keys(HANDLERS) }
