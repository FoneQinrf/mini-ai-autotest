// 生命周期测试：拦截 wx.onHide/onShow/onMemoryWarning 等回调，
// 用合成事件触发，并验证触发后游戏仍可读、画面正常、帧继续推进。
// 注意：这是「调用游戏注册的回调」来模拟生命周期，不等同于真机前后台切换。
const { sleep } = require('./driver')
const { waitForTarget } = require('./cdp')

const INSTALL_LIFECYCLE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const L = G.__autoTestLifecycle || (G.__autoTestLifecycle = {
    installed: false,
    onHide: [], onShow: [], onMemoryWarning: [],
    onAudioInterruptionBegin: [], onAudioInterruptionEnd: [], onWindowResize: []
  })
  const LIFECYCLE_VERSION = 2
  if (L.installed && L.version === LIFECYCLE_VERSION) {
    return JSON.stringify({ ok: true, installed: true, counts: {
      hide: L.onHide.length, show: L.onShow.length, memory: L.onMemoryWarning.length
    } })
  }
  L.installed = true
  L.version = LIFECYCLE_VERSION
  const wrap = (name, key) => {
    try {
      if (typeof wx !== 'undefined' && typeof wx[name] === 'function') {
        const orig = wx[name]
        wx[name] = function (fn) {
          try {
            // 升级重注入时避免同一回调被多层包装重复登记
            if (typeof fn === 'function' && L[key].indexOf(fn) < 0) L[key].push(fn)
          } catch (e) {}
          return orig.apply(wx, arguments)
        }
      }
    } catch (e) {}
  }
  wrap('onHide', 'onHide')
  wrap('onShow', 'onShow')
  wrap('onMemoryWarning', 'onMemoryWarning')
  wrap('onAudioInterruptionBegin', 'onAudioInterruptionBegin')
  wrap('onAudioInterruptionEnd', 'onAudioInterruptionEnd')
  wrap('onWindowResize', 'onWindowResize')
  return JSON.stringify({ ok: true, installed: true, counts: {
    hide: L.onHide.length, show: L.onShow.length, memory: L.onMemoryWarning.length
  } })
})()`

const EVENT_HOOKS = {
  hide: 'onHide',
  show: 'onShow',
  memoryWarning: 'onMemoryWarning',
  audioInterruptionBegin: 'onAudioInterruptionBegin',
  audioInterruptionEnd: 'onAudioInterruptionEnd',
  windowResize: 'onWindowResize'
}

const EVENT_ARG = {
  hide: '',
  show: '{}',
  memoryWarning: '{ level: 10 }',
  audioInterruptionBegin: '{}',
  audioInterruptionEnd: '{}',
  windowResize: '{ size: { windowWidth: 375, windowHeight: 667 } }'
}

function triggerExpr(key, argText) {
  return `(() => {
    const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
    const L = G && G.__autoTestLifecycle
    if (!L) return JSON.stringify({ ok: false, reason: '未注入生命周期钩子' })
    const arr = L['${key}'] || []
    let called = 0
    const errors = []
    for (const fn of arr) {
      try { fn(${argText}); called += 1 } catch (e) { errors.push(String((e && e.message) || e)) }
    }
    return JSON.stringify({ ok: true, called: called, total: arr.length, errors: errors })
  })()`
}

function parseMaybe(value) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch (e) {
    return value
  }
}

async function install(driver) {
  const raw = await driver.eval(INSTALL_LIFECYCLE_EXPR)
  return parseMaybe(raw) || { ok: false }
}

async function status(driver) {
  const raw = await driver.eval(`(() => {
    const L = (typeof GameGlobal !== 'undefined') ? GameGlobal.__autoTestLifecycle : null
    if (!L) return JSON.stringify({ installed: false })
    return JSON.stringify({
      installed: !!L.installed,
      counts: {
        hide: L.onHide.length, show: L.onShow.length,
        memory: L.onMemoryWarning.length,
        audioBegin: L.onAudioInterruptionBegin.length,
        audioEnd: L.onAudioInterruptionEnd.length,
        resize: L.onWindowResize.length
      }
    })
  })()`)
  return parseMaybe(raw) || { installed: false }
}

async function snapshot(driver) {
  let readable = true
  let state = null
  let hash = null
  let mean = null
  let std = null
  try {
    state = await driver.state()
  } catch (e) {
    readable = false
  }
  try {
    const shot = await driver.screenshot()
    const h = driver.screenHash(shot)
    hash = h.hash
    mean = h.mean
    std = h.std
  } catch (e) {
    // 画面读取失败时保留 readable 结论
  }
  return { readable, state, hash, mean, std }
}

async function trigger(driver, event, opts = {}) {
  const key = EVENT_HOOKS[event]
  if (!key) throw new Error('未知生命周期事件: ' + event + '（可选 ' + Object.keys(EVENT_HOOKS).join(' / ') + '）')
  await install(driver)
  const res = parseMaybe(await driver.eval(triggerExpr(key, EVENT_ARG[event]))) || { ok: false }
  await sleep(opts.settleMs == null ? 400 : opts.settleMs)
  const first = await snapshot(driver)
  await sleep(opts.observeMs == null ? 600 : opts.observeMs)
  const second = await snapshot(driver)

  // 帧号优先取游戏自身 frame，其次渲染探针帧数，保证无 databus 的游戏也能判断是否卡死
  const frame = (s) => {
    const st = s && s.state
    if (!st) return null
    if (typeof st.frame === 'number') return st.frame
    if (st.render && typeof st.render.frames === 'number') return st.render.frames
    return null
  }
  const f1 = frame(first)
  const f2 = frame(second)
  const frameAdvanced = f1 != null && f2 != null ? f2 > f1 : null
  const hashChanged = first.hash && second.hash ? first.hash !== second.hash : null
  const blackScreen = second.mean != null && second.mean < 8 && second.std < 5

  const anomalies = []
  const at = new Date().toISOString()
  if (!second.readable) {
    anomalies.push({ at, kind: 'state_unavailable', brief: `生命周期 ${event} 后无法读取游戏状态` })
  }
  if (blackScreen) {
    anomalies.push({ at, kind: 'black_screen', brief: `生命周期 ${event} 后画面近全黑`, mean: +second.mean.toFixed(1), std: +second.std.toFixed(1) })
  }
  if (res.errors && res.errors.length) {
    anomalies.push({ at, kind: 'lifecycle_issue', brief: `生命周期 ${event} 回调抛错`, errors: res.errors.slice(0, 5) })
  }
  if (frameAdvanced === false && !second.state?.isGameOver) {
    anomalies.push({ at, kind: 'lifecycle_issue', brief: `生命周期 ${event} 后帧号未推进`, frame: f2 })
  }

  return {
    event,
    simulated: true,
    called: res.called || 0,
    total: res.total || 0,
    errors: res.errors || [],
    health: {
      readable: second.readable,
      frameAdvanced,
      hashChanged,
      blackScreen,
      frame: f2,
      score: second.state ? second.state.score : null
    },
    verified: second.readable && !blackScreen,
    anomalyCount: anomalies.length,
    anomalies
  }
}

// 重启恢复：Page.reload 后等待游戏上下文与首帧
// 注意：部分开发者工具版本重载会销毁模拟器渲染页且不会自动重建，这里等目标重建并重新附着
async function restart(driver, opts = {}) {
  const before = await snapshot(driver)
  const port = driver.port || 9222
  let reloaded = false
  try {
    await driver.cdp.reload({ timeoutMs: opts.timeoutMs || 8000 })
    reloaded = true
  } catch (e) {
    // 连接随页面销毁而关闭，属于可预期的失败，交给下面的目标重建检测
  }
  if (!reloaded) {
    const target = await waitForTarget({ port, timeoutMs: opts.waitTargetMs || 12000 })
    if (!target) {
      return {
        restarted: false,
        ok: false,
        recovered: false,
        restartUnsupported: true,
        error: 'Page.reload 后模拟器页面未恢复',
        hint:
          '当前开发者工具版本重载会销毁模拟器渲染页。请在开发者工具中重新“编译”，等首屏出现后调用 wxgame_attach；或改用 wxgame_tap 点击游戏内重开按钮验证恢复。',
        anomalyCount: 1,
        anomalies: [{ at: new Date().toISOString(), kind: 'restart_failed', brief: 'Page.reload 后模拟器页面未恢复' }]
      }
    }
    await driver.attach({ calibrate: false }).catch(() => null)
  }
  try {
    const after = await snapshot(driver)
    // 重载后帧号会从 0 重新计数，帧号对比没有意义，只校验状态可读且画面正常
    const healthy = after.readable && !(after.mean != null && after.mean < 8 && after.std < 5)
    const anomalies = healthy
      ? []
      : [{ at: new Date().toISOString(), kind: 'restart_failed', brief: '重启后状态不可读或画面异常' }]
    return {
      restarted: true,
      ok: healthy,
      recovered: healthy,
      before: before.state ? { frame: before.state.frame, score: before.state.score } : null,
      after: after.state ? { frame: after.state.frame, score: after.state.score } : null,
      anomalyCount: anomalies.length,
      anomalies
    }
  } catch (e) {
    return {
      restarted: false,
      ok: false,
      recovered: false,
      error: e.message,
      anomalyCount: 1,
      anomalies: [{ at: new Date().toISOString(), kind: 'restart_failed', brief: '重启失败: ' + e.message }]
    }
  }
}

module.exports = { install, status, trigger, restart, snapshot, EVENT_HOOKS }
