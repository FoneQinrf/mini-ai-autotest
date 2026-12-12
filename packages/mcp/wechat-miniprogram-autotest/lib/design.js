// 设计图还原度比对（小程序）：把 Pencil 设计稿（.pen）里的图层与当前页面的元素对应起来，逐个比对位置、尺寸、文本和字体颜色。
// 元素位置通过开发者工具远程调试端口在页面渲染层里量取，单位与设计稿一致（都是 CSS 像素）。
// 设计稿也可以是一张图片：这时只能做「设计图 ↔ 当前截图」的像素差异，仅供参考（系统状态栏、导航栏和字体渲染与设计稿不同）。
// 设计稿来源由调用方先向用户要：design 必填，缺失时由工具报错提示。
const fs = require('fs')
const path = require('path')
const http = require('http')
const https = require('https')
const { PNG } = require('pngjs')
const { Cdp, getJson, safeDecode, isRenderTarget } = require('./cdp')

const NO_DESIGN = '缺少 design：设计图还原度测试必须先向用户提供设计稿来源（.pen 文件、设计图 PNG 或可直接下载的图片地址），拿到后再调用本工具'
const NO_DEBUG = '量取页面元素需要开发者工具以远程调试端口（默认 9222）启动：请用「设置 → 安全设置」开启服务端口，并在启动参数里加 --remote-debugging-port=9222 后重开开发者工具'

// ---------- 读取设计稿 ----------
function download(url, depth = 0) {
  return new Promise((res, rej) => {
    const mod = /^https:/i.test(url) ? https : http
    const req = mod.get(url, (r) => {
      if ([301, 302, 303, 307, 308].includes(r.statusCode) && r.headers.location && depth < 3) {
        r.resume()
        res(download(new URL(r.headers.location, url).href, depth + 1))
        return
      }
      if (r.statusCode !== 200) { r.resume(); rej(new Error(`下载设计图失败：HTTP ${r.statusCode}`)); return }
      const chunks = []
      let size = 0
      r.on('data', (d) => { size += d.length; if (size > 20 * 1024 * 1024) req.destroy(new Error('设计图超过 20MB')); else chunks.push(d) })
      r.on('end', () => res(Buffer.concat(chunks)))
      r.on('error', rej)
    })
    req.on('error', (e) => rej(new Error(`下载设计图失败：${e.message}`)))
    req.setTimeout(15000, () => req.destroy(new Error('下载设计图超时')))
  })
}

function parsePen(text, frame) {
  let root
  try { root = JSON.parse(text) } catch (e) { throw new Error(`设计文件不是合法的 JSON（.pen 文件应为 JSON）：${e.message}`) }
  const tops = root.children || []
  if (!tops.length) throw new Error('设计文件里没有图层（children 为空）')
  const find = (list) => {
    for (const n of list) {
      if (frame && (n.id === frame || n.name === frame)) return n
      const hit = find(n.children || [])
      if (hit) return hit
    }
    return null
  }
  const node = (frame && find(tops)) || tops.find((n) => typeof n.width === 'number' && typeof n.height === 'number' && (n.children || []).length) || tops[0]
  if (typeof node.width !== 'number' || typeof node.height !== 'number') throw new Error(`设计稿根图层「${node.name || node.id}」没有固定的宽高，无法确定画布尺寸`)
  return { frame: { id: node.id, name: node.name || '', width: node.width, height: node.height }, layers: flatten(node, 0, 0).slice(1) }
}

// 图层的 x / y 相对父图层：累加得到相对设计画布的坐标。宽高是字符串（自适应）时记为 null，不参与尺寸比对
function flatten(n, ax, ay) {
  const x = ax + (typeof n.x === 'number' ? n.x : 0)
  const y = ay + (typeof n.y === 'number' ? n.y : 0)
  const out = [{
    id: n.id, name: n.name || '', type: n.type || null, x, y,
    w: typeof n.width === 'number' ? n.width : null, h: typeof n.height === 'number' ? n.height : null,
    text: typeof n.content === 'string' ? n.content : null, fill: typeof n.fill === 'string' ? n.fill : null,
    fontSize: typeof n.fontSize === 'number' ? n.fontSize : null, hasChildren: !!(n.children && n.children.length)
  }]
  for (const c of n.children || []) out.push(...flatten(c, x, y))
  return out
}

