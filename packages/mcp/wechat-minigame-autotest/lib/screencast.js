// 录屏取证：用 CDP Page.startScreencast 录制画面，只把关键帧落盘并按需内联。
// 相比多张截图：更省 token，也能看清操作过程。帧先留在内存，停止时只写关键帧。
const fs = require('fs')
const path = require('path')

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

class Screencast {
  constructor(driver, opts = {}) {
    this.driver = driver
    this.everyNthFrame = opts.everyNthFrame || 2
    this.quality = opts.quality || 40
    // 内存上限：超过后隔帧丢弃，帧率减半，避免长时录制占用过多内存
    this.maxFrames = opts.maxFrames || 1200
    this.frames = []
    this.running = false
    this.dir = path.join(driver.artifactsDir, 'screencast', stamp())
    this._off = null
    this._subsampling = 1
  }

  async start() {
    const cdp = this.driver.cdp
    let width = 414
    let height = 736
    try {
      const L = await this.driver.layout({ refresh: true })
      width = L.gameW
      height = L.gameH
    } catch (e) {
      // 读不到布局时用默认尺寸
    }
    this._off = cdp.on('Page.screencastFrame', (p) => this._onFrame(p))
    // 先确认目标帧，收到首帧后再 ack 下一帧
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: this.quality,
      maxWidth: Math.round(width),
      maxHeight: Math.round(height),
      everyNthFrame: this.everyNthFrame
    })
    this.running = true
    this.startedAt = Date.now()
    return { started: true, dir: this.dir }
  }

  _onFrame(p) {
    if (!this.running || !p || !p.data) return
    try {
      cdpSend(this.driver, 'Page.screencastFrameAck', { sessionId: p.sessionId })
    } catch (e) {
      // ack 失败不阻塞
    }
    this._counter = (this._counter || 0) + 1
    if (this._counter % this._subsampling !== 0) return
    this.frames.push({
      t: Date.now(),
      ts: p.metadata ? p.metadata.timestamp : null,
      buf: Buffer.from(p.data, 'base64'),
      label: null
    })
    if (this.frames.length > this.maxFrames) {
      // 隔帧丢弃并降低后续保留比例
      this.frames = this.frames.filter((_, i) => i % 2 === 0)
      this._subsampling *= 2
    }
  }

  // 给最近一帧打标签（标记某个操作或异常时刻）
  mark(label) {
    const f = this.frames[this.frames.length - 1]
    if (f && !f.label) f.label = label
    return f ? f.t : null
  }

  // 停止录制并挑关键帧落盘
  // marks: [{ t, kind }]，取离每个时刻最近的一帧作为关键帧
  async stop({ marks = [], keyframeEveryMs = 2000, maxKeyframes = 12, keepAll = false } = {}) {
    this.running = false
    if (this._off) this._off()
    try {
      await this.driver.cdp.send('Page.stopScreencast')
    } catch (e) {
      // 停止失败不阻塞
    }
    if (!this.frames.length) {
      return { recorded: false, reason: '未收到任何录屏帧（当前内核可能不支持 Page.startScreencast）', frameCount: 0, keyframes: [] }
    }
    fs.mkdirSync(this.dir, { recursive: true })

    // 周期关键帧：给出时间线上下文
    const picks = new Map()
    let lastPick = -Infinity
    this.frames.forEach((f, i) => {
      if (f.t - lastPick >= keyframeEveryMs) {
        picks.set(i, f.label || `t+${Math.round((f.t - this.startedAt) / 100) / 10}s`)
        lastPick = f.t
      }
    })
    // 异常/标记关键帧：取最近帧；超出上限时优先保留标记帧，丢弃周期帧
    const markedIdx = new Set()
    for (const m of marks) {
      let best = -1
      let bestD = Infinity
      this.frames.forEach((f, i) => {
        const d = Math.abs(f.t - m.t)
        if (d < bestD) {
          bestD = d
          best = i
        }
      })
      if (best >= 0) {
        picks.set(best, m.kind || m.label || 'mark')
        markedIdx.add(best)
      }
    }
    const entries = Array.from(picks.entries()).map(([i, label]) => ({ i, label, marked: markedIdx.has(i) }))
    const limit = Math.max(1, maxKeyframes)
    const ordered = entries
      .filter((e) => e.marked)
      .concat(entries.filter((e) => !e.marked).slice(0, Math.max(0, limit - markedIdx.size)))
      .sort((a, b) => a.i - b.i)

    const keyframes = []
    if (keepAll) {
      this.frames.forEach((f, i) => {
        const file = path.join(this.dir, `frame-${String(i).padStart(5, '0')}.jpg`)
        fs.writeFileSync(file, f.buf)
      })
    }
    for (const e of ordered) {
      const { i, label } = e
      const f = this.frames[i]
      const file = path.join(this.dir, `key-${String(keyframes.length).padStart(3, '0')}.jpg`)
      fs.writeFileSync(file, f.buf)
      keyframes.push({ file, t: f.t, at: new Date(f.t).toISOString(), offsetMs: f.t - this.startedAt, label })
    }
    const indexFile = path.join(this.dir, 'index.json')
    fs.writeFileSync(
      indexFile,
      JSON.stringify(
        {
          startedAt: new Date(this.startedAt).toISOString(),
          frameCount: this.frames.length,
          durationMs: this.frames[this.frames.length - 1].t - this.startedAt,
          keepAll,
          keyframes
        },
        null,
        2
      )
    )
    const out = {
      recorded: true,
      dir: this.dir,
      indexFile,
      frameCount: this.frames.length,
      durationMs: this.frames[this.frames.length - 1].t - this.startedAt,
      keyframes
    }
    this.frames = []
    return out
  }
}

function cdpSend(driver, method, params) {
  driver.cdp.send(method, params).catch(() => null)
}

// 包一层执行函数：screencast 开启时录制，结束后把异常时刻对应的关键帧挑出来
// summary 里的 anomalies（带 t）会作为标记；inlineCount > 0 时内联前 N 张关键帧
async function wrap(driver, opts, fn) {
  if (!opts || !opts.screencast) return fn()
  const sc = opts.screencast === true ? {} : opts.screencast
  const cast = new Screencast(driver, sc)
  await cast.start().catch((e) => ({ started: false, error: e.message }))
  let result
  try {
    result = await fn((label) => cast.mark(label))
  } finally {
    const summary = result && result.summary ? result.summary : result
    const marks = ((summary && summary.anomalies) || [])
      .filter((a) => a && (a.t || a.at))
      .map((a) => ({ t: typeof a.t === 'number' ? a.t : Date.parse(a.at) || Date.now(), kind: a.kind }))
      .slice(0, 20)
    const castOut = await cast.stop({ marks, ...(sc || {}) })
    if (result && typeof result === 'object') result.screencast = castOut
  }
  return result
}

module.exports = { Screencast, wrap }
