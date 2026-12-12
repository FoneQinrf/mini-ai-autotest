// 单页测试 / 性能检查 / 页面遍历 / 表单 fuzz 的纯逻辑（不连模拟器，便于离线验证）
const fs = require('fs')
const path = require('path')

// 'pages/list/index?id=1' -> { page: 'pages/list/index', url: '/pages/list/index?id=1' }
function pageUrl(input) {
  const s = String(input || '').replace(/^\/+/, '')
  return { page: s.split('?')[0], url: '/' + s }
}

// ---------- mock ----------
// mocks -> mock 步骤。带 url 的只在请求地址包含该子串时生效；不匹配的请求直接拒绝
// （mock 之后原方法已被替换，没法放行到真实实现）
// 同一个 API 方法只能有一个 mock：带 url 的多个 mock 合并成一个按地址分发的函数
function mockSteps(mocks) {
  const out = []
  const byMethod = new Map()
  for (const m of mocks || []) {
    const method = m.method || 'request'
    if (m.url === undefined) { out.push({ action: 'mock', method, ...(m.function !== undefined ? { function: m.function } : m.reject !== undefined ? { reject: m.reject } : { result: m.result }) }); continue }
    if (!byMethod.has(method)) byMethod.set(method, [])
    byMethod.get(method).push(m)
  }
  for (const [method, list] of byMethod) {
    const rules = list.map((m) => {
      const delay = Number(m.delay) || 0
      let body
      if (m.function !== undefined) body = `return (${m.function}).call(this, opt)`
      else if (m.reject !== undefined) body = 'return Promise.reject(' + JSON.stringify(m.reject) + ')'
      else if (delay) body = `return new Promise(function (r) { setTimeout(function () { r(${JSON.stringify(m.result)}) }, ${delay}) })`
      else body = 'return ' + JSON.stringify(m.result)
      return `{ url: ${JSON.stringify(m.url)}, run: function (opt) { ${body} } }`
    })
    out.push({
      action: 'mock', method,
      function: `function (opt) {
  var u = String((opt && opt.url) || '')
  var rules = [${rules.join(', ')}]
  for (var i = 0; i < rules.length; i++) if (u.indexOf(rules[i].url) !== -1) return rules[i].run(opt)
  return Promise.reject({ errMsg: 'request:fail mock 未匹配的地址 ' + u })
}`
    })
  }
  return out
}

// ---------- 性能 ----------
// 小程序逻辑层里执行：取某个页面最近一次的 route / firstRender / 首屏时间（首次内容绘制相对路由开始）
const PERF_FN = `function (page) {
  var es = wx.getPerformance().getEntries(), by = {}
  for (var i = es.length - 1; i >= 0; i--) { var e = es[i]; if (e.path === page && by[e.name] === undefined) by[e.name] = e }
  var route = by.route, fr = by.firstRender, fcp = by.firstContentfulPaint || by.firstPaint
  return {
    routeMs: route ? Math.round(route.duration) : null,
    firstRenderMs: fr ? Math.round(fr.duration) : null,
    firstScreenMs: route && fcp ? Math.round(fcp.startTime - route.startTime) : null
  }
}`

const METRICS = [
  { key: 'setDataCalls', name: 'setData 调用次数', unit: '次', from: (r) => r.setData && r.setData.calls },
  { key: 'setDataBytes', name: 'setData 数据量', unit: 'bytes', from: (r) => r.setData && r.setData.bytes },
  { key: 'setDataMaxBytes', name: '单次 setData 最大数据量', unit: 'bytes', from: (r) => r.setData && r.setData.maxBytes },
  { key: 'routeMs', name: '页面路由耗时', unit: 'ms', from: (r) => r.perf && r.perf.routeMs },
  { key: 'firstRenderMs', name: '首次渲染耗时', unit: 'ms', from: (r) => r.perf && r.perf.firstRenderMs },
  { key: 'firstScreenMs', name: '首屏时间', unit: 'ms', from: (r) => r.perf && r.perf.firstScreenMs }
]

