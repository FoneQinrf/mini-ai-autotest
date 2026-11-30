// 批量脚本：一次调用执行多步「截图 → 找图 → 点击 → 等待 → 断言」，只回传最终结果。
// 这是省 token 的核心手段：每个动作一次往返时，固定上下文会被重复发送 N 次。
const fs = require('fs')
const nodes = require('./nodes')

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

// 引用解析：数字直接用；字符串 'name' 取变量整体，'name.a.b' 取属性路径
function lookup(vars, ref) {
  if (typeof ref !== 'string') return ref
  const parts = ref.split('.')
  let cur = vars[parts[0]]
  for (let i = 1; i < parts.length; i++) {
    if (cur == null) return undefined
    cur = cur[parts[i]]
  }
  return cur
}

// 把坐标参数解析成 {x, y}：支持 use:'变量名'（取 centerX/centerY 或 x/y）、x/y 引用、offset 偏移
function resolvePoint(vars, spec, base) {
  if (spec.use) {
    const v = lookup(vars, spec.use)
    if (!v || typeof v !== 'object') throw new Error(`引用 "${spec.use}" 不存在或不是对象，请确认前面的步骤已用 as:"${spec.use}" 保存结果`)
    const x = typeof v.centerX === 'number' ? v.centerX : v.x
    const y = typeof v.centerY === 'number' ? v.centerY : v.y
    if (typeof x !== 'number' || typeof y !== 'number') throw new Error(`引用 "${spec.use}" 里没有可用坐标（x/y 或 centerX/centerY）`)
    return { x: x + (spec.dx || 0), y: y + (spec.dy || 0) }
  }
  const x = lookup(vars, spec[base + 'X'] !== undefined ? spec[base + 'X'] : spec.x)
  const y = lookup(vars, spec[base + 'Y'] !== undefined ? spec[base + 'Y'] : spec.y)
  if (typeof x !== 'number' || typeof y !== 'number') {
    throw new Error('坐标缺失：需要 x/y 数字、字符串引用（如 "btn.centerX"）或 use:"变量名"')
  }
  return { x, y }
}

function briefValue(v, max = 200) {
  let s
  try {
    s = JSON.stringify(v)
  } catch (e) {
    s = String(v)
  }
  if (s === undefined) s = String(v)
  return s.length > max ? s.slice(0, max) + '…' : s
}

