// 业务不变量引擎：把「每一步都必须成立」的断言集中管理，
// 在 autoplay / explore 的每一轮检查，违反即记录 invariant_violation。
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

module.exports = { InvariantEngine }
