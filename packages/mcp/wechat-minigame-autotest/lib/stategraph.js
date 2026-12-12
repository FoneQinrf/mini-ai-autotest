// 探索状态图的落盘、合并与分析。
// 图由 explore 产生：节点是「状态签名」，边是「在某状态下执行某动作后到达另一状态」。
// 图可跨多次运行累积，用来发现死状态、少走的状态，并生成可回放的用例。
const fs = require('fs')
const path = require('path')

const VERSION = 1
const GRAPH_FILE = 'traces/state-graph.json'
// 边上保留的动作字段：与 replayActions 回放所需一致
const ACTION_FIELDS = ['type', 'x', 'y', 'fromX', 'fromY', 'toX', 'toY', 'holdMs']

function emptyGraph(entry, layout) {
  return { version: VERSION, entry: entry || null, layout: layout || null, nodes: [], edges: [], runs: [] }
}

function graphPath(artifactsDir, file) {
  return path.isAbsolute(file || '') ? file : path.join(artifactsDir, file || GRAPH_FILE)
}

// 返回 null 表示还没有图；文件存在但内容不合法时抛错
function load(file) {
  if (!file || !fs.existsSync(file)) return null
  let g
  try {
    g = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    throw new Error(`状态图文件不是合法 JSON: ${file}`)
  }
  if (!g || g.version !== VERSION || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) {
    throw new Error(`状态图文件格式不正确（需要 version ${VERSION}）: ${file}`)
  }
  return g
}

function save(file, graph) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(graph, null, 2))
  return file
}

function sameLayout(a, b) {
  return !!a && !!b && a.gameW === b.gameW && a.gameH === b.gameH
}

const actionKey = (a) => ACTION_FIELDS.map((k) => (a && a[k] === undefined ? '' : String(a[k]))).join(',')
const edgeKey = (e) => `${e.from}|${e.to}|${e.actionKey}`

// 把 explore 运行期里的三张表（visits、graph、runs）整理成可落盘的图
function fromRun(visits, graph, meta = {}) {
  const ids = new Map()
  const idOf = (sig) => {
    if (!ids.has(sig)) ids.set(sig, 'n' + ids.size)
    return ids.get(sig)
  }
  // 访问次数多的节点排前面，编号稳定易读
  const nodes = Array.from(visits.entries())
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([sig, v]) => {
      idOf(sig)
      return { id: idOf(sig), sig, visits: v }
    })
  const edges = new Map()
  for (const [from, list] of graph.entries()) {
    for (const e of list) {
      const action = {}
      for (const k of ACTION_FIELDS) if (e.action && e.action[k] !== undefined) action[k] = e.action[k]
      const key = actionKey(action)
      const k = `${from}|${e.to}|${key}`
      const hit = edges.get(k)
      if (hit) hit.count += e.count
      else edges.set(k, { from, to: e.to, action, actionKey: key, count: e.count })
    }
  }
  const out = emptyGraph(meta.entry, meta.layout)
  for (const e of edges.values()) {
    e.from = idOf(e.from)
    e.to = idOf(e.to)
    out.edges.push(e)
  }
  out.nodes = nodes
  if (meta.run) out.runs.push(meta.run)
  return out
}

// 合并两张图：节点按 sig、边按「起点 + 终点 + 动作」去重，访问次数与次数累加
function merge(base, add) {
  if (!base || !base.nodes.length) return add
  const out = emptyGraph(add.entry || base.entry, add.layout || base.layout)
  const ids = new Map()
  const idOf = (sig) => {
    if (!ids.has(sig)) {
      ids.set(sig, 'n' + ids.size)
      out.nodes.push({ id: ids.get(sig), sig, visits: 0 })
    }
    return ids.get(sig)
  }
  for (const g of [base, add]) {
    for (const n of g.nodes) {
      const id = idOf(n.sig)
      out.nodes[Number(id.slice(1))].visits += n.visits
    }
  }
  const edges = new Map()
  for (const g of [base, add]) {
    const sigOf = new Map(g.nodes.map((n) => [n.id, n.sig]))
    for (const e of g.edges) {
      const from = idOf(sigOf.get(e.from))
      const to = idOf(sigOf.get(e.to))
      const key = actionKey(e.action)
      const k = `${from}|${to}|${key}`
      const hit = edges.get(k)
      if (hit) hit.count += e.count
      else edges.set(k, { from, to, action: e.action, actionKey: key, count: e.count })
    }
  }
  out.edges = Array.from(edges.values())
  out.runs = [...(base.runs || []), ...(add.runs || [])].slice(-200)
  return out
}

