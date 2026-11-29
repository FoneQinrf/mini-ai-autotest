// JS 精确覆盖率：经开发者工具的远程调试端口（CDP）在逻辑层开 V8 Profiler，从启动开始统计；
// 再经脚本内联的 sourcemap（uni-app 还要再经构建 .map）回到源码，输出 istanbul（JSON / lcov / HTML）与逐文件汇总。
// 前置：开发者工具以 --remote-debugging-port=<port> 启动；automator 通道本身没有 Profiler 域。
const fs = require('fs')
const http = require('http')
const path = require('path')
const { createHash } = require('crypto')
const WebSocket = require('ws')
const { parse } = require('@babel/parser')
const { SourceMapConsumer } = require('source-map')
const V8ToIstanbul = require('v8-to-istanbul')
const libCoverage = require('istanbul-lib-coverage')
const { createSourceMapStore } = require('istanbul-lib-source-maps')
const libReport = require('istanbul-lib-report')
// istanbul-reports 的 create() 内部是动态 require（esbuild 打包成单文件后失效），直接静态引两个报告类
const HtmlReport = require('istanbul-reports/lib/html')
const LcovReport = require('istanbul-reports/lib/lcovonly')

const LOGIC_URL = /appservice\/.*mainframe/ // 小程序逻辑层（业务 JS 所在的 webview）
const AUTO = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }
const START = { callTracking: true, detailed: true }
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'miniprogram_npm', 'artifacts', '.sourcemap'])
const SRC_EXT = /\.(js|jsx|ts|tsx|mjs|cjs|vue|wxml|wxss|json|css|scss|less|styl)$/
const NO_DEBUG_PORT = (port) => `连不上开发者工具的远程调试端口 127.0.0.1:${port}。JS 精确覆盖率依赖它：先完全退出微信开发者工具，再用调试模式启动：\nopen -a wechatwebdevtools --args --remote-debugging-port=${port}\n启动后重新调用 wxmp_attach_project {project, coverage: true}；不需要 JS 覆盖率就去掉 coverage 参数。`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha1 = (s) => createHash('sha1').update(s).digest('hex')
const safeDecode = (s) => { try { return decodeURIComponent(s) } catch (e) { return s } }
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
// 覆盖率脚本自带内联 sourcemap：data:application/json;base64,...
const inlineMap = (url) => {
  const m = /^data:application\/json;(?:charset=utf-8;)?base64,(.*)$/.exec(url || '')
  if (!m) return null
  try { return JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')) } catch (e) { return null }
}
const getJson = (url) => new Promise((res, rej) => {
  const req = http.get(url, (r) => {
    let s = ''
    r.setEncoding('utf8')
    r.on('data', (d) => { s += d })
    r.on('end', () => { try { res(JSON.parse(s)) } catch (e) { rej(e) } })
  })
  req.on('error', rej)
  req.setTimeout(3000, () => req.destroy(new Error('timeout')))
})
const debugVersion = async (port) => { try { return await getJson(`http://127.0.0.1:${port}/json/version`) } catch (e) { return null } }

function hashIndex(dir, out = new Map()) {
  let names = []
  try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return out }
  for (const e of names) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) hashIndex(p, out) } else if (e.isFile() && SRC_EXT.test(e.name)) {
      try { out.set(sha1(fs.readFileSync(p)), p) } catch (err) { /* 忽略 */ }
    }
  }
  return out
}

// map 里的 source 名 -> 磁盘上的真实文件：按内容哈希最可靠（webpack 改写了名字，uni-app 把名字拍平了）。
// 对不上的只在「名字不带 ?」时按 webpack 命名规则猜：带 ?xxx 的是编译器生成的虚拟模块（内容不是磁盘上的那个文件），不能按名字硬套
class Resolver {
  constructor(srcRoot, mpRoot) { this.srcRoot = srcRoot; this.mpRoot = mpRoot; this.idx = null }
  _index() { if (!this.idx) this.idx = [hashIndex(this.srcRoot), hashIndex(this.mpRoot)]; return this.idx }
  byContent(content) {
    if (content) for (const idx of this._index()) { const f = idx.get(sha1(content)); if (f) return f }
    return null
  }
  guess(name) {
    name = String(name || '')
    if (/\?/.test(name)) return null
    const m = /^webpack:\/\/[^/]+\/(.+)$/.exec(name)
    const p = m ? m[1] : name
    if (!p) return null
    const cands = [path.resolve(this.srcRoot, p)]
    if (m) cands.push(path.resolve(this.srcRoot, p.replace(/^(\.+)_/, '$1/').replace(/_/g, '/')))
    return cands.find((f) => { try { return fs.statSync(f).isFile() } catch (e) { return false } }) || null
  }
  // 二跳后的路径可能带 ?vue&type=script 这类后缀
  diskPath(file) {
    const f = file.split('?')[0].split('#')[0]
    try { return fs.statSync(f).isFile() ? f : null } catch (e) { return null }
  }
}

const isFile = (f) => { try { return fs.statSync(f).isFile() } catch (e) { return false } }

