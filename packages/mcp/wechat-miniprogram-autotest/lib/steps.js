// 步骤 DSL：AI 一次下发多步，这里先做全量参数校验，再逐步执行并给出每步的状态/证据。
// 断言只针对渲染结果（两个框架的 Page.getData 都拿不到业务字段名）。
const path = require('path')
const { ChannelStuck, StepFail, Cancelled, sleep, checkAbort, reasonOf, norm, trim } = require('./automator')
const { isRenderTarget } = require('./cdp')

const NAV_METHODS = ['navigateTo', 'redirectTo', 'reLaunch', 'switchTab', 'navigateBack']
const INPUT_TAG = /^(input|textarea)$/
const COMMON = ['action', 'expectException', 'screenshot'] // 所有 action 都可带的字段
const RANGES = { ms: [0, 30000], timeout: [100, 60000], settleMs: [0, 10000], times: [0, 1000000], delay: [0, 120000], duration: [100, 10000], index: [0, 9999], distance: [1, 2000], x: [0, 100000], y: [0, 100000], latencyMs: [0, 60000], downloadKbps: [1, 1000000], uploadKbps: [1, 1000000] }
const DIRECTIONS = ['up', 'down', 'left', 'right']
const NET_MODES = ['online', 'offline', 'throttle', 'block']
// 可带 text / index 定位的 action（selector 命中多个元素时用）
const LOCATE = ['text', 'index']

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
  tap: { required: ['selector'], optional: ['settleMs', ...LOCATE], types: { selector: 'selector', settleMs: 'number', text: 'string', index: 'int' } },
  input: { required: ['selector', 'value'], optional: [...LOCATE], types: { selector: 'selector', value: 'string', text: 'string', index: 'int' } },
  switch: { required: ['selector'], optional: [...LOCATE], types: { selector: 'selector', text: 'string', index: 'int' } },
  trigger: { required: ['selector'], optional: ['type', 'detail', ...LOCATE], types: { selector: 'selector', type: 'string', text: 'string', index: 'int' } },
  slide: { required: ['selector', 'value'], optional: [...LOCATE], types: { selector: 'selector', value: 'number', text: 'string', index: 'int' } },
  longpress: { required: ['selector'], optional: ['duration', ...LOCATE], types: { selector: 'selector', duration: 'number', text: 'string', index: 'int' } },
  swipe: { required: ['selector'], optional: ['direction', 'distance', 'duration', ...LOCATE], types: { selector: 'selector', direction: 'string', distance: 'number', duration: 'number', text: 'string', index: 'int' },
    check: (s, at) => (s.direction !== undefined && !DIRECTIONS.includes(s.direction) ? [`${at}.direction: 只能是 ${DIRECTIONS.join(' / ')}`] : []) },
  scroll: { required: [], optional: ['selector', 'x', 'y'], types: { selector: 'selector', x: 'number', y: 'number' } },
  network: { required: ['mode'], optional: ['latencyMs', 'downloadKbps', 'uploadKbps', 'block'], types: { mode: 'string', latencyMs: 'number', downloadKbps: 'number', uploadKbps: 'number', block: 'array' },
    check: (s, at) => {
      if (!NET_MODES.includes(s.mode)) return [`${at}.mode: 只能是 ${NET_MODES.join(' / ')}`]
      const errs = []
      if (s.mode === 'throttle') { if (s.latencyMs === undefined && s.downloadKbps === undefined && s.uploadKbps === undefined) errs.push(`${at}: throttle 至少提供 latencyMs / downloadKbps / uploadKbps 之一`) }
      else if (s.mode !== 'block') for (const k of ['latencyMs', 'downloadKbps', 'uploadKbps']) if (s[k] !== undefined) errs.push(`${at}.${k}: 只在 mode 为 throttle 时可用`)
      if (s.mode === 'block' && !(Array.isArray(s.block) && s.block.length)) errs.push(`${at}.block: mode 为 block 时必填（要屏蔽的 URL 通配符数组，如 ["*/api/user"]）`)
      else if (s.mode !== 'block' && s.block !== undefined) errs.push(`${at}.block: 只在 mode 为 block 时可用`)
      return errs
    } },
  callVm: { required: ['selector', 'method'], optional: ['args'], types: { selector: 'selector', method: 'wxMethod', args: 'array' } },
  back: { required: [], optional: [] },
  wait: { required: ['ms'], optional: [], types: { ms: 'int' } },
  waitFor: { required: ['selector'], optional: ['timeout', 'gone', ...LOCATE], types: { selector: 'selector', timeout: 'int', gone: 'boolean', text: 'string', index: 'int' } },
  assertText: { required: ['selector'], optional: ['contains', 'equals', 'matches', 'missing', 'notEmpty', ...LOCATE], oneOf: ['contains', 'equals', 'matches', 'missing', 'notEmpty'], types: { selector: 'selector', contains: 'string', equals: 'string', missing: 'string', matches: 'regex', notEmpty: 'boolean', text: 'string', index: 'int' } },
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
  // input 的 value 允许为空字符串（fuzz 要测空值）
  for (const k of spec.required) if (s[k] === undefined || (s[k] === '' && !(s.action === 'input' && k === 'value'))) errs.push(`${at}.${k}: ${s.action} 必填`)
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
  // 给当前页面的 setData 装计数（幂等，一次 callFunction 的开销）；每个步骤后都调，新出现的页面类型才会被装上
  if (ctx.auto.installSetDataHook) await ctx.auto.installSetDataHook().catch(() => null)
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
  const el = await auto.locate(s.selector, { text: s.text, index: s.index })
  if (tagRe && !tagRe.test(el.tagName || '')) throw new StepFail(`${auto.locateLabel(s.selector, s)} 是 <${el.tagName}>，该 action 不适用`)
  touch(ctx, el.path, await keysOf(auto, el))
  return fn(el)
}

