// 异常消息 -> 产物 .js 中的位置 -> sourcemap -> 源码行。
// 模拟器给的堆栈指向内部 getmainpackagebundle.js（拿不到它的 map），
// 所以用「报错消息文本」在产物里反查。Taro 的 .map 与 .js 同目录；uni-app 在 ../.sourcemap/<platform>/ 下。
const fs = require('fs')
const path = require('path')
const { SourceMapConsumer } = require('source-map')

const SKIP_DIRS = new Set(['node_modules', '.sourcemap', 'miniprogram_npm'])

function walkJs(dir, out = []) {
  let names = []
  try { names = fs.readdirSync(dir) } catch (e) { return out }
  for (const n of names) {
    if (SKIP_DIRS.has(n)) continue
    const p = path.join(dir, n)
    let st
    try { st = fs.statSync(p) } catch (e) { continue }
    if (st.isDirectory()) walkJs(p, out)
    else if (n.endsWith('.js')) out.push(p)
  }
  return out
}

// Taro(webpack) 会把中文转成 \uXXXX，两种形式都要搜
function escaped(s) { return s.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) }

class SourceMapper {
  constructor({ miniprogramRoot, projectRoot }) {
    this.root = miniprogramRoot
    this.projectRoot = projectRoot
    this.files = walkJs(miniprogramRoot)
    this.smapDirs = [] // .sourcemap 目录下的各平台子目录
    for (const base of [path.dirname(miniprogramRoot), miniprogramRoot]) {
      const d = path.join(base, '.sourcemap')
      if (!fs.existsSync(d)) continue
      for (const sub of fs.readdirSync(d)) if (fs.statSync(path.join(d, sub)).isDirectory()) this.smapDirs.push(path.join(d, sub))
    }
    this.mapCount = this.files.filter((f) => this.mapFileFor(f)).length
    this._consumers = new Map()
  }

  get available() { return this.mapCount > 0 }

  mapFileFor(js) {
    const c = [js + '.map', ...this.smapDirs.map((d) => path.join(d, path.relative(this.root, js)) + '.map')]
    return c.find((f) => fs.existsSync(f)) || null
  }

  _consumer(mapFile) {
    if (!this._consumers.has(mapFile)) {
      try { this._consumers.set(mapFile, new SourceMapConsumer(JSON.parse(fs.readFileSync(mapFile, 'utf8')))) } catch (e) { this._consumers.set(mapFile, null) }
    }
    return this._consumers.get(mapFile)
  }