// 构建 .map 的 sources 相对谁并不固定（uni-app 的相对 src，而且不带 sourcesContent）：
// 逐个换成磁盘上的绝对路径，istanbul 才能找对源码；?vue&type=script 这类后缀保留
function absolutize(map, srcRoot, mapFile, productFile) {
  if (!Array.isArray(map.sources)) return map
  const bases = [srcRoot, path.join(srcRoot, 'src'), path.dirname(mapFile), path.dirname(productFile)]
  const sources = map.sources.map((s) => {
    if (!s || /^(?:[a-z-]+:)?\//i.test(s)) return s
    const i = s.indexOf('?')
    const p = i > -1 ? s.slice(0, i) : s
    const hit = bases.map((b) => path.resolve(b, p)).find(isFile)
    return hit ? hit + (i > -1 ? s.slice(i) : '') : s
  })
  return { ...map, sourceRoot: undefined, sources }
}

// 源码里的语句：[{ line, column }]，按 AST 取（.vue 只看 <script> 块）。模板、空行、类型声明都不算语句。
// v8-to-istanbul 自带的行口径是「文件每一行，且不在 0 次区间里的行默认算已覆盖」，.vue 的模板行也会被算成覆盖，不能用
const stmtCache = new Map()
const TYPE_ONLY = /^(TSInterfaceDeclaration|TSTypeAliasDeclaration|TSModuleDeclaration|TSInterfaceBody|Declare.*|TSImportEqualsDeclaration)$/
const NOT_STMT = /^(BlockStatement|EmptyStatement|FunctionDeclaration)$/
function scriptBlock(file) {
  const full = fs.readFileSync(file, 'utf8')
  if (!/\.vue$/.test(file)) return { full, code: full, baseLine: 1, ts: /\.tsx?$/.test(file) }
  const m = /<script\b[^>]*>([\s\S]*?)<\/script>/.exec(full)
  if (!m || !m[1].trim()) return null
  return { full, code: m[1], baseLine: 1 + (full.slice(0, m.index + m[0].indexOf(m[1])).match(/\n/g) || []).length, ts: /lang=["']tsx?["']/.test(m[0]) }
}
// 一段 JS / TS 代码里的语句（line 从 1 起）
function parseStatements(code, ts) {
  let ast
  try { ast = parse(code, { sourceType: 'unambiguous', plugins: ts ? ['typescript'] : ['jsx'], errorRecovery: true }) } catch (e) { return [] }
  const starts = lineStarts(code)
  const lineOf = (off) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1 } return lo + 1 }
  const out = []
  const walk = (node) => {
    if (!node || typeof node.type !== 'string') return
    if (/Statement$|Declaration$/.test(node.type) && !NOT_STMT.test(node.type) && !TYPE_ONLY.test(node.type) && node.loc) out.push({ line: lineOf(node.start), column: node.loc.start.column })
    for (const k in node) {
      if (k === 'loc' || k === 'range' || k === 'extra' || k === 'tokens' || /Comments$/.test(k)) continue
      const v = node[k]
      if (v && typeof v === 'object') { if (Array.isArray(v)) v.forEach(walk); else walk(v) }
    }
  }
  walk(ast.program)
  out.sort((x, y) => x.line - y.line || x.column - y.column)
  return out
}
function statements(file) {
  if (stmtCache.has(file)) return stmtCache.get(file)
  const blk = isFile(file) ? scriptBlock(file) : null
  const out = blk ? parseStatements(blk.code, blk.ts).map((x) => ({ ...x, line: x.line + blk.baseLine - 1 })) : []
  stmtCache.set(file, out)
  return out
}

// 在按 [行, 列] 升序的映射点里，找同一行上不晚于 (line, col) 的最后一个（返回下标，-1 表示没有）
function floorSameLine(pts, line, col) {
  let lo = 0, hi = pts.length - 1, hit = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const p = pts[mid]
    if (p[0] < line || (p[0] === line && p[1] <= col)) { hit = mid; lo = mid + 1 } else hi = mid - 1
  }
  return hit > -1 && pts[hit][0] === line ? hit : -1
}
// 按 [行, 列] 升序的映射点里第一个不早于 (line, col) 的下标
function lowerBound(pts, line, col) {
  let lo = 0, hi = pts.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const p = pts[mid]
    if (p[0] < line || (p[0] === line && p[1] < col)) lo = mid + 1
    else hi = mid
  }
  return lo
}
// 不要求同一行（压缩后的产物里前后的位置）
function floorAny(pts, line, col) {
  let lo = 0, hi = pts.length - 1, hit = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const p = pts[mid]
    if (p[0] < line || (p[0] === line && p[1] <= col)) { hit = mid; lo = mid + 1 } else hi = mid - 1
  }
  return hit
}

