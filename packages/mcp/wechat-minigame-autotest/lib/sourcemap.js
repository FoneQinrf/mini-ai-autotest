// 源码映射：缓存 CDP 里每个 JS 脚本的内联 sourceMap，把运行时的
// 「转译文件:行:列」还原成「原始文件:行:列」，并附上原始源码片段。
// 微信开发者工具的 gamePage 会把原始工程代码内联进 sourceMap.sourcesContent，
// 因此不依赖本地工程路径也能给出代码上下文。
const fs = require('fs')
const path = require('path')
const { SourceMapConsumer } = require('source-map')
const { parseStackText } = require('./tracer')

function basename(u) {
  if (!u) return ''
  const s = String(u).split('?')[0].split('#')[0]
  const i = s.lastIndexOf('/')
  return i >= 0 ? s.slice(i + 1) : s
}

function parseInlineMap(sourceMapURL) {
  if (!sourceMapURL || typeof sourceMapURL !== 'string') return null
  const m = /base64,([A-Za-z0-9+/=]+)\s*$/.exec(sourceMapURL)
  if (!m) return null
  try {
    return JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'))
  } catch (e) {
    return null
  }
}

class SourceResolver {
  constructor(client, opts = {}) {
    this.client = client
    this.projectRoot = opts.projectRoot || process.env.MINIGAME_PROJECT_ROOT || null
    this.scripts = new Map()      // scriptId -> meta
    this._byUrl = new Map()       // url -> scriptId
    this._sources = new Map()     // scriptId -> 转译源码
    this._consumers = new Map()   // scriptId -> Promise<SourceMapConsumer|null>
    this._contentCache = new Map()
    this._lineStarts = new Map() // scriptId -> 每行首字符的偏移量，偏移量转行列时二分查找用
    this._off = null
    this.started = false
  }

  async start() {
    if (this.started) return this
    this.started = true
    this._off = this.client.on('Debugger.scriptParsed', (p) => this._onScriptParsed(p))
    try {
      await this.client.send('Debugger.enable')
    } catch (e) {
      // 某些内核不允许开 Debugger，后续全部走未映射回退
    }
    return this
  }

  _onScriptParsed(p) {
    if (!p || !p.scriptId) return
    const meta = {
      scriptId: p.scriptId,
      url: p.url || '',
      sourceMapURL: p.sourceMapURL || '',
      startLine: p.startLine || 0,
      endLine: p.endLine || 0,
      hash: p.hash || ''
    }
    this.scripts.set(p.scriptId, meta)
    if (meta.url) this._byUrl.set(meta.url, p.scriptId)
  }

  _findScript(url) {
    if (!url) return null
    const direct = this._byUrl.get(url)
    if (direct) return this.scripts.get(direct)
    const name = basename(url)
    for (const s of this.scripts.values()) {
      if (s.url && basename(s.url) === name) return s
    }
    return null
  }

  async getScriptSource(script) {
    if (!script) return null
    if (this._sources.has(script.scriptId)) return this._sources.get(script.scriptId)
    let src = null
    try {
      const r = await this.client.send('Debugger.getScriptSource', { scriptId: script.scriptId }, 8000)
      src = r && r.scriptSource ? r.scriptSource : null
    } catch (e) {
      src = null
    }
    this._sources.set(script.scriptId, src)
    return src
  }

  async _consumerFor(script) {
    if (!script) return null
    if (this._consumers.has(script.scriptId)) return this._consumers.get(script.scriptId)
    const p = (async () => {
      const raw = parseInlineMap(script.sourceMapURL)
      if (!raw) return null
      try {
        const consumer = await new SourceMapConsumer(raw)
        return consumer
      } catch (e) {
        return null
      }
    })()
    this._consumers.set(script.scriptId, p)
    return p
  }

  // 偏移量 -> 转译文件的 1-based 行列
  // 行首偏移量按脚本缓存（源码本身也缓存），多次查询时用二分查找，不再每次从头扫到偏移量
  async _lineStartOf(script) {
    if (this._lineStarts.has(script.scriptId)) return this._lineStarts.get(script.scriptId)
    let starts = null
    const src = await this.getScriptSource(script)
    if (src) {
      starts = [0]
      for (let i = 0; i < src.length; i++) {
        if (src.charCodeAt(i) === 10) starts.push(i + 1)
      }
    }
    this._lineStarts.set(script.scriptId, starts)
    return starts
  }

  async _lineColAt(script, offset) {
    const starts = await this._lineStartOf(script)
    if (!starts) return null
    // 找最后一个不大于 offset 的行首
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return { line: lo + 1, column: Math.max(0, offset - starts[lo]) }
  }

