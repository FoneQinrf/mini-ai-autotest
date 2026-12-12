// 设计图还原度比对（小游戏）：把 Pencil 设计稿（.pen）里的图层与运行中的节点按名字对应，逐个比对位置和尺寸。
// 设计稿也可以是一张图片：这时只能做「设计图 ↔ 当前截图」的像素差异，仅供参考（模拟器截图的颜色和字体与设计稿不同）。
// 设计稿来源由调用方先向用户要：design 必填，缺失时由工具报错提示。
const fs = require('fs')
const path = require('path')
const os = require('os')
const http = require('http')
const https = require('https')
const { PNG } = require('pngjs')
const { resizePng } = require('./matcher')
const { diffPng } = require('./diff')

const NO_DESIGN = '缺少 design：设计图还原度测试必须先向用户提供设计稿来源（.pen 文件、设计图 PNG 或可直接下载的图片地址），拿到后再调用本工具'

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

// ---------- 几何比对 ----------
const round = (v) => Math.round(v * 10) / 10
const median = (arr) => { const s = [...arr].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? round((s[m - (s.length % 2 ? 0 : 1)] + s[m]) / 2) : 0 }

// layers：设计图层（设计坐标）；match(layer) 返回运行时元素 { x, y, w, h } 或 null。
// 坐标换算：运行时坐标 = 设计坐标 × scale + offset。多数图层偏差完全一致时判为「整体偏移」，单独报告、不计入失败
function compareGeometry(layers, match, { scale = 1, tolerance = 2 } = {}) {
  const T = tolerance
  const rows = []
  const unmatched = []
  for (const l of layers) {
    const rt = match(l)
    if (!rt || typeof rt.x !== 'number') { unmatched.push(l.name || l.id); continue }
    const dw = l.w != null && rt.w != null ? round(rt.w - l.w * scale) : null
    const dh = l.h != null && rt.h != null ? round(rt.h - l.h * scale) : null
    rows.push({ layer: l.name || l.id, type: l.type, design: { x: round(l.x), y: round(l.y), w: l.w, h: l.h }, runtime: { x: round(rt.x), y: round(rt.y), w: rt.w, h: rt.h }, dx: round(rt.x - l.x * scale), dy: round(rt.y - l.y * scale), dw, dh })
  }
  let globalOffset = null
  if (rows.length >= 2) {
    const mx = median(rows.map((r) => r.dx)), my = median(rows.map((r) => r.dy))
    const same = rows.filter((r) => Math.abs(r.dx - mx) <= Math.max(T, 1) && Math.abs(r.dy - my) <= Math.max(T, 1)).length
    if ((Math.abs(mx) > T || Math.abs(my) > T) && same >= rows.length * 0.8) globalOffset = { x: mx, y: my }
  }
  for (const r of rows) {
    const x = r.dx - (globalOffset ? globalOffset.x : 0), y = r.dy - (globalOffset ? globalOffset.y : 0)
    const sizeOk = (d, size) => d == null || Math.abs(d) <= Math.max(T, (size || 0) * scale * 0.05)
    r.ok = Math.abs(x) <= T && Math.abs(y) <= T && sizeOk(r.dw, r.design.w) && sizeOk(r.dh, r.design.h)
  }
  return { rows, unmatched, globalOffset }
}

// ---------- 图片比对（仅供参考） ----------
// 设计图按宽度等比缩放到截图宽度，与截图左上角同尺寸区域逐像素比较
function imageDiff(image, shotBuf) {
  const shot = PNG.sync.read(shotBuf)
  let img = PNG.sync.read(image)
  const scale = shot.width / img.width
  if (scale !== 1) img = PNG.sync.read(resizePng(image, scale))
  const w = Math.min(shot.width, img.width), h = Math.min(shot.height, img.height)
  if (w < 2 || h < 2) return { error: '设计图与截图尺寸无法对齐' }
  const a = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y++) shot.data.copy(a.data, y * w * 4, y * shot.width * 4, y * shot.width * 4 + w * 4)
  const b = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y++) img.data.copy(b.data, y * w * 4, y * img.width * 4, y * img.width * 4 + w * 4)
  const d = diffPng(PNG.sync.write(a), PNG.sync.write(b))
  return { diffRatio: d.diffRatio, changedPixels: d.changedPixels, compared: { width: w, height: h }, boundingBox: d.boundingBox, diffBuffer: d.diffBuffer }
}

// 设计稿根画布 → 运行时画布的缩放
const scaleOf = (frame, gameW) => (frame && frame.width ? gameW / frame.width : 1)

// 比对用的图层：有名字的叶子图层，以及有尺寸的容器图层（根画布已排除）
const comparable = (layers) => layers.filter((l) => (l.name || l.id) && (l.w != null || l.h != null || l.text != null))

// 图层 ↔ 节点按名字对应：节点名完全相同；或节点路径以「/名字」结尾（重名节点路径带 #序号）
function matcher(flat) {
  const used = new Set()
  return (l) => {
    const name = l.name
    if (!name) return null
    const cands = flat.filter((n) => n.x !== undefined && !used.has(n.path) && (n.name === name || n.path.replace(/#\d+$/, '').endsWith('/' + name)))
    if (!cands.length) return null
    used.add(cands[0].path)
    return { x: cands[0].x, y: cands[0].y, w: cands[0].w, h: cands[0].h, node: cands[0].path }
  }
}

// 把差异图写到临时目录（不写进被测工程：写入会触发开发者工具重新编译）
function saveDiffBuffer(buf) {
  const file = path.join(os.tmpdir(), `wxgame-design-diff-${Date.now()}.png`)
  fs.writeFileSync(file, buf)
  return file
}

module.exports = { NO_DESIGN, loadDesign, compareGeometry, imageDiff, scaleOf, comparable, matcher, saveDiffBuffer }