const normLine = (t) => t.trim().replace(/\s+/g, ' ').replace(/['"`]/g, '"')
// 虚拟模块（.vue 经编译器生成的中间脚本）与源文件按行文本对齐：两边都取归一化后的行文本，只向前单调匹配。返回 虚拟模块行 -> 源文件行
function alignLines(vLines, sLines) {
  const out = new Map()
  let cursor = 0
  vLines.forEach((t, i) => {
    if (!t) return
    for (let k = cursor; k < Math.min(sLines.length, cursor + 200); k++) {
      if (sLines[k] === t) { out.set(i + 1, k + 1); cursor = k + 1; break }
    }
  })
  return out
}

// 把 AST 语句与次数写回 istanbul 的 statementMap：报告里的语句与汇总里的行是同一份
function withStatements(file, lines, data) {
  const statementMap = {}, s = {}
  for (const [line, v] of [...lines].sort((x, y) => x[0] - y[0])) {
    const k = String(Object.keys(statementMap).length)
    statementMap[k] = { start: { line, column: v.column }, end: { line, column: v.column + 1 } }
    s[k] = v.count
  }
  return { ...data, path: file, statementMap, s }
}

// ---- 产物文件索引（uni-app 的产物名被拍平成 index.js，要靠同名产物列表来发现冲突）----
const productCache = new Map()
function jsFilesUnder(dir, out = []) {
  if (productCache.has(dir)) return productCache.get(dir)
  let names = []
  try { names = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return [] }
  for (const e of names) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) jsFilesUnder(p, out) } else if (e.name.endsWith('.js')) out.push(p)
  }
  if (!productCache.has(dir)) productCache.set(dir, out)
  return out
}

