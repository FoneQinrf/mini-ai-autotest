// 引擎节点树通道：对齐官方 MiniGameTest 接入规范（GameGlobal.engineTest.getSceneTree）。
// 已适配引擎（新版 Cocos / Laya / Egret 构建产物）直接读；未适配引擎在运行时注入适配器，
// 把引擎场景树转成官方 engineTest 格式 —— 全部经 CDP 求值实现，不改游戏源码。
//
// 节点格式（官方规范）：{ name, class, position:[x,y,w,h], eventList, responsible, visible, type, maskRect, children }
//   - position 是世界坐标（游戏坐标系，与 canvas 一致），可直接喂给 tapGame
//   - responsible = 事件可触达（可见 + 未被上层遮挡 + 有监听），是「点击是否生效」的预判依据
//
// 适配器的 responsible / eventList 是近似值（引擎不暴露监听器注册表时按可见性近似），
// 已在 source 里标注 injected-*，可信度低于引擎官方适配。
const fs = require('fs')
const path = require('path')

const MAX_NODES = 4000
const MAX_DEPTH = 32

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function parseMaybeJSON(raw) {
  if (raw == null) return null
  if (typeof raw === 'object') return raw
  try {
    return JSON.parse(String(raw))
  } catch (e) {
    return null
  }
}

