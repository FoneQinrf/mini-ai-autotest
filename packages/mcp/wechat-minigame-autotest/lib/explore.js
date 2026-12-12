// 探索式测试：不依赖固定的操作脚本，用「状态新颖度」驱动随机操作，
// 记录可回放的动作序列，并在探索过程中收集运行时异常与画面异常。
//
// 与 autoplay 的区别：autoplay 偏随机回归；explore 关注「走到过多少种状态」，
// 并把动作序列落盘（explore-*.json），失败后可用 replayActions 精确复现。
const fs = require('fs')
const path = require('path')
const { sleep } = require('./driver')
const sg = require('./stategraph')

// 最近一次 explore 之后内存里的完整状态图（已与落盘的图合并），供 wxgame_state_graph 保存
let lastGraph = null

// 与 fuzz 相同的可复现伪随机数
function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const ANOMALY_COOLDOWN_MS = 3000
const WARN_KINDS = new Set(['consoleWarn'])

// 随机源可注入：默认不固定，explore 传入按 seed 生成的序列，保证同一 seed 的动作可复现
function rand(min, max, rng = Math.random) {
  return Math.round(min + rng() * (max - min))
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

// 玩法画像：不同品类的默认动作倾向，允许用 swipeChance / longPressChance 覆盖
const ACTION_PROFILES = {
  generic: { tapChance: 0.3, swipeChance: 0.2, longPressChance: 0.05 },
  shooter: { tapChance: 0.15, swipeChance: 0.1, longPressChance: 0 },
  runner: { tapChance: 0.1, swipeChance: 0.5, longPressChance: 0 },
  match3: { tapChance: 0.7, swipeChance: 0.3, longPressChance: 0 },
  card: { tapChance: 0.85, swipeChance: 0.05, longPressChance: 0.1 },
  idle: { tapChance: 0.9, swipeChance: 0.05, longPressChance: 0.05 }
}

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']'
  const keys = Object.keys(v).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}'
}