// uni-app 的产物名被拍平了：pages/index/index.js、pages/detail/index.js … 在内联 map 里都叫 index.js，映射点混在同一个 source 下。
// 开发者工具的 bundle 把每个产物文件包成 define("pages/list/index.js", function (...) {...})：按这个头部的位置把映射点和函数分回各自的文件
function splitByDefine(bundle, name, mpRoot) {
  const heads = []
  const re = /\bdefine\(\s*["']([^"']+)["']/g
  let m
  while ((m = re.exec(bundle))) if (path.basename(m[1]) === name) heads.push([m.index, path.resolve(mpRoot, m[1])])
  return heads
}

// V8 覆盖率 -> 函数 / 分支（istanbul）；行覆盖按源码 AST 的语句算：语句位置 -> sourcemap -> bundle 偏移 -> 最内层 V8 区间的次数
async function toCoverage(entries, getSource, { srcRoot, mpRoot, mapFileFor }) {
  const resolver = new Resolver(srcRoot, mpRoot)
  const products = mpRoot ? jsFilesUnder(mpRoot) : []
  const first = libCoverage.createCoverageMap({})
  const SKIP = '__collision__:' // 同名产物的 source 在「整份 map」那次转换里先记到这个前缀下，最后丢掉
  const bundles = []
  for (const e of entries) {
    const map = inlineMap(e.sourceMapURL)
    if (!map) continue
    const source = await getSource(e)
    if (source == null) continue
    // 整个脚本一次都没执行过（V8 只报有命中的脚本）：补一个盖住整段脚本的 0 次区间
    const fns = e.functions.length ? e.functions : [{ functionName: '', ranges: [{ startOffset: 0, endOffset: source.length, count: 0 }] }]
    // 一跳的 key 只用内容哈希匹配到的真实路径；匹配不到的保留原始 source 名（同一个文件可能有多个虚拟模块，这里不能合并成一个 key）
    const real = map.sources.map((s, i) => resolver.byContent(map.sourcesContent && map.sourcesContent[i]))
    const starts = lineStarts(source)
    const gen = new Map() // source 名 -> 按生成顺序（bundle 里从前往后）的映射点 [产物行, 产物列, bundle 偏移]
    new SourceMapConsumer(map).eachMapping((m) => {
      if (!m.originalLine) return
      if (!gen.has(m.source)) gen.set(m.source, [])
      gen.get(m.source).push([m.originalLine, m.originalColumn, starts[m.generatedLine - 1] + m.generatedColumn])
    })
    // 本脚本里「一个文件」对应的映射点与函数
    const parts = []
    const colliding = new Set()
    for (const name of gen.keys()) {
      const i = map.sources.indexOf(name)
      const pts = gen.get(name).slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
      const same = products.filter((p) => path.basename(p) === name)
      if (same.length < 2 || !map.sourcesContent || !map.sourcesContent[i] || !same.every((p) => mapFileFor(p))) { parts.push({ real: real[i], name, pts, fns }); continue }
      // 这个 source 名下各文件的区间：[起点, 终点, 文件)；落在区间里的映射点和函数都算这个文件的
      const heads = splitByDefine(source, name, mpRoot).map(([off, file], k, all) => [off, k + 1 < all.length ? all[k + 1][0] : Infinity, file])
      if (!heads.length) { parts.push({ real: real[i], name, pts, fns }); continue }
      colliding.add(name)
      const regionOf = (o) => heads.find(([, end]) => o < end)
      const top = fns.find((fn) => fn.ranges[0].startOffset === 0 && fn.ranges[0].endOffset === source.length)
      for (const [, , file] of heads) {
        const [from, to] = heads.find((h) => h[2] === file)
        parts.push({ real: file, name, pts: gen.get(name).filter((p) => p[2] >= from && p[2] < to).sort((x, y) => x[0] - y[0] || x[1] - y[1]), fns: fns.filter((fn) => fn === top || (regionOf(fn.ranges[0].startOffset) || [])[2] === file) })
      }
    }
    const convert = async (apply, resolve) => {
      const conv = V8ToIstanbul(e.url, 0, { source, sourceMap: { sourcemap: map } })
      conv._resolveSource = resolve
      await conv.load()
      conv.applyCoverage(apply)
      first.merge(conv.toIstanbul())
    }
    await convert(fns, (raw, p) => (colliding.has(p) ? SKIP + p : (real[map.sources.indexOf(p)] || p)))
    for (const part of parts) {
      if (!colliding.has(part.name)) continue
      const name = part.name
      await convert(part.fns, (raw, p) => (p === name ? part.real : SKIP + p))
    }
    bundles.push({ map, real, parts, count: rangeCounter(fns) })
  }
  const keyOf = (file) => resolver.diskPath(file) || resolver.guess(file) || file
  const lineMap = new Map() // 真实文件 -> Map(行 -> { column, count })，只记对得上映射的语句
  const END = { line: Infinity, column: 0 }
  const addLine = (file, stmt, count) => {
    const m = lineMap.get(file) || new Map()
    const prev = m.get(stmt.line)
    if (!prev || prev.count < count) m.set(stmt.line, { column: stmt.column, count })
    lineMap.set(file, m)
  }
  // 一条语句的次数：语句区间 [起点, 下一条语句起点) 内各映射点的次数取最大 —— 编译器会把一条语句改写成多段
  // （如 import 变成按需加载的函数 + require）。同一行上起点之前的那个点也算：它若属于上一条语句，那条执行过时这一行本来就算覆盖。
  // pts 按 [行, 列] 升序；pick(下标) 给出映射点的次数（null = 落在没有 V8 区间的位置）。区间内没有映射点返回 null
  const at = (pts, stmt, next, pick) => {
    let best = null
    const take = (k) => { if (k < 0 || k >= pts.length) return; const c = pick(k); if (c !== null && (best === null || c > best)) best = c }
    take(floorSameLine(pts, stmt.line, stmt.column))
    for (let k = lowerBound(pts, stmt.line, stmt.column); k < pts.length && (pts[k][0] < next.line || (pts[k][0] === next.line && pts[k][1] < next.column)); k++) take(k)
    return best
  }
  // 二跳：产物旁有构建 .map（uni-app）就再回一次源码，函数 / 分支交给 istanbul。
  // 内联 map 是「美化后的 bundle 位置 -> 压缩产物位置」，粒度不是语句：语句要经产物位置落到 bundle 偏移上
  const maps = first.files().map((f) => [f, mapFileFor(f)]).filter(([, m]) => m).map(([f, m]) => [f, absolutize(readJson(m), srcRoot, m, f)])
  const build = new Map(maps)
  for (const b of bundles) {
    for (const part of b.parts) {
      // 映射点按源码位置排过序，不一定是 bundle 偏移升序：rangeCounter 要求升序，排完再换回来
      const order = part.pts.map((_, k) => k).sort((x, y) => part.pts[x][2] - part.pts[y][2])
      const sorted = b.count(order.map((k) => part.pts[k][2]))
      const counts = []
      order.forEach((k, j) => { counts[k] = sorted[j] })
      if (build.has(part.real)) {
        const bySrc = new Map()
        new SourceMapConsumer(build.get(part.real)).eachMapping((m) => {
          if (!m.source) return
          if (!bySrc.has(m.source)) bySrc.set(m.source, [])
          bySrc.get(m.source).push([m.originalLine, m.originalColumn, m.generatedLine, m.generatedColumn])
        })
        for (const arr of bySrc.values()) arr.sort((x, y) => x[0] - y[0] || x[1] - y[1])
        for (const [name, arr] of bySrc) {
          const file = resolver.diskPath(name)
          if (!file) continue
          const stmts = statements(file)
          // 语句区间在源码里；每个映射点 -> 压缩产物位置 -> 不晚于它的 bundle 映射点
          stmts.forEach((stmt, i) => {
            const c = at(arr, stmt, stmts[i + 1] || END, (k) => { const q = floorAny(part.pts, arr[k][2], arr[k][3]); return q < 0 ? null : counts[q] })
            if (c !== null) addLine(file, stmt, c)
          })
        }
      } else if (part.real) {
        const stmts = statements(part.real)
        stmts.forEach((stmt, i) => { const c = at(part.pts, stmt, stmts[i + 1] || END, (k) => counts[k]); if (c !== null) addLine(part.real, stmt, c) })
      } else {
        // 虚拟模块：.vue 的 <script> 被编译成中间脚本（webpack 的 xxx.vue?hash），语句按行文本对齐回 .vue
        const owner = resolver.guess(String(part.name).split('?')[0])
        const blk = owner && isFile(owner) ? scriptBlock(owner) : null
        const content = b.map.sourcesContent && b.map.sourcesContent[b.map.sources.indexOf(part.name)]
        if (!blk || !content) continue
        const vCount = new Map() // 虚拟模块行 -> 次数
        const sts = parseStatements(content, blk.ts)
        sts.forEach((st, i) => {
          const c = at(part.pts, st, sts[i + 1] || END, (k) => counts[k])
          if (c !== null) vCount.set(st.line, Math.max(c, vCount.get(st.line) || 0))
        })
        const align = alignLines(content.split('\n').map(normLine), blk.code.split('\n').map(normLine))
        for (const stmt of statements(owner)) {
          const v = [...align].find(([, sl]) => sl + blk.baseLine - 1 === stmt.line)
          if (v) addLine(owner, stmt, vCount.has(v[0]) ? vCount.get(v[0]) : 0)
        }
      }
    }
  }
  let cov = first
  if (maps.length) {
    const store = createSourceMapStore()
    for (const [f, m] of maps) store.registerMap(f, m)
    cov = await store.transformCoverage(first)
  }
  const final = libCoverage.createCoverageMap({})
  for (const file of cov.files()) {
    if (file.startsWith(SKIP)) continue
    const key = keyOf(file)
    const lines = lineMap.get(key)
    if (isFile(key) && !lines) continue // 磁盘上的文件却一条语句都对不上映射：不列
    final.merge({ [key]: lines ? withStatements(key, lines, cov.fileCoverageFor(file).data) : { ...cov.fileCoverageFor(file).data, path: key } })
  }
  // 只有虚拟模块对得上的文件（入口被注入了 import、哈希对不上）：istanbul 那边只有原始模块名，按真实路径补一份
  for (const [file, lines] of lineMap) {
    if (!final.files().includes(file)) final.addFileCoverage(withStatements(file, lines, libCoverage.createFileCoverage(file).data))
  }
  return { final, lineMap, scripts: bundles.length, secondHop: maps.length > 0 }
}

const lineStarts = (text) => { const out = [0]; for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) out.push(i + 1); return out }

