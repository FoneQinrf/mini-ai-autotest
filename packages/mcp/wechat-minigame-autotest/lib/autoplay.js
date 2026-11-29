// 自动游玩：随机操控 + 异常检测 + JSONL 证据（与具体游戏解耦，坐标/表达式可配）
const fs = require('fs')
const path = require('path')
const { sleep } = require('./driver')

const ANOMALY_COOLDOWN_MS = 3000
// 告警类事件默认只记录，不判失败；wxgame_ci strictWarnings=true 时才升级为异常
const WARN_KINDS = new Set(['consoleWarn'])

// 默认从 GameGlobal.databus 读取（飞机大战类模板），其他游戏可传自定义表达式
const DEFAULT_GAME_OVER_EXPR = `(() => {
  const d = (typeof GameGlobal !== 'undefined' && GameGlobal.databus) || null
  return d ? !!d.isGameOver : false
})()`

const DEFAULT_PLAYER_EXPR = `(() => {
  const m = typeof GameGlobal !== 'undefined' ? GameGlobal.__main : null
  const p = m && m.player
  return p ? { x: p.x, y: p.y, w: p.width, h: p.height } : null
})()`

function rand(min, max) {
  return Math.round(min + Math.random() * (max - min))
}

// 玩法画像：没有玩家角色时用什么动作驱动（拖拽比例 / 长按比例）
const ACTION_PROFILES = {
  generic: { swipeChance: 0.2, longPressChance: 0 },
  shooter: { swipeChance: 0.1, longPressChance: 0 },
  runner: { swipeChance: 0.8, longPressChance: 0 },
  match3: { swipeChance: 0.3, longPressChance: 0 },
  card: { swipeChance: 0.05, longPressChance: 0.1 },
  idle: { swipeChance: 0.05, longPressChance: 0.05 }
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/**
 * @param {import('./driver').GameDriver} driver 已 attach 的驱动
 * @param {{seconds?:number,maxGames?:number,intervalMs?:number,playerExpr?:string,gameOverExpr?:string,restartX?:number,restartY?:number,onLog?:Function}} opts
 */
async function runAutoplay(driver, opts = {}) {
  const seconds = opts.seconds ?? 30
  const maxGames = opts.maxGames ?? 0 // 0 = 只按时长
  const intervalMs = opts.intervalMs ?? 220
  const gameOverExpr = opts.gameOverExpr || DEFAULT_GAME_OVER_EXPR
  const playerExpr = opts.playerExpr || DEFAULT_PLAYER_EXPR
  const stateExpr = opts.stateExpr || null
  const dragFrom = opts.dragFrom || null
  const profileName = ACTION_PROFILES[opts.actionProfile] ? opts.actionProfile : 'generic'
  const profile = ACTION_PROFILES[profileName]
  const swipeChance = opts.swipeChance === undefined ? profile.swipeChance : Number(opts.swipeChance)
  const longPressChance = opts.longPressChance === undefined ? profile.longPressChance : Number(opts.longPressChance)
  // 概率归一化，避免长按 + 滑动超过 1 导致动作分布失真
  const clamp01 = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0))
  const lpChance = clamp01(longPressChance)
  const swipeEff = Math.min(clamp01(swipeChance), Math.max(0, 1 - lpChance))
  const readState = () => (stateExpr ? driver.state(stateExpr) : driver.state())
  const log = opts.onLog || (() => {})
  const tracer = opts.tracer || null
  const resolver = opts.resolver || null
  const perf = opts.perf || null
  const invariants = opts.invariants || null
  const strictWarnings = opts.strictWarnings === true

  const artifactsDir = driver.artifactsDir
  const fileBase = `traces/autoplay-${stamp()}`
  const jsonl = path.join(artifactsDir, fileBase + '.jsonl')
  fs.mkdirSync(path.dirname(jsonl), { recursive: true })
  fs.writeFileSync(jsonl, '')

  const anomalies = []
  const warnings = []
  const lastAnomalyAt = new Map()

  const record = (type, data = {}) => {
    const ev = { t: new Date().toISOString(), type, ...data }
    fs.appendFileSync(jsonl, JSON.stringify(ev) + '\n')
    const brief = data.brief ? ' · ' + data.brief : ''
    log(`[${ev.t.slice(11, 19)}] ${type}${brief}`)
    return ev
  }

  const anomaly = async (kind, detail = {}, force = false) => {
    const now = Date.now()
    if (!force && now - (lastAnomalyAt.get(kind) || 0) < ANOMALY_COOLDOWN_MS) return null
    lastAnomalyAt.set(kind, now)

    const shotName = `shots/anomaly-${kind}-${now}.png`
    let shotSaved = null
    try {
      await driver.screenshot({ file: shotName })
      shotSaved = path.join(artifactsDir, shotName)
    } catch (e) {
      // 截图失败也算异常信息，继续记录
    }
    const ev = record('anomaly', { kind, ...detail, screenshot: shotSaved })
    anomalies.push(ev)
    return ev
  }

  const t0 = Date.now()
  let taps = 0
  let games = 0
  let maxScore = 0
  let stateFailures = 0
  let probeStart = null
  const offListeners = []
  const fpsSamples = []
  let lastFrameSample = null

  try {
    const L = await driver.layout()
    const startState = (await readState()) || {}
    probeStart = startState.probe ? startState.probe.count : null
    record('attach', {
      target: driver.cdp.target.url,
      canvas: `${L.gameW}x${L.gameH}`,
      touchOffset: `${L.offsetX},${L.offsetY}`,
      state: { isGameOver: startState.isGameOver, score: startState.score, frame: startState.frame }
    })

    // 未接入 Tracer 时，直接用 CDP 事件兜底；接入后由 Tracer 统一去重与定位
    if (!tracer || tracer.captureCdp !== true) {
      offListeners.push(driver.on('exception', (details) => {
        const text = details.text || (details.exception && details.exception.description) || '未命名 JS 异常'
        anomaly('js_exception', { brief: String(text).slice(0, 160), url: details.url, line: details.lineNumber })
      }))
      offListeners.push(driver.on('consoleError', (payload) => {
        const text =
          (payload.entry && payload.entry.text) ||
          (payload.args || []).map((a) => a.value || a.description || a.type).join(' ')
        anomaly('console_error', { brief: String(text).slice(0, 160) })
      }))
    }

    const play = { x0: 40, x1: L.gameW - 40, y0: 100, y1: L.gameH - 120 }
    const restartPoint = {
      x: opts.restartX === undefined ? L.gameW / 2 : opts.restartX,
      y: opts.restartY === undefined ? L.gameH * 0.66 : opts.restartY
    }

    let lastFrame = null
    let frozenSince = 0
    let lastScore = null
    let lastHash = ''
    let sameHash = 0
    let lastCapture = 0
    let lastStatus = Date.now()
    const deadline = Date.now() + seconds * 1000

    while (Date.now() < deadline && (maxGames === 0 || games < maxGames)) {
      let s
      try {
        s = await readState()
        // 自定义 stateExpr 可能返回 null/原始值，统一包一层，后续字段访问保持安全
        if (s === null || typeof s !== 'object') s = { value: s }
        stateFailures = 0
      } catch (e) {
        stateFailures++
        if (stateFailures >= 5) {
          await anomaly('state_unavailable', { brief: e.message })
          break
        }
        await sleep(300)
        continue
      }

      // 运行时异常：拉取注入探针与 CDP 新增事件（已去重，不再走冷却）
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
          await anomaly(ev.kind, { brief: ev.message, stack: ev.stack, frames: ev.frames, at: ev.at }, true)
        }
      }

      // 业务不变量：每轮校验，违反即记录
      if (invariants) {
        try {
          const inv = await invariants.check(driver)
          for (const v of inv.violations) {
            await anomaly('invariant_violation', {
              brief: `${v.message}（${v.name}）`,
              expr: v.expr,
              severity: v.severity,
              error: v.error
            })
          }
        } catch (e) {
          // 不变量求值失败不阻塞游玩
        }
      }

      if (perf) {
        try {
          await perf.sample(s)
        } catch (e) {
          // 性能采样失败不阻塞游玩
        }
      }

      // 游戏是否结束：优先用通用状态，否则用自定义表达式
      let isGameOver = typeof s.isGameOver === 'boolean' ? s.isGameOver : false
      if (s.isGameOver === undefined) {
        try {
          isGameOver = (await driver.eval(gameOverExpr)) === true
        } catch (e) {
          // 表达式在当前游戏不适用时忽略
        }
      }
      if (typeof s.score === 'number') maxScore = Math.max(maxScore, s.score)

      // 游戏结束：点重开位置并校验真的恢复了
      if (isGameOver) {
        games++
        lastScore = null
        frozenSince = 0
        record('game_over', { games, score: s.score, frame: s.frame, brief: `第 ${games} 局结束，得分 ${s.score}` })

        await driver.tapGame(restartPoint.x, restartPoint.y)
        let ok = false
        try {
          await driver.waitForExpr(
            `(() => { try { return (${gameOverExpr}) === false } catch (e) { return false } })()`,
            { timeout: 2500 }
          )
          ok = true
        } catch (e) {
          ok = false
        }
        taps++
        record('restart', { ok, scoreBefore: s.score, brief: ok ? '已重新开始' : '重开未生效' })
        if (!ok) await anomaly('restart_failed', { scoreBefore: s.score })
        await sleep(300)
        continue
      }

      // 帧冻结：仅当游戏状态自带 frame（databus 类）时判定，避免把渲染探针抖动误判
      if (typeof s.frame === 'number') {
        if (lastFrame !== null && s.frame === lastFrame) {
          if (!frozenSince) frozenSince = Date.now()
          else if (Date.now() - frozenSince > 1500) {
            await anomaly('frame_frozen', { frame: s.frame, stuckMs: Date.now() - frozenSince })
            frozenSince = 0
          }
        } else {
          frozenSince = 0
        }
        lastFrame = s.frame
      }

      // FPS 估算：优先游戏帧号，其次渲染探针帧数（不依赖 databus，任意玩法都能出 FPS）
      const frameValue =
        typeof s.frame === 'number'
          ? s.frame
          : s && s.render && typeof s.render.frames === 'number'
            ? s.render.frames
            : null
      if (frameValue !== null) {
        const nowTs = Date.now()
        if (lastFrameSample && frameValue > lastFrameSample.frame) {
          const fps = ((frameValue - lastFrameSample.frame) * 1000) / Math.max(1, nowTs - lastFrameSample.at)
          if (fps > 0 && fps < 600) fpsSamples.push(fps)
        }
        lastFrameSample = { frame: frameValue, at: nowTs }
      }

      // 分数回退（非重开导致）
      if (typeof s.score === 'number') {
        if (lastScore !== null && s.score < lastScore) {
          await anomaly('score_regression', { from: lastScore, to: s.score })
        }
        lastScore = s.score
      }

      // 随机动作：优先从玩家位置拖拽；无玩家时按玩法画像生成点击/滑动/长按
      let player = s.player
      if (!player) {
        try {
          player = await driver.eval(playerExpr)
        } catch (e) {
          player = null
        }
      }
      const hasPlayer = !!(player && typeof player.x === 'number')
      const playerDriven = hasPlayer && (profileName === 'generic' || profileName === 'shooter' || profileName === 'runner')
      const roll = Math.random()
      if (roll < lpChance) {
        const x = rand(play.x0, play.x1)
        const y = rand(play.y0, play.y1)
        await driver.longPressGame(x, y, { holdMs: 600 + rand(0, 400) })
      } else if (playerDriven && dragFrom !== 'random' && dragFrom !== 'cell') {
        const from = { x: player.x + (player.w || 0) / 2, y: player.y + (player.h || 0) / 2 }
        const to = { x: rand(play.x0, play.x1), y: rand(play.y0, play.y1) }
        await driver.dragGame(from, to, { steps: 3, stepMs: 12 })
      } else if (roll < lpChance + swipeEff && (!playerDriven || dragFrom === 'player')) {
        // 无玩家 / 显式指定起点：按玩法画像滑动（跑酷向上、三消相邻换位、其他随机方向）
        const x = rand(play.x0, play.x1)
        let from
        let to
        if (dragFrom === 'player' && hasPlayer) {
          from = { x: player.x + (player.w || 0) / 2, y: player.y + (player.h || 0) / 2 }
          to = { x: rand(play.x0, play.x1), y: rand(play.y0, play.y1) }
        } else if (profileName === 'runner' || dragFrom === 'random') {
          from = { x, y: play.y1 }
          to = { x, y: play.y0 + rand(0, Math.round((play.y1 - play.y0) / 2)) }
        } else if (profileName === 'match3' || dragFrom === 'cell') {
          from = { x, y: rand(play.y0, play.y1) }
          to = { x: Math.min(play.x1, x + 80), y: from.y }
        } else {
          from = { x, y: rand(play.y0, play.y1) }
          to = { x: rand(play.x0, play.x1), y: rand(play.y0, play.y1) }
        }
        await driver.dragGame(from, to, { steps: 3, stepMs: 12 })
      } else {
        await driver.tapGame(rand(play.x0, play.x1), rand(play.y0, play.y1))
      }
      taps++

      // 画面级检测：黑屏 / 白屏 / 冻结
      if (Date.now() - lastCapture >= 1000) {
        lastCapture = Date.now()
        try {
          const shot = await driver.screenshot()
          const h = driver.screenHash(shot)
          if (h.mean < 8 && h.std < 5) await anomaly('black_screen', { mean: +h.mean.toFixed(1), std: +h.std.toFixed(1) })
          else if (h.mean > 247 && h.std < 5) await anomaly('white_screen', { mean: +h.mean.toFixed(1), std: +h.std.toFixed(1) })
          if (h.hash === lastHash) {
            sameHash++
            if (sameHash >= 8) {
              await anomaly('screen_frozen', { unchangedSamples: sameHash })
              sameHash = 0
            }
          } else {
            sameHash = 0
            lastHash = h.hash
          }
        } catch (e) {
          await anomaly('screenshot_failed', { brief: e.message })
        }
      }

      if (Date.now() - lastStatus >= 5000) {
        lastStatus = Date.now()
        record('status', {
          brief: `score=${s.score} frame=${s.frame} 局数=${games}`
        })
      }

      await sleep(intervalMs)
    }
  } catch (e) {
    await anomaly('fatal', { brief: e.message })
  } finally {
    for (const off of offListeners) {
      try {
        off()
      } catch (e) {
        // 忽略解绑异常
      }
    }
    let endState = null
    try {
      endState = await readState()
    } catch (e) {
      // 收尾读取失败时仍返回已收集的证据
    }
    if (endState) {
      const probeDelta = probeStart === null || !endState.probe ? null : endState.probe.count - probeStart
      if (probeDelta === 0 && taps > 5) {
        await anomaly('touch_not_received', { taps, probeDelta })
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
    const fpsAvg = fpsSamples.length
      ? Math.round((fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length) * 10) / 10
      : null
    let performance = { fpsAvg, fpsSamples: fpsSamples.length }
    if (perf) {
      try {
        const ps = perf.summary()
        performance = { ...performance, ...ps, fpsAvg: ps.fpsAvg != null ? ps.fpsAvg : fpsAvg }
      } catch (e) {
        // 忽略性能汇总失败
      }
    }
    const summary = {
      at: new Date().toISOString(),
      mode: 'autoplay',
      actionProfile: profileName,
      target: driver.cdp.target.url,
      durationMs: Date.now() - t0,
      taps,
      games,
      maxScore,
      finalScore: endState ? endState.score : null,
      finalFrame: endState ? endState.frame : null,
      anomalyKinds: [...new Set(enriched.map((a) => a.kind))],
      anomalyCount: enriched.length,
      warningCount: warnings.length,
      warnings: warnings.slice(0, 30),
      performance,
      reproduce: `wxgame_attach → wxgame_autoplay {seconds:${seconds}}`,
      jsonl
    }
    if (tracer) summary.trace = tracer.all()
    fs.appendFileSync(jsonl, JSON.stringify({ t: new Date().toISOString(), type: 'summary', ...summary }) + '\n')
    return { ...summary, anomalies: enriched }
  }
}

module.exports = { runAutoplay, DEFAULT_GAME_OVER_EXPR, DEFAULT_PLAYER_EXPR }