// 返回 { kind: 'pen' | 'image', frame, layers, image, source }
async function loadDesign(design) {
  const s = String(design || '').trim()
  if (/^https?:\/\//i.test(s)) {
    const buf = await download(s)
    if (buf.toString('utf8', 0, 1) === '{') return { kind: 'pen', source: s, ...parsePen(buf.toString('utf8'), null) }
    return { kind: 'image', source: s, image: buf }
  }
  if (!path.isAbsolute(s)) throw new Error('design 请传设计稿的绝对路径，或可直接下载的图片地址')
  if (!fs.existsSync(s)) throw new Error(`找不到设计文件 ${s}`)
  if (/\.pen$/i.test(s)) return { kind: 'pen', source: s, ...parsePen(fs.readFileSync(s, 'utf8'), null) }
  if (!/\.png$/i.test(s)) throw new Error('design 只支持 .pen 文件或 PNG 图片（其它格式或在线设计请先导出为 PNG）')
  return { kind: 'image', source: s, image: fs.readFileSync(s) }
}

// ---------- 量取运行时元素 ----------
// 在页面渲染层（__pageframe__/<页面>）里执行：按选择器量取元素，并收集所有带直接文本的元素（供按文本对应）
const MEASURE = `function (selectors) {
  var norm = function (s) { return String(s == null ? '' : s).replace(/\\s+/g, ' ').trim() }
  var box = function (el) { var r = el.getBoundingClientRect(), cs = getComputedStyle(el); return { rect: { x: r.left, y: r.top, w: r.width, h: r.height }, color: cs.color, fontSize: cs.fontSize, backgroundColor: cs.backgroundColor } }
  var out = { innerWidth: window.innerWidth, innerHeight: window.innerHeight, items: [], texts: [] }
  var seen = []
  for (var i = 0; i < selectors.length; i++) {
    var sel = selectors[i]
    var els = []
    if (sel) { try { els = Array.prototype.slice.call(document.querySelectorAll(sel)) } catch (e) { els = [] } }
    for (var j = 0; j < els.length; j++) {
      out.items.push(Object.assign({ selector: sel, text: norm(els[j].innerText).slice(0, 200) }, box(els[j])))
      seen.push(els[j])
    }
  }
  var all = Array.prototype.slice.call(document.querySelectorAll('view, text, button, label, navigator'))
  for (var k = 0; k < all.length; k++) {
    var el = all[k]
    var own = Array.prototype.some.call(el.childNodes, function (n) { return n.nodeType === 3 && norm(n.nodeValue) })
    if (own) out.texts.push(Object.assign({ text: norm(el.innerText).slice(0, 200) }, box(el)))
  }
  return out
}`

// 找到当前页面的渲染层目标并量取。返回 null 表示量不到（调试端口没开等），由调用方决定如何处理
async function measure({ port, ideProject, pagePath, selectors }) {
  let list
  try { list = await getJson(`http://127.0.0.1:${port}/json/list`, 4000) } catch (e) { throw new Error(`${NO_DEBUG}（${e.message}）`) }
  if (!Array.isArray(list)) list = []
  const cdp = new Cdp()
  await cdp.connect({ port })
  try {
    // 从项目窗口里读出各 webview 的地址，用来在多个同名页面的渲染层里选中当前窗口实际显示的那个
    let urls = null
    const proj = list.find((t) => t.type === 'page' && /electron-project\.html/.test(safeDecode(t.url)) && safeDecode(t.url).includes(ideProject || ''))
    if (proj && ideProject) {
      try {
        const sid = await cdp.attach(proj.id)
        urls = await cdp.evaluate(sid, `Array.prototype.map.call(document.querySelectorAll('webview'), function (w) { return w.getAttribute('src') || w.src || '' })`)
      } catch (e) { /* 读不到时按地址匹配结果兜底 */ }
    }
    const cand = list.filter((t) => isRenderTarget(t, pagePath))
    let target = null
    if (urls && urls.length) target = cand.find((t) => urls.includes(t.url)) || null
    if (!target && cand.length) target = cand[cand.length - 1]
    if (!target) throw new Error(`没有找到页面 ${pagePath} 的渲染层。请确认小程序停留在该页面，且开发者工具以远程调试端口启动`)
    const sid = await cdp.attach(target.id)
    return await cdp.evaluate(sid, `(${MEASURE})(${JSON.stringify(selectors)})`)
  } finally { cdp.close() }
}

// ---------- 几何比对 ----------
const round = (v) => Math.round(v * 10) / 10
const normText = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
const median = (arr) => { const s = [...arr].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? round((s[m - (s.length % 2 ? 0 : 1)] + s[m]) / 2) : 0 }