// 查「bundle 某个偏移处的执行次数」：V8 块覆盖的区间严格嵌套，按位置扫描，栈顶就是最内层区间的次数。offsets 需升序
function rangeCounter(functions) {
  const ev = []
  for (const f of functions) for (const r of f.ranges) { ev.push([r.startOffset, 1, r.count]); ev.push([r.endOffset, -1, 0]) }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]) // 同一位置先结束再开始
  return (offsets) => {
    const out = []
    const stack = []
    let i = 0
    for (const o of offsets) {
      while (i < ev.length && ev[i][0] <= o) { if (ev[i][1] > 0) stack.push(ev[i][2]); else stack.pop(); i++ }
      out.push(stack.length ? stack[stack.length - 1] : 0)
    }
    return out
  }
}

function ranges(nums, max = 60) {
  const out = []
  let s = null, p = null
  for (const n of nums) {
    if (s === null) s = p = n
    else if (n === p + 1) p = n
    else { out.push(s === p ? `${s}` : `${s}-${p}`); s = p = n }
  }
  if (s !== null) out.push(s === p ? `${s}` : `${s}-${p}`)
  return out.length > max ? out.slice(0, max).join(', ') + ` …` : out.join(', ')
}

const inside = (dir, f) => { const r = path.relative(dir, f); return !!r && !r.startsWith('..') && !path.isAbsolute(r) }

// 只列业务源码（磁盘上存在、不在 node_modules、不在产物目录下）；依赖、产物胶水代码、对不上磁盘的虚拟模块只计数。
// 行覆盖来自 lineMap（源码 AST 的语句行，同一行任一语句执行过就算覆盖）；分支 / 函数来自 istanbul
function summarize(final, lineMap, srcRoot, mpRoot) {
  const rel = (f) => {
    for (const base of [srcRoot, mpRoot]) if (inside(base, f)) return path.relative(base, f).split(path.sep).join('/')
    return f
  }
  const pct = (c, t) => (t ? Math.round((100 * c) / t) : 100)
  const files = []
  const skipped = { dependencies: 0, generated: 0, unresolved: 0 }
  for (const file of final.files()) {
    if (/node_modules/.test(file)) skipped.dependencies++
    else if (inside(mpRoot, file)) skipped.generated++
    else if (path.isAbsolute(file) && rel(file) !== file) {
      const sm = final.fileCoverageFor(file).toSummary()
      const lines = lineMap.get(file) || {}
      const lv = [...lines.values()].map((x) => x.count)
      const cov = (k) => ({ covered: sm[k].covered, total: sm[k].total, pct: pct(sm[k].covered, sm[k].total) })
      files.push({
        file: rel(file),
        lines: { covered: lv.filter(Boolean).length, total: lv.length, pct: pct(lv.filter(Boolean).length, lv.length) },
        branches: cov('branches'), functions: cov('functions'),
        uncoveredLines: ranges([...lines].filter(([, x]) => !x.count).map(([l]) => l).sort((x, y) => x - y))
      })
    } else skipped.unresolved++
  }
  files.sort((a, b) => a.file.localeCompare(b.file))
  const total = (k) => {
    const t = files.reduce((n, f) => ({ covered: n.covered + f[k].covered, total: n.total + f[k].total }), { covered: 0, total: 0 })
    return { ...t, pct: pct(t.covered, t.total) }
  }
  return { files, totals: { lines: total('lines'), branches: total('branches'), functions: total('functions') }, skipped }
}