// 32 位字符串哈希，用于压缩自定义状态签名
function hash32(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function stateSignature(s, hash, opts = {}) {
  if (opts.custom) {
    const body = stableStringify(s)
    return `s:${hash32(body).toString(16)}|h:${hash || '-'}`
  }
  const go = s && typeof s.isGameOver === 'boolean' ? s.isGameOver : 'na'
  const score = s && typeof s.score === 'number' ? Math.floor(s.score / 5) : 'na'
  const frame = s && typeof s.frame === 'number' ? Math.floor(s.frame / 60) : 'na'
  return `go:${go}|score:${score}|frame:${frame}|h:${hash || '-'}`
}

async function runExplore(driver, opts = {}) {
  const seconds = opts.seconds ?? 20
  const maxActions = opts.maxActions ?? 0
  const intervalMs = opts.intervalMs ?? 220
  const tracer = opts.tracer || null
  const resolver = opts.resolver || null
  const coverage = opts.coverage || null
  const coverageGuided = opts.coverageGuided !== false && !!coverage
  const perf = opts.perf || null
  const invariants = opts.invariants || null
  const strictWarnings = opts.strictWarnings === true
  const stateExpr = opts.stateExpr || null
  const gameOverExpr = opts.gameOverExpr || null
  const playerExpr = opts.playerExpr || null
  const dragFrom = opts.dragFrom || null
  const profileName = ACTION_PROFILES[opts.actionProfile] ? opts.actionProfile : 'generic'
  const profile = ACTION_PROFILES[profileName]
  const swipeChance = opts.swipeChance === undefined ? profile.swipeChance : Number(opts.swipeChance)
  const longPressChance = opts.longPressChance === undefined ? profile.longPressChance : Number(opts.longPressChance)
  // 概率归一化：长按先占位，点击按剩余比例缩放，滑动不超过剩余空间，避免配置冲突导致某类动作永不触发
  const clamp01 = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0))
  const lpChance = clamp01(longPressChance)
  const tapChance = clamp01(profile.tapChance * (1 - lpChance))
  const swipeEff = Math.min(clamp01(swipeChance), Math.max(0, 1 - lpChance - tapChance))
  const readState = () => (stateExpr ? driver.state(stateExpr) : driver.state())
  const log = opts.onLog || (() => {})
  const artifactsDir = driver.artifactsDir
  const seed = opts.seed == null ? Date.now() >>> 0 : Number(opts.seed) >>> 0
  const rng = mulberry32(seed)
  const graphFile = sg.graphPath(artifactsDir, opts.graphFile)
  const base = `traces/explore-${stamp()}`
  const actionsFile = path.join(artifactsDir, base + '.json')
  fs.mkdirSync(path.dirname(actionsFile), { recursive: true })

  const actions = []
  const states = []
  const anomalies = []
  const warnings = []
  const lastAnomalyAt = new Map()
  const seenSignatures = new Set()
  const seenHashes = new Set()
  // 状态转移图：from → to 的边及触发动作，用于发现死状态与不可达路径
  const transitions = new Map()
  // 续跑相关：落盘的图、续跑前的访问次数（用于算本次运行自己的增量）、落盘图里已有的状态签名
  let savedGraph = null
  let layout = { gameW: 0, gameH: 0 }
  let graphResume = 'none'
  let graphResumeError = null
  const priorVisits = new Map()
  const savedSigs = new Set()
  // 目标导向探索用：节点访问次数 + 可重放的出边（带动作参数），用于 BFS 规划到「少见状态」的最短动作序列
  const visits = new Map()
  const graph = new Map()
  const goal = opts.goal && typeof opts.goal.expr === 'string' ? opts.goal : null
  const goalMaxHops = goal && goal.maxHops > 0 ? goal.maxHops : 6
  const goalStat = { expr: goal ? goal.expr : null, reached: false, plans: 0, hops: 0, deviated: 0, checks: 0, maxHops: goalMaxHops }
  let skipPlanOnce = false
  const addEdge = (from, action, to) => {
    if (!from || !to || !action || from === to) return
    let list = graph.get(from)
    if (!list) graph.set(from, (list = []))
    const hit = list.find((e) => e.to === to && e.action.type === action.type && e.action.x === action.x && e.action.y === action.y && e.action.toX === action.toX && e.action.toY === action.toY)
    if (hit) hit.count += 1
    else if (list.length < 60) list.push({ action, to, count: 1 })
  }
  // 从当前节点出发（最多 goalMaxHops 步），找出「已知状态里访问次数最少」的那个，返回到达它的动作序列。
  // 次数相同取更近的。规划后从那里随机探索，比原地随机更容易走到深层状态
  const planToRarest = (from) => {
    const queue = [{ node: from, path: [] }]
    const seen = new Set([from])
    let best = null
    while (queue.length) {
      const { node, path } = queue.shift()
      if (path.length >= goalMaxHops) break
      for (const e of graph.get(node) || []) {
        if (seen.has(e.to)) continue
        seen.add(e.to)
        const next = path.concat(e)
        const v = visits.get(e.to) || 0
        if (!best || v < best.visits) best = { path: next, visits: v }
        queue.push({ node: e.to, path: next })
      }
    }
    return best
  }
  const isGoalReached = async () => {
    if (!goal) return false
    goalStat.checks += 1
    try {
      return (await driver.eval(goal.expr)) === true
    } catch (e) {
      return false
    }
  }
  // 重放一个已知动作（坐标为当初执行时的参数）
  const perform = async (a) => {
    if (a.type === 'drag') await driver.dragGame({ x: a.fromX, y: a.fromY }, { x: a.toX, y: a.toY }, { steps: 3, stepMs: 12 })
    else if (a.type === 'longPress') await driver.longPressGame(a.x, a.y, { holdMs: a.holdMs })
    else await driver.tapGame(a.x, a.y)
  }
  let prevSig = null
  let lastAction = null

  const recordAnomaly = async (kind, detail = {}, force = false) => {
    const now = Date.now()
    if (!force && now - (lastAnomalyAt.get(kind) || 0) < ANOMALY_COOLDOWN_MS) return null
    lastAnomalyAt.set(kind, now)
    const shotName = `shots/anomaly-${kind}-${now}.png`
    let shotSaved = null
    try {
      await driver.screenshot({ file: shotName })
      shotSaved = path.join(artifactsDir, shotName)
    } catch (e) {
      // 截图失败继续记录
    }
    const ev = { t: new Date().toISOString(), kind, ...detail, screenshot: shotSaved }
    anomalies.push(ev)
    return ev
  }

  const t0 = Date.now()
  let taps = 0
  let drags = 0
  let restarts = 0
  let maxScore = 0
  let stateFailures = 0
  let lastHash = ''
  let lastHashAt = 0
  let sameHash = 0
  let lastFrame = null
  let frozenSince = 0
  let lastScore = null
  let fpsSamples = []
  let lastFrameSample = null

  // 覆盖率增益：多轮快照做并集，避免 takePreciseCoverage 重置计数造成误判
  const covUnion = { total: new Set(), covered: new Set() }
  let covStartCount = null
  let covLastCount = null
  let covGainTotal = 0
  let covSnapshots = 0
  let lastCovAt = 0
  let sweepMode = false
  let cells = []

  const takeCoverage = async () => {
    if (!coverage || typeof coverage.functionUnion !== 'function') return null
    try {
      // 优先用不重置计数的只读快照，保证最终覆盖率汇总仍然完整
      const cap = typeof coverage.peek === 'function' ? await coverage.peek() : await coverage.take()
      coverage.functionUnion(cap, covUnion)
      return { covered: covUnion.covered.size, total: covUnion.total.size }
    } catch (e) {
      return null
    }
  }

  try {
    const L = await driver.layout()
    layout = { gameW: L.gameW, gameH: L.gameH }
    // 续跑：把上次落盘的状态图灌入访问次数与边表。布局（分辨率）不一致时状态签名全部失配，放弃续跑
    if (opts.resume === true) {
      // 落盘的图读不出来时不中断探索，只是不续跑
      const saved = (() => { try { return sg.load(graphFile) } catch (e) { graphResumeError = e.message; return null } })()
      if (graphResumeError) graphResume = 'graph_invalid'
      else if (!saved) graphResume = 'no_saved_graph'
      else if (!sg.sameLayout(saved.layout, layout)) graphResume = 'graph_layout_mismatch'
      else {
        savedGraph = saved
        const t = sg.toTables(saved)
        for (const [k, v] of t.visits) { visits.set(k, v); priorVisits.set(k, v) }
        for (const n of saved.nodes) savedSigs.add(n.sig)
        for (const e of t.graph) graph.set(e[0], e[1])
        for (const e of t.transitions) transitions.set(e[0], e[1])
        graphResume = 'resumed'
        log(`[explore] 续跑已加载状态图 ${saved.nodes.length} 个节点 / ${saved.edges.length} 条边`)
      }
    }
    const start = await readState().catch(() => null)
    log(`[explore] 开始 target=${driver.cdp.target.url} canvas=${L.gameW}x${L.gameH} profile=${profileName}`)

    const play = { x0: 40, x1: L.gameW - 40, y0: 100, y1: L.gameH - 120 }
    const restartPoint = {
      x: opts.restartX === undefined ? L.gameW / 2 : opts.restartX,
      y: opts.restartY === undefined ? L.gameH * 0.66 : opts.restartY
    }

    // 覆盖率驱动的网格扫描：优先尝试次数少、历史增益高的区域
    const grid = { cols: 3, rows: 4 }
    const cellW = (play.x1 - play.x0) / grid.cols
    const cellH = (play.y1 - play.y0) / grid.rows
    if (coverageGuided) {
      for (let ry = 0; ry < grid.rows; ry++) {
        for (let rx = 0; rx < grid.cols; rx++) {
          cells.push({
            id: `${rx},${ry}`,
            rx,
            ry,
            cx: play.x0 + cellW * (rx + 0.5),
            cy: play.y0 + cellH * (ry + 0.5),
            attempts: 0,
            gain: 0,
            novel: 0
          })
        }
      }
      const first = await takeCoverage()
      if (first) {
        covStartCount = first.covered
        covLastCount = first.covered
        log(`[explore] 覆盖率起点 ${first.covered}/${first.total}`)
      }
    }

    const pickCell = () => {
      if (!cells.length) return null
      if (sweepMode || rng() >= 0.2) {
        // 未扫描的格子优先；都扫过则选增益最高且尝试最少的
        const sorted = cells.slice().sort((a, b) => a.attempts - b.attempts || b.gain - a.gain)
        return sorted[0]
      }
      return cells[Math.floor(rng() * cells.length)]
    }

    const deadline = Date.now() + seconds * 1000
    let i = 0

    while (Date.now() < deadline && (maxActions === 0 || i < maxActions)) {
      let s
      try {
        s = await readState()
        // 自定义 stateExpr 可能返回 null/原始值，统一包一层，后续字段访问保持安全
        if (s === null || typeof s !== 'object') s = { value: s }
        stateFailures = 0
      } catch (e) {
        stateFailures++
        if (stateFailures >= 5) {
          await recordAnomaly('state_unavailable', { brief: e.message })
          break
        }
        await sleep(300)
        continue
      }

      // 运行时异常：每轮拉一次新增事件（唯一事件，不做冷却）
      if (tracer) {
        let fresh = []
        try {
          fresh = await tracer.sync()
        } catch (e) {
          fresh = []
        }
        for (const ev of fresh) {
          if (WARN_KINDS.has(ev.kind) && !strictWarnings) {
            warnings.push(ev)
            continue
          }
          await recordAnomaly(ev.kind, { brief: ev.message, stack: ev.stack, frames: ev.frames, at: ev.at }, true)
        }
      }

      // 业务不变量：每轮校验
      if (invariants) {
        try {
          const inv = await invariants.check(driver)
          for (const v of inv.violations) {
            await recordAnomaly('invariant_violation', {
              brief: `${v.message}（${v.name}）`,
              expr: v.expr,
              severity: v.severity,
              error: v.error
            })
          }
        } catch (e) {
          // 不变量求值失败不阻塞探索
        }
      }

      if (perf) {
        try {
          await perf.sample(s)
        } catch (e) {
          // 性能采样失败不阻塞探索
        }
      }

      if (typeof s.score === 'number') maxScore = Math.max(maxScore, s.score)

      // 帧冻结：仅当游戏状态自带 frame（databus 类）时判定
      if (typeof s.frame === 'number') {
        if (lastFrame !== null && s.frame === lastFrame) {
          if (!frozenSince) frozenSince = Date.now()
          else if (Date.now() - frozenSince > 1500) {
            await recordAnomaly('frame_frozen', { frame: s.frame, stuckMs: Date.now() - frozenSince })
            frozenSince = 0
          }
        } else {
          frozenSince = 0
        }
        lastFrame = s.frame
      }

      // FPS：优先游戏帧号，其次渲染探针帧数
      const frameValue =
        typeof s.frame === 'number'
          ? s.frame
          : s && s.render && typeof s.render.frames === 'number'
            ? s.render.frames
            : null
      if (frameValue !== null) {
        const now = Date.now()
        if (lastFrameSample && frameValue > lastFrameSample.frame) {
          const fps = ((frameValue - lastFrameSample.frame) * 1000) / Math.max(1, now - lastFrameSample.at)
          if (fps > 0 && fps < 600) fpsSamples.push(fps)
        }
        lastFrameSample = { frame: frameValue, at: now }
      }

      if (typeof s.score === 'number') {
        if (lastScore !== null && s.score < lastScore) {
          await recordAnomaly('score_regression', { from: lastScore, to: s.score })
        }
        lastScore = s.score
      }

      // 画面哈希：黑屏 / 白屏 / 冻结（限流，避免截图拖慢探索节奏）
      let hash = lastHash
      if (Date.now() - lastHashAt >= 500) {
        lastHashAt = Date.now()
        try {
          const shot = await driver.screenshot()
          const h = driver.screenHash(shot)
          hash = h.hash
          if (h.mean < 8 && h.std < 5) await recordAnomaly('black_screen', { mean: +h.mean.toFixed(1), std: +h.std.toFixed(1) })
          else if (h.mean > 247 && h.std < 5) await recordAnomaly('white_screen', { mean: +h.mean.toFixed(1), std: +h.std.toFixed(1) })
          if (hash === lastHash) {
            sameHash++
            if (sameHash >= 8) {
              await recordAnomaly('screen_frozen', { unchangedSamples: sameHash })
              sameHash = 0
            }
          } else {
            sameHash = 0
            lastHash = hash
          }
        } catch (e) {
          await recordAnomaly('screenshot_failed', { brief: e.message })
        }
      }

      // 结束条件：优先用通用状态的 isGameOver，否则用自定义 gameOverExpr
      let isGameOver = typeof s.isGameOver === 'boolean' ? s.isGameOver : false
      if (s.isGameOver === undefined && gameOverExpr) {
        try {
          isGameOver = (await driver.eval(gameOverExpr)) === true
        } catch (e) {
          // 表达式在当前游戏不适用时忽略
        }
      }
      const sig = stateSignature(s, hash, { custom: !!stateExpr })
      const novel = !seenSignatures.has(sig)
      const newHash = !!hash && !seenHashes.has(hash)
      seenSignatures.add(sig)
      if (hash) seenHashes.add(hash)

      // 状态转移图：用上一轮状态 + 上一轮动作记录一条边
      if (prevSig && lastAction) {
        const key = prevSig + '→' + sig
        let edge = transitions.get(key)
        if (!edge && transitions.size < 800) {
          edge = { from: prevSig, to: sig, count: 0, actions: {}, novel: 0 }
          transitions.set(key, edge)
        }
        if (edge) {
          edge.count += 1
          const aKey = lastAction.type + (lastAction.cell ? '@' + lastAction.cell : '')
          edge.actions[aKey] = (edge.actions[aKey] || 0) + 1
          if (novel) edge.novel += 1
        }
      }
      visits.set(sig, (visits.get(sig) || 0) + 1)
      addEdge(prevSig, lastAction, sig)

      // 目标导向探索：先看目标是否达成；未达成时，若已知状态里有比当前状态访问次数更少的，
      // 就沿已知图走过去；当前状态已是最少访问的（或刚按计划走完）则在原地随机探索。
      // 「刚按计划走完就随机探索」不能省：否则会在两个少见状态之间来回走，永远不做随机探索
      if (goal && (await isGoalReached())) {
        goalStat.reached = true
        actions.push({ i, t: Date.now(), type: 'goal', signature: sig, score: typeof s.score === 'number' ? s.score : null })
        log(`[explore] 目标达成：${goal.expr}`)
        break
      }
      const planned = goal && !skipPlanOnce && !isGameOver ? planToRarest(sig) : null
      if (planned && planned.path.length && planned.visits < (visits.get(sig) || 0)) {
        const plan = planned.path
        {
          let cur = sig
          goalStat.plans += 1
          for (const step of plan) {
            await perform(step.action)
            await sleep(intervalMs)
            let ns = await readState().catch(() => null)
            if (ns === null || typeof ns !== 'object') ns = { value: ns }
            const nsig = stateSignature(ns, hash, { custom: !!stateExpr })
            const nNovel = !seenSignatures.has(nsig)
            seenSignatures.add(nsig)
            visits.set(nsig, (visits.get(nsig) || 0) + 1)
            addEdge(cur, step.action, nsig)
            goalStat.hops += 1
            actions.push({
              i,
              t: Date.now(),
              ...step.action,
              signature: nsig,
              directed: true,
              planned: true,
              novel: nNovel,
              reward: nNovel ? 1 : 0
            })
            if (await isGoalReached()) {
              goalStat.reached = true
              break
            }
            // 转移与历史不一致（界面有时序/随机性）时停止重放，下一轮从新状态重新规划
            if (nsig !== step.to) {
              goalStat.deviated += 1
              break
            }
            cur = nsig
          }
          if (goalStat.reached) break
          // 规划内的转移已经记过边，避免主循环重复记录
          prevSig = null
          lastAction = null
          skipPlanOnce = true
          i += 1
          continue
        }
      }
      // 走到这里说明本轮是随机探索，下一轮可以重新规划
      skipPlanOnce = false

      const reward = (novel ? 1 : 0) + (newHash ? 1 : 0) + (isGameOver ? 0 : 0.2)

      let action
      let cell = null
      if (isGameOver) {
        action = { type: 'restart', x: restartPoint.x, y: restartPoint.y }
        await driver.tapGame(restartPoint.x, restartPoint.y)
        restarts += 1
        taps += 1
        // 重开导致分数归零是预期行为，不当作回退
        lastScore = null
        frozenSince = 0
        await sleep(300)
      } else {
        cell = pickCell()
        const jitterX = Math.round(cellW * 0.25)
        const jitterY = Math.round(cellH * 0.25)
        const clampX = (v) => Math.max(play.x0, Math.min(play.x1, v))
        const clampY = (v) => Math.max(play.y0, Math.min(play.y1, v))
        const targetX = cell ? clampX(Math.round(cell.cx + rand(-jitterX, jitterX, rng))) : rand(play.x0, play.x1, rng)
        const targetY = cell ? clampY(Math.round(cell.cy + rand(-jitterY, jitterY, rng))) : rand(play.y0, play.y1, rng)
        if (cell) cell.attempts += 1

        // 玩家位置：通用状态优先，其次自定义 playerExpr
        let player = s && s.player
        if ((!player || typeof player.x !== 'number') && playerExpr) {
          try {
            player = await driver.eval(playerExpr)
          } catch (e) {
            player = null
          }
        }
        const hasPlayer = !!(player && typeof player.x === 'number')
        // 只有需要「拖动角色」的玩法才用玩家作为拖拽起点，三消/卡牌等仍以点击/滑动为主
        const playerDriven = hasPlayer && (profileName === 'generic' || profileName === 'shooter' || profileName === 'runner')
        const playerCenter = hasPlayer
          ? { x: player.x + (player.w || 0) / 2, y: player.y + (player.h || 0) / 2 }
          : null

        const roll = rng()
        if (roll < lpChance) {
          const holdMs = 600 + rand(0, 400, rng)
          action = { type: 'longPress', x: targetX, y: targetY, holdMs, cell: cell ? cell.id : null }
          await driver.longPressGame(targetX, targetY, { holdMs })
          taps += 1
        } else if (roll < lpChance + tapChance) {
          action = { type: 'tap', x: targetX, y: targetY, cell: cell ? cell.id : null }
          await driver.tapGame(targetX, targetY)
          taps += 1
        } else if (playerDriven && dragFrom !== 'cell' && dragFrom !== 'random') {
          const from = playerCenter
          const to = { x: targetX, y: targetY }
          action = { type: 'drag', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, cell: cell ? cell.id : null }
          await driver.dragGame(from, to, { steps: 3, stepMs: 12 })
          drags += 1
        } else if (roll < lpChance + tapChance + swipeEff) {
          // 无玩家角色：按玩法生成滑动/换位
          let from
          if (dragFrom === 'player' && hasPlayer) {
            from = playerCenter
          } else if (profileName === 'runner' && dragFrom !== 'cell') {
            from = { x: targetX, y: play.y1 }
          } else if (profileName === 'match3' || dragFrom === 'cell') {
            from = { x: targetX, y: targetY }
          } else {
            from = { x: rand(play.x0, play.x1, rng), y: rand(play.y0, play.y1, rng) }
          }
          let to = { x: targetX, y: targetY }
          if (dragFrom !== 'player' && (profileName === 'match3' || dragFrom === 'cell')) {
            to = { x: clampX(targetX + (rng() < 0.5 ? cellW : -cellW)), y: targetY }
          } else if (dragFrom !== 'player' && profileName === 'runner') {
            to = { x: targetX, y: play.y0 + rand(0, Math.round(cellH), rng) }
          }
          if (Math.abs(to.x - from.x) < 2 && Math.abs(to.y - from.y) < 2) {
            to = { x: clampX(from.x + rand(-80, 80, rng)), y: clampY(from.y + rand(-80, 80, rng)) }
          }
          action = { type: 'drag', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, cell: cell ? cell.id : null }
          await driver.dragGame(from, to, { steps: 3, stepMs: 12 })
          drags += 1
        } else {
          action = { type: 'tap', x: targetX, y: targetY, cell: cell ? cell.id : null }
          await driver.tapGame(targetX, targetY)
          taps += 1
        }
      }

      actions.push({
        i,
        t: Date.now(),
        ...action,
        score: typeof s.score === 'number' ? s.score : null,
        isGameOver,
        signature: sig,
        novel,
        reward: Math.round(reward * 100) / 100
      })
      states.push({ i, signature: sig, score: s.score, frame: s.frame, isGameOver })
      prevSig = sig
      lastAction = action
      i += 1

      // 覆盖率快照：增益作为额外奖励，并驱动「未探索格子优先」的网格扫描
      if (coverageGuided && (i % 4 === 0 || Date.now() - lastCovAt >= 1200)) {
        lastCovAt = Date.now()
        const cov = await takeCoverage()
        if (cov) {
          covSnapshots += 1
          const prev = covLastCount == null ? cov.covered : covLastCount
          const gain = Math.max(0, cov.covered - prev)
          covLastCount = cov.covered
          covGainTotal += gain
          const last = actions[actions.length - 1]
          if (gain > 0) {
            if (cell) {
              cell.gain += gain
              cell.novel += 1
            }
            if (last) {
              last.coverageGain = gain
              last.reward = Math.round((last.reward + gain) * 100) / 100
            }
            log(`[explore] 覆盖率 +${gain} → ${cov.covered}/${cov.total}`)
          } else if (!sweepMode && covSnapshots >= 5) {
            sweepMode = true
            log('[explore] 覆盖率停滞，切换为网格扫描')
          }
        }
      }

      if (i % 10 === 0) {
        log(`[explore] ${i} 动作 · 状态 ${seenSignatures.size} 种 · 异常 ${anomalies.length}`)
      }

      await sleep(intervalMs)
    }
  } catch (e) {
    await recordAnomaly('fatal', { brief: e.message, stack: e.stack })
  } finally {
    let finalState = null
    try {
      finalState = await readState()
    } catch (e) {
      finalState = null
    }
    const fpsAvg = fpsSamples.length
      ? Math.round((fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length) * 10) / 10
      : null
    let performance = { fpsAvg, fpsSamples: fpsSamples.length }
    if (perf) {
      try {
        const ps = perf.summary()
        performance = { ...performance, ...ps, fpsAvg: ps.fpsAvg != null ? ps.fpsAvg : fpsAvg }
      } catch (e) {
        // 性能汇总失败时保留基础字段
      }
    }
    const nodes = new Set(states.map((x) => x.signature))
    const outgoing = new Set()
    for (const e of transitions.values()) outgoing.add(e.from)
    const deadEnds = Array.from(nodes)
      .filter((n) => !outgoing.has(n))
      .slice(0, 20)
    const topTransitions = Array.from(transitions.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 50)
    const stateGraph = { nodeCount: nodes.size, edgeCount: transitions.size, deadEnds, topTransitions }

    const summary = {
      at: new Date().toISOString(),
      mode: 'explore',
      actionProfile: profileName,
      customState: !!stateExpr,
      durationMs: Date.now() - t0,
      actions: actions.length,
      taps,
      drags,
      restarts,
      uniqueStates: seenSignatures.size,
      uniqueFrames: seenHashes.size,
      warningCount: warnings.length,
      warnings: warnings.slice(0, 30),
      stateGraph,
      maxScore,
      finalScore: finalState ? finalState.score : null,
      anomalyCount: anomalies.length,
      anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
      performance,
      coverageDelta: coverageGuided
        ? {
            enabled: true,
            from: covStartCount,
            to: covLastCount,
            gain: covGainTotal,
            snapshots: covSnapshots,
            sweepMode,
            cells: cells.map((c) => ({ id: c.id, attempts: c.attempts, gain: c.gain }))
          }
        : { enabled: false },
      goal: goal ? { ...goalStat } : undefined,
      seed,
      actionsFile,
      stateGraph: {
        ...stateGraph,
        resume: graphResume,
        resumeError: graphResumeError || undefined,
        // 本次运行的签名里不在落盘图中的个数；续跑成功时它衡量的是「这次新走了多少状态」
        newNodes: Array.from(seenSignatures).filter((x) => !savedSigs.has(x)).length
      }
    }

    let enriched = anomalies
    if (resolver) {
      try {
        enriched = await resolver.resolveAnomalies(anomalies)
      } catch (e) {
        enriched = anomalies
      }
    }
    summary.anomalies = enriched
    if (tracer) summary.trace = tracer.all()
    summary.stateGraph.graphFile = graphFile

    // 落盘状态图：本次运行自己的节点与边，与续跑时加载的图合并后写回
    try {
      const own = new Map()
      for (const x of seenSignatures) {
        const n = (visits.get(x) || 0) - (priorVisits.get(x) || 0)
        if (n > 0) own.set(x, n)
      }
      const runGraph = sg.fromRun(own, graph, { entry: driver.cdp.target.url, layout, run: { at: summary.at, seed, actions: actions.length, resume: graphResume } })
      const full = savedGraph ? sg.merge(savedGraph, runGraph) : runGraph
      sg.save(graphFile, full)
      lastGraph = { graph: full, file: graphFile }
      summary.stateGraph.saved = { nodes: full.nodes.length, edges: full.edges.length, runs: full.runs.length }
    } catch (e) {
      summary.stateGraph.saveError = e.message
    }

    try {
      fs.writeFileSync(
        actionsFile,
        JSON.stringify(
          {
            version: 1,
            createdAt: summary.at,
            target: driver.cdp.target.url,
            layout,
            options: {
              seconds,
              maxActions,
              intervalMs,
              actionProfile: profileName,
              dragFrom,
              swipeChance,
              longPressChance,
              stateExpr,
              gameOverExpr,
              playerExpr
            },
            summary,
            actions,
            states,
            anomalies: enriched
          },
          null,
          2
        )
      )
    } catch (e) {
      summary.actionsFileError = e.message
    }
    return summary
  }
}

