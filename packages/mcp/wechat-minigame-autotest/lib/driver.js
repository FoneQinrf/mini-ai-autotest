// 通用小游戏驱动层：把「截图 → 找图 → 点击 → 状态断言」收敛成统一 API
//
// 坐标系说明（实测于微信开发者工具模拟器）：
//   - 游戏坐标 = 探针回传的 clientX/clientY（wx.onTouchStart）= 截图 CSS 逻辑坐标（如 390x844）
//   - Input.dispatchTouchEvent 的坐标是 gamePage 页面坐标；与游戏坐标之间是仿射关系
//     page = m·game + t（部分布局 m≈0.94 且 t≈(857,89)，canvas rect 的原点会骗人）
//   - 因此所有触摸派发统一走 gameToPage()（仿射映射），校准见 calibrate/_healMapping
const fs = require('fs')
const path = require('path')
const { CdpClient, sleep } = require('./cdp')
const { findTemplate, aHash, resizePng } = require('./matcher')

// 校准完全失败时的兜底：恒等映射（假设画布铺满页面）。旧版 (26,152) 来自某个历史布局，
// 在 scale≠1 的机器上会把所有点击推出屏幕，已废弃
const FALLBACK_OFFSET = { x: 0, y: 0 }
const FALLBACK_DPR = 2

// 逐轴拟合仿射 page = m·client + t（两个 (page, client) 采样）；
// 两轴的 client 差异都太小时无法拟合，返回 null
function fitAffine(s1, s2) {
  const dcx = s2.client.x - s1.client.x
  const dcy = s2.client.y - s1.client.y
  if (Math.abs(dcx) < 4 || Math.abs(dcy) < 4) return null
  const mx = (s2.page.x - s1.page.x) / dcx
  const my = (s2.page.y - s1.page.y) / dcy
  if (!isFinite(mx) || !isFinite(my)) return null
  return { mx, my, tx: s1.page.x - mx * s1.client.x, ty: s1.page.y - my * s1.client.y }
}

// 产物目录名：产物默认写到被测工程下的 .wx-autotest/（隐藏目录，git 忽略一行即可；
// 同时也是导出的测试脚本 / 录制回放文件 / 节点树等全部测试产物的统一落脚点）
const ARTIFACTS_SUBDIR = '.wx-autotest'

// 测试产物会污染被测工程的 git 状态：目录未被忽略时自动补一行 .gitignore
function ensureGitIgnore(projectRoot) {
  try {
    const gi = path.join(projectRoot, '.gitignore')
    const entry = ARTIFACTS_SUBDIR + '/'
    // 目录名含点（.wx-autotest），拼进正则前转义，避免 . 匹配任意字符
    const esc = ARTIFACTS_SUBDIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (fs.existsSync(gi)) {
      const txt = fs.readFileSync(gi, 'utf8')
      if (!new RegExp('(^|\\n)\\s*' + esc + '/?\\s*(\\n|$)').test(txt)) {
        fs.appendFileSync(gi, (txt.endsWith('\n') ? '' : '\n') + '\n# AI 自动化测试产物\n' + entry + '\n')
      }
    } else if (fs.existsSync(path.join(projectRoot, '.git'))) {
      fs.writeFileSync(gi, '# AI 自动化测试产物\n' + entry + '\n')
    }
  } catch (e) {
    // .gitignore 只是提示性的，失败不影响测试
  }
}