  // 源码路径展示：统一成 src/...（uni-app 的 map 相对 src，没有前缀，补上）。
  // Taro(webpack) 的模板模块名把 / 换成了 _（._src_pages_index_index.vue），要还原；脚本模块是 ./src/...?hash
  displaySource(src) {
    const s = String(src || '').replace(/\?[0-9a-f]{4,}$/, '')
    const tpl = s.match(/\/\._(src_.*)$/)
    if (tpl) return tpl[1].replace(/_/g, '/')
    const fromSrc = s.match(/(?:^|\/)(src\/.*)$/)
    if (fromSrc) return fromSrc[1]
    return /node_modules/.test(s) ? s : 'src/' + s.replace(/^\.\//, '')
  }

  resolveSourceFile(display) {
    const rel = display.replace(/^src\//, '')
    return [path.resolve(this.projectRoot, display), path.resolve(this.projectRoot, rel)].find((f) => fs.existsSync(f)) || null
  }

  snippet(file, line, span = 2) {
    const abs = this.resolveSourceFile(file)
    if (!abs) return null
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/)
    const c = Math.max(1, line || 1)
    const out = []
    for (let n = Math.max(1, c - span); n <= Math.min(lines.length, c + span); n++) out.push({ n, text: lines[n - 1], hit: n === c })
    return { file, startLine: Math.max(1, c - span), endLine: Math.min(lines.length, c + span), lines: out }
  }

  // 依次尝试：完整消息、去掉 "Error: " 前缀、去掉 "MiniProgramError\n" 头（模拟器给未捕获异常加的）、再逐步缩短前缀
  // 候选搜索词：完整消息、去掉 "Error: " 前缀、去掉 "MiniProgramError\n" 头（模拟器给未捕获异常加的）都是精确匹配；
  // 之后逐步缩短前缀的只算近似（消息可能拼了源码里没有的运行时信息）
  _candidates(message) {
    const m = String(message || '').trim()
    const out = []
    const add = (text, exact) => { if (text && !out.some((c) => c.text === text)) out.push({ text, exact }) }
    const strip = (s) => s.replace(/^(Uncaught\s+)?(Error|TypeError|ReferenceError|RangeError|SyntaxError):\s*/, '')
    add(m, true)
    add(strip(m), true)
    const nl = m.match(/^[A-Za-z]*Error\n([\s\S]+)$/)
    if (nl) { add(nl[1], true); add(strip(nl[1]), true) }
    const primary = out[out.length - 1].text
    for (const n of [24, 16, 8]) { const head = primary.slice(0, n); if (head.length >= 6) add(head, false) }
    return out
  }

  _positions(code, needle, js) {
    const out = []
    let idx = code.indexOf(needle)
    while (idx !== -1 && out.length < 5) {
      const line = code.slice(0, idx).split('\n').length
      const col = idx - code.lastIndexOf('\n', idx) - 1
      out.push({ line, column: col, bundle: path.relative(this.root, js) })
      idx = code.indexOf(needle, idx + 1)
    }
    return out
  }

  // 返回 null 表示没定位到；approx=true 表示用的是消息前缀匹配
  locate(message) {
    // 没有信息量的消息（[object Object] / undefined…）做前缀匹配只会落到运行时里，不映射
    if (!message || /^(undefined|null|\[object Object\]|Error|object)$/i.test(String(message).trim())) return null
    for (const { text: cand, exact } of this._candidates(message)) {
      const hits = []
      for (const js of this.files) {
        const mapFile = this.mapFileFor(js)
        if (!mapFile) continue
        let code
        try { code = fs.readFileSync(js, 'utf8') } catch (e) { continue }
        for (const needle of [cand, escaped(cand)]) {
          if (code.indexOf(needle) === -1) continue
          const consumer = this._consumer(mapFile)
          for (const pos of this._positions(code, needle, js)) {
            const p = consumer ? consumer.originalPositionFor({ line: pos.line, column: pos.column }) : null
            hits.push({ ...pos, source: p && p.source ? this.displaySource(p.source) : null, sourceLine: p ? p.line : null, sourceColumn: p ? p.column : null, name: p ? p.name : null })
          }
        }
      }
      if (!hits.length) continue
      // 优先命中业务代码（pages/ components/），而不是 vendor / 运行时
      const biz = (h) => (/\/(pages|components)\//.test(h.bundle) ? 0 : 1)
      // 只认 src/ 下的业务代码；node_modules、webpack 内部模块都不算
      const inSource = (h) => (/^src\//.test(h.source || '') ? 0 : 1)
      hits.sort((a, b) => biz(a) - biz(b) || inSource(a) - inSource(b))
      const best = hits.find((h) => inSource(h) === 0) || hits[0]
      // 前缀匹配却只落在 node_modules 里：不是业务代码，当作没映射到
      if (!exact && inSource(best) !== 0) return null
      const file = this.resolveSourceFile(best.source)
      const out = { message, matched: cand, approx: !exact, source: best.source, file, line: best.sourceLine, column: best.sourceColumn, method: best.name, bundle: best.bundle, bundleLine: best.line, bundleColumn: best.column, candidates: hits.length }
      if (best.source) out.snippet = this.snippet(best.source, best.sourceLine)
      return out
    }
    return null
  }

  // 给异常记录补上源码位置。原地修改并返回同一个对象：步骤归属、expected 标记都要靠对象引用传递到会话级记录里
  resolve(err) {
    delete err.key
    try { err.source = this.locate(err.message) } catch (e) { err.sourceError = e.message }
    return err
  }
}

module.exports = { SourceMapper, walkJs, escaped }