// 把落盘的图还原成 explore 运行期的三张表，供续跑时灌入
function toTables(graph) {
  const sigOf = new Map(graph.nodes.map((n) => [n.id, n.sig]))
  const visits = new Map()
  for (const n of graph.nodes) visits.set(n.sig, n.visits)
  const graphMap = new Map()
  const transitions = new Map()
  for (const e of graph.edges) {
    const from = sigOf.get(e.from)
    const to = sigOf.get(e.to)
    if (!from || !to) continue
    if (!graphMap.has(from)) graphMap.set(from, [])
    graphMap.get(from).push({ action: e.action, to, count: e.count })
    const k = from + '→' + to
    const hit = transitions.get(k)
    if (hit) hit.count += e.count
    else transitions.set(k, { from, to, count: e.count, actions: {}, novel: 0 })
  }
  return { visits, graph: graphMap, transitions }
}

function analyze(graph) {
  const out = (n) => graph.edges.filter((e) => e.from === n.id)
  const inn = (n) => graph.edges.filter((e) => e.to === n.id)
  const sorted = graph.nodes.slice().sort((a, b) => a.visits - b.visits)
  const brief = (n) => ({ id: n.id, visits: n.visits, sig: n.sig })
  const deadEnds = graph.nodes.filter((n) => !out(n).length)
  const sources = graph.nodes.filter((n) => !inn(n).length)
  const orphans = deadEnds.filter((n) => !inn(n).length)
  const loops = []
  for (const e of graph.edges) {
    if (graph.edges.some((b) => b.from === e.to && b.to === e.from)) {
      if (!loops.some((l) => l.a === e.to && l.b === e.from)) loops.push({ a: e.from, b: e.to })
    }
    if (loops.length >= 10) break
  }
  const actionTypes = {}
  for (const e of graph.edges) {
    const t = (e.action && e.action.type) || 'unknown'
    actionTypes[t] = (actionTypes[t] || 0) + e.count
  }
  return {
    version: graph.version,
    entry: graph.entry,
    layout: graph.layout,
    runs: (graph.runs || []).length,
    seeds: [...new Set((graph.runs || []).map((r) => r.seed))],
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    deadEnds: deadEnds.sort((a, b) => a.visits - b.visits).slice(0, 20).map(brief),
    deadEndCount: deadEnds.length,
    sources: sources.slice(0, 20).map(brief),
    orphans: orphans.slice(0, 20).map(brief),
    rareNodes: sorted.slice(0, 10).map(brief),
    topNodes: sorted.slice(-10).reverse().map(brief),
    hubs: graph.nodes
      .map((n) => ({ n, k: out(n).length }))
      .sort((a, b) => b.k - a.k)
      .slice(0, 5)
      .map((x) => ({ id: x.n.id, visits: x.n.visits, outgoing: x.k, sig: x.n.sig })),
    loops,
    actionTypes,
    topEdges: graph.edges
      .slice()
      .sort((a, b) => b.count - a.count)
      .slice(0, 20)
      .map((e) => ({ from: e.from, to: e.to, action: e.action, count: e.count }))
  }
}

// 从图里生成可回放的用例：每个「访问次数最少的非起点节点」取一条最短动作序列
// （起点取入度为 0 的节点，沿边走过去）。动作带当初执行时的坐标，可直接交给 wxgame_replay
function generateCases(graph, opts = {}) {
  const maxCases = opts.maxCases > 0 ? opts.maxCases : 10
  const maxSteps = opts.maxSteps > 0 ? opts.maxSteps : 12
  const hasIn = new Set(graph.edges.map((e) => e.to))
  const targets = graph.nodes.filter((n) => hasIn.has(n.id)).sort((a, b) => a.visits - b.visits)
  const cases = []
  const seen = new Set()
  for (const t of targets) {
    if (cases.length >= maxCases) break
    // 反向广度优先：从目标出发找最近的起点，再翻转折回动作顺序
    const prev = new Map([[t.id, null]])
    const queue = [t.id]
    let start = null
    while (queue.length) {
      const cur = queue.shift()
      if (!hasIn.has(cur)) { start = cur; break }
      for (const e of graph.edges) {
        if (e.to !== cur || prev.has(e.from)) continue
        prev.set(e.from, { via: e, next: cur })
        queue.push(e.from)
      }
    }
    if (!start || seen.has(start)) continue
    const steps = []
    let cur = start
    while (prev.get(cur)) {
      const p = prev.get(cur)
      steps.push(p.via.action)
      cur = p.next
    }
    if (!steps.length || steps.length > maxSteps) continue
    const key = JSON.stringify(steps)
    if (seen.has(key)) continue
    seen.add(key)
    cases.push({
      title: `到达 ${t.id}（访问 ${t.visits} 次）`,
      from: start,
      to: t.id,
      toVisits: t.visits,
      toSig: t.sig,
      steps: steps.length,
      actions: steps.map((a, i) => ({ i, type: a.type, x: a.x, y: a.y, fromX: a.fromX, fromY: a.fromY, toX: a.toX, toY: a.toY, holdMs: a.holdMs }))
    })
  }
  return { cases, total: cases.length, nodeCount: graph.nodes.length }
}
module.exports = { VERSION, GRAPH_FILE, emptyGraph, graphPath, load, save, sameLayout, fromRun, merge, toTables, analyze, generateCases }