const valueOf = (auto, el, name = 'value') => auto.send('Element.getProperties', { pageId: el.pageId, elementId: el.elementId, names: [name] }).then((r) => r.properties[0])

// callVm：在小程序逻辑层里取组件实例并调用方法。
// uni-app：业务组件是小程序自定义组件，selectComponent(sel).$vm 是它的 Vue 实例；
// Taro(Vue3)：整个页面是一个自定义组件，业务组件不是小程序自定义组件，selectComponent 取不到（协议探测 G5）。
// 返回值必须是可序列化的普通数据：含节点对象会让自动化通道卡死
const CALL_VM_FN = `function (sel, method, args) {
  function pack(v) { try { return v === undefined ? null : JSON.parse(JSON.stringify(v)) } catch (e) { return String(v) } }
  var pages = getCurrentPages(); var p = pages[pages.length - 1]
  var c = null
  try { c = p.selectComponent(sel) } catch (e) {}
  if (!c) return { unsupported: true }
  var vm = c.$vm || c
  if (typeof vm[method] !== 'function') return { error: '组件 ' + sel + ' 上没有方法 ' + method + '（可用方法: ' + Object.keys(vm).filter(function (k) { return typeof vm[k] === 'function' && !/^[_$]/.test(k) }).slice(0, 20).join(', ') + '）' }
  try {
    var r = vm[method].apply(vm, args || [])
    if (r && typeof r.then === 'function') return r.then(function (v) { return { ok: true, result: pack(v), async: true } }, function (e) { return { error: '方法返回的 Promise 被拒绝: ' + String(e && e.message || e) } })
    return { ok: true, result: pack(r) }
  } catch (e) { return { error: '调用出错: ' + String(e && e.message || e) } }
}`