function writeArtifacts(artifactsDir, final) {
  const covRoot = path.join(artifactsDir, 'coverage')
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  const origin = `jscoverage-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  let dir = path.join(covRoot, origin)
  for (let n = 2; fs.existsSync(dir); n++) dir = `${path.join(covRoot, origin)}-${n}`
  fs.mkdirSync(dir, { recursive: true })
  const covFile = path.join(dir, 'coverage-final.json')
  fs.writeFileSync(covFile, JSON.stringify(final.toJSON()))
  const ctx = libReport.createContext({ dir, coverageMap: final, watermarks: libReport.getDefaultWatermarks() })
  new HtmlReport({}).execute(ctx)
  new LcovReport({}).execute(ctx)
  return { dir, html: path.join(dir, 'index.html'), lcov: path.join(dir, 'lcov.info'), json: covFile }
}

// takePreciseCoverage 会清零计数：按函数下标对齐取较大值（多次收集 = 并集）
// V8 每次取完都会清零，之后没再执行的函数可能整段从返回里消失：按「函数名 + 最外层区间」对齐做并集，次数取最大
const fnKey = (f) => `${f.functionName}|${f.ranges[0].startOffset}|${f.ranges[0].endOffset}`
const mergeFns = (a, b) => {
  const out = a.map((f) => ({ ...f, ranges: f.ranges.map((r) => ({ ...r })) }))
  const idx = new Map(out.map((f, i) => [fnKey(f), i]))
  for (const f of b) {
    const i = idx.get(fnKey(f))
    if (i === undefined) { out.push(f); continue }
    out[i].ranges = f.ranges.map((r, j) => ({ ...r, count: Math.max(r.count, (out[i].ranges[j] || r).count) }))
  }
  return out
}

class JsCoverage {
  constructor({ port = 9222, ideProject, log = () => {} }) {
    this.port = port
    this.ideProject = ideProject
    this.log = log
    this.targets = new Map() // targetId -> { sid, url }：连接之后新出现、开了覆盖率还没鉴别完的目标
    this.profiled = new Set()
    this.scripts = new Map() // sessionId -> Map(scriptId -> scriptParsed 参数)
    this.raw = []
    this.page = null // 连接之后新开的本项目窗口的会话
    this.foreign = false
    this.pageTarget = null
    this.logic = null // 逻辑层的会话
    this.rebuilds = 0 // 逻辑层被重建的次数（重建会让计数从零开始）
    this.fromStart = true
    this.closed = false
  }

  async connect() {
    const v = await debugVersion(this.port)
    if (!v) throw new Error(NO_DEBUG_PORT(this.port))
    const ws = new WebSocket(v.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error('连接调试端口超时')), 10000)
      ws.once('open', () => { clearTimeout(timer); res() })
      ws.once('error', (e) => { clearTimeout(timer); rej(new Error('连接调试端口失败: ' + e.message)) })
    })
    this.ws = ws
    this.pending = new Map()
    this.seq = 0
    ws.on('message', (d) => this._on(d))
    ws.on('close', () => { this.closed = true; for (const p of this.pending.values()) { clearTimeout(p.timer); p.rej(new Error('调试连接已断开')) } this.pending.clear() })
    // 连接时已经开着的目标（别的项目窗口、本项目旧窗口的 webview）记下来：它们会不带父会话地被挂上来，分不清归属，不收
    const { targetInfos } = await this.send('Target.getTargets')
    this.existing = new Set(targetInfos.map((t) => t.targetId))
    await this.send('Target.setAutoAttach', AUTO) // 浏览器级：之后新开的项目窗口会带着 attachedToTarget 过来
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('调试连接已断开'))
    const id = ++this.seq
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`${method} 超时`)) }, 30000)
      this.pending.set(id, { res, rej, timer })
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }), (e) => { if (e) { clearTimeout(timer); this.pending.delete(id); rej(e) } })
    })
  }

  isProjectPage(t) { return t.type === 'page' && /electron-project\.html/.test(t.url) && safeDecode(t.url).includes(this.ideProject) }

  _on(d) {
    let m
    try { m = JSON.parse(d) } catch (e) { return }
    if (m.id && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)
      this.pending.delete(m.id)
      clearTimeout(p.timer)
      if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result)
      return
    }
    // 模拟器的 webview 不是项目窗口的子目标：它们以浏览器级的 page（url 为空）出现，之后才变成 webview 并导航到各自的地址
    if (m.method === 'Target.attachedToTarget') {
      this._attached(m.params, m.sessionId).catch((e) => this.log('附着失败: ' + e.message))
    } else if (m.method === 'Target.detachedFromTarget' || m.method === 'Target.targetDestroyed') this._gone(m.params)
    else if (m.method === 'Debugger.scriptParsed' && this.scripts.has(m.sessionId)) this.scripts.get(m.sessionId).set(m.params.scriptId, m.params)
  }

  _gone(p) {
    const sid = p.sessionId || (this.targets.get(p.targetId) || {}).sid
    if (this.page === sid) { this.page = null; this.pageTarget = null }
    if (this.targets.get(p.targetId) && this.targets.get(p.targetId).sid === sid) this.targets.delete(p.targetId)
    if (sid && sid === this.logic) { this.logic = null; this.log('逻辑层已断开') }
  }

  async _attached(p, parentSid) {
    const info = p.targetInfo
    const sid = p.sessionId
    let url = safeDecode(info.url)
    if (!/^(page|webview|iframe)$/.test(info.type) || /devtools:/.test(url)) return
    const prev = this.targets.get(info.targetId)
    if (prev && prev.sid !== sid) await this._drop(info.targetId) // 同一个目标换了会话（跨进程导航）：按新的重来
    if (this.targets.has(info.targetId) || parentSid || this.existing.has(info.targetId)) return
    // 先开覆盖率再鉴别：模拟器的逻辑层刚出现时还是 about:blank，业务 bundle 要几秒后才执行，等认出来就晚了
    try {
      await this.send('Profiler.enable', {}, sid)
      await this.send('Profiler.startPreciseCoverage', START, sid)
    } catch (e) { this.log(`开覆盖率失败 ${info.type}: ${e.message}`); return }
    this.profiled.add(sid)
    this.targets.set(info.targetId, { sid, url })
    this.log(`已开覆盖率 ${url.slice(0, 90)}`)
    for (let i = 0; i < 200; i++) {
      if (url && url !== 'about:blank') {
        if (/electron-project\.html/.test(url)) return this._window(p)
        if (LOGIC_URL.test(url)) return this._judge(p)
        return this._drop(info.targetId) // 渲染层、devtools、空白页：用不上
      }
      if (this.targets.get(info.targetId) === undefined) return
      await sleep(50)
      const r = await this.send('Target.getTargetInfo', { targetId: info.targetId }).catch(() => null)
      url = r ? safeDecode(r.targetInfo.url) : ''
      const t = this.targets.get(info.targetId)
      if (t) t.url = url
    }
    return this._drop(info.targetId)
  }

  // 新开的项目窗口在 attachedToTarget 时 url 是空的：记下它是本项目的；连接之后又开了别的项目窗口，归属就说不准了
  async _window(p) {
    const info = p.targetInfo
    if (this.isProjectPage(info)) { this.pageTarget = info.targetId; this.page = p.sessionId; this.log('项目窗口已出现') } else this.foreign = true
    return this._drop(info.targetId)
  }

  // 拦到的目标是逻辑层：本项目窗口已经出现、且期间没开过别的项目窗口，它就是本项目的；否则整个开发者工具里只有这一个逻辑层才算
  async _judge(p) {
    if (!this.page || this.foreign) {
      const { targetInfos } = await this.send('Target.getTargets')
      if (targetInfos.filter((x) => x.type === 'webview' && LOGIC_URL.test(x.url)).length !== 1) return this._drop(p.targetInfo.targetId)
    }
    this.log(`逻辑层 ${safeDecode(p.targetInfo.url).slice(0, 90)}`)
    return this._setLogic(p.sessionId)
  }

  async _drop(targetId) {
    const t = this.targets.get(targetId)
    if (!t) return
    this.targets.delete(targetId)
    this.profiled.delete(t.sid)
    await this.send('Profiler.stopPreciseCoverage', {}, t.sid).catch(() => null)
    await this.send('Profiler.disable', {}, t.sid).catch(() => null)
  }

  async _setLogic(sid) {
    if (this.logic === sid) return
    if (this.logic) { this.rebuilds++; this.log('逻辑层被重建，先收走旧实例的数据'); await this.snapshot().catch(() => null) }
    this.logic = sid
    this.scripts.set(sid, new Map())
    await this.send('Debugger.enable', {}, sid) // 为了拿 scriptParsed（内联 sourcemap）与脚本源码
    for (const s of [...this.profiled]) if (s !== sid) { // 渲染层用不上，停掉省开销
      await this.send('Profiler.stopPreciseCoverage', {}, s).catch(() => null)
      await this.send('Profiler.disable', {}, s).catch(() => null)
      this.profiled.delete(s)
    }
  }

  // 关窗是异步的：等到没有本项目的窗口目标，重开才是「从启动开始统计」
  async waitProjectGone(timeoutMs = 30000) {
    const t0 = Date.now()
    while (Date.now() - t0 < timeoutMs) {
      const { targetInfos } = await this.send('Target.getTargets')
      if (!targetInfos.some((t) => this.isProjectPage(t))) return true
      await sleep(400)
    }
    throw new Error(`关闭项目后 ${Math.round(timeoutMs / 1000)}s 内项目窗口仍在，无法保证 JS 覆盖率从启动开始统计`)
  }

  async waitLogic(timeoutMs = 90000) {
    const t0 = Date.now()
    let others = 0
    while (Date.now() - t0 < timeoutMs) {
      const own = [...this.targets.values()].find((t) => LOGIC_URL.test(t.url))
      if (own) { await this._setLogic(own.sid); return this.logic }
      // 兜底（等了很久都没拦到）：整个开发者工具里只有这一个逻辑层时才能确定它是本项目的，补附着；这时已经错过启动
      const { targetInfos } = await this.send('Target.getTargets')
      const hits = targetInfos.filter((x) => x.type === 'webview' && LOGIC_URL.test(x.url))
      others = hits.length
      if (hits.length === 1 && Date.now() - t0 > 45000) {
        const r = await this.send('Target.attachToTarget', { targetId: hits[0].targetId, flatten: true }).catch(() => null)
        if (r) {
          this.targets.set(hits[0].targetId, { sid: r.sessionId, url: hits[0].url })
          await this.send('Profiler.enable', {}, r.sessionId).catch(() => null)
          await this.send('Profiler.startPreciseCoverage', START, r.sessionId).catch(() => null)
          this.profiled.add(r.sessionId)
          await this._setLogic(r.sessionId)
          this.fromStart = false
          this.log('逻辑层是补附着的：覆盖率不从启动算')
          return this.logic
        }
      }
      await sleep(300)
    }
    throw new Error(`超时：没有捕获到小程序逻辑层（appservice）${others > 1 ? '；开发者工具里开着多个项目窗口，请关闭其他项目后重试' : ''}`)
  }

  // 取一次数据（V8 会清零计数，所以只在做报告时取），并顺手缓存带内联 sourcemap 的脚本源码（逻辑层重建后就拿不到了）
  async snapshot() {
    if (!this.logic) return false
    const sid = this.logic
    const { result } = await this.send('Profiler.takePreciseCoverage', {}, sid)
    const scripts = this.scripts.get(sid)
    for (const r of result) {
      const prev = this.raw.find((x) => x.sessionId === sid && x.scriptId === r.scriptId)
      if (prev) { prev.functions = mergeFns(prev.functions, r.functions); continue }
      const meta = scripts && scripts.get(r.scriptId)
      const e = { ...r, sessionId: sid, url: (meta || {}).url || '', sourceMapURL: meta ? meta.sourceMapURL : '' }
      if (inlineMap(e.sourceMapURL)) e.source = (await this.send('Debugger.getScriptSource', { scriptId: r.scriptId }, sid).catch(() => null) || {}).scriptSource
      this.raw.push(e)
    }
    // 一次都没执行过的脚本不会出现在返回里（V8 只报有命中的）：补一条「整段 0 次」，未访问的页面才是 0 而不是缺失
    for (const [id, meta] of scripts || []) {
      if (!meta.sourceMapURL || !inlineMap(meta.sourceMapURL) || this.raw.some((x) => x.sessionId === sid && x.scriptId === id)) continue
      const source = (await this.send('Debugger.getScriptSource', { scriptId: id }, sid).catch(() => null) || {}).scriptSource
      if (source != null) this.raw.push({ scriptId: id, url: meta.url, sessionId: sid, sourceMapURL: meta.sourceMapURL, source, functions: [] })
    }
    return true
  }

  async collect({ srcRoot, mpRoot, artifactsDir, mapFileFor }) {
    await this.snapshot()
    const entries = this.raw.filter((e) => inlineMap(e.sourceMapURL))
    if (!entries.length) throw new Error(`JS 覆盖率：没有拿到带 sourcemap 的业务脚本（逻辑层脚本 ${this.raw.length} 个）。请确认产物带 sourcemap（Taro / uni-app 构建时开启 sourcemap）`)
    const getSource = async (e) => { if (e.source != null) return e.source; return (await this.send('Debugger.getScriptSource', { scriptId: e.scriptId }, e.sessionId).catch(() => null) || {}).scriptSource }
    const cov = await toCoverage(entries, getSource, { srcRoot, mpRoot, mapFileFor })
    const art = writeArtifacts(artifactsDir, cov.final)
    const s = summarize(cov.final, cov.lineMap, srcRoot, mpRoot)
    if (!s.files.length) throw new Error(`JS 覆盖率：${entries.length} 个脚本的 source 名都对不上磁盘文件，无法按源码文件统计（见 ${art.json}）`)
    const rel = (f) => path.relative(artifactsDir, f)
    return {
      ...s, artifacts: { dir: rel(art.dir), html: rel(art.html), lcov: rel(art.lcov), json: rel(art.json) },
      scripts: cov.scripts, secondHop: cov.secondHop, fromStart: this.fromStart, rebuilds: this.rebuilds
    }
  }

  close() {
    this.closed = true
    try { this.ws.close() } catch (e) { /* 忽略 */ }
  }
}

module.exports = { JsCoverage, toCoverage, summarize, writeArtifacts, debugVersion, NO_DEBUG_PORT, LOGIC_URL }