// ---------- 页面内：读取（engineTest 存在时）或探测可用引擎 ----------
const PROBE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ hasGameGlobal: false })
  const out = { hasGameGlobal: true, engineTest: typeof G.engineTest === 'object' && G.engineTest }
  if (out.engineTest) {
    out.engineTest = { name: G.engineTest.name, version: G.engineTest.version, hasGetSceneTree: typeof G.engineTest.getSceneTree === 'function' }
  }
  const engines = {}
  try { engines.cocos = (typeof cc !== 'undefined' && cc && cc.director && cc.director.getScene) ? (cc.ENGINE_VERSION || (cc.director.root ? '3.x' : '2.x')) : null } catch (e) { engines.cocos = null }
  try { engines.laya = (typeof Laya !== 'undefined' && Laya && Laya.stage) ? (Laya.version || (Laya.Laya ? '2.x' : '1.x')) : null } catch (e) { engines.laya = null }
  try { engines.egret = (typeof egret !== 'undefined' && egret && egret.MainContext && egret.MainContext.instance && egret.MainContext.instance.stage) ? egret.Version || 'egret' : null } catch (e) { engines.egret = null }
  // 开发者工具会给每个游戏页注入一份不完整的全局 PIXI（没有 Application），只有带 Application 的才算识别到 Pixi
  try { const P = (typeof PIXI !== 'undefined' && PIXI && PIXI.Application && PIXI) || (GameGlobal.PIXI && GameGlobal.PIXI.Application && GameGlobal.PIXI); engines.pixi = P ? 'v' + P.VERSION : null } catch (e) { engines.pixi = null }
  out.engines = engines
  return JSON.stringify(out)
})()`

// ---------- 页面内：按引擎生成场景树（官方 engineTest 格式） ----------
// 独立 IIFE，页面重载后失效；不覆盖游戏自带 engineTest（注入物挂在 __autoTestNodeAdapter）
const ADAPTER_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  let budget = ${MAX_NODES}

  // 引擎设计坐标 → canvas CSS（游戏坐标）的统一缩放：canvas CSS 宽 / 引擎可见区宽
  // 引擎自管 DPR 时设计空间与触控空间不同（如 Cocos 750 设计 × 390 CSS），不换算点击会偏一倍
  const cssScaleOf = (designW) => {
    try {
      const c = (typeof canvas !== 'undefined' && canvas) || (G && G.canvas) || null
      const r = c && c.getBoundingClientRect ? c.getBoundingClientRect() : null
      const w = r && Number(r.width) > 0 ? Number(r.width) : ((typeof window !== 'undefined' && window.innerWidth) || 0)
      if (designW > 0 && w > 0) return w / designW
    } catch (e) {}
    return 1
  }

  // 通用类型推断：从组件/类名里挑出语义 type
  const pickType = (names) => {
    const s = (names || []).join(' ').toLowerCase()
    if (/button/.test(s)) return 'button'
    if (/scrollview|scroller/.test(s)) return 'scrollView'
    if (/editbox|input|textfield/.test(s)) return 'editBox'
    if (/toggle|checkbox/.test(s)) return 'toggle'
    if (/label|text/.test(s)) return 'label'
    if (/sprite|image|bitmap/.test(s)) return 'sprite'
    return null
  }

  // Cocos Creator 2.x / 3.x：cc.director.getScene() 为根，getBoundingBoxToWorld 取世界矩形
  const cocosTree = () => {
    if (typeof cc === 'undefined' || !cc.director || typeof cc.director.getScene !== 'function') return null
    const scene = cc.director.getScene()
    if (!scene) return null
    const v3 = !!(cc.director.root || (cc.ENGINE_VERSION && String(cc.ENGINE_VERSION).charAt(0) === '3'))
    let vs = 0
    try { if (cc.view && cc.view.getVisibleSize) vs = cc.view.getVisibleSize().width || 0 } catch (e) {}
    const s = cssScaleOf(vs)
    const conv = (n, depth) => {
      if (!n || budget <= 0 || depth > ${MAX_DEPTH}) return null
      budget--
      let rect = null
      try {
        if (v3 && n.getComponent) {
          const ut = n.getComponent('cc.UITransform')
          if (ut) {
            if (typeof ut.getBoundingBoxToWorld === 'function') {
              const b = ut.getBoundingBoxToWorld()
              rect = [b.x * s, b.y * s, b.width * s, b.height * s]
            } else if (n.getWorldPosition) {
              const wp = n.getWorldPosition()
              rect = [(wp.x - ut.contentSize.width / 2) * s, (wp.y - ut.contentSize.height / 2) * s, ut.contentSize.width * s, ut.contentSize.height * s]
            }
          }
        } else if (typeof n.getBoundingBoxToWorld === 'function') {
          const b = n.getBoundingBoxToWorld()
          rect = [b.x * s, b.y * s, b.width * s, b.height * s]
        }
      } catch (e) {}
      let comps = null
      try { if (n.getComponents) comps = n.getComponents('*').map((c) => (c && c.name) || (c && c.constructor && c.constructor.name) || '') } catch (e) {}
      const active = v3 ? (n.activeInHierarchy !== false) : (n.activeInHierarchy !== false)
      return {
        name: n.name || '',
        class: v3 ? 'cc.Node' : 'cc.Node',
        position: rect,
        eventList: null,
        responsible: active,
        visible: active,
        type: pickType(comps || [n.name]),
        maskRect: null,
        children: (n.children || []).map((c) => conv(c, depth + 1)).filter(Boolean)
      }
    }
    return conv(scene, 0)
  }

  // Laya：Laya.stage 为根，getBounds + localToGlobal 换算世界矩形
  const layaTree = () => {
    if (typeof Laya === 'undefined' || !Laya.stage) return null
    const s = cssScaleOf(Number(Laya.stage.width) || 0)
    const rectOf = (o) => {
      try {
        if (typeof o.getBounds === 'function') {
          const b = o.getBounds()
          if (b && isFinite(b.width) && b.width > 0) {
            let gx = b.x, gy = b.y
            try {
              if (typeof o.localToGlobal === 'function') {
                const P = (Laya.Point) || (Laya.maths && Laya.maths.Point)
                const p = o.localToGlobal(P ? new P(b.x, b.y) : { x: b.x, y: b.y })
                if (p && isFinite(p.x)) { gx = p.x; gy = p.y }
              }
            } catch (e) {}
            return [gx * s, gy * s, b.width * s, b.height * s]
          }
        }
      } catch (e) {}
      const w = Number(o.width) || 0, h = Number(o.height) || 0
      return (w > 0 && h > 0) ? [(Number(o.x) || 0) * s, (Number(o.y) || 0) * s, w * s, h * s] : null
    }
    const conv = (o, depth) => {
      if (!o || budget <= 0 || depth > ${MAX_DEPTH}) return null
      budget--
      const visible = o.visible !== false
      const names = [o.name || '', o.constructor && o.constructor.name || '']
      return {
        name: o.name || '',
        class: (o.constructor && o.constructor.name) || 'laya.Node',
        position: rectOf(o),
        eventList: null,
        responsible: visible && o.mouseEnabled !== false,
        visible,
        type: pickType(names),
        maskRect: null,
        children: (o._childs || o.children || []).map((c) => conv(c, depth + 1)).filter(Boolean)
      }
    }
    return conv(Laya.stage, 0)
  }

  // Egret：MainContext.stage 为根，localToGlobal(0,0) 取世界左上角
  const egretTree = () => {
    if (typeof egret === 'undefined' || !egret.MainContext || !egret.MainContext.instance || !egret.MainContext.instance.stage) return null
    const stage = egret.MainContext.instance.stage
    const s = cssScaleOf(Number(stage.stageWidth) || 0)
    const rectOf = (o) => {
      try {
        let gx = Number(o.x) || 0, gy = Number(o.y) || 0
        if (typeof o.localToGlobal === 'function') {
          const p = o.localToGlobal(0, 0)
          if (p && isFinite(p.x)) { gx = p.x; gy = p.y }
        }
        const w = Number(o.width) || 0, h = Number(o.height) || 0
        return (w > 0 && h > 0) ? [(gx - (Number(o.anchorOffsetX) || 0)) * s, (gy - (Number(o.anchorOffsetY) || 0)) * s, w * s, h * s] : null
      } catch (e) { return null }
    }
    const conv = (o, depth) => {
      if (!o || budget <= 0 || depth > ${MAX_DEPTH}) return null
      budget--
      const visible = o.visible !== false
      const names = [o.name || '', o.constructor && o.constructor.name || '']
      const children = []
      try {
        const n = typeof o.numChildren === 'number' ? o.numChildren : 0
        for (let i = 0; i < n && budget > 0; i++) {
          const c = o.getChildAt ? o.getChildAt(i) : null
          if (c) children.push(conv(c, depth + 1))
        }
      } catch (e) {}
      return {
        name: o.name || '',
        class: (o.constructor && o.constructor.name) || 'egret.DisplayObject',
        position: rectOf(o),
        eventList: null,
        responsible: visible && o.touchEnabled !== false,
        visible,
        type: pickType(names),
        maskRect: null,
        children: children.filter(Boolean)
      }
    }
    return conv(stage, 0)
  }

  // PixiJS：根节点依次取 调用方传入的表达式（应用或舞台）→ 全局下带 stage 的应用实例（如 GameGlobal.app）。
  // getBounds() 给出世界坐标（屏幕单位），可见性要综合自身与祖先，可交互看 eventMode / interactive
  const pixiTree = () => {
    const P = (typeof PIXI !== 'undefined' && PIXI) ? PIXI : (G && G.PIXI) || null
    if (!P || !P.Container) return null
    const isC = (o) => { try { return o instanceof P.Container } catch (e) { return false } }
    let root = null
    let app = null
    const custom = (() => { try { return (\${__PIXI_EXPR__}) } catch (e) { return null } })()
    if (custom && isC(custom.stage)) { root = custom.stage; app = custom }
    else if (isC(custom)) { root = custom }
    if (!root) {
      const bases = [G, typeof globalThis !== 'undefined' ? globalThis : null]
      for (const base of bases) {
        if (!base) continue
        let keys = []
        try { keys = Object.keys(base) } catch (e) {}
        for (const k of keys) {
          let v = null
          try { v = base[k] } catch (e) {}
          if (v && typeof v === 'object' && isC(v.stage) && (v.renderer || v.ticker)) { root = v.stage; app = v; break }
        }
        if (root) break
      }
    }
    if (!root) return null
    // 舞台坐标与屏幕一致，这里只吸收画布 CSS 尺寸与应用逻辑宽度之间的缩放
    const s = cssScaleOf(app && app.screen ? Number(app.screen.width) || 0 : 0)
    const chainVisible = (o) => {
      for (let p = o; p; p = p.parent) { if (p.visible === false || p.renderable === false) return false }
      return true
    }
    const rectOf = (o) => {
      try {
        const b = o.getBounds()
        if (b && isFinite(b.width) && isFinite(b.height) && (b.width > 0 || b.height > 0)) return [b.x * s, b.y * s, b.width * s, b.height * s]
      } catch (e) {}
      return null
    }
    const conv = (o, depth) => {
      if (!o || budget <= 0 || depth > ${MAX_DEPTH}) return null
      budget--
      // 压缩后的 Pixi 类名不可读，按基类判断类型
      const isText = (P.Text && o instanceof P.Text) || (P.BitmapText && o instanceof P.BitmapText)
      const isGraphics = P.Graphics && o instanceof P.Graphics
      const isSprite = P.Sprite && o instanceof P.Sprite
      const kind = isText ? 'Text' : isGraphics ? 'Graphics' : isSprite ? 'Sprite' : 'Container'
      const interactive = o.eventMode === 'static' || o.eventMode === 'dynamic' || o.interactive === true
      const visible = chainVisible(o)
      return {
        name: o.name || o.label || '',
        class: kind,
        position: rectOf(o),
        eventList: null,
        responsible: visible && interactive,
        visible,
        type: kind === 'Text' ? 'label' : interactive ? 'button' : (pickType([kind]) || 'container'),
        maskRect: null,
        children: (o.children || []).map((c) => conv(c, depth + 1)).filter(Boolean)
      }
    }
    return conv(root, 0)
  }

  let engine = null, tree = null
  if (typeof cc !== 'undefined' && cc && cc.director) { engine = 'cocos'; tree = cocosTree() }
  if (!tree && typeof Laya !== 'undefined' && Laya && Laya.stage) { engine = 'laya'; tree = layaTree() }
  if (!tree && typeof egret !== 'undefined' && egret && egret.MainContext) { engine = 'egret'; tree = egretTree() }
  if (!tree) { const t = pixiTree(); if (t) { engine = 'pixi'; tree = t } }
  if (!tree) return JSON.stringify({ ok: false, reason: '未识别到 Cocos / Laya / Egret / Pixi 引擎，无法生成节点树' + (typeof PIXI !== 'undefined' && PIXI ? '（已检测到 PIXI，但没找到带 stage 的应用实例，可用 pixiExpr 指定，如 "GameGlobal.app" 或 "GameGlobal.app.stage"）' : '') })
  if (engine) {
    G.__autoTestNodeAdapter = { engine, at: Date.now(), nodes: ${MAX_NODES} - budget }
  }
  return JSON.stringify({ ok: true, engine, tree, nodes: ${MAX_NODES} - budget })
})()`