const HANDLERS = {
  async navigate(auto, ctx, s) {
    const method = s.method || 'navigateTo'
    assert(NAV_METHODS.includes(method), `method 只能是 ${NAV_METHODS.join('/')}`)
    const p = await auto.navigate(method, s.url)
    return { path: norm(p.path), query: p.query || {}, depth: (await auto.stack()).length }
  },
  async tap(auto, ctx, s) {
    const navigated = await withElement(auto, ctx, s, null, (el) => auto.tapElement(el, s.settleMs))
    return { navigated, page: norm((await auto.top()).path) }
  },
  async longpress(auto, ctx, s) {
    return withElement(auto, ctx, s, null, async (el) => {
      const r = await auto.longpress(el, s.duration === undefined ? 700 : s.duration)
      await auto.pause(400)
      return r
    })
  },
  async swipe(auto, ctx, s) {
    return withElement(auto, ctx, s, null, async (el) => {
      const g = await auto.swipe(el, { direction: s.direction, distance: s.distance, duration: s.duration })
      await auto.pause(300)
      return g
    })
  },
  async scroll(auto, ctx, s) {
    if (s.selector) return scrollView(ctx, s.selector, s.x, s.y)
    await auto.send('App.callWxMethod', { method: 'pageScrollTo', args: [{ scrollTop: s.y === undefined ? 0 : s.y, ...(s.x !== undefined ? { scrollLeft: s.x } : {}), duration: 0 }] })
    await auto.pause(500)
    const v = await auto.callFunction(VIEWPORT_SCROLL_FN)
    return { page: true, scrollTop: v && v.scrollTop, scrollLeft: v && v.scrollLeft }
  },
  async network(auto, ctx, s) {
    if (!ctx.net) fail('网络模拟没有执行：缺少会话对象', '这是工具内部问题，请反馈给维护者')
    return ctx.net.apply(s)
  },
  async callVm(auto, ctx, s) {
    const deadline = Date.now() + (s.timeoutMs === undefined ? 8000 : s.timeoutMs)
    let r
    // 组件可能还没渲染完：在超时前轮询，避免页面切换瞬间误报「未找到组件实例」
    for (;;) {
      r = await auto.callFunction(CALL_VM_FN, [s.selector, s.method, s.args || []])
      if (!r.unsupported || Date.now() >= deadline) break
      await auto.pause(250)
    }
    if (r.unsupported) fail(`未找到组件实例 ${s.selector}（selectComponent 返回空）`, 'uni-app：selector 用组件在页面上的 class 或 id（如 ".box-host"）。Taro 不支持 callVm（页面是整体自定义组件，业务组件实例取不到），请改用 callFunction 访问页面实例（getCurrentPages().pop().$vm）')
    assert(!r.error, r.error)
    return { selector: s.selector, method: s.method, result: brief(r.result, 400), async: r.async || undefined }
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
      const has = await auto.exists(s.selector, { text: s.text, index: s.index })
      if (s.gone ? !has : has) return { selector: targetOf(s), waitedMs: Date.now() - t0 }
      await auto.pause(300)
    }
    throw new StepFail(s.gone ? `元素 ${targetOf(s)} 在 ${ms}ms 内仍存在` : `元素未出现: ${targetOf(s)}（${ms}ms）`)
  },

  async assertText(auto, ctx, s) {
    const text = await auto.textOf(s.selector, { text: s.text, index: s.index })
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

// 步骤的 target 字段：带 text / index 的定位写成 selector[text~="…"][n]
function targetOf(s) {
  if (s.selector) return s.selector + (s.text !== undefined ? `[text~="${s.text}"]` : '') + (s.index !== undefined ? `[${s.index}]` : '')
  return s.path || s.url || s.mode || s.method || s.name || s.key || s.fn || ''
}

// 带提示的步骤失败：runSteps 把 hint 写进结果，告诉使用者下一步怎么改
const fail = (msg, hint) => { const e = new StepFail(msg); e.hint = hint; throw e }

// scroll-view 内滚动：在小程序渲染层（页面 __pageframe__）里直接设置滚动位置。
// 逻辑层的 scrollTo 与合成 touch 实测都不动 scroll-view（协议探测 G3），只能走浏览器级 CDP
const TAG_MAP = { view: 'wx-view', text: 'wx-text', image: 'wx-image', button: 'wx-button', 'scroll-view': 'wx-scroll-view', swiper: 'wx-swiper', 'input': 'wx-input', textarea: 'wx-textarea', navigator: 'wx-navigator', form: 'wx-form' }
const SCROLL_EXPR = (css, x, y) => `(function () {
  var root = document.querySelector(${JSON.stringify(css)})
  if (!root) return { missing: true }
  var list = [root].concat([].slice.call(root.querySelectorAll('*')))
  var hit = 0, max = 0, top = 0, left = 0
  for (var i = 0; i < list.length; i++) {
    var e = list[i]
    var vs = e.scrollHeight > e.clientHeight + 1, hs = e.scrollWidth > e.clientWidth + 1
    if (!vs && !hs) continue
    if (vs) { e.scrollTop = ${Number(y) || 0}; hit++; max = Math.max(max, e.scrollHeight - e.clientHeight); top = Math.max(top, e.scrollTop) }
    if (hs) { e.scrollLeft = ${Number(x) || 0}; hit++; left = Math.max(left, e.scrollLeft) }
  }
  return { missing: false, hit: hit, maxScrollTop: max, scrollTop: top, scrollLeft: left }
})()`
async function scrollView(ctx, selector, x, y) {
  if (!ctx.net) fail('scroll-view 滚动没有执行：缺少网络/调试端口的会话对象', '这是工具内部问题，请反馈给维护者')
  let cdp
  try { cdp = await ctx.net.debug() } catch (e) { fail('scroll-view 滚动依赖开发者工具的远程调试端口', `${e.message}。页面级滚动请去掉 selector（scroll {y}）`) }
  const css = TAG_MAP[selector] || selector
  const pagePath = norm((await ctx.auto.top()).path)
  const fr = (await cdp.targets()).find((t) => isRenderTarget(t, pagePath))
  if (!fr) fail(`调试端口里没找到页面 ${pagePath} 的渲染层目标（__pageframe__）`, '页面可能还在加载，先加一步 wait 后重试')
  const sid = await cdp.attach(fr.targetId)
  try {
    const r = await cdp.evaluate(sid, SCROLL_EXPR(css, x, y))
    if (r.missing) fail(`渲染层里没有 ${selector} 对应的节点`, 'scroll 的 selector 要指向 scroll-view 本身（#id 或 .class）')
    if (!r.hit) fail(`${selector} 不是可滚动区域（内容没有超出容器）`, '确认 scroll-view 内的内容高度超过容器高度')
    return { via: 'cdp', hit: r.hit, maxScrollTop: r.maxScrollTop, scrollTop: r.scrollTop, scrollLeft: r.scrollLeft }
  } finally { await cdp.detach(sid) }
}

// 页面级滚动位置：问视图口
const VIEWPORT_SCROLL_FN = 'function () { return new Promise(function (res) { wx.createSelectorQuery().selectViewport().scrollOffset(function (r) { res({ scrollTop: r.scrollTop, scrollLeft: r.scrollLeft }) }).exec() }) }'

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
  // setData 计数：装了钩子才有；没装（比如通道刚恢复）就是 null
  const sd0 = await auto.setDataStat(true).catch(() => null)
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
      if (e.hint) r.hint = e.hint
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
  if (opts.stat) {
    const sd1 = sd0 ? await auto.setDataStat().catch(() => null) : null
    if (sd1) {
      // maxSeq 是历史上最大载荷出现时的调用序号：落在本次区间内才算本次的
      opts.stat.setData = {
        calls: sd1.n - sd0.n, bytes: sd1.bytes - sd0.bytes, maxBytes: sd1.maxSeq > sd0.n && sd1.maxSeq <= sd1.n ? sd1.max : 0,
        // 首页挂载发生在钩子安装之前，统计不到；用例里带 navigate 的，跳转后新页面的挂载是完整的
        partial: !steps.some((s) => s.action === 'navigate')
      }
    }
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