// layers：设计图层（设计坐标）；match(layer) 返回运行时元素 { x, y, w, h }（设计坐标）或 null
function compareGeometry(layers, match, { tolerance = 2 } = {}) {
  const T = tolerance
  const rows = []
  const unmatched = []
  for (const l of layers) {
    const rt = match(l)
    if (!rt || typeof rt.x !== 'number') { unmatched.push(l.name || l.id); continue }
    const dw = l.w != null && rt.w != null ? round(rt.w - l.w) : null
    const dh = l.h != null && rt.h != null ? round(rt.h - l.h) : null
    rows.push({ layer: l.name || l.id, design: { x: round(l.x), y: round(l.y), w: l.w, h: l.h }, runtime: { x: round(rt.x), y: round(rt.y), w: rt.w, h: rt.h }, dx: round(rt.x - l.x), dy: round(rt.y - l.y), dw, dh })
  }
  // 多数图层偏差完全一致时判为「整体偏移」（例如内容区起点不同），单独报告、不计入失败
  let globalOffset = null
  if (rows.length >= 2) {
    const mx = median(rows.map((r) => r.dx)), my = median(rows.map((r) => r.dy))
    const same = rows.filter((r) => Math.abs(r.dx - mx) <= Math.max(T, 1) && Math.abs(r.dy - my) <= Math.max(T, 1)).length
    if ((Math.abs(mx) > T || Math.abs(my) > T) && same >= rows.length * 0.8) globalOffset = { x: mx, y: my }
  }
  for (const r of rows) {
    const x = r.dx - (globalOffset ? globalOffset.x : 0), y = r.dy - (globalOffset ? globalOffset.y : 0)
    const sizeOk = (d, size) => d == null || Math.abs(d) <= Math.max(T, (size || 0) * 0.05)
    r.ok = Math.abs(x) <= T && Math.abs(y) <= T && sizeOk(r.dw, r.design.w) && sizeOk(r.dh, r.design.h)
  }
  return { rows, unmatched, globalOffset }
}

// ---------- 样式比对 ----------
const hexRgb = (hex) => {
  const m = /^#([0-9a-f]{3,8})$/i.exec(String(hex || '').trim())
  if (!m) return null
  let h = m[1]
  if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('')
  if (h.length === 8 && parseInt(h.slice(6, 8), 16) < 255) return null // 半透明颜色在页面上合成后无法直接比较
  if (h.length !== 6 && h.length !== 8) return null
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}
const cssRgb = (s) => { const m = /^rgba?\(([^)]+)\)$/i.exec(String(s || '').trim()); return m ? m[1].split(/[\s,\/]+/).filter(Boolean).slice(0, 3).map(Number) : null }
const colorEq = (a, b) => { const x = hexRgb(a), y = cssRgb(b); return x && y && x.every((v, i) => v === y[i]) }