// ADAPTER_EXPR 里的 Pixi 根节点表达式占位，由 adapterExpr 按调用方传入的 pixiExpr 填入。
// 小游戏环境里 eval / Function 被改写，表达式只能拼进求值文本
function adapterExpr(pixiExpr) {
  const text = pixiExpr ? '(' + String(pixiExpr) + ')' : 'null'
  return ADAPTER_EXPR.replace('${__PIXI_EXPR__}', () => text)
}

// ---------- 页面内：读树（优先官方 engineTest，缺时走注入适配器） ----------
const READ_TREE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const call = (fn) => {
    try {
      const r = fn.call(G.engineTest)
      return (typeof r === 'string') ? JSON.parse(r) : r
    } catch (e) { return null }
  }
  if (G.engineTest && typeof G.engineTest.getSceneTree === 'function') {
    const tree = call(G.engineTest.getSceneTree)
    if (tree) return JSON.stringify({ ok: true, source: 'engine', engine: (G.engineTest && G.engineTest.name) || 'engineTest', tree })
  }
  return JSON.stringify({ ok: false, reason: 'engineTest 未提供 getSceneTree' })
})()`

// ---------- Node 侧实现 ----------

// 读树：先试官方 engineTest，再注入适配器。opts.inject=false 只读不注入。
async function fetchTree(driver, { inject = true } = {}) {
  let raw = parseMaybeJSON(await driver.eval(READ_TREE_EXPR))
  if (raw && raw.ok && raw.tree) {
    return { available: true, source: 'engine', engine: raw.engine || 'engineTest', tree: raw.tree }
  }
  if (!inject) return { available: false, source: null, engine: detectEngineFrom(raw), tree: null }
  const injected = parseMaybeJSON(await driver.eval(adapterExpr(driver.pixiExpr)))
  if (injected && injected.ok && injected.tree) {
    return { available: true, source: 'injected-' + injected.engine, engine: injected.engine, tree: injected.tree }
  }
  return {
    available: false,
    source: null,
    engine: null,
    tree: null,
    reason: (injected && injected.reason) || '引擎未提供 engineTest 且无法注入适配器'
  }
}

function detectEngineFrom(raw) {
  return null
}

// 展平：path 用「父/子」形式，重名时追加序号
function flatten(tree, { includeInvisible = true } = {}) {
  const out = []
  const walk = (n, prefix, depth) => {
    if (!n) return
    const path = prefix ? prefix + '/' + (n.name || '*') : (n.name || 'root')
    const rec = {
      path,
      name: n.name || '',
      class: n.class || '',
      type: n.type || null,
      visible: !!n.visible,
      responsible: !!n.responsible,
      position: n.position || null,
      depth
    }
    const pos = rec.position
    if (Array.isArray(pos) && pos.length >= 4 && isFinite(pos[0])) {
      rec.x = pos[0]; rec.y = pos[1]; rec.w = pos[2]; rec.h = pos[3]
      rec.centerX = Math.round((pos[0] + pos[2] / 2) * 10) / 10
      rec.centerY = Math.round((pos[1] + pos[3] / 2) * 10) / 10
    }
    if (includeInvisible || rec.visible) out.push(rec)
    const children = n.children || []
    for (let i = 0; i < children.length; i++) walk(children[i], path, depth + 1)
  }
  walk(tree, '', 0)
  // 重名 path 追加序号（同层多个 unnamed / 同名节点）
  const seen = new Map()
  for (const r of out) {
    const c = seen.get(r.path) || 0
    seen.set(r.path, c + 1)
    if (c > 0) r.path = r.path + '#' + c
  }
  return out
}

// 按条件过滤：name 支持「包含匹配」与正则（/包裹），type/class 精确或包含
function findNodes(flat, filter = {}) {
  const limit = filter.limit || 20
  let nameRe = null
  if (filter.name) {
    const s = String(filter.name)
    nameRe = s.startsWith('/') && s.length > 1
      ? new RegExp(s.slice(1, s.lastIndexOf('/')), s.endsWith('/i') ? 'i' : '')
      : null
  }
  const matches = []
  for (const n of flat) {
    if (filter.name != null) {
      const s = String(filter.name)
      const hit = nameRe ? nameRe.test(n.name || '') : (n.name || '').includes(s)
      if (!hit) continue
    }
    if (filter.type != null && (n.type || '') !== String(filter.type)) continue
    if (filter.class != null && !String(n.class).includes(String(filter.class))) continue
    if (filter.visible === true && !n.visible) continue
    if (filter.visible === false && n.visible) continue
    if (filter.responsible === true && !n.responsible) continue
    if (filter.responsible === false && n.responsible) continue
    const m = { ...n }
    delete m.depth
    delete m.position
    matches.push(m)
    if (matches.length >= limit) break
  }
  return { count: matches.length, truncated: matches.length >= limit, matches }
}

// 命中预判：找包含该点的最深「可触达」节点；返回实际会接收事件的节点
function hitTest(flat, x, y) {
  const contains = (n) => n.x !== undefined && x >= n.x && x <= n.x + n.w && y >= n.y && y <= n.y + n.h
  const covering = flat.filter(contains).sort((a, b) => b.depth - a.depth)
  const target = covering.find((n) => n.responsible)
  return {
    point: { x, y },
    hit: !!target,
    node: target ? compactNode(target) : null,
    // 覆盖该点但不可触达的节点（被更上层拦截或自身无响应）
    blocking: covering.filter((n) => !n.responsible).slice(0, 3).map(compactNode)
  }
}

function compactNode(n) {
  return {
    path: n.path, name: n.name, type: n.type || null, class: n.class,
    visible: n.visible, responsible: n.responsible,
    rect: n.x !== undefined ? [n.x, n.y, n.w, n.h] : null,
    center: n.centerX !== undefined ? { x: n.centerX, y: n.centerY } : null
  }
}

// 供 tap 用：从匹配里取点击点（maskRect 收缩目前仅官方 engineTest 提供，取交集）
function tapTarget(node) {
  if (node.centerX === undefined) throw new Error('节点 ' + node.path + ' 没有可用坐标（position 缺失）')
  return { x: node.centerX, y: node.centerY }
}

// 树裁剪到指定深度用于内联回传（孩子数保留为 childCount）
function pruneTree(tree, depth = 3) {
  if (!tree || depth < 0) return null
  const conv = (n, d) => {
    if (!n) return null
    const children = n.children || []
    const out = {
      name: n.name || '',
      type: n.type || null,
      visible: !!n.visible,
      responsible: !!n.responsible
    }
    if (Array.isArray(n.position)) out.position = n.position
    if (d >= depth) out.childCount = children.length
    else if (children.length) out.children = children.map((c) => conv(c, d + 1)).filter(Boolean)
    return out
  }
  return conv(tree, 0)
}

function saveTree(driver, meta, tree) {
  try {
    const dir = path.join(driver.artifactsDir, 'nodes')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'tree-' + stamp() + '.json')
    fs.writeFileSync(file, JSON.stringify({ ...meta, tree }, null, 2))
    if (typeof driver.noteProjectWrite === 'function') driver.noteProjectWrite(file)
    return file
  } catch (e) {
    return null
  }
}

function treeStats(flat) {
  return {
    nodeCount: flat.length,
    visibleCount: flat.filter((n) => n.visible).length,
    responsibleCount: flat.filter((n) => n.responsible).length,
    withPosition: flat.filter((n) => n.x !== undefined).length
  }
}

module.exports = {
  fetchTree, flatten, findNodes, hitTest, compactNode, tapTarget, pruneTree, saveTree, treeStats, stamp
}