// 回放 explore 落盘的动作序列，用于精确复现异常
async function replayActions(driver, file, opts = {}) {
  const abs = path.isAbsolute(file) ? file : path.join(driver.artifactsDir, file)
  const data = JSON.parse(fs.readFileSync(abs, 'utf8'))
  const list = Array.isArray(data) ? data : data.actions || []
  const speed = opts.speed || 1
  const stopOnError = opts.stopOnError !== false
  const tracer = opts.tracer || null
  const results = []
  const t0 = Date.now()
  let lastT = list.length ? list[0].t : Date.now()

  for (const a of list) {
    const gap = Math.min(2000, Math.max(0, (a.t || lastT) - lastT))
    lastT = a.t || lastT
    if (gap > 0) await sleep(Math.round(gap / speed))
    try {
      if (a.type === 'drag') {
        await driver.dragGame({ x: a.fromX, y: a.fromY }, { x: a.toX, y: a.toY }, { steps: 3, stepMs: 12 })
      } else if (a.type === 'longPress') {
        await driver.longPressGame(a.x, a.y, { holdMs: a.holdMs || 700 })
      } else {
        await driver.tapGame(a.x, a.y)
      }
      let state = null
      try {
        state = await driver.state()
      } catch (e) {
        state = null
      }
      results.push({ i: a.i, ok: true, state: state ? { score: state.score, isGameOver: state.isGameOver } : null })
    } catch (e) {
      results.push({ i: a.i, ok: false, error: e.message })
      if (stopOnError) break
    }
  }

  const anomalies = tracer ? tracer.all() : []
  return {
    replayed: results.length,
    total: list.length,
    durationMs: Date.now() - t0,
    ok: results.every((r) => r.ok),
    results,
    anomalies
  }
}

module.exports = { runExplore, replayActions, stateSignature, getLastGraph: () => lastGraph }