// 运行时注入触摸探针：不改游戏源码，任何小游戏都可用
const INSTALL_PROBE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  if (!G) return JSON.stringify({ ok: false, reason: 'no GameGlobal' })
  const P = G.__autoTestProbe || (G.__autoTestProbe = { count: 0, touches: [], bootedAt: Date.now(), installed: false })
  if (!P.installed && typeof wx !== 'undefined' && wx.onTouchStart) {
    P.installed = true
    try {
      wx.onTouchStart((e) => {
        const t = e.touches && e.touches[0]
        if (!t) return
        P.count += 1
        P.touches.push({ x: t.clientX, y: t.clientY, t: Date.now() })
        if (P.touches.length > 20) P.touches.shift()
      })
    } catch (err) {
      return JSON.stringify({ ok: false, reason: String(err && err.message) })
    }
  }
  return JSON.stringify({ ok: true, installed: !!P.installed, count: P.count })
})()`

// 通用状态读取：databus / __main.player / 探针 / 渲染探针，缺什么就返回 null，不抛错
const STATE_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const out = { hasGameGlobal: !!G, hasDatabus: false }
  const R = (G && G.__autoTestRender) || (typeof globalThis !== 'undefined' ? globalThis.__autoTestRender : null)
  out.render = R ? { installed: !!R.installed, frames: R.frames | 0, fps: Math.round((R.fps || 0) * 10) / 10 } : null
  if (!G) return JSON.stringify(out)
  const d = G.databus || null
  if (d) {
    out.hasDatabus = true
    out.isGameOver = !!d.isGameOver
    out.score = (typeof d.score === 'number') ? d.score : null
    out.frame = (typeof d.frame === 'number') ? d.frame : null
    if (Array.isArray(d.bullets)) out.bullets = d.bullets.length
    if (Array.isArray(d.enemys)) out.enemys = d.enemys.length
  }
  const m = G.__main
  const p = (m && m.player) || null
  out.player = p ? { x: p.x, y: p.y, w: p.width, h: p.height, touched: !!p.touched } : null
  const probe = G.__autoTestProbe || G.__probe || null
  out.probe = probe ? {
    installed: !!probe.installed,
    count: probe.count | 0,
    lastTouch: probe.touches && probe.touches.length ? probe.touches[probe.touches.length - 1] : null
  } : null
  return JSON.stringify(out)
})()`