// 运行时坐标（CSS 像素）= 设计坐标 × scale + offset。把运行时坐标换回设计坐标再比对
function compareLayers(des, rt, { offsetX, offsetY, tolerance }) {
  // 设计稿坐标从屏幕顶部算起（含状态栏和导航栏），页面元素坐标从内容区顶部算起：
  // 设计坐标 = 页面坐标 × scale + offset。把运行时坐标换到设计坐标系再比对
  const scale = rt.innerWidth && des.frame.width ? rt.innerWidth / des.frame.width : 1
  const toDesign = (r) => ({ x: (r.x + offsetX) / scale, y: (r.y + offsetY) / scale, w: r.w / scale, h: r.h / scale })
  const used = new Set()
  const extras = []
  const selectorOf = (l) => (l.name && /^[.#][\w-]+$/.test(l.name) ? l.name : null)
  const match = (l) => {
    let hit = null
    const sel = selectorOf(l)
    if (sel) {
      const list = rt.items.filter((it) => it.selector === sel)
      hit = list.find((it) => !used.has(it)) || null
    }
    if (!hit && l.text != null) {
      const t = normText(l.text)
      const list = rt.texts.filter((it) => it.text === t)
      hit = list.find((it) => !used.has(it)) || null
    }
    if (!hit) return null
    used.add(hit)
    // 与 compareGeometry 的结果行一一对应：按成功对应的顺序记下文本和样式。
    // 文本图层的 fill 是文字颜色；容器图层的 fill 是背景色
    extras.push({ text: l.text != null ? normText(l.text) : null, actualText: hit.text, color: l.fill, actualColor: l.text != null ? hit.color : hit.backgroundColor, fontSize: l.fontSize, actualFontSize: hit.fontSize, by: sel && hit.selector === sel ? 'selector' : 'text', selector: hit.selector || null })
    return toDesign(hit.rect)
  }
  const layers = des.layers.filter((l) => (l.name || l.id) && (l.w != null || l.h != null || l.text != null))
  const res = compareGeometry(layers, match, { tolerance })
  let styleTotal = 0, stylePassed = 0, textTotal = 0, textPassed = 0
  res.rows.forEach((r, i) => {
    const x = extras[i] || {}
    if (x.text != null) {
      const t = x.text === normText(x.actualText)
      textTotal++; if (t) textPassed++
      r.text = { expected: x.text, actual: x.actualText, ok: t }
    }
    const styles = {}
    if (x.color != null) { const ok = colorEq(x.color, x.actualColor); styles.color = { expected: x.color, actual: x.actualColor, ok } }
    if (x.fontSize != null && x.actualFontSize) {
      const px = parseFloat(x.actualFontSize)
      styles.fontSize = { expected: x.fontSize, actual: x.actualFontSize, ok: Math.abs(px - x.fontSize) <= 0.5 }
    }
    if (Object.keys(styles).length) {
      r.style = styles
      for (const v of Object.values(styles)) { styleTotal++; if (v.ok) stylePassed++ }
    }
  })
  const pct = (p, t) => (t ? Math.round((p / t) * 100) : null)
  return {
    scale,
    rows: res.rows,
    unmatched: res.unmatched,
    globalOffset: res.globalOffset,
    summary: {
      compared: res.rows.length,
      passed: res.rows.filter((r) => r.ok).length,
      unmatched: res.unmatched.length,
      textRate: pct(textPassed, textTotal),
      styleRate: pct(stylePassed, styleTotal)
    }
  }
}

// ---------- 图片比对（仅供参考） ----------
// 设计图按宽度等比缩放到截图宽度，与截图左上角同尺寸区域逐像素比较。skipTop：跳过截图顶部若干像素（状态栏、导航栏由系统绘制，与设计稿必然不同）
function imageDiff(image, shotBuf, skipTop = 0) {
  const shot = PNG.sync.read(shotBuf)
  let img = PNG.sync.read(image)
  const k = shot.width / img.width
  if (k !== 1) {
    const out = new PNG({ width: shot.width, height: Math.max(1, Math.round(img.height * k)) })
    for (let y = 0; y < out.height; y++) {
      const sy = Math.min(img.height - 1, Math.floor(y / k))
      for (let x = 0; x < out.width; x++) {
        const sx = Math.min(img.width - 1, Math.floor(x / k))
        const si = (sy * img.width + sx) * 4, di = (y * out.width + x) * 4
        for (let c = 0; c < 4; c++) out.data[di + c] = img.data[si + c]
      }
    }
    img = out
  }
  const w = Math.min(shot.width, img.width), h = Math.min(shot.height, img.height) - skipTop
  if (w < 2 || h < 2) return { error: '设计图与截图尺寸无法对齐' }
  let changed = 0, minX = w, minY = h, maxX = -1, maxY = -1
  const out = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((y + skipTop) * shot.width + x) * 4, ii = (y + skipTop) * img.width * 4 + x * 4, di = (y * w + x) * 4
      const delta = Math.max(Math.abs(shot.data[si] - img.data[ii]), Math.abs(shot.data[si + 1] - img.data[ii + 1]), Math.abs(shot.data[si + 2] - img.data[ii + 2]))
      const hit = delta > 24
      if (hit) {
        changed++
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
        out.data[di] = 255; out.data[di + 1] = 64; out.data[di + 2] = 64; out.data[di + 3] = 255
      } else {
        const g = Math.round((shot.data[si] + shot.data[si + 1] + shot.data[si + 2]) / 3)
        out.data[di] = g; out.data[di + 1] = g; out.data[di + 2] = g; out.data[di + 3] = 128
      }
    }
  }
  return { diffRatio: Math.round((changed / (w * h)) * 10000) / 10000, changedPixels: changed, compared: { width: w, height: h }, boundingBox: changed ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null, diffBuffer: PNG.sync.write(out) }
}

module.exports = { NO_DESIGN, NO_DEBUG, loadDesign, measure, compareLayers, imageDiff }