async function execStep(driver, step, vars, ctx) {
  const t0 = Date.now()
  switch (step.type) {
    case 'screenshot': {
      const scale = step.scale === undefined ? 1 : step.scale
      const file = step.save || `shots/run-shot-${stamp()}-${ctx.index}.png`
      // inline 时另存一份内联用截图；落盘文件保持原始分辨率，之后可直接当找图模板
      const buf = await driver.screenshot({ clip: step.clip })
      const saved = driver.saveArtifact(file, buf)
      if (step.inline) {
        return { file: saved, inline: scale === 1 ? buf : await driver.screenshot({ clip: step.clip, scale }) }
      }
      return { file: saved }
    }
    case 'findImage': {
      let tpl
      if (step.template) tpl = fs.readFileSync(ctx.resolve(step.template))
      else if (step.clip) {
        tpl = await driver.captureTemplate(step.clip, step.saveTemplate)
      } else {
        throw new Error('findImage 需要 template 或 clip')
      }
      const found = await driver.findImage(tpl, { threshold: step.threshold, scales: step.scales })
      if (!found.matched) {
        const err = new Error(`模板未匹配（得分 ${found.score}，阈值 ${step.threshold === undefined ? 0.9 : step.threshold}）`)
        err.detail = found
        throw err
      }
      return found
    }
    case 'tap': {
      const p = resolvePoint(vars, step)
      await driver.tapGame(p.x, p.y, { holdMs: step.holdMs })
      return { x: Math.round(p.x), y: Math.round(p.y) }
    }
    case 'longPress': {
      const p = resolvePoint(vars, step)
      await driver.longPressGame(p.x, p.y, { holdMs: step.holdMs || 800 })
      return { x: Math.round(p.x), y: Math.round(p.y), holdMs: step.holdMs || 800 }
    }
    case 'drag': {
      const from = step.fromUse ? resolvePoint(vars, { use: step.fromUse }) : resolvePoint(vars, step, 'from')
      const to = step.toUse ? resolvePoint(vars, { use: step.toUse }) : resolvePoint(vars, step, 'to')
      await driver.dragGame(from, to, { steps: step.steps, stepMs: step.stepMs })
      return { fromX: Math.round(from.x), fromY: Math.round(from.y), toX: Math.round(to.x), toY: Math.round(to.y) }
    }
    case 'waitFor': {
      await driver.waitForExpr(step.expr, { timeout: step.timeoutMs ?? 5000, interval: step.intervalMs ?? 100 })
      return { waitedMs: Date.now() - t0 }
    }
    case 'assert': {
      const ok = await driver.eval(step.expr)
      if (ok !== true) {
        const state = await driver.state().catch(() => null)
        const err = new Error(`状态断言失败: ${step.message || step.expr}（表达式返回 ${briefValue(ok, 60)}）`)
        err.state = state
        throw err
      }
      return { ok: true }
    }
    case 'state':
      return { value: await driver.state(step.expr) }
    case 'eval':
      return { value: await driver.eval(step.expr) }
    // 节点树步骤：nodeFind 保存的变量带 centerX/centerY，可直接被 tap {use:"变量名"} 引用
    case 'nodeFind': {
      if (!step.name && !step.path && !step.nodeType) throw new Error('nodeFind 需要 name / path / nodeType 之一')
      const meta = await nodes.fetchTree(driver)
      if (!meta.available) throw new Error('节点树不可用：' + (meta.reason || ''))
      const flat = nodes.flatten(meta.tree)
      let picked = []
      if (step.path) {
        const exact = flat.filter((n) => n.path === step.path || n.path.replace(/#\d+$/, '') === step.path.replace(/#\d+$/, ''))
        picked = exact
      } else {
        picked = nodes.findNodes(flat, { name: step.name, type: step.nodeType, class: step.class, visible: step.visible, responsible: step.responsible, limit: 50 }).matches
      }
      if (!picked.length) throw new Error('节点未找到: ' + (step.path || step.name || step.nodeType))
      const first = picked[0]
      return {
        count: picked.length,
        source: meta.source,
        centerX: first.centerX,
        centerY: first.centerY,
        x: first.x,
        y: first.y,
        matches: picked
      }
    }
    case 'nodeTap': {
      if (!step.name && !step.path) throw new Error('nodeTap 需要 name 或 path')
      const meta = await nodes.fetchTree(driver)
      if (!meta.available) throw new Error('节点树不可用：' + (meta.reason || ''))
      const flat = nodes.flatten(meta.tree)
      let picked = []
      if (step.path) {
        picked = flat.filter((n) => n.path === step.path || n.path.replace(/#\d+$/, '') === step.path.replace(/#\d+$/, ''))
      } else {
        picked = nodes.findNodes(flat, { name: step.name, limit: 50 }).matches
      }
      if (!picked.length) throw new Error('节点未找到: ' + (step.path || step.name))
      if (picked.length > 1 && step.index == null) throw new Error('匹配到 ' + picked.length + ' 个节点，传 index 指定：' + picked.slice(0, 3).map((m) => m.path).join(' | '))
      const node = picked[step.index || 0]
      if (node.responsible === false && step.force !== true) {
        throw new Error('节点 ' + node.path + ' 事件不可触达（被遮挡/不可见），预测点击不生效；force:true 可强制')
      }
      const target = nodes.tapTarget(node)
      await driver.tapGame(target.x, target.y, { holdMs: step.holdMs })
      return { x: target.x, y: target.y, node: nodes.compactNode(node) }
    }
    case 'assertNode': {
      if (!step.name && !step.path && !step.nodeType) throw new Error('assertNode 需要 name / path / nodeType 之一')
      const meta = await nodes.fetchTree(driver)
      if (!meta.available) throw new Error('节点树不可用：' + (meta.reason || ''))
      const flat = nodes.flatten(meta.tree)
      let matches
      if (step.path) {
        matches = flat.filter((n) => n.path === step.path || n.path.replace(/#\d+$/, '') === step.path.replace(/#\d+$/, ''))
      } else {
        matches = nodes.findNodes(flat, { name: step.name, type: step.nodeType, class: step.class, limit: 50 }).matches
      }
      const minCount = step.minCount == null ? 1 : step.minCount
      if (matches.length < minCount) {
        const err = new Error('节点断言失败: ' + (step.message || step.path || step.name || step.nodeType) + '（期望至少 ' + minCount + ' 个，实际 ' + matches.length + '）')
        err.state = null
        throw err
      }
      const first = matches[0]
      if (step.visible === true && !first.visible) throw new Error('节点断言失败: ' + (step.message || first.path) + '（节点不可见）')
      if (step.responsible === true && !first.responsible) throw new Error('节点断言失败: ' + (step.message || first.path) + '（节点不可触达，可能被遮挡）')
      return { count: matches.length, node: nodes.compactNode(first) }
    }
    case 'sleep':
      await sleep(step.ms || 500)
      return { ms: step.ms || 500 }
    default:
      throw new Error('未知步骤类型: ' + step.type)
  }
}

// 结果只保留判定所需字段，state/eval 的值截断，避免回传大对象
function compactResult(step, value) {
  if (value && value.inline) {
    const { inline, ...rest } = value
    return { ...rest, _inline: inline }
  }
  if (step.type === 'state' || step.type === 'eval') {
    return { value: briefValue(value.value, step.maxLength || 200) }
  }
  if (step.type === 'findImage') {
    const { grid, ...rest } = value
    return rest
  }
  if (step.type === 'nodeFind') {
    // 变量本体保留完整（含 centerX/centerY 供 use 引用），回传只留首匹配与计数
    const { matches, ...rest } = value
    return { ...rest, first: matches && matches[0] ? nodes.compactNode(matches[0]) : null }
  }
  return value
}

// 执行脚本。opts: { captureOnFail, inlineScale, onLog }
async function runSteps(driver, steps, opts = {}) {
  const list = Array.isArray(steps) ? steps : []
  if (!list.length) throw new Error('steps 不能为空')
  const vars = {}
  const results = []
  const t0 = Date.now()
  let failed = null
  let skip = 0
  const log = opts.onLog || (() => {})

  for (let i = 0; i < list.length; i++) {
    const step = list[i] || {}
    if (skip > 0) {
      skip -= 1
      results.push({ i, type: step.type, skipped: true })
      continue
    }
    if (step.type && step.type !== 'sleep' && step.beforeMs) await sleep(step.beforeMs)
    try {
      const value = await execStep(driver, step, vars, { index: i, resolve: opts.resolve || ((p) => p) })
      if (step.as) vars[step.as] = value
      const r = { i, type: step.type, ok: true, ...(step.as ? { as: step.as } : {}), ...compactResult(step, value) }
      results.push(r)
      log(`[run] #${i} ${step.type} ok`)
    } catch (e) {
      // waitFor / assert 写了 message 时带进错误信息，失败结果里一眼能看出在等什么
      if (step.message && !String(e.message).includes(step.message)) e.message = `${step.message}：${e.message}`
      const onFail = step.onFail || 'stop'
      results.push({ i, type: step.type, ok: false, error: e.message, ...(e.detail ? { detail: e.detail } : {}) })
      log(`[run] #${i} ${step.type} 失败: ${e.message}`)
      if (onFail === 'continue') {
        // continue
      } else if (onFail === 'skip') {
        skip = step.skip || 1
      } else {
        failed = {
          index: i,
          type: step.type,
          error: e.message,
          state: e.state || null,
          suggestion:
            step.type === 'findImage'
              ? '确认模板是否来自当前分辨率；可降低 threshold、传 scales 多尺度，或先内联截图查看当前画面'
              : step.type === 'waitFor' || step.type === 'assert'
                ? '确认游戏已进入可交互状态；可增大 timeoutMs，或用 wxgame_state 读取实际状态核对表达式'
                : '查看失败截图；引用坐标时确认前面的找图步骤已匹配并用 as 保存'
        }
        break
      }
    }
    if (step.settleMs) await sleep(step.settleMs)
  }

  // 失败时截图留证：原图落盘，缩放图用于内联（省 token）
  let failShot = null
  let failInline = null
  if (failed && opts.captureOnFail !== false) {
    try {
      failShot = driver.saveArtifact(`shots/run-fail-${stamp()}.png`, await driver.screenshot())
      const s = opts.inlineScale === undefined ? 0.5 : opts.inlineScale
      if (s !== 0) failInline = s === 1 ? fs.readFileSync(failShot) : await driver.screenshot({ scale: s })
    } catch (e) {
      // 截图失败不影响结果
    }
  }
  for (const r of results) {
    if (r._inline) {
      r.inlineFile = driver.saveArtifact(`shots/run-shot-${stamp()}-${r.i}.png`, r._inline)
      delete r._inline
    }
  }

  return {
    ok: !failed,
    steps: list.length,
    executed: results.filter((r) => !r.skipped).length,
    durationMs: Date.now() - t0,
    failed,
    failShot,
    failInline,
    vars: Object.keys(vars),
    results
  }
}

module.exports = { runSteps, lookup, resolvePoint }