const median = (list) => {
  const v = list.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null
}

function readBaseline(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch (e) { return null }
}

function writeBaseline(file, page, metrics) {
  const prev = readBaseline(file)
  const data = { version: 1, updatedAt: new Date().toISOString(), pages: { ...((prev && prev.pages) || {}), [page]: metrics } }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2))
  return data
}

// 每个指标：中位数、基线、阈值与结论。阈值优先取 thresholds，否则为基线上浮 tolerance%
// 没有基线也没有阈值时不下结论（no-baseline）；本次没取到数值时为 n/a
function judge(runs, base, thresholds, tolerance) {
  return METRICS.map((m) => {
    const values = runs.map((r) => m.from(r))
    const med = median(values)
    const own = thresholds && thresholds[m.key]
    const b = base && typeof base[m.key] === 'number' ? base[m.key] : null
    const limit = typeof own === 'number' ? own : b === null ? null : Math.round(b * (1 + tolerance / 100))
    return {
      key: m.key, name: m.name, unit: m.unit, values, median: med, baseline: b, limit,
      status: med === null ? 'n/a' : limit === null ? 'no-baseline' : med > limit ? 'FAIL' : 'PASS'
    }
  })
}

// ---------- 页面遍历 / 表单：把 inspect 的元素变成能唯一定位的步骤 ----------
// 选择器只命中一个元素时直接用；命中多个时先用文本缩小范围，文本为空则用序号
function locateStep(action, elements, el, extra) {
  const same = elements.filter((x) => x.selector === el.selector)
  const base = { action, selector: el.selector }
  if (same.length === 1) return { ...base, ...extra }
  if (el.text) return { ...base, text: el.text, ...extra }
  return { ...base, index: Math.max(0, same.indexOf(el)), ...extra }
}

const stepLabel = (s) => s.selector + (s.text !== undefined ? `[text~="${s.text}"]` : '') + (s.index !== undefined ? `[${s.index}]` : '')

const DEFAULT_TAGS = ['button', 'navigator', 'image', 'switch', 'picker']
// 默认不点的元素：有外部副作用或会打断遍历的操作
const DEFAULT_SKIP = '支付|付款|删除|注销|退出登录|分享|授权|上传|发布|下单|购买'

// 表单提交按钮：第一个文本像「提交 / 保存」的按钮
function pickSubmit(elements) {
  const hit = elements.find((e) => e.tag === 'button' && e.selector && /提交|保存|确定|注册|登录|发送/.test(e.text || ''))
  return hit ? locateStep('tap', elements, hit) : null
}

// 默认 fuzz 语料：超长文本、特殊字符、空值、边界值
const DEFAULT_PAYLOADS = [
  { name: '超长文本（3000 字）', value: '测'.repeat(3000) },
  { name: '特殊字符', value: '<>"\'&${{}}();\n\t\u0000😀 é <script>alert(1)</script>' },
  { name: '空值', value: '' },
  { name: '纯空白', value: '   ' },
  { name: '数值边界', value: '0' },
  { name: '负数与极大值', value: '-9999999999999999999999' },
  { name: '日期边界', value: '0000-00-00' },
  { name: 'SQL 与路径', value: "' OR 1=1-- ../../etc/passwd" },
  { name: '不可见字符与代理对', value: '\u200b\u202Eabc\uD800' },
  { name: 'emoji 与多字节', value: '😀🇨🇳👍 こんにちは' }
]

// 步骤的 detail 是 JSON 字符串（runSteps 原样返回时）；解析成对象
function detailOf(step) {
  try { return typeof step.detail === 'string' ? JSON.parse(step.detail) : step.detail || {} } catch (e) { return {} }
}

module.exports = { pageUrl, mockSteps, PERF_FN, METRICS, median, readBaseline, writeBaseline, judge, locateStep, stepLabel, DEFAULT_TAGS, DEFAULT_SKIP, pickSubmit, DEFAULT_PAYLOADS, detailOf }
