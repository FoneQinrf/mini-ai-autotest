// 业务不变量引擎：把「每一步都必须成立」的断言集中管理，
// 在 autoplay / explore 的每一轮检查，违反即记录 invariant_violation。
// 内置模板：build 返回「成立」的表达式。模板对缺失值宽松（非数值或 undefined 不算违反），只约束真正的数值
const BUILTIN = {
  finite: {
    desc: '数值必须有限（不是 NaN / Infinity）',
    build: (p) => `(function(){var v=${p.expr};return typeof v!=='number'||isFinite(v)})()`
  },
  nonNegative: {
    desc: '数值必须非负',
    build: (p) => `(function(){var v=${p.expr};return typeof v!=='number'||(isFinite(v)&&v>=0)})()`
  },
  range: {
    desc: '数值落在 [min, max] 区间内',
    build: (p) => `(function(){var v=${p.expr};return typeof v!=='number'||(isFinite(v)&&v>=${Number(p.min)}&&v<=${Number(p.max)})})()`
  },
  arrayMax: {
    desc: '数组长度不超过 max',
    build: (p) => `(function(){var v=${p.expr};return !Array.isArray(v)||v.length<=${Number(p.max)}})()`
  }
}

class InvariantEngine {
  constructor() {
    this.items = new Map()
  }

  // expr 需返回真值表示「成立」；未传表达式时直接记录为待办不变量
  set(name, expr, opts = {}) {
    if (!name) throw new Error('不变量需要 name')
    const item = {
      name: String(name),
      expr: String(expr || 'true'),
      message: opts.message || `不变量失败: ${name}`,
      severity: opts.severity || 'high'
    }
    this.items.set(item.name, item)
    return item
  }

  clear(name) {
    if (!name) {
      this.items.clear()
      return { cleared: 'all' }
    }
    this.items.delete(String(name))
    return { cleared: String(name) }
  }

  list() {
    return Array.from(this.items.values())
  }

  // 按内置模板生成表达式。模板是「常见兜底约束」：数值必须是有限数、非负、落在区间内，数组长度不超上限
  builtin(name, params = {}) {
    const t = BUILTIN[name]
    if (!t) throw new Error(`没有内置模板 ${name}，可选：${Object.keys(BUILTIN).join(' / ')}`)
    if (!params.expr) throw new Error(`${name} 需要 expr（返回数值或数组的表达式）`)
    let expr = t.build(params)
    return this.set(params.name || `${name}: ${params.expr}`, expr, { message: params.message, severity: params.severity })
  }

  // 挖掘数值区间：在正常运行中反复求值若干表达式，记录每个数值路径出现过的最小值与最大值，
  // 生成「始终落在 [min, max] 内」的候选不变量。只是候选：采样期间没出现的越界值仍可能存在
  async mineRanges(driver, opts = {}) {
    const roots = (Array.isArray(opts.exprs) && opts.exprs.length ? opts.exprs : ['GameGlobal.databus']).map(String)
    const samples = opts.samples > 0 ? Math.round(opts.samples) : 20
    const intervalMs = opts.intervalMs >= 0 ? opts.intervalMs : 200
    const stats = new Map() // path -> {min, max, n}
    const errors = []
    // 在页面内把根对象展开成「路径表达式 → 数值」，数组只取长度
    // 这个函数会被序列化后在游戏页面里执行，因此不引用任何外部变量，也不使用页面里的 eval / Function
    // （小游戏环境的全局 eval 被改写过，行为与标准不同）。根表达式直接拼进求值文本
    const walk = (root, depth) => {
      const out = {}
      const visit = (base, v, d) => {
        if (typeof v === 'number') { out[base] = v; return }
        if (!v || typeof v !== 'object' || d <= 0) return
        for (const k of Object.keys(v).slice(0, 200)) {
          if (!/^[A-Za-z_$][\w$]*$/.test(k)) continue
          try { visit(base + '.' + k, v[k], d - 1) } catch (e) { /* 只读访问，忽略不可读属性 */ }
        }
      }
      try {
        const v = (ROOT)()
        if (Array.isArray(v)) { out[root + '.length'] = v.length; return out }
        visit(root, v, depth)
      } catch (e) {
        out._error = (e && e.message) || String(e)
      }
      return out
    }
    const depth = opts.depth > 0 ? Math.round(opts.depth) : 3
    for (let i = 0; i < samples; i++) {
      for (const r of roots) {
        let flat
        try {
          flat = await driver.eval(`(${walk.toString().replace('ROOT', '() => (' + r + ')')})(${JSON.stringify(r)}, ${depth})`)
          if (typeof flat === 'string') flat = JSON.parse(flat)
        } catch (e) {
          if (!errors.some((x) => x.expr === r)) errors.push({ expr: r, error: (e && e.message) || String(e) })
          continue
        }
        if (flat && flat._error) {
          if (!errors.some((x) => x.expr === r && x.error === flat._error)) errors.push({ expr: r, error: flat._error })
          continue
        }
        if (!flat || typeof flat !== 'object') continue
        for (const [k, v] of Object.entries(flat)) {
          if (typeof v !== 'number' || !Number.isFinite(v)) continue
          const st = stats.get(k) || { min: v, max: v, n: 0 }
          st.min = Math.min(st.min, v)
          st.max = Math.max(st.max, v)
          st.n += 1
          stats.set(k, st)
        }
      }
      if (intervalMs && i < samples - 1) await new Promise((res) => setTimeout(res, intervalMs))
    }
    const items = Array.from(stats.entries())
      .filter(([, st]) => st.n >= 2)
      .map(([path, st]) => ({
        name: `range: ${path}`,
        path,
        min: st.min,
        max: st.max,
        samples: st.n,
        expr: BUILTIN.range.build({ expr: path, min: st.min, max: st.max })
      }))
    return { exprs: roots, samples, items, errors }
  }

  // 批量登记（挖掘结果或文件里的不变量列表）
  load(items, opts = {}) {
    const list = Array.isArray(items) ? items : (items && items.items) || []
    const added = []
    for (const it of list) {
      if (!it || !it.expr) continue
      added.push(this.set(it.name || it.expr, it.expr, { message: it.message, severity: it.severity || opts.severity }))
    }
    return { added: added.length, total: this.list() }
  }

  // 逐个求值，返回结构化结果；单个表达式出错也视为违反（并带上 error）
  async check(driver) {
    const results = []
    const violations = []
    for (const inv of this.items.values()) {
      let ok = false
      let error = null
      try {
        ok = !!(await driver.eval(inv.expr))
      } catch (e) {
        error = (e && e.message) || String(e)
      }
      results.push({ name: inv.name, ok, error })
      if (!ok) {
        violations.push({
          name: inv.name,
          expr: inv.expr,
          message: inv.message,
          severity: inv.severity,
          error
        })
      }
    }
    return { checked: results.length, violations, results }
  }
}

module.exports = { InvariantEngine, BUILTIN }