  // 偏移量 -> 原始文件位置（1-based 行列）
  async originalForOffset(script, offset) {
    if (!script) return null
    const lc = await this._lineColAt(script, offset)
    if (!lc) return { file: script.url || '<unknown>', line: 0, column: 0, mapped: false }
    const consumer = await this._consumerFor(script)
    if (consumer) {
      let pos = consumer.originalPositionFor({ line: lc.line, column: lc.column })
      if (!pos || pos.line == null) pos = consumer.originalPositionFor({ line: lc.line, column: 0 })
      if (pos && pos.line != null) {
        return {
          file: pos.source || script.url || '<anonymous>',
          line: pos.line,
          column: pos.column == null ? 0 : pos.column,
          name: pos.name || null,
          scriptUrl: script.url,
          mapped: true
        }
      }
    }
    return { file: script.url || '<anonymous>', line: lc.line, column: lc.column, mapped: false, scriptUrl: script.url }
  }

  // 解析单个运行时帧；lineBase 表示输入行号是 0 基还是 1 基
  async resolveFrame(frame) {
    const url = frame.url || ''
    const line = Number(frame.line)
    const column = Number(frame.column || 0)
    const script = this._findScript(url)
    if (!script) {
      return {
        functionName: frame.functionName || '',
        file: url || '<anonymous>',
        line: Number.isFinite(line) ? line + (frame.lineBase === 1 ? 0 : 1) : 0,
        column,
        mapped: false,
        scriptUrl: url
      }
    }
    const consumer = await this._consumerFor(script)
    if (consumer) {
      for (const base of [frame.lineBase === 1 ? 1 : 0, 1, 0]) {
        const genLine = line + base
        if (!Number.isFinite(genLine) || genLine <= 0) continue
        let pos = consumer.originalPositionFor({ line: genLine, column })
        if (!pos || pos.line == null) pos = consumer.originalPositionFor({ line: genLine, column: 0 })
        if (pos && pos.line != null) {
          return {
            functionName: frame.functionName || '',
            file: pos.source || url,
            line: pos.line,
            column: pos.column == null ? 0 : pos.column,
            name: pos.name || null,
            mapped: true,
            scriptUrl: url
          }
        }
      }
    }
    return {
      functionName: frame.functionName || '',
      file: url,
      line: Number.isFinite(line) ? line + (frame.lineBase === 1 ? 0 : 1) : 0,
      column,
      mapped: false,
      scriptUrl: url
    }
  }

  async resolveStack(stackText, maxFrames = 8) {
    const frames = parseStackText(stackText).slice(0, maxFrames)
    const out = []
    for (const f of frames) out.push(await this.resolveFrame(f))
    return out
  }

  // 读取原始源码片段（优先内联 sourcesContent，其次 projectRoot 本地文件）
  async snippet(location, span = 2) {
    if (!location || !location.file) return null
    const key = `${location.file}`
    let content = this._contentCache.get(key)
    if (content === undefined) {
      content = null
      const script = this._findScript(location.scriptUrl || '')
      if (script) {
        const consumer = await this._consumerFor(script)
        if (consumer) {
          try {
            content = consumer.sourceContentFor(location.file, true)
          } catch (e) {
            content = null
          }
        }
      }
      if (content == null && this.projectRoot) {
        const candidates = [
          path.join(this.projectRoot, location.file),
          path.join(this.projectRoot, 'js', basename(location.file)),
          path.join(this.projectRoot, 'game', location.file)
        ]
        for (const c of candidates) {
          try {
            if (fs.existsSync(c)) {
              content = fs.readFileSync(c, 'utf8')
              break
            }
          } catch (e) {
            // 忽略不可读路径
          }
        }
      }
      this._contentCache.set(key, content)
    }
    if (content == null) return null
    const lines = content.split(/\r?\n/)
    const center = Math.max(1, location.line || 1)
    const start = Math.max(1, center - span)
    const end = Math.min(lines.length, center + span)
    const out = []
    for (let n = start; n <= end; n++) {
      out.push({ n, text: lines[n - 1] === undefined ? '' : lines[n - 1], hit: n === center })
    }
    return { startLine: start, endLine: end, lines: out, totalLines: lines.length }
  }

  // 给异常对象补上 codeLocation + 源码片段
  async resolveAnomaly(anomaly) {
    const out = { ...anomaly }
    try {
      let locations = []
      if (anomaly.stack) {
        locations = await this.resolveStack(anomaly.stack, 6)
      } else if (anomaly.url && anomaly.line !== undefined && anomaly.line !== null) {
        locations = [await this.resolveFrame({
          url: anomaly.url,
          line: anomaly.line,
          column: anomaly.column || 0,
          lineBase: 0
        })]
      }
      if (locations.length) {
        out.frames = locations
        out.codeLocation = locations[0]
        out.snippet = await this.snippet(locations[0])
      }
    } catch (e) {
      out.resolveError = e.message
    }
    return out
  }

  async resolveAnomalies(list) {
    const out = []
    for (const a of list || []) out.push(await this.resolveAnomaly(a))
    return out
  }

  dispose() {
    if (this._off) {
      try {
        this._off()
      } catch (e) {
        // 忽略
      }
      this._off = null
    }
    for (const p of this._consumers.values()) {
      Promise.resolve(p).then((c) => c && c.destroy && c.destroy()).catch(() => null)
    }
    this._consumers.clear()
    this.started = false
  }
}

module.exports = { SourceResolver, parseInlineMap }