// 渲染探针：用 requestAnimationFrame（或 16ms 定时器）统计真实渲染帧率。
// 不依赖游戏是否暴露 databus.frame，因此对任何玩法都能给出 FPS。
const INSTALL_RENDER_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const root = G || (typeof globalThis !== 'undefined' ? globalThis : null)
  if (!root) return JSON.stringify({ ok: false, reason: 'no global' })
  const R = root.__autoTestRender || (root.__autoTestRender = {
    installed: false, frames: 0, fps: 0, startedAt: Date.now(), lastAt: 0
  })
  if (R.installed) return JSON.stringify({ ok: true, installed: true, frames: R.frames, fps: R.fps })
  R.installed = true
  const schedule = (fn) => {
    try {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn)
      else setTimeout(() => fn(Date.now()), 16)
    } catch (e) {
      setTimeout(() => fn(Date.now()), 16)
    }
  }
  const tick = (ts) => {
    try {
      R.frames += 1
      const now = (typeof ts === 'number') ? ts : Date.now()
      if (R.lastAt) {
        const dt = now - R.lastAt
        if (dt > 0 && dt < 2000) {
          const inst = 1000 / dt
          R.fps = R.fps ? R.fps * 0.9 + inst * 0.1 : inst
        }
      }
      R.lastAt = now
    } catch (e) {}
    schedule(tick)
  }
  schedule(tick)
  return JSON.stringify({ ok: true, installed: true, frames: 0, fps: 0 })
})()`

const RENDER_STATS_EXPR = `(() => {
  const G = (typeof GameGlobal !== 'undefined') ? GameGlobal : null
  const R = (G && G.__autoTestRender) || (typeof globalThis !== 'undefined' ? globalThis.__autoTestRender : null)
  if (!R) return JSON.stringify({ installed: false, frames: null, fps: null })
  return JSON.stringify({
    installed: !!R.installed,
    frames: R.frames | 0,
    fps: Math.round((R.fps || 0) * 10) / 10,
    startedAt: R.startedAt || null
  })
})()`

// 读取 canvas 尺寸 / 页面内位置 / 像素密度
// 注意：canvas.width 可能是物理像素（Cocos 等自管 DPR 的引擎），游戏坐标统一取 CSS 逻辑尺寸；
// rect 的 x/y 缺失（引擎 shim 未实现原点）时 origin=false，触控校准走探针路径
// 画布逻辑尺寸优先取 wx.getSystemInfoSync()：不受 webview 几何读取影响（实测 2.02.2608080
// 上 canvas/rect 在部分布局下缺失或说谎——曾报 414×736 兜底值，实际 390×844 / dpr 3）
const LAYOUT_EXPR = `(() => {
  const out = { ok: false }
  let sys = null
  try { if (typeof wx !== 'undefined' && wx.getSystemInfoSync) sys = wx.getSystemInfoSync() } catch (e) {}
  const c = (typeof GameGlobal !== 'undefined' && GameGlobal.canvas) || (typeof canvas !== 'undefined' ? canvas : null)
  let rect = null
  try { if (c && c.getBoundingClientRect) rect = c.getBoundingClientRect() } catch (e) {}
  const rectW = rect && Number(rect.width) > 0 ? Number(rect.width) : null
  const rectH = rect && Number(rect.height) > 0 ? Number(rect.height) : null
  const dpr = (sys && sys.pixelRatio) || (typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 0) || 0
  // 尺寸优先级：getSystemInfoSync（窗口逻辑尺寸，最可靠）> rect（CSS 尺寸）> canvas.width/dpr（可能物理像素）
  const gameW = (sys && sys.windowWidth) || rectW || (c && Number(c.width) > 0 && dpr > 0 ? c.width / dpr : null)
  const gameH = (sys && sys.windowHeight) || rectH || (c && Number(c.height) > 0 && dpr > 0 ? c.height / dpr : null)
  let x = null, y = null
  if (rect) {
    x = rect.x != null ? Number(rect.x) : (rect.left != null ? Number(rect.left) : null)
    y = rect.y != null ? Number(rect.y) : (rect.top != null ? Number(rect.top) : null)
  }
  if (gameW && gameH) {
    out.ok = true
    out.gameW = gameW
    out.gameH = gameH
    out.dpr = dpr
    out.source = sys ? 'systemInfo' : 'canvas'
    out.rect = rect ? { x, y, width: Number(rect.width) || 0, height: Number(rect.height) || 0, origin: x != null && isFinite(x) && isFinite(y) } : null
  }
  return JSON.stringify(out)
})()`

class GameDriver {
  constructor(opts = {}) {
    this.port = opts.port || Number(process.env.MINIGAME_CDP_PORT) || 9222
    // 产物目录优先级：attach 显式指定 > 环境变量 > 被测工程下 .wx-autotest/ > 包目录（或 node_modules 时的 cwd）
    this.explicitArtifactsDir = opts.artifactsDir ? path.resolve(opts.artifactsDir) : null
    this.artifactsDir =
      this.explicitArtifactsDir ||
      process.env.MINIGAME_ARTIFACTS_DIR ||
      path.join(/[\\/]node_modules[\\/]/.test(__dirname) ? process.cwd() : path.join(__dirname, '..'), 'artifacts')
    this.projectRoot = null // attach 时从开发者工具工程窗口解析，或由调用方显式传入
    this.client = null
    this._layout = null
    this._offset = null
    this._transform = null // {mx,my,tx,ty}: page = m·game + t（仿射映射，校准时测得）
    this.pendingReloadAt = null // 最近一次往被测工程里写产物的时间；settle() 据此等待页面重载
  }

  // 游戏坐标 → 页面坐标（仿射）。校准完成前等同恒等映射
  gameToPage(gx, gy) {
    const t = this._transform
    if (!t) return { x: gx, y: gy }
    return { x: t.mx * gx + t.tx, y: t.my * gy + t.ty }
  }

  // attach 后调用：优先级 explicitArtifactsDir > MINIGAME_ARTIFACTS_DIR > <被测工程>/.wx-autotest/ > 构造时默认
  // 工程根目录来源：attach 参数 > 开发者工具工程窗口解析 > MINIGAME_PROJECT_ROOT 环境变量
  applyArtifactsPolicy(projectRoot) {
    this.projectRoot = projectRoot || this.projectRoot || null
    if (this.explicitArtifactsDir || process.env.MINIGAME_ARTIFACTS_DIR) return
    const root =
      this.projectRoot || (this.client && this.client.projectPath) || process.env.MINIGAME_PROJECT_ROOT || null
    if (!root || !fs.existsSync(root)) return
    this.projectRoot = root // 解析结果回写，attach 返回里可见
    const dir = path.join(root, ARTIFACTS_SUBDIR)
    if (this.artifactsDir === dir) return
    this.artifactsDir = dir
    try { fs.mkdirSync(dir, { recursive: true }) } catch (e) {}
    ensureGitIgnore(root)
  }

  get cdp() {
    if (!this.client) throw new Error('驱动层未连接，请先调用 attach')
    return this.client
  }

  get connected() {
    return !!(this.client && !this.client.closed)
  }

  // 转发 CDP 事件：exception / consoleError
  on(event, fn) {
    this.cdp.on(event, fn)
    return this
  }

  async attach({
    calibrate = true,
    installProbe = true,
    installRender = true,
    contextExpr = null,
    calibratePoint = null,
    projectRoot = null
  } = {}) {
    await this.close()
    // 已识别过被测工程后，重新附着只认该工程的渲染页，避免工程重启期间附着到别的游戏窗口
    this.client = await CdpClient.attach({ port: this.port, contextExpr, projectRoot: this.projectRoot || projectRoot || null })
    await this.client.init({ contextExpr })
    this.applyArtifactsPolicy(projectRoot)
    if (installProbe) await this.installProbe().catch(() => null)
    if (installRender) await this.installRender().catch(() => null)
    if (calibrate) {
      await this.calibrate(calibratePoint ? { point: calibratePoint } : {}).catch(() => null)
    }
    return this
  }

  async close() {
    if (this.client) {
      this.client.close()
      this.client = null
    }
    this._layout = null
    this._offset = null
    this._transform = null
    this._calibration = null
  }

  async eval(expression) {
    return this.cdp.evaluate(expression)
  }

  // ---------- 运行时探针 ----------
  async installProbe() {
    const raw = await this.eval(INSTALL_PROBE_EXPR)
    return raw ? JSON.parse(raw) : { ok: false }
  }

  // 渲染探针：安装后可用 renderStats() 读真实 FPS，不依赖游戏自身帧号
  async installRender() {
    const raw = await this.eval(INSTALL_RENDER_EXPR)
    return parseMaybeJSON(raw) || { ok: false }
  }

  async renderStats() {
    let raw = null
    try {
      raw = await this.eval(RENDER_STATS_EXPR)
    } catch (e) {
      return { installed: false, frames: null, fps: null, error: e.message }
    }
    return parseMaybeJSON(raw) || { installed: false, frames: null, fps: null }
  }

  // ---------- 触控映射校准（仿射：page = m·game + t） ----------
  // 实测（开发者工具 2.02.2608080）：部分 gamePage 布局下 canvas 的 getBoundingClientRect
  // 会给出错误原点（报 (0,0)，真实画布在页面 ~(857,89) 处），且页面相对游戏坐标存在 ~0.94
  // 的缩放——纯「偏移」模型在这些场景下所有点击都会偏出画布（曾实测传 (350,72) 游戏收到
  // (-507,-17)）。探针回传的 clientX/clientY 即游戏坐标，是唯一可信的地面真值。策略：
  //   1) attach 时用 rect 做零触摸先验，标记 rect-unverified
  //   2) 第一次真实触摸时自动校验：探针回传与目标一致 → verified；
  //      偏差超容差 → 补一个采样点逐轴拟合仿射，并按新映射重派发本次触摸（自动纠错）
  //   3) rect 不可用（origin=false）时 attach 即双点探针拟合
  //   4) 探针完全无回传 → 兜底偏移（旧行为），结果里标注未校准
  async calibrate({ x, y, mode = 'auto', point = null, settleMs = 200 } = {}) {
    // 重新校准前清空旧映射，避免视口变化后沿用失效坐标
    this._offset = null
    this._transform = null
    // 探针可能因页面重载丢失：先幂等重装（已装则无操作）
    await this.installProbe().catch(() => null)
    let raw = null
    try {
      raw = JSON.parse(await this.eval(LAYOUT_EXPR))
    } catch (e) {
      raw = null
    }
    const gw = (raw && raw.gameW) || 414
    const gh = (raw && raw.gameH) || 736

    const setMap = (mx, my, tx, ty, meta) => {
      this._transform = { mx, my, tx, ty }
      this._offset = { x: tx, y: ty }
      this._layout = null
      this._calibration = { calibrated: true, scale: { x: mx, y: my }, offset: { x: tx, y: ty }, ...meta }
      return this._calibration
    }

    // 显式点按校准（calibratePoint / x,y）：单样本，偏移模型（m=1）
    if (x !== undefined && y !== undefined) {
      const s = await this._probeTap(x, y, settleMs)
      if (s) return setMap(1, 1, x - s.client.x, y - s.client.y, { source: 'tap', samples: [s] })
      return this._fallbackCalibration('指定点未获得探针回传')
    }
    if (point && isFinite(point.x) && isFinite(point.y)) {
      const s = await this._probeTap(point.x, point.y, settleMs)
      if (s) return setMap(1, 1, point.x - s.client.x, point.y - s.client.y, { source: 'tap', samples: [s] })
      return this._fallbackCalibration('指定点未获得探针回传')
    }

    // rect 先验（默认）：零触摸；首次真实触摸时再校验（见 _healMapping）
    // mode='probe' 时跳过先验，强制走探针拟合
    if (raw && raw.rect && raw.rect.origin !== false && mode !== 'tap' && mode !== 'probe') {
      return setMap(1, 1, raw.rect.x, raw.rect.y, {
        source: 'rect-unverified',
        rect: raw.rect,
        note: '由 canvas 页面矩形推导（未验证）；第一次触摸时会用探针回传自动校验，偏差超容差将自动拟合仿射映射并重派发'
      })
    }

    // rect 不可用 / 显式 probe：多锚点探针拟合仿射
    const anchors = [
      { x: gw * 0.35, y: gh * 0.35 },
      { x: gw * 0.65, y: gh * 0.65 },
      { x: gw * 0.3, y: gh * 0.7 }
    ]
    let first = null
    for (const a of anchors) {
      const s = await this._probeTap(a.x, a.y, settleMs)
      if (!s) continue
      if (!first) {
        first = s
        continue
      }
      const fit = fitAffine(first, s)
      if (fit) {
        return setMap(fit.mx, fit.my, fit.tx, fit.ty, {
          source: 'probe-affine',
          samples: [first, s],
          note: mode === 'probe' ? '手动触发的探针拟合' : 'rect 原点不可用，探针拟合仿射映射'
        })
      }
    }
    if (first) {
      // 只有一个有效样本：不足以拟合（偏移模型在 scale≠1 时有害），保持未校准
      this._transform = null
      this._offset = null
      this._calibration = {
        source: 'heal-failed',
        calibrated: false,
        samples: [first],
        note: '探针只有单点回传，不足以拟合仿射。请用 wxgame_calibrate {action:"set", samples:[…]} 提供两组以上 (page, client) 实测样本'
      }
      this._layout = null
      return this._calibration
    }
    return this._fallbackCalibration('探针无回传（已重装探针后仍无响应）')
  }

  _fallbackCalibration(note) {
    this._transform = { mx: 1, my: 1, tx: FALLBACK_OFFSET.x, ty: FALLBACK_OFFSET.y }
    this._offset = { ...FALLBACK_OFFSET }
    this._calibration = {
      source: 'fallback',
      calibrated: false,
      scale: { x: 1, y: 1 },
      offset: { ...FALLBACK_OFFSET },
      note: note + '，暂按恒等映射（假设画布铺满页面）。可用 wxgame_calibrate {action:"probe"} 重试，或 {action:"set"} 用外部实测样本手动设定'
    }
    this._layout = null
    return this._calibration
  }

  // 手动设定仿射映射（外部实测样本拟合或直接给 m/t）；reset 清除后下次触摸重新自动校准
  setTransform({ mx, my, tx, ty }, meta = {}) {
    if (![mx, my, tx, ty].every((v) => isFinite(v))) throw new Error('仿射参数必须是有限数字')
    this._transform = { mx, my, tx, ty }
    this._offset = { x: tx, y: ty }
    this._layout = null
    this._calibration = {
      calibrated: true,
      source: meta.source || 'manual',
      scale: { x: mx, y: my },
      offset: { x: tx, y: ty },
      ...meta
    }
    return this._calibration
  }

  resetCalibration() {
    this._transform = null
    this._offset = null
    this._calibration = null
    this._layout = null
    return { ok: true, reset: true }
  }

  // 首次动作前自动确保已校准；rect 先验不产生触摸，可安全地隐式调用
  async ensureCalibrated(opts = {}) {
    if (this._calibration && !opts.force) return this._calibration
    return this.calibrate(opts)
  }

  // ---------- 探针采样与自动纠错 ----------
  // 派发一次点按并等待探针回传：返回 {page, client} 采样；无回传返回 null
  async _probeTap(pageX, pageY, settleMs = 200, opts) {
    const before = await this.state().catch(() => null)
    const baseCount = (before && before.probe && before.probe.count) || 0
    await this.cdp.tap(pageX, pageY, opts)
    await sleep(settleMs)
    const after = await this.state().catch(() => null)
    const probe = after && after.probe
    if (!probe || !probe.lastTouch || (probe.count || 0) <= baseCount) return null
    return { page: { x: pageX, y: pageY }, client: { x: probe.lastTouch.x, y: probe.lastTouch.y } }
  }

  // 用一次派发结果校验/纠错映射。s1 为该次派发的采样（可为 null），gx/gy 为期望游戏坐标。
  // 返回：'ok'（本次已正确）| 'refit'（已拟合仿射，需重派发）| 'offset'（退化为偏移，需重派发）
  //      | false（探针无回传，不再重试）
  async _healMapping(s1, gx, gy, settleMs = 200) {
    if (!s1) {
      // 探针无回传：可能页面重载后探针丢了，先重装一次再判定
      await this.installProbe().catch(() => null)
      if (this._calibration) this._calibration.source = 'rect-noecho'
      return false
    }
    const L = await this.layout()
    const tol = Math.max(6, Math.max(L.gameW, L.gameH) * 0.02)
    const dx = s1.client.x - gx
    const dy = s1.client.y - gy
    if (Math.abs(dx) <= tol && Math.abs(dy) <= tol) {
      this._calibration.source = 'rect-verified'
      this._calibration.verified = true
      this._calibration.error = { x: Math.round(dx * 10) / 10, y: Math.round(dy * 10) / 10 }
      return 'ok'
    }
    // rect 先验与实际不符：补采样点（两轴都拉开差异）后拟合，最多三个候选位
    const anchors = [
      { x: s1.page.x >= 260 ? s1.page.x - 200 : s1.page.x + 200, y: s1.page.y >= 260 ? s1.page.y - 200 : s1.page.y + 200 },
      { x: Math.max(30, s1.page.x - 120), y: Math.max(30, s1.page.y + 150) },
      { x: Math.max(30, s1.page.x + 150), y: Math.max(30, s1.page.y - 120) }
    ]
    for (const p2 of anchors) {
      const s2 = await this._probeTap(Math.max(20, p2.x), Math.max(20, p2.y), settleMs)
      if (!s2) continue
      const fit = fitAffine(s1, s2)
      if (!fit) continue
      this._transform = { ...fit }
      this._offset = { x: fit.tx, y: fit.ty }
      this._layout = null
      this._calibration = {
        calibrated: true,
        source: 'probe-affine',
        scale: { x: Math.round(fit.mx * 1000) / 1000, y: Math.round(fit.my * 1000) / 1000 },
        offset: { x: Math.round(fit.tx), y: Math.round(fit.ty) },
        samples: [s1, s2],
        note: 'rect 先验与实际不符，已按探针采样拟合仿射映射（page = m·game + t）'
      }
      return 'refit'
    }
    // 拟合失败：绝不退化为「单样本偏移」——scale≠1 时 tx 会大到把所有点击推出屏幕
    // （实测退化路径算出 ~826 的偏移）。保持先验映射并明确报未校准，引导手动校准。
    this._calibration = {
      ...(this._calibration || {}),
      source: 'heal-failed',
      calibrated: false,
      samples: [s1],
      note: '仿射拟合失败（探针回传差异过小或无回传），已保持原映射未纠正。请用 wxgame_calibrate {action:"probe"} 重试，或用外部实测样本 {action:"set", samples:[…]} 手动设定'
    }
    return 'failed'
  }

  // drag/longPress 首次派发前的映射纠错（用画布中心做一次探测，不重派发探测点）
  async ensureTapMapping() {
    if (!this._calibration) await this.ensureCalibrated()
    if (!this._calibration || this._calibration.source !== 'rect-unverified') return
    const L = await this.layout()
    const p = this.gameToPage(L.gameW / 2, L.gameH / 2)
    const s1 = await this._probeTap(p.x, p.y)
    await this._healMapping(s1, L.gameW / 2, L.gameH / 2)
  }

  // ---------- 布局 ----------
  async layout({ refresh = false } = {}) {
    if (this._layout && !refresh) return this._layout
    let raw = null
    try {
      raw = JSON.parse(await this.eval(LAYOUT_EXPR))
    } catch (e) {
      raw = null
    }
    // 偏移可能是「rect 无原点」路径留下的 {x:undefined}：非有限值一律回退兜底，避免 NaN 坐标
    let offset = this._offset || FALLBACK_OFFSET
    if (!isFinite(offset.x) || !isFinite(offset.y)) offset = FALLBACK_OFFSET
    const t = this._transform || { mx: 1, my: 1, tx: offset.x, ty: offset.y }
    this._layout = {
      gameW: (raw && raw.gameW) || 414,
      gameH: (raw && raw.gameH) || 736,
      dpr: (raw && raw.dpr) || FALLBACK_DPR,
      // offsetX/Y 是仿射的平移分量；有缩放时（scaleX/Y ≠ 1）不能直接「加」使用，统一走 gameToPage
      offsetX: t.tx,
      offsetY: t.ty,
      scaleX: Math.round(t.mx * 1000) / 1000,
      scaleY: Math.round(t.my * 1000) / 1000,
      canvasRect: raw && raw.rect
    }
    return this._layout
  }

  // ---------- 截图 ----------
  async screenshot(opts = {}) {
    const buf = await this.cdp.screenshot({ clip: opts.clip })
    const out = opts.scale && opts.scale !== 1 ? resizePng(buf, opts.scale) : buf
    if (opts.file) this.saveArtifact(opts.file, out)
    return out
  }

  // 按游戏坐标截取模板（clip 用的是页面 CSS 坐标，和游戏坐标一致）
  async captureTemplate(region, file) {
    return this.screenshot({ clip: region, file })
  }

  // ---------- 触摸 ----------
  async tap(cssX, cssY, opts) {
    await this.cdp.tap(cssX, cssY, opts)
  }

  async drag(from, to, opts) {
    await this.cdp.drag(from, to, opts)
  }

  // 游戏坐标点击/拖拽/长按：经仿射映射转页面坐标派发。
  // rect 先验未验证时，第一次 tap 顺带校验：探针回传与目标不符会自动拟合仿射并重派发本次点击
  async tapGame(gx, gy, opts) {
    await this.ensureCalibrated()
    const p = this.gameToPage(gx, gy)
    if (!this._calibration || this._calibration.source !== 'rect-unverified') {
      await this.tap(p.x, p.y, opts)
      return
    }
    const s1 = await this._probeTap(p.x, p.y, 200, opts)
    const healed = await this._healMapping(s1, gx, gy)
    if (healed === 'refit') {
      const p2 = this.gameToPage(gx, gy)
      await this.tap(p2.x, p2.y, opts)
    }
    // 'ok'：本次点按已正确；'failed'/false：保持原映射，不再重派发（避免错上加错）
  }

  async dragGame(from, to, opts) {
    await this.ensureCalibrated()
    if (this._calibration && this._calibration.source === 'rect-unverified') await this.ensureTapMapping()
    const f = this.gameToPage(from.x, from.y)
    const t = this.gameToPage(to.x, to.y)
    await this.drag(f, t, opts)
  }

  async longPressGame(gx, gy, opts = {}) {
    await this.ensureCalibrated()
    if (this._calibration && this._calibration.source === 'rect-unverified') await this.ensureTapMapping()
    const p = this.gameToPage(gx, gy)
    await this.cdp.longPress(p.x, p.y, opts)
  }

  // ---------- 状态 ----------
  // 无参时返回通用状态；传入表达式时按表达式求值（JSON 字符串会自动解析）
  async state(expr) {
    const raw = await this.eval(expr || STATE_EXPR)
    return parseMaybeJSON(raw)
  }

  // ---------- 找图 ----------
  // 返回的 x/y/w/h 均为游戏坐标（与截图坐标一致）；scales 支持多尺度模板重试
  async findImage(template, opts = {}) {
    const tpl = Buffer.isBuffer(template) ? template : fs.readFileSync(template)
    const shot = opts.screen || (await this.screenshot())
    const L = await this.layout()
    const found = findTemplate(shot, tpl, { dpr: opts.dpr || L.dpr, scales: opts.scales })
    const threshold = opts.threshold === undefined ? null : opts.threshold
    return {
      ...found,
      centerX: found.x + found.w / 2,
      centerY: found.y + found.h / 2,
      matched: threshold === null ? found.score > 0.9 : found.score >= threshold
    }
  }

  // ---------- 断言 / 等待 ----------
  async assertState(expr, message) {
    const ok = await this.eval(expr)
    if (ok !== true) throw new Error('状态断言失败: ' + (message || expr))
    return true
  }

  // 轮询等待表达式返回 true，超时抛错
  // reprobe：游戏刚重启时执行上下文会重建，附着那一刻选中的可能还是适配层上下文；
  // 每次轮询重新挑选游戏上下文，避免一直在旧上下文里等不到游戏状态
  async waitForExpr(expr, { timeout = 5000, interval = 100, reprobe = false } = {}) {
    const deadline = Date.now() + timeout
    let lastError = null
    for (;;) {
      try {
        if ((await this.eval(expr)) === true) return true
        lastError = null
      } catch (e) {
        lastError = e // 状态读取失败（如正在重启）时继续轮询
      }
      if (reprobe) await this.cdp._probeGameContext().catch(() => null)
      if (Date.now() >= deadline) {
        throw new Error('等待超时: ' + expr + (lastError ? '（' + lastError.message + '）' : ''))
      }
      await sleep(interval)
    }
  }

  // ---------- 工具 ----------
  // 解析写入路径并做保护：相对路径禁止 ..，绝对路径需显式开关
  artifactPath(name) {
    return safeWritePath(name, this.artifactsDir)
  }

  saveArtifact(name, buf) {
    const file = this.artifactPath(name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, buf)
    this.noteProjectWrite(file)
    return file
  }

  // 记录「刚往被测工程目录里写了文件」。开发者工具监听工程目录，任何写入都会触发重新编译，
  // 页面约 1.5 秒后重载：之后必须先 settle() 等页面回来
  noteProjectWrite(file) {
    const root = this.projectRoot
    if (root && file && path.resolve(file).startsWith(path.resolve(root) + path.sep)) this.pendingReloadAt = Date.now()
    return this
  }

  // 等待写入引发的重新编译结束：页面存活后重新挑选游戏上下文并重装探针（重载后执行上下文是全新的）。
  // 返回 true 表示确实等待过一次重载
  async settle() {
    if (!this.pendingReloadAt) return false
    const wait = 2600 - (Date.now() - this.pendingReloadAt)
    if (wait > 0) await sleep(wait)
    this.pendingReloadAt = null
    if (!this.connected) return true // 连接已断：交给调用方重新 attach
    this._layout = null
    let alive = false
    for (let i = 0; i < 24 && !alive; i++) {
      await this.cdp._probeGameContext().catch(() => null)
      alive = await this.eval('1').then((v) => v === 1, () => false)
      if (!alive) await sleep(500)
    }
    if (alive) {
      await this.installProbe().catch(() => null)
      await this.installRender().catch(() => null)
    }
    return true
  }

  screenHash(pngBuf) {
    return aHash(pngBuf)
  }
}

// 写入路径保护：产物只能落在 artifacts 目录内；相对路径不能包含 ..
// 绝对路径默认拒绝，需显式设置环境变量 MINIGAME_ALLOW_ABS_PATH=1 才允许
function safeWritePath(name, baseDir) {
  if (typeof name !== 'string' || !name) throw new Error('写入文件名不能为空')
  if (path.isAbsolute(name)) {
    if (process.env.MINIGAME_ALLOW_ABS_PATH !== '1') {
      throw new Error(
        `不允许写入绝对路径 ${name}：请改用相对 artifacts 目录的文件名，或设置环境变量 MINIGAME_ALLOW_ABS_PATH=1 显式开启`
      )
    }
    return name
  }
  if (name.split(/[\\/]+/).includes('..')) throw new Error('相对路径不能包含 ..: ' + name)
  return path.join(baseDir, name)
}

function parseMaybeJSON(value) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch (e) {
    return value
  }
}

module.exports = { GameDriver, sleep, FALLBACK_OFFSET, parseMaybeJSON, safeWritePath, fitAffine }
