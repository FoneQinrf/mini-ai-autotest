// 覆盖率采集：用 CDP Profiler 的 precise coverage 统计函数/行覆盖，
// 再借助 SourceResolver 把转译文件的偏移还原到原始工程文件，用于报告与补测建议。
class CoverageCollector {
  constructor(client, opts = {}) {
    this.client = client
    this.resolver = opts.resolver || null
    this.running = false
    this.lastCapture = null
    this.lastSummary = null
    this.startedAt = null
  }

  async start() {
    if (this.resolver && !this.resolver.started) await this.resolver.start().catch(() => null)
    await this.client.send('Profiler.enable')
    await this.client.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true })
    this.running = true
    this.startedAt = new Date().toISOString()
    return { started: true, at: this.startedAt }
  }

  async take() {
    const capture = await this.client.send('Profiler.takePreciseCoverage', {}, 20000)
    this.lastCapture = capture
    return capture
  }

  // 只读快照：不重置计数，用于探索过程中观察覆盖率增益，避免影响最终汇总
  async peek() {
    try {
      return await this.client.send('Profiler.getBestEffortCoverage', {}, 20000)
    } catch (e) {
      return this.take()
    }
  }

  async stop() {
    // 已经停止（例如 explore/autoplay 内部已收口）时直接返回上次采集结果
    if (!this.running && this.lastCapture) return this.lastCapture
    let capture = null
    try {
      capture = await this.take()
    } catch (e) {
      capture = null
    }
    try {
      await this.client.send('Profiler.stopPreciseCoverage')
    } catch (e) {
      // 已停止时忽略
    }
    this.running = false
    if (capture) this.lastCapture = capture
    return this.lastCapture
  }

  // 函数覆盖并集：takePreciseCoverage 每次会重置计数，单次快照会丢失之前执行过的函数，
  // 因此探索过程中把多轮快照累加到一个 Set 里，才能得到「本轮新增覆盖」。
  functionUnion(capture, acc) {
    const out = acc || { total: new Set(), covered: new Set() }
    const cap = capture || this.lastCapture
    if (!cap || !Array.isArray(cap.result)) return out
    const hasAnyMap = cap.result.some((item) => {
      const s = this._scriptOf(item)
      return !!(s && s.sourceMapURL)
    })
    for (const item of cap.result) {
      const script = this._scriptOf(item)
      const url = (script && script.url) || item.url || ''
      if (hasAnyMap) {
        if (!script || !script.sourceMapURL) continue
      } else if (!url || /(__dev__|asdebug|WAGameSubContext|gameContext)/i.test(url)) {
        continue
      }
      for (const fn of item.functions || []) {
        const startOffset = fn.ranges && fn.ranges.length ? fn.ranges[0].startOffset || 0 : 0
        const key = `${item.scriptId}:${startOffset}`
        out.total.add(key)
        if ((fn.ranges || []).some((r) => r.count > 0)) out.covered.add(key)
      }
    }
    return out
  }

  async summarize(capture) {
    const cap = capture || this.lastCapture
    if (!cap || !Array.isArray(cap.result)) {
      const empty = { scripts: 0, files: [], totals: emptyTotals(), uncoveredFunctions: [] }
      this.lastSummary = empty
      return empty
    }
    const files = new Map() // file -> aggregate
    const get = (file) => {
      if (!files.has(file)) {
        files.set(file, {
          file,
          totalFunctions: 0,
          coveredFunctions: 0,
          execLines: new Set(),
          coveredLines: new Set(),
          uncoveredSet: new Set(),
          uncoveredFunctions: [],
          totalBranches: 0,
          coveredBranches: 0,
          partialBranches: []
        })
      }
      return files.get(file)
    }

    let totalFunctions = 0
    let coveredFunctions = 0
    let totalBranches = 0
    let coveredBranches = 0

    // 优先只看带 sourceMap 的工程脚本；若整轮都没有 map，则退化为排除调试器内部脚本
    const hasAnyMap = cap.result.some((item) => {
      const s = this._scriptOf(item)
      return !!(s && s.sourceMapURL)
    })

    for (const item of cap.result) {
      const script = this._scriptOf(item)
      const url = (script && script.url) || item.url || ''
      if (hasAnyMap) {
        if (!script || !script.sourceMapURL) continue
      } else if (!url || /(__dev__|asdebug|WAGameSubContext|gameContext)/i.test(url)) {
        continue
      }
      for (const fn of item.functions || []) {
        totalFunctions += 1
        const covered = (fn.ranges || []).some((r) => r.count > 0)
        if (covered) coveredFunctions += 1

        // 先映射函数起点，确定归属文件
        const startLoc = await this._mapOffset(script, fn.ranges && fn.ranges.length ? fn.ranges[0].startOffset : 0)
        const file = startLoc ? startLoc.file : item.url || '<anonymous>'
        const agg = get(file)
        agg.totalFunctions += 1
        if (covered) agg.coveredFunctions += 1

        if (!covered && startLoc) {
          const endLoc = await this._mapOffset(
            script,
            Math.max(0, (fn.ranges[0].endOffset || 1) - 1)
          )
          agg.uncoveredFunctions.push({
            name: fn.functionName || '(anonymous)',
            line: startLoc.line,
            column: startLoc.column,
            endLine: endLoc && endLoc.line ? endLoc.line : startLoc.line,
            mapped: !!startLoc.mapped
          })
        }

        // 行覆盖：外层 range 先处理，内层未覆盖 range 覆盖回去
        const ranges = (fn.ranges || []).slice().sort((a, b) => {
          const la = (a.endOffset || 0) - (a.startOffset || 0)
          const lb = (b.endOffset || 0) - (b.startOffset || 0)
          return lb - la
        })
        for (const r of ranges) {
          const a = await this._mapOffset(script, r.startOffset || 0)
          const b = await this._mapOffset(script, Math.max(0, (r.endOffset || 1) - 1))
          if (!a) continue
          const from = a.line
          const to = b && b.line >= a.line ? b.line : a.line
          for (let ln = from; ln <= to; ln++) {
            agg.execLines.add(ln)
            if ((r.count || 0) > 0) {
              if (!agg.uncoveredSet.has(ln)) agg.coveredLines.add(ln)
            } else {
              agg.uncoveredSet.add(ln)
              agg.coveredLines.delete(ln)
            }
          }
        }

        // 分支：ranges[0] 是整个函数，其余每一层嵌套区间算一个分支结果。
        // count 为 0 表示没走过；大于 0 但小于父区间的次数，说明父区间有些执行没进这个分支（另一条路径也走过）
        const rawRanges = fn.ranges || []
        if (rawRanges.length > 1) {
          const span = (x) => (x.endOffset || 0) - (x.startOffset || 0)
          for (let bi = 1; bi < rawRanges.length; bi++) {
            const r = rawRanges[bi]
            let parent = null
            for (let pj = 0; pj < rawRanges.length; pj++) {
              const p = rawRanges[pj]
              if (pj !== bi && p.startOffset <= r.startOffset && p.endOffset >= r.endOffset && (!parent || span(p) < span(parent))) parent = p
            }
            const status = (r.count || 0) === 0 ? 'untaken' : parent && r.count < parent.count ? 'partial' : 'taken'
            agg.totalBranches += 1
            if (status === 'taken') {
              agg.coveredBranches += 1
            } else {
              const a = await this._mapOffset(script, r.startOffset || 0)
              agg.partialBranches.push({
                status,
                line: a ? a.line : 0,
                column: a ? a.column : 0,
                count: r.count || 0,
                parentCount: parent ? parent.count || 0 : null,
                fn: fn.functionName || '(anonymous)'
              })
            }
          }
        }
      }
    }

    const outFiles = []
    const uncoveredFunctions = []
    for (const agg of files.values()) {
      const exec = agg.execLines.size
      const cov = agg.coveredLines.size
      const fileRow = {
        file: agg.file,
        totalFunctions: agg.totalFunctions,
        coveredFunctions: agg.coveredFunctions,
        functionPct: pct(agg.coveredFunctions, agg.totalFunctions),
        executableLines: exec,
        coveredLines: cov,
        linePct: pct(cov, exec),
        totalBranches: agg.totalBranches,
        coveredBranches: agg.coveredBranches,
        branchPct: pct(agg.coveredBranches, agg.totalBranches),
        partialBranches: agg.partialBranches.sort((a, b) => a.line - b.line || a.column - b.column).slice(0, 30),
        uncoveredFunctions: agg.uncoveredFunctions
          .sort((a, b) => a.line - b.line)
          .slice(0, 30)
      }
      outFiles.push(fileRow)
      for (const u of fileRow.uncoveredFunctions) {
        uncoveredFunctions.push({ file: agg.file, ...u })
      }
    }
    outFiles.sort((a, b) => a.file.localeCompare(b.file))
    uncoveredFunctions.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)

    let execLines = 0
    let coveredLines = 0
    const partialBranches = []
    for (const agg of files.values()) {
      execLines += agg.execLines.size
      coveredLines += agg.coveredLines.size
      totalBranches += agg.totalBranches
      coveredBranches += agg.coveredBranches
      for (const b of agg.partialBranches) partialBranches.push({ file: agg.file, ...b })
    }
    partialBranches.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column)

    const summary = {
      capturedAt: new Date().toISOString(),
      scripts: cap.result.length,
      files: outFiles,
      totals: {
        totalFunctions,
        coveredFunctions,
        functionPct: pct(coveredFunctions, totalFunctions),
        executableLines: execLines,
        coveredLines,
        linePct: pct(coveredLines, execLines),
        totalBranches,
        coveredBranches,
        branchPct: pct(coveredBranches, totalBranches)
      },
      uncoveredFunctions: uncoveredFunctions.slice(0, 60),
      partialBranches: partialBranches.slice(0, 60)
    }
    this.lastSummary = summary
    return summary
  }

  _scriptOf(item) {
    if (this.resolver) {
      const s = this.resolver.scripts.get(item.scriptId)
      if (s) return s
      return { scriptId: item.scriptId, url: item.url || '', sourceMapURL: '' }
    }
    return { scriptId: item.scriptId, url: item.url || '', sourceMapURL: '' }
  }

  async _mapOffset(script, offset) {
    if (!this.resolver) {
      return { file: script.url || '<anonymous>', line: 0, column: 0, mapped: false }
    }
    try {
      return await this.resolver.originalForOffset(script, offset)
    } catch (e) {
      return { file: script.url || '<anonymous>', line: 0, column: 0, mapped: false }
    }
  }
}

function pct(a, b) {
  if (!b) return 0
  return Math.round((a / b) * 1000) / 10
}

function emptyTotals() {
  return { totalFunctions: 0, coveredFunctions: 0, functionPct: 0, executableLines: 0, coveredLines: 0, linePct: 0, totalBranches: 0, coveredBranches: 0, branchPct: 0 }
}

module.exports = { CoverageCollector }
