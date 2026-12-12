#!/usr/bin/env node
// 微信小游戏自动化测试 MCP 服务（stdio）
// 依赖：ws（CDP）、pngjs（图像匹配）；协议层手写 JSON-RPC，零额外依赖
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { GameDriver, sleep, safeWritePath, fitAffine } = require('./lib/driver')
const { waitForTarget } = require('./lib/cdp')
const { decode, stitchPngs } = require('./lib/matcher')
const { runAutoplay } = require('./lib/autoplay')
const { Tracer } = require('./lib/tracer')
const { SourceResolver } = require('./lib/sourcemap')
const { CoverageCollector } = require('./lib/coverage')
const { runExplore, replayActions, getLastGraph } = require('./lib/explore')
const { writeReport, analyzeRun } = require('./lib/report')
const { PerfSampler, baselinePath, loadBaseline, saveBaseline, comparePerf, setCpuThrottle, getCpuThrottle, profileCpu } = require('./lib/perf')
const { analyzeImage } = require('./lib/vision')
const { runSession } = require('./lib/pipeline')
const { diffPng } = require('./lib/diff')
const { NetworkMonitor } = require('./lib/network')
const { InvariantEngine, BUILTIN } = require('./lib/invariants')
const stategraph = require('./lib/stategraph')
const { runFuzz } = require('./lib/fuzz')
const { runSoak } = require('./lib/soak')
const lifecycle = require('./lib/lifecycle')
const { runPreflight } = require('./lib/preflight')
const checkpoint = require('./lib/checkpoint')
const emulate = require('./lib/emulate')
const screencast = require('./lib/screencast')
const inject = require('./lib/inject')
const archive = require('./lib/archive')
const { runSteps } = require('./lib/run')
const behavior = require('./lib/behavior')
const design = require('./lib/design')
const { measureFrames } = require('./lib/frame-stats')
const nodes = require('./lib/nodes')
const record = require('./lib/record')
const { exportMinigametest, saveExport } = require('./lib/export-test')
const PROMPTS = require('./lib/prompts')

const SERVER_NAME = 'wechat-minigame-autotest'
const SERVER_VERSION = '2.4.0'
// 被安装进 node_modules（npx / npm i）时包目录不可靠，产物改写到当前工作目录
const TOOL_DIR = /[\\/]node_modules[\\/]/.test(__dirname) ? process.cwd() : __dirname

// ---------- 单例驱动与运行时分析器 ----------
let driver = null
let tracer = null
let resolver = null
let coverage = null
let lastRun = null
let lastPerf = null
let visualFindings = []
let networkMonitor = null
let invariants = new InvariantEngine()

function resetAnalyzers() {
  try {
    if (resolver) resolver.dispose()
  } catch (e) {
    // 忽略
  }
  tracer = null
  resolver = null
  coverage = null
  lastPerf = null
  visualFindings = []
  networkMonitor = null
  invariants = new InvariantEngine()
}

// 诊断类工具没有先跑 autoplay/explore 时，也保证 lastRun 可用，便于并入报告
function ensureLastRun(mode) {
  if (!lastRun) {
    lastRun = {
      run: {
        at: new Date().toISOString(),
        mode: mode || 'diagnostic',
        durationMs: 0,
        anomalies: [],
        anomalyCount: 0,
        anomalyKinds: []
      },
      anomalies: [],
      trace: [],
      coverage: null,
      perf: null
    }
  }
  return lastRun
}

function mergeAnomalies(list) {
  if (!list || !list.length) return 0
  const lr = ensureLastRun('diagnostic')
  const keyOf = (a) => [a.kind, a.message || a.brief || '', a.url || ''].join('|')
  const seen = new Set(lr.anomalies.map(keyOf))
  let added = 0
  for (const a of list) {
    const k = keyOf(a)
    if (seen.has(k)) continue
    seen.add(k)
    lr.anomalies.push(a)
    added += 1
  }
  lr.run.anomalies = lr.anomalies
  lr.run.anomalyCount = lr.anomalies.length
  lr.run.anomalyKinds = [...new Set(lr.anomalies.map((a) => a.kind))]
  return added
}

// 把诊断结果挂到最近一次运行，报告与 JUnit 会自动带出
function attachSection(key, value, anomalies) {
  const lr = ensureLastRun(value && value.mode ? value.mode : 'diagnostic')
  lr.run[key] = value
  if (anomalies && anomalies.length) mergeAnomalies(anomalies)
  return lr
}

function appendLifecycle(item) {
  const lr = ensureLastRun('lifecycle')
  const list = Array.isArray(lr.run.lifecycle) ? lr.run.lifecycle : []
  list.push(item)
  lr.run.lifecycle = list
  if (item.anomalies && item.anomalies.length) mergeAnomalies(item.anomalies)
  return lr
}

async function ensureNetwork(d) {
  if (!networkMonitor) {
    networkMonitor = new NetworkMonitor(d)
    await networkMonitor.start()
  }
  return networkMonitor
}

function getInvariants() {
  if (!invariants) invariants = new InvariantEngine()
  return invariants
}

async function getResolver(d) {
  if (!resolver || resolver.client !== d.cdp) {
    resolver = new SourceResolver(d.cdp, {})
    await resolver.start().catch(() => null)
  }
  return resolver
}

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

// 性能基线路径与内容（CI / 报告共用）
function baselineFor(d) {
  const artifactsDir =
    (d && d.artifactsDir) || process.env.MINIGAME_ARTIFACTS_DIR || path.join(TOOL_DIR, 'artifacts')
  const file = baselinePath(artifactsDir)
  return { file, baseline: loadBaseline(file) }
}

// 视觉判定结果：始终留档；error 级别并入最近一次运行的异常，参与报告与 CI 判定
function recordVisual(list) {
  if (!list || !list.length) return
  if (!lastRun) {
    visualFindings.push(...list)
    return
  }
  if (!lastRun.visual) lastRun.visual = []
  lastRun.visual.push(...list)
  visualFindings.push(...list)
  for (const v of list) {
    if (v.severity !== 'error') continue
    lastRun.anomalies.push({
      at: v.at || new Date().toISOString(),
      t: Date.now(),
      kind: 'visual_issue',
      brief: v.title,
      message: `${v.title}：${v.detail || ''}`,
      severity: 'error',
      source: v.source || 'vision',
      region: v.region || null,
      screenshot: v.screenshot || null
    })
  }
  const run = lastRun.run
  if (run) {
    run.anomalyCount = lastRun.anomalies.length
    run.anomalyKinds = [...new Set(lastRun.anomalies.map((a) => a.kind))]
  }
}

async function ensureDriver(args = {}) {
  if (!driver) driver = new GameDriver({})
  // 上一次往被测工程里写产物会触发开发者工具重新编译：等页面重载完成再继续，否则后续操作落在空白页上
  await driver.settle()
  if (!driver.connected) {
    // 隐式附着不校准、不产生任何触摸：避免只读工具首次调用时误点开始/广告/购买
    await driver.attach({
      calibrate: args.calibrate === true,
      contextExpr: args.contextExpr,
      installRender: true,
      projectRoot: args.projectRoot || null
    })
  }
  return driver
}

function resolvePath(p) {
  if (!p) return p
  if (path.isAbsolute(p)) return p
  // artifacts 里的产物（录屏、网络录制、截图、检查点）用相对文件名直接读取，不再要求写全路径
  const candidates = [path.resolve(artifactsDirOf(), p), path.resolve(process.cwd(), p), path.resolve(TOOL_DIR, p)]
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  throw new Error('找不到文件: ' + p + '（相对路径会依次尝试产物目录、当前目录与工具目录）')
}

// 回传统一用紧凑 JSON：两格缩进会让同样的内容多占 50% 以上 token；缩进格式只用于落盘文件
function jsonText(obj) {
  return { type: 'text', text: JSON.stringify(obj) }
}

// 节点点击：取中心坐标点下；responsible=false（被遮挡/无监听）默认拒绝并说明拦截者
async function tapNode(d, node, args, flat) {
  const target = nodes.tapTarget(node)
  let hit = null
  if (flat) hit = nodes.hitTest(flat, target.x, target.y)
  if (node.responsible === false && args.force !== true) {
    const err = new Error(
      '节点 ' + node.path + ' 事件不可触达（不可见或被上层拦截），预测点击不生效。传 force:true 强制点击。'
    )
    err.detail = { node: nodes.compactNode(node), hitTest: hit }
    throw err
  }
  await d.tapGame(target.x, target.y, { holdMs: args.holdMs })
  const out = {
    ok: true,
    x: target.x,
    y: target.y,
    node: nodes.compactNode(node),
    predictedHit: hit ? hit.hit : null
  }
  if (node.responsible === false) out.note = 'force 点击（节点不可触达）'
  return { content: [jsonText(out)], structuredContent: out }
}

// 大结果裁剪：summaryOnly 时去掉 trace/异常明细，只保留判定所需字段，降低上下文占用
function compactRunSummary(s) {
  if (!s || typeof s !== 'object') return s
  const out = { ...s }
  delete out.trace
  // 异常只留前 5 条的 kind + 摘要：足够判断是否需要深入，明细看 detailFile
  const anomalies = Array.isArray(out.anomalies) ? out.anomalies : []
  out.anomalyPreview = anomalies.slice(0, 5).map((a) => ({ kind: a.kind, brief: a.brief || a.message || '' }))
  delete out.anomalies
  if (Array.isArray(out.warnings)) out.warnings = out.warnings.slice(0, 10)
  if (out.coverageDelta && Array.isArray(out.coverageDelta.cells)) {
    const { cells, ...rest } = out.coverageDelta
    out.coverageDelta = { ...rest, cellCount: cells.length }
  }
  if (out.stateGraph && Array.isArray(out.stateGraph.topTransitions)) {
    const { topTransitions, ...rest } = out.stateGraph
    out.stateGraph = { ...rest, topTransitions: topTransitions.slice(0, 10), transitionCount: topTransitions.length }
  }
  for (const k of Object.keys(out)) {
    const v = out[k]
    if (Array.isArray(v) && v.length > 20 && k !== 'warnings') out[k] = v.slice(0, 20)
  }
  return out
}

// 完整结果落盘，回传摘要；summaryOnly:false 时回传完整结果
async function trimRun(args, summary, label, extra = {}) {
  if (args.summaryOnly === false || !summary) return summary
  let detailFile = null
  try {
    const full = extra && Object.keys(extra).length ? { ...summary, ...extra } : summary
    detailFile = driver.saveArtifact(`traces/${label}-${stamp()}.json`, Buffer.from(JSON.stringify(full, null, 2)))
  } catch (e) {
    // 落盘失败不影响结果返回
  }
  const out = compactRunSummary(summary)
  out.summaryOnly = true
  out.detailFile = detailFile
  return out
}

// 录屏关键帧内联：默认只在有异常时内联 1 张（异常时刻），避免多张图占满上下文
function inlineKeyframeCount(args, summary) {
  if (!summary || !summary.screencast) return 0
  if (args.inlineKeyframes != null) return Math.max(0, Number(args.inlineKeyframes) || 0)
  return summary.anomalyCount > 0 ? 1 : 0
}
function screencastImages(res, count) {
  const frames = (res && res.screencast && res.screencast.keyframes) || []
  return frames.slice(0, count).map((f) => {
    let data = ''
    try {
      data = fs.readFileSync(f.file).toString('base64')
    } catch (e) {
      // 读不到帧文件时跳过
    }
    return data ? { type: 'image', data, mimeType: 'image/jpeg' } : null
  }).filter(Boolean)
}

// 玩法参数：autoplay / explore / ci 共用。最近一次传入的配置会被记住，ci 不传时自动继承
const GAMEPLAY_KEYS = [
  'stateExpr',
  'gameOverExpr',
  'playerExpr',
  'actionProfile',
  'dragFrom',
  'swipeChance',
  'longPressChance',
  'restartX',
  'restartY'
]
let lastGameplay = {}
function pickGameplay(args) {
  const out = {}
  for (const k of GAMEPLAY_KEYS) {
    if (args[k] !== undefined && args[k] !== null && args[k] !== '') out[k] = args[k]
  }
  return out
}
function rememberGameplay(args) {
  lastGameplay = { ...lastGameplay, ...pickGameplay(args) }
}
// ci 用：未传的玩法参数继承最近配置
function inheritGameplay(args) {
  lastGameplay = { ...lastGameplay, ...pickGameplay(args) }
  return lastGameplay
}
const GAMEPLAY_PARAMS = {
  stateExpr: { type: 'string', description: '状态表达式：返回对象作为游戏状态（无 databus 的游戏用）' },
  gameOverExpr: { type: 'string', description: '判断游戏结束的表达式（返回布尔）' },
  playerExpr: { type: 'string', description: '返回玩家位置 {x,y,w,h} 的表达式' },
  actionProfile: { type: 'string', enum: ['generic', 'shooter', 'match3', 'card', 'runner', 'idle'], description: '玩法画像，默认 generic' },
  dragFrom: { type: 'string', enum: ['player', 'cell', 'random'], description: '拖拽起点，默认按玩法画像' },
  swipeChance: { type: 'number', description: '滑动比例 0~1，默认按玩法画像' },
  longPressChance: { type: 'number', description: '长按比例 0~1，默认按玩法画像' },
  restartX: { type: 'number', description: '重开按钮 X（游戏坐标），默认画布中心' },
  restartY: { type: 'number', description: '重开按钮 Y（游戏坐标），默认画布高度 66%' }
}
// 录屏取证参数：autoplay / explore / ci 共用
const SCREENCAST_PARAMS = {
  screencast: {
    oneOf: [{ type: 'boolean' }, { type: 'object' }],
    description: '开启录屏取证：结束后只落盘关键帧，异常时刻的帧会标出。默认 false'
  },
  inlineKeyframes: { type: 'number', description: '录屏开启时内联的关键帧数量，默认有异常时 1 张' }
}

// 通用运行结果结构：客户端可据此做结构化裁剪
const SCHEMA_RUN = {
  type: 'object',
  properties: {
    mode: { type: 'string' },
    durationMs: { type: 'number' },
    anomalyCount: { type: 'number' },
    anomalyKinds: { type: 'array', items: { type: 'string' } },
    performance: { type: 'object', additionalProperties: true },
    summaryOnly: { type: 'boolean' },
    detailFile: { type: ['string', 'null'] }
  },
  required: ['mode'],
  additionalProperties: true
}
// 开放结构：只声明「这是个对象」，不约束字段，避免 outputSchema 膨胀
const SCHEMA_OBJ = { type: 'object', additionalProperties: true }

// ---------- 工具定义 ----------
const TOOLS = [
  {
    name: 'wxgame_attach',
    description:
      '附着到微信开发者工具里运行的小游戏渲染页（需已用 --remote-debugging-port=9222 启动）。触控映射自动校准：先用 canvas 矩形做零触摸先验，第一次真实触摸时用探针回传校验；偏差超容差会自动拟合仿射映射（page = m·game + t，实测部分布局存在 ~0.94 缩放与错误 rect 原点）并重派发本次触摸。',
    inputSchema: {
      type: 'object',
      properties: {
        port: { type: 'number', description: 'CDP 端口，默认 9222' },
        calibrate: { type: 'boolean', description: '是否校准触控偏移，默认 true（优先矩形推导，不点击）' },
        calibratePoint: {
          type: 'object',
          description: '可选校准点（游戏坐标），仅在需要探针点击校准时使用',
          properties: { x: { type: 'number' }, y: { type: 'number' } }
        },
        contextExpr: {
          type: 'string',
          description: '自定义游戏上下文评分表达式（返回数字分数），用于非 GameGlobal 架构的游戏'
        },
        projectRoot: {
          type: 'string',
          description: '被测工程根目录。默认从开发者工具工程窗口自动解析；解析不到时产物会回退写到包目录 artifacts/'
        },
        artifactsDir: {
          type: 'string',
          description: '产物目录（绝对路径或相对当前目录）。优先级：本参数 > MINIGAME_ARTIFACTS_DIR > <被测工程>/.wx-autotest/'
        }
      }
    },
    outputSchema: {
      type: 'object',
      properties: {
        attached: { type: 'boolean' },
        target: { type: 'string' },
        canvas: { type: 'string' },
        dpr: { type: 'number' },
        touchOffset: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
        projectRoot: { type: ['string', 'null'] },
        artifactsDir: { type: 'string' },
        state: { type: 'object', additionalProperties: true }
      },
      required: ['attached'],
      additionalProperties: true
    },
    handler: async (args) => {
      if (args.port) {
        if (driver) await driver.close()
        driver = new GameDriver({ port: args.port, artifactsDir: args.artifactsDir })
        resetAnalyzers()
      } else if (driver && args.artifactsDir) {
        driver.explicitArtifactsDir = path.resolve(args.artifactsDir)
        driver.artifactsDir = driver.explicitArtifactsDir
      }
      if (driver && args.projectRoot) driver.projectRoot = args.projectRoot
      const d = await ensureDriver({ ...args, calibrate: false })
      let calibration = null
      if (args.calibrate !== false) {
        calibration = await d.calibrate(args.calibratePoint ? { point: args.calibratePoint } : {})
      }
      const layout = await d.layout({ refresh: true })
      const state = await d.state()
      const out = {
        attached: true,
        target: d.cdp.target.url,
        canvas: `${layout.gameW}x${layout.gameH}`,
        dpr: layout.dpr,
        touchOffset: { x: layout.offsetX, y: layout.offsetY },
        calibration,
        context: typeof d.cdp.contextInfo === 'function' ? d.cdp.contextInfo() : null,
        projectRoot: d.projectRoot || null,
        artifactsDir: d.artifactsDir,
        state
      }
      return { content: [jsonText(out)], structuredContent: out }
    }
  },
  {
    name: 'wxgame_layout',
    description: '读取游戏画布尺寸、像素密度与触控坐标偏移。',
    inputSchema: {
      type: 'object',
      properties: { refresh: { type: 'boolean', description: '是否强制重新读取，默认 true' } }
    },
    outputSchema: {
      type: 'object',
      properties: {
        gameW: { type: 'number' },
        gameH: { type: 'number' },
        dpr: { type: 'number' },
        offsetX: { type: 'number' },
        offsetY: { type: 'number' },
        canvasRect: { type: ['object', 'null'], additionalProperties: true }
      },
      required: ['gameW', 'gameH'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const layout = await d.layout({ refresh: args.refresh !== false })
      return { content: [jsonText(layout)], structuredContent: layout }
    }
  },
  {
    name: 'wxgame_node_tree',
    description:
      '读取引擎节点树（对齐官方 MiniGameTest 的 engineTest 接入规范）。游戏自带 engineTest 直接读；Cocos/Laya/Egret/Pixi 未适配时自动注入运行时适配器（不改源码）。语义节点比截图找图更稳，responsible 字段可预判点击是否生效。',
    inputSchema: {
      type: 'object',
      properties: {
        depth: { type: 'number', description: '内联回传的树深度，默认 3（完整树始终落盘）' },
        includeInvisible: { type: 'boolean', description: '统计是否包含不可见节点，默认 true' },
        pixiExpr: { type: 'string', description: 'Pixi 游戏的应用实例或舞台表达式，如 "GameGlobal.app"；应用实例挂在全局时可不传' },
        save: { type: 'string', description: '落盘文件名（相对 artifacts 目录 nodes/，不能含 ..）' }
      }
    },
    outputSchema: {
      type: 'object',
      properties: {
        available: { type: 'boolean' },
        source: { type: ['string', 'null'], description: 'engine=引擎自带 | injected-<引擎>=运行时注入' },
        engine: { type: ['string', 'null'] },
        nodeCount: { type: 'number' },
        treeFile: { type: ['string', 'null'] }
      },
      required: ['available'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      // Pixi 应用实例不挂在全局时，由调用方用表达式指定，记在驱动上供后续节点查找/点击共用
      if (args.pixiExpr) d.pixiExpr = String(args.pixiExpr)
      const meta = await nodes.fetchTree(d)
      if (!meta.available) {
        const out = { available: false, reason: meta.reason, hint: '自研/旧引擎无 engineTest 时回退图像/状态通道（find_image / state）；Pixi 游戏可传 pixiExpr 指定应用实例（如 "GameGlobal.app"）' }
        return { content: [jsonText(out)], structuredContent: out }
      }
      const flat = nodes.flatten(meta.tree, { includeInvisible: args.includeInvisible !== false })
      const stats = nodes.treeStats(flat)
      const treeFile = nodes.saveTree(d, { ...meta, ...stats, savedAt: new Date().toISOString() }, meta.tree)
      const out = {
        available: true,
        source: meta.source,
        engine: meta.engine,
        ...stats,
        treeFile,
        tree: nodes.pruneTree(meta.tree, args.depth == null ? 3 : Math.max(0, Math.min(8, args.depth)))
      }
      return { content: [jsonText(out)], structuredContent: out }
    }
  },
  {
    name: 'wxgame_node_find',
    description:
      '按名称/类型/可见/可触达条件在节点树里找节点，返回带 centerX/centerY 的匹配列表（可直接作为 tap 坐标，或 wxgame_run 步骤里 use 引用）。name 支持「包含」或 /正则/i 两种写法。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '节点名，包含匹配；/pattern/i 走正则' },
        type: { type: 'string', description: '语义类型：button/label/sprite/scrollView/editBox/toggle 等' },
        class: { type: 'string', description: '引擎类名，包含匹配' },
        visible: { type: 'boolean', description: '按可见性过滤' },
        responsible: { type: 'boolean', description: '按事件可触达过滤（true=点了会生效）' },
        limit: { type: 'number', description: '最多返回条数，默认 20' }
      }
    },
    outputSchema: {
      type: 'object',
      properties: {
        count: { type: 'number' },
        matches: { type: 'array', items: { type: 'object', additionalProperties: true } }
      },
      required: ['count'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const meta = await nodes.fetchTree(d)
      if (!meta.available) throw new Error('节点树不可用：' + (meta.reason || '') + '。可先 wxgame_node_tree 查看原因，或回退 find_image。')
      const flat = nodes.flatten(meta.tree)
      const res = nodes.findNodes(flat, {
        name: args.name, type: args.type, class: args.class,
        visible: args.visible, responsible: args.responsible, limit: args.limit
      })
      const out = { ...res, source: meta.source, engine: meta.engine, totalNodes: flat.length }
      return { content: [jsonText(out)], structuredContent: out }
    }
  },
  {
    name: 'wxgame_node_tap',
    description:
      '按节点名或路径点击：自动取节点中心（游戏坐标）。默认要求节点事件可触达（responsible），被浮层遮挡/不可见会拒绝并给出拦截者，force=true 可强制点。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '节点名（包含匹配）。与 path 二选一' },
        path: { type: 'string', description: '节点路径（node_find 返回的 path）' },
        index: { type: 'number', description: '多个匹配时的序号（0 起），默认 0' },
        force: { type: 'boolean', description: 'responsible=false 时仍强制点击，默认 false' },
        holdMs: { type: 'number', description: '按住时长毫秒，默认 80' }
      }
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        x: { type: 'number' },
        y: { type: 'number' },
        node: { type: ['object', 'null'], additionalProperties: true }
      },
      required: ['ok'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      if (!args.name && !args.path) throw new Error('需要 name 或 path 参数')
      const meta = await nodes.fetchTree(d)
      if (!meta.available) throw new Error('节点树不可用：' + (meta.reason || ''))
      const flat = nodes.flatten(meta.tree)
      const filter = { limit: 50 }
      if (args.path) {
        // 精确 path 匹配（忽略重名后缀 #n）
        const exact = flat.filter((n) => n.path === args.path || n.path.replace(/#\d+$/, '') === args.path.replace(/#\d+$/, ''))
        if (!exact.length) throw new Error('未找到 path=' + args.path + ' 的节点；可先 wxgame_node_find 查看当前树')
        if (exact.length > 1 && args.index == null) throw new Error('path 匹配到 ' + exact.length + ' 个节点，传 index 指定一个')
        const node = exact[args.index || 0]
        return tapNode(d, node, args, flat)
      }
      const res = nodes.findNodes(flat, { ...filter, name: args.name })
      if (!res.count) throw new Error('未找到 name 包含「' + args.name + '」的节点；用 wxgame_node_tree 或 node_find 查看当前节点')
      if (res.count > 1 && args.index == null) {
        throw new Error('name 匹配到 ' + res.count + ' 个节点：' + res.matches.slice(0, 5).map((m) => m.path).join(' | ') + '；传 index 指定一个')
      }
      return tapNode(d, res.matches[args.index || 0], args, flat)
    }
  },
  {
    name: 'wxgame_node_hittest',
    description:
      '命中预判：给定游戏坐标，按节点树推断实际接收事件的节点（可见 + 可触达 + 包含该点，取最深层）。点击前用它验证「点了会不会生效」，返回被浮层拦截的 blocking 节点。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'X 坐标（游戏坐标）' },
        y: { type: 'number', description: 'Y 坐标（游戏坐标）' }
      },
      required: ['x', 'y']
    },
    outputSchema: {
      type: 'object',
      properties: {
        hit: { type: 'boolean' },
        node: { type: ['object', 'null'], additionalProperties: true },
        blocking: { type: 'array', items: { type: 'object', additionalProperties: true } }
      },
      required: ['hit'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const meta = await nodes.fetchTree(d)
      if (!meta.available) throw new Error('节点树不可用：' + (meta.reason || ''))
      const flat = nodes.flatten(meta.tree)
      const out = { ...nodes.hitTest(flat, args.x, args.y), source: meta.source, engine: meta.engine }
      return { content: [jsonText(out)], structuredContent: out }
    }
  },
  {
    name: 'wxgame_calibrate',
    description:
      '读取/设置触控映射（仿射 page = m·game + t）。action=get 读当前映射与校准状态；action=probe 立即重跑探针自动校准（重装探针 + 派发 2~3 次触摸）；action=set 用实测样本手动设定——探针失效或特殊布局时，用 wxgame_tap {game:false} 派发已知页面坐标、配合外部 CDP 实测 client 坐标，把 (page, client) 样本对喂进来，或直接给 m/t；action=reset 清除映射（下次触摸重新自动校准）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'probe', 'set', 'reset'], description: 'get | probe | set | reset，默认 get' },
        samples: {
          type: 'array',
          description: 'set：实测样本对，至少 2 组且两轴坐标有差异，如 [{pageX:195,pageY:422,clientX:-690,clientY:355}, …]',
          items: {
            type: 'object',
            properties: {
              pageX: { type: 'number' },
              pageY: { type: 'number' },
              clientX: { type: 'number' },
              clientY: { type: 'number' }
            },
            required: ['pageX', 'pageY', 'clientX', 'clientY']
          }
        },
        m: {
          type: 'object',
          description: 'set：直接给仿射缩放（page = m·game + t），如 {x:0.94, y:0.94}',
          properties: { x: { type: 'number' }, y: { type: 'number' } }
        },
        t: {
          type: 'object',
          description: 'set：直接给仿射平移，如 {x:827, y:88}',
          properties: { x: { type: 'number' }, y: { type: 'number' } }
        }
      }
    },
    outputSchema: {
      type: 'object',
      properties: {
        calibrated: { type: 'boolean' }
      },
      required: ['calibrated'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'get'
      if (action === 'get') {
        const L = await d.layout({ refresh: false })
        const out = {
          calibrated: !!(d._calibration && d._calibration.calibrated),
          transform: { m: { x: L.scaleX, y: L.scaleY }, t: { x: L.offsetX, y: L.offsetY } },
          calibration: d._calibration || null,
          canvas: `${L.gameW}x${L.gameH}`,
          dpr: L.dpr
        }
        return { content: [jsonText(out)], structuredContent: out }
      }
      if (action === 'probe') {
        const out = await d.calibrate({ mode: 'probe' })
        return { content: [jsonText(out)], structuredContent: out }
      }
      if (action === 'reset') {
        const out = d.resetCalibration()
        return { content: [jsonText(out)], structuredContent: out }
      }
      // set：样本拟合或直接给 m/t
      if (args.m && args.t && isFinite(args.m.x) && isFinite(args.m.y) && isFinite(args.t.x) && isFinite(args.t.y)) {
        const out = d.setTransform({ mx: args.m.x, my: args.m.y, tx: args.t.x, ty: args.t.y }, { source: 'manual', note: '直接给定的仿射参数' })
        return { content: [jsonText(out)], structuredContent: out }
      }
      const samples = Array.isArray(args.samples) ? args.samples : []
      if (samples.length < 2) throw new Error('set 需要至少 2 组样本（或直接传 m/t）；样本格式 {pageX,pageY,clientX,clientY}')
      const pairs = samples.map((s) => ({ page: { x: s.pageX, y: s.pageY }, client: { x: s.clientX, y: s.clientY } }))
      const fit = fitAffine(pairs[0], pairs[1]) || (pairs[2] ? fitAffine(pairs[0], pairs[2]) : null)
      if (!fit) throw new Error('样本无法拟合仿射（两组样本的 clientX/clientY 差异过小，请在页面不同区域采样）')
      const out = d.setTransform(fit, {
        source: 'manual',
        samples: pairs,
        note: '由外部实测样本拟合（page = m·game + t）'
      })
      return { content: [jsonText(out)], structuredContent: out }
    }
  },
  {
    name: 'wxgame_record',
    description:
      '本地录制回放：start 后在模拟器里人工操作，触摸序列被录下；stop 导出为 replay 文件（记录坐标即游戏坐标），用 wxgame_replay 回放。适合「策划/测试自己玩一遍关键路径，AI 负责回放与断言」。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'status', 'stop'], description: 'start 开始录制 | status 查看进度 | stop 导出，默认 status' }
      }
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        recording: { type: 'boolean' }
      },
      required: ['ok'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'status'
      if (action === 'start') {
        const out = await record.start(d)
        return { content: [jsonText(out)], structuredContent: out }
      }
      if (action === 'stop') {
        const out = await record.stop(d)
        return { content: [jsonText(out)], structuredContent: out }
      }
      const out = await record.statusRecord(d)
      return { content: [jsonText(out)], structuredContent: out }
    }
  },
  {
    name: 'wxgame_export_minigametest',
    description:
      '把 wxgame_run 的 steps 生成官方 MiniGameTest 框架的 test.js（本地跑过的流程原样搬到云测真机）。tap/drag/sleep/节点步骤完整映射；表达式类步骤（assert/waitFor/eval）导出为 TODO 注释提示人工改写，返回 unmapped 清单。不需要连接游戏，离线可用。',
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          description: '与 wxgame_run 相同的步骤 DSL',
          items: { type: 'object', additionalProperties: true }
        },
        title: { type: 'string', description: '用例标题（写进生成文件头注释）' },
        save: { type: 'string', description: '落盘文件名（相对 artifacts 目录 exports/，不能含 ..）' }
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        file: { type: ['string', 'null'] },
        steps: { type: 'number' },
        mapped: { type: 'number' },
        unmapped: { type: 'array', items: { type: 'object', additionalProperties: true } }
      },
      required: ['steps'],
      additionalProperties: true
    },
    handler: async (args) => {
      if (!Array.isArray(args.steps) || !args.steps.length) throw new Error('steps 不能为空')
      const { code, unmapped, steps, mapped } = exportMinigametest(args.steps, { title: args.title || 'exported case' })
      // 无驱动也能导出；连接着时产物才落盘（保持离线可用）
      let file = null
      try {
        const d = await ensureDriver()
        const name = args.save ? safeWritePath(path.join('exports', args.save), d.artifactsDir) : null
        const r = saveExport(d, code, { unmapped, steps, mapped }, args.save)
        file = r.file
      } catch (e) {
        // 未连接驱动：返回代码本体不落盘
      }
      const out = { steps, mapped, unmapped, file, codePreview: code.slice(0, 600), fullCode: file ? undefined : code }
      return { content: [jsonText(out)], structuredContent: out }
    }
  },
  {
    name: 'wxgame_screenshot',
    description:
      '截取当前游戏画面。inline=true 时返回图片供模型查看（默认缩放到 0.5 省 token，细节用 clip 裁剪）；只传 save 时仅落盘返回路径，适合留证据。',
    inputSchema: {
      type: 'object',
      properties: {
        inline: { type: 'boolean', description: '是否内联返回图片数据；默认：不传 save 时 true，传了 save 时 false' },
        scale: { type: 'number', description: '内联图片缩放比例 0~1，默认 0.5；落盘文件始终为原始分辨率' },
        save: { type: 'string', description: '保存文件名（相对 artifacts 目录，不能含 ..，截图统一放 shots/ 下）' },
        clip: {
          type: 'object',
          description: '可选裁剪区域，游戏坐标',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' }
          }
        }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const inline = args.inline === undefined ? !args.save : args.inline !== false
      // 证据图用原始分辨率落盘（之后可直接当找图模板）；内联图默认缩小到 0.5
      const wantSave = !!args.save
      const inlineScale = args.scale === undefined ? (args.clip ? 1 : 0.5) : args.scale
      let saved = null
      if (wantSave) saved = d.saveArtifact(args.save, await d.screenshot({ clip: args.clip }))
      let buf = null
      if (inline) {
        buf = wantSave && inlineScale === 1 && !args.clip ? fs.readFileSync(saved) : await d.screenshot({ clip: args.clip, scale: inlineScale })
      }
      const layout = await d.layout()
      const meta = { file: saved, dpr: layout.dpr, inline: !!buf }
      if (buf) {
        const png = decode(buf)
        meta.width = png.width
        meta.height = png.height
        meta.scale = inlineScale
      }
      const content = [jsonText(meta)]
      if (buf) content.push({ type: 'image', data: buf.toString('base64'), mimeType: 'image/png' })
      return { content }
    }
  },
  {
    name: 'wxgame_find_image',
    description:
      '模板找图（NCC 归一化互相关）。传 template 文件路径在整屏中查找；或传 clip 区域先截图作为模板再查找（用于验证区域可定位）。返回游戏坐标、匹配得分与中心点。',
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', description: '模板 PNG 文件路径' },
        clip: {
          type: 'object',
          description: '模板区域（游戏坐标），与 template 二选一',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' }
          }
        },
        threshold: { type: 'number', description: '匹配阈值，默认 0.9' },
        scales: {
          type: 'array',
          items: { type: 'number' },
          description: '多尺度模板比例，如 [1,0.8,1.2]，默认 [1]；用于适配不同分辨率/缩放'
        },
        saveTemplate: { type: 'string', description: 'clip 模式下保存模板的文件名' }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      let tpl
      let clipRegion = null
      if (args.template) {
        tpl = fs.readFileSync(resolvePath(args.template))
      } else if (args.clip) {
        clipRegion = args.clip
        tpl = await d.captureTemplate(clipRegion, args.saveTemplate)
      } else {
        throw new Error('需要提供 template 或 clip')
      }
      const screen = await d.screenshot()
      const found = await d.findImage(tpl, { screen, threshold: args.threshold, scales: args.scales })
      return {
        content: [
          jsonText({
            ...found,
            threshold: args.threshold === undefined ? 0.9 : args.threshold,
            templateSource: args.template ? resolvePath(args.template) : 'clip',
            clip: clipRegion
          })
        ]
      }
    }
  },
  {
    name: 'wxgame_stitch',
    description:
      '长截图拼接：把多张分段 PNG 拼成一张长图（纵向或横向）。适合滚动/长关卡内容取证：用 wxgame_run 的 drag + screenshot 步骤分段截图后拼接。返回拼接结果尺寸与文件路径，只回路径不内联。',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string' },
          description: '分段截图路径（相对产物目录或绝对路径，按拼接顺序排列），至少 2 张'
        },
        out: { type: 'string', description: '输出文件名，默认 shots/long-<时间戳>.png（相对产物目录）' },
        direction: { type: 'string', enum: ['vertical', 'horizontal'], description: '拼接方向，默认 vertical' },
        overlap: { type: 'number', description: '相邻两段的重叠像素，拼接时裁掉后一段开头对应行/列，默认 0' }
      },
      required: ['files']
    },
    outputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string' },
        width: { type: 'number' },
        height: { type: 'number' },
        segments: { type: 'number' },
        overlap: { type: 'number' }
      },
      required: ['file'],
      additionalProperties: true
    },
    handler: async (args) => {
      const files = args.files || []
      if (!Array.isArray(files) || files.length < 2) throw new Error('files 至少 2 张分段截图')
      const d = await ensureDriver()
      const bufs = files.map((f) => fs.readFileSync(resolvePath(f)))
      const out = stitchPngs(bufs, { direction: args.direction, overlap: args.overlap })
      const saved = d.saveArtifact(args.out || `shots/long-${stamp()}.png`, out)
      const meta = decode(out)
      const res = { file: saved, width: meta.width, height: meta.height, segments: files.length, overlap: Number(args.overlap) || 0 }
      return { content: [jsonText(res)], structuredContent: res }
    }
  },
  {
    name: 'wxgame_tap',
    description: '点击指定坐标。game=true（默认）时按游戏坐标，自动加触控偏移；game=false 时按页面 CSS 坐标。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'X 坐标' },
        y: { type: 'number', description: 'Y 坐标' },
        game: { type: 'boolean', description: '是否使用游戏坐标，默认 true' },
        holdMs: { type: 'number', description: '按住时长（毫秒），默认 80' }
      },
      required: ['x', 'y']
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        x: { type: 'number' },
        y: { type: 'number' },
        coordinate: { type: 'string', enum: ['game', 'page'] }
      },
      required: ['ok'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const opts = { holdMs: args.holdMs }
      if (args.game === false) await d.tap(args.x, args.y, opts)
      else await d.tapGame(args.x, args.y, opts)
      const out = { ok: true, x: args.x, y: args.y, coordinate: args.game === false ? 'page' : 'game' }
      return { content: [jsonText(out)], structuredContent: out }
    }
  },
  {
    name: 'wxgame_drag',
    description: '从一点拖拽到另一点（默认游戏坐标），用于摇杆/滑动类操作。',
    inputSchema: {
      type: 'object',
      properties: {
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toX: { type: 'number' },
        toY: { type: 'number' },
        game: { type: 'boolean', description: '是否使用游戏坐标，默认 true' },
        steps: { type: 'number', description: '拖动分步数，默认 6' },
        stepMs: { type: 'number', description: '每步间隔毫秒，默认 16' }
      },
      required: ['fromX', 'fromY', 'toX', 'toY']
    },
    outputSchema: {
      type: 'object',
      properties: { ok: { type: 'boolean' } },
      required: ['ok'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const opts = { steps: args.steps, stepMs: args.stepMs }
      if (args.game === false) {
        await d.drag({ x: args.fromX, y: args.fromY }, { x: args.toX, y: args.toY }, opts)
      } else {
        await d.dragGame({ x: args.fromX, y: args.fromY }, { x: args.toX, y: args.toY }, opts)
      }
      return { content: [jsonText({ ok: true })], structuredContent: { ok: true } }
    }
  },
  {
    name: 'wxgame_state',
    description:
      '读取游戏状态。不传 expr 时返回通用状态（GameGlobal.databus、__main.player、触摸探针）；传 expr 时执行自定义表达式并返回结果。',
    inputSchema: {
      type: 'object',
      properties: {
        expr: { type: 'string', description: '自定义 JS 表达式，返回 JSON 字符串或普通值' }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const state = await d.state(args.expr)
      return { content: [jsonText(state)] }
    }
  },
  {
    name: 'wxgame_eval',
    description: '在游戏上下文执行任意 JS 表达式并返回结果（用于读取自定义全局变量、触发内部方法）。',
    inputSchema: {
      type: 'object',
      properties: { expr: { type: 'string', description: '要执行的 JS 表达式' } },
      required: ['expr']
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const value = await d.eval(args.expr)
      let parsed = value
      if (typeof value === 'string') {
        try {
          parsed = JSON.parse(value)
        } catch (e) {
          parsed = value
        }
      }
      return { content: [jsonText({ result: parsed })] }
    }
  },
  {
    name: 'wxgame_wait_for',
    description: '轮询等待表达式返回 true，用于断言界面切换/加载完成。超时返回错误。',
    inputSchema: {
      type: 'object',
      properties: {
        expr: { type: 'string', description: '返回布尔值的 JS 表达式' },
        timeoutMs: { type: 'number', description: '超时毫秒，默认 5000' },
        intervalMs: { type: 'number', description: '轮询间隔毫秒，默认 100' }
      },
      required: ['expr']
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const t0 = Date.now()
      await d.waitForExpr(args.expr, { timeout: args.timeoutMs ?? 5000, interval: args.intervalMs ?? 100 })
      return { content: [jsonText({ ok: true, waitedMs: Date.now() - t0, expr: args.expr })] }
    }
  },
  {
    name: 'wxgame_assert',
    description: '立即断言表达式返回 true，否则返回错误与当前通用状态，便于定位问题。',
    inputSchema: {
      type: 'object',
      properties: {
        expr: { type: 'string', description: '返回布尔值的 JS 表达式' },
        message: { type: 'string', description: '断言说明' }
      },
      required: ['expr']
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const ok = await d.eval(args.expr)
      if (ok !== true) {
        const state = await d.state().catch(() => null)
        return {
          isError: true,
          content: [jsonText({ ok: false, message: args.message || args.expr, state })]
        }
      }
      return { content: [jsonText({ ok: true })] }
    }
  },
  {
    name: 'wxgame_install_probe',
    description: '重新注入触摸探针（GameGlobal.__autoTestProbe），用于确认触摸事件是否真的被游戏收到。',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const d = await ensureDriver()
      const probe = await d.installProbe()
      return { content: [jsonText(probe)] }
    }
  },
  {
    name: 'wxgame_autoplay',
    description:
      '自动游玩并检测异常（JS 异常、console error、帧/画面冻结、黑白屏、分数回退等）。证据写入 artifacts，返回摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        ...GAMEPLAY_PARAMS,
        seconds: { type: 'number', description: '游玩时长（秒），默认 30' },
        maxGames: { type: 'number', description: '最多局数，0 表示只按时长，默认 0' },
        intervalMs: { type: 'number', description: '操作间隔毫秒，默认 220' },
        strictWarnings: { type: 'boolean', description: '是否把 console.warn 告警也判为失败，默认 false' },
        summaryOnly: { type: 'boolean', description: '只返回摘要（完整结果落盘，路径见 detailFile），默认 true' },
        ...SCREENCAST_PARAMS
      }
    },
    outputSchema: SCHEMA_RUN,
    handler: async (args) => {
      const d = await ensureDriver()
      rememberGameplay(args)
      const r = await getResolver(d)
      tracer = new Tracer(d, { captureCdp: true })
      if (!coverage || !coverage.running) {
        coverage = new CoverageCollector(d.cdp, { resolver: r })
        await coverage.start().catch(() => null)
      }
      await tracer.start().catch(() => null)
      const perf = new PerfSampler(d)
      await perf.start().catch(() => null)

      let summary
      try {
        summary = await screencast.wrap(d, args, () =>
          runAutoplay(d, {
            seconds: args.seconds,
            maxGames: args.maxGames,
            intervalMs: args.intervalMs,
            ...pickGameplay(args),
            tracer,
            resolver: r,
            perf,
            invariants: getInvariants().list().length ? getInvariants() : null,
            strictWarnings: args.strictWarnings === true,
            onLog: (line) => process.stderr.write(line + '\n')
          })
        )
        if (getInvariants().list().length) summary.invariants = getInvariants().list()
      } finally {
        const cap = await coverage.stop().catch(() => null)
        if (summary) {
          try {
            summary.coverage = cap ? await coverage.summarize(cap) : null
          } catch (e) {
            summary.coverage = null
          }
        }
      }
      if (!summary) summary = { mode: 'autoplay', anomalies: [], anomalyCount: 0 }
      lastPerf = summary.performance || null
      lastRun = {
        run: summary,
        anomalies: summary.anomalies || [],
        trace: summary.trace || [],
        coverage: summary.coverage || null,
        perf: lastPerf
      }
      const out = await trimRun(args, summary, 'autoplay', { screencast: summary.screencast })
      return { content: [jsonText(out), ...screencastImages(summary, inlineKeyframeCount(args, summary))], structuredContent: out }
    }
  },
  {
    name: 'wxgame_trace',
    description:
      '运行时异常追踪。注入 wx.onError / onUnhandledRejection / onMemoryWarning / 网络请求钩子，并可选监听 CDP 未捕获异常与 console error，按指纹去重。action: start 开始、sync 拉取新增、stop 停止并返回全部、get 读取全部、reset 清空。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'sync', 'stop', 'get', 'reset'],
          description: 'start | sync | stop | get | reset，默认 sync'
        },
        captureCdp: { type: 'boolean', description: 'start 时是否同时监听 CDP 异常/console error，默认 true' },
        limit: { type: 'number', description: 'get 时最多返回条数，默认 20' },
        offset: { type: 'number', description: 'get 时跳过的条数，默认 0' }
      }
    },
    outputSchema: {
      type: 'object',
      properties: {
        events: { type: 'array', items: { type: 'object', additionalProperties: true } },
        stats: SCHEMA_OBJ,
        total: { type: 'number' },
        hasMore: { type: 'boolean' },
        nextOffset: { type: ['number', 'null'] }
      },
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'sync'
      if (action === 'start') {
        if (tracer) await tracer.stop().catch(() => null)
        tracer = new Tracer(d, { captureCdp: args.captureCdp !== false })
        const started = await tracer.start()
        return { content: [jsonText({ ...started, target: d.cdp.target.url })] }
      }
      if (!tracer) {
        if (action === 'get' || action === 'stop') {
          return { content: [jsonText({ events: [], stats: null, note: '未启动追踪' })] }
        }
        tracer = new Tracer(d, { captureCdp: args.captureCdp !== false })
        await tracer.start()
      }
      if (action === 'reset') {
        await tracer.reset()
        return { content: [jsonText({ ok: true, reset: true })] }
      }
      if (action === 'sync') {
        const fresh = await tracer.sync()
        return { content: [jsonText({ events: fresh, stats: tracer.stats() })] }
      }
      let events
      if (action === 'stop') {
        const stopped = await tracer.stop()
        events = stopped.events
      } else {
        events = tracer.all()
      }
      const r = await getResolver(d)
      const resolved = await r.resolveAnomalies(events).catch(() => events)

      // 手动追踪到的异常并入最近一次运行，保证 wxgame_analyze / wxgame_report 能看到
      if (action === 'stop' && lastRun && resolved.length) {
        const keyOf = (e) =>
          [e.kind, e.message, e.codeLocation && e.codeLocation.file, e.codeLocation && e.codeLocation.line].join('|')
        const existing = new Set(lastRun.anomalies.map(keyOf))
        for (const ev of resolved) {
          if (existing.has(keyOf(ev))) continue
          existing.add(keyOf(ev))
          lastRun.anomalies.push(ev)
        }
        lastRun.trace = (lastRun.trace || []).concat(resolved)
        if (lastRun.run) {
          lastRun.run.anomalyCount = lastRun.anomalies.length
          lastRun.run.anomalyKinds = [...new Set(lastRun.anomalies.map((a) => a.kind))]
        }
      }
      // 默认分页 20 条，避免一次回传全部事件；需要更多时按 nextOffset 继续取
      const paginated = action === 'get' || args.limit != null || args.offset != null
      let out = { events: resolved, stats: tracer.stats() }
      if (paginated) {
        const total = resolved.length
        const offset = Math.max(0, Number(args.offset) || 0)
        const limit = args.limit == null ? 20 : Math.max(0, Number(args.limit))
        const page = resolved.slice(offset, offset + limit)
        out = {
          events: page,
          stats: tracer.stats(),
          total,
          offset,
          limit,
          hasMore: offset + page.length < total,
          nextOffset: offset + page.length < total ? offset + page.length : null
        }
      }
      return { content: [jsonText(out)] }
    }
  },
  {
    name: 'wxgame_coverage',
    description:
      'JS 覆盖率采集（CDP Profiler precise coverage）。action: start 开始、stop 停止并返回汇总、get 读取上次汇总。汇总含按原始文件聚合的函数/行覆盖率、未覆盖函数与建议补测点。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'stop', 'get'], description: 'start | stop | get，默认 get' }
      }
    },
    outputSchema: SCHEMA_OBJ,
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'get'
      if (action === 'start') {
        const r = await getResolver(d)
        coverage = new CoverageCollector(d.cdp, { resolver: r })
        const started = await coverage.start()
        return { content: [jsonText({ ...started, target: d.cdp.target.url })] }
      }
      if (!coverage) throw new Error('尚未启动覆盖率采集，请先 wxgame_coverage {action:"start"}')
      if (action === 'stop') {
        const cap = await coverage.stop()
        const summary = await coverage.summarize(cap)
        let rawFile = null
        try {
          rawFile = d.saveArtifact(`coverage/coverage-${stamp()}.json`, Buffer.from(JSON.stringify(cap || {}, null, 2)))
        } catch (e) {
          rawFile = null
        }
        return { content: [jsonText({ ...summary, rawFile })] }
      }
      return { content: [jsonText(coverage.lastSummary || { note: '尚无汇总，请先 stop' })] }
    }
  },
  {
    name: 'wxgame_explore',
    description:
      '探索式自动测试：状态新颖度 + 覆盖率增益驱动，未探索区域优先，动作序列可回放。传 goal 可做目标导向探索（沿已知状态图回到访问最少的状态再随机探索，直到 goal.expr 为 true）。传 seed 可复现动作序列；传 resume 续跑已落盘的状态图。每次运行都会把状态图写到 traces/state-graph.json。',
    inputSchema: {
      type: 'object',
      properties: {
        ...GAMEPLAY_PARAMS,
        seconds: { type: 'number', description: '探索时长（秒），默认 20' },
        maxActions: { type: 'number', description: '最多动作数，0 表示只按时长，默认 0' },
        intervalMs: { type: 'number', description: '动作间隔毫秒，默认 220' },
        seed: { type: 'number', description: '随机种子。相同 seed、相同 maxActions 下动作序列可复现；不传则按当前时间生成，结果里返回 seed' },
        resume: { type: 'boolean', description: '续跑：加载 traces/state-graph.json 里已累积的状态图继续探索（结束时合并写回）。分辨率与上次不一致时放弃续跑并返回 graph_layout_mismatch，默认 false' },
        coverageGuided: { type: 'boolean', description: '是否用覆盖率增益与网格扫描驱动探索，默认 true' },
        goal: {
          type: 'object',
          description: '目标导向探索：按已知状态图重放到访问次数最少的状态并在那里随机探索，goal.expr 为 true 时停止',
          properties: {
            expr: { type: 'string', description: '目标达成表达式（返回布尔），如 "GameGlobal.myGame.level >= 5"' },
            maxHops: { type: 'number', description: '单次规划最多重放的动作数，默认 6' }
          },
          required: ['expr']
        },
        strictWarnings: { type: 'boolean', description: '是否把 console.warn 告警也判为失败，默认 false' },
        summaryOnly: { type: 'boolean', description: '只返回摘要（完整结果落盘，路径见 detailFile），默认 true' },
        ...SCREENCAST_PARAMS
      }
    },
    outputSchema: SCHEMA_RUN,
    handler: async (args) => {
      const d = await ensureDriver()
      rememberGameplay(args)
      const r = await getResolver(d)
      tracer = new Tracer(d, { captureCdp: true })
      if (!coverage || !coverage.running) {
        coverage = new CoverageCollector(d.cdp, { resolver: r })
        await coverage.start().catch(() => null)
      }
      await tracer.start().catch(() => null)
      const perf = new PerfSampler(d)
      await perf.start().catch(() => null)
      let summary
      try {
        summary = await screencast.wrap(d, args, () =>
          runExplore(d, {
            seconds: args.seconds,
            maxActions: args.maxActions,
            intervalMs: args.intervalMs,
            coverageGuided: args.coverageGuided,
            seed: args.seed,
            resume: args.resume === true,
            ...pickGameplay(args),
            goal: args.goal,
            tracer,
            resolver: r,
            coverage,
            perf,
            invariants: getInvariants().list().length ? getInvariants() : null,
            strictWarnings: args.strictWarnings === true,
            onLog: (line) => process.stderr.write(line + '\n')
          })
        )
        if (getInvariants().list().length) summary.invariants = getInvariants().list()
      } finally {
        const cap = await coverage.stop().catch(() => null)
        if (summary) {
          try {
            summary.coverage = cap ? await coverage.summarize(cap) : null
          } catch (e) {
            summary.coverage = null
          }
        }
      }
      if (!summary) summary = { mode: 'explore', anomalies: [], anomalyCount: 0 }
      lastPerf = summary.performance || null
      lastRun = {
        run: summary,
        anomalies: summary.anomalies || [],
        trace: summary.trace || [],
        coverage: summary.coverage || null,
        perf: lastPerf
      }
      const out = await trimRun(args, summary, 'explore', { screencast: summary.screencast })
      return { content: [jsonText(out), ...screencastImages(summary, inlineKeyframeCount(args, summary))], structuredContent: out }
    }
  },
  {
    name: 'wxgame_state_graph',
    description:
      '探索状态图：wxgame_explore 每次运行都会把状态转移图累积到 traces/state-graph.json。save 保存（可先用 run 指定的秒数跑一轮探索），analyze 找出死状态、少走的状态、环和高频转移，cases 从图里生成到达少见状态的可回放用例（actions 可交给 wxgame_replay）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'analyze', 'cases'], description: 'save | analyze | cases，默认 analyze' },
        file: { type: 'string', description: '状态图文件（相对 artifacts 或绝对路径），默认 traces/state-graph.json' },
        run: { type: 'number', description: 'save 时可先跑一轮探索再保存，值为探索秒数（大于 0 生效）' },
        maxCases: { type: 'number', description: 'cases 时最多生成的用例数，默认 10' },
        maxSteps: { type: 'number', description: 'cases 时单条用例的最大动作数，默认 12' }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'analyze'
      const file = stategraph.graphPath(d.artifactsDir, args.file)
      if (action === 'save') {
        if (args.run > 0) await TOOL_MAP.get('wxgame_explore').handler({ ...lastGameplay, seconds: args.run })
        const last = getLastGraph()
        if (!last) throw new Error('还没有可保存的状态图，请先执行 wxgame_explore')
        // 换了保存位置时不覆盖那里已有的图：布局一致就合并
        const existing = last.file !== file && fs.existsSync(file) ? stategraph.load(file) : null
        const graph = existing && stategraph.sameLayout(existing.layout, last.graph.layout) ? stategraph.merge(existing, last.graph) : last.graph
        stategraph.save(file, graph)
        return { content: [jsonText({ action, file, nodeCount: graph.nodes.length, edgeCount: graph.edges.length, runs: (graph.runs || []).length })] }
      }
      const graph = stategraph.load(file)
      if (!graph) throw new Error('还没有状态图，请先执行 wxgame_explore')
      if (action === 'cases') return { content: [jsonText({ action, file, ...stategraph.generateCases(graph, { maxCases: args.maxCases, maxSteps: args.maxSteps }) })] }
      return { content: [jsonText({ action, file, ...stategraph.analyze(graph) })] }
    }
  },
  {
    name: 'wxgame_replay',
    description: '回放 wxgame_explore 保存的动作序列（traces/explore-*.json），用于精确复现异常。',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '动作序列文件（相对 artifacts 或绝对路径，如 traces/explore-<时间>.json）' },
        speed: { type: 'number', description: '回放倍速，默认 1' },
        stopOnError: { type: 'boolean', description: '某步失败是否停止，默认 true' }
      },
      required: ['file']
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const r = await getResolver(d)
      const t = new Tracer(d, { captureCdp: true })
      await t.start().catch(() => null)
      let result
      try {
        result = await replayActions(d, resolvePath(args.file), {
          speed: args.speed,
          stopOnError: args.stopOnError,
          tracer: t
        })
      } finally {
        const stopped = await t.stop().catch(() => ({ events: [] }))
        if (result) result.anomalies = await r.resolveAnomalies(stopped.events).catch(() => stopped.events)
      }
      return { content: [jsonText(result || { ok: false })] }
    }
  },
  {
    name: 'wxgame_visual_check',
    description:
      '视觉回归：与基线截图做像素级对比，返回差异比例、变化包围盒与差异图。不传 baseline 时把当前画面保存为基线。可用于多模态判断画面是否正确。',
    inputSchema: {
      type: 'object',
      properties: {
        baseline: { type: 'string', description: '基线图片路径（相对 artifacts 或绝对路径）' },
        clip: {
          type: 'object',
          description: '对比区域（游戏坐标）',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' }
          }
        },
        threshold: { type: 'number', description: '单像素差异阈值 0~255，默认 24' },
        ratioThreshold: { type: 'number', description: '判定失败的差异比例阈值，默认 0.005' },
        saveCurrent: { type: 'string', description: '保存当前截图文件名（建议 shots/ 下）' },
        inline: {
          oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['auto'] }],
          description: '是否内联当前截图：auto（默认）仅在对比不通过时内联缩放图；true 总是；false 从不'
        }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const cur = await d.screenshot({ clip: args.clip })
      const currentFile = args.saveCurrent ? d.saveArtifact(args.saveCurrent, cur) : null
      if (!args.baseline) {
        const name = `baselines/baseline-${stamp()}.png`
        const saved = d.saveArtifact(name, cur)
        return { content: [jsonText({ baselineSaved: saved, currentFile, bytes: cur.length })] }
      }
      const baseBuf = fs.readFileSync(resolvePath(args.baseline))
      const diff = diffPng(baseBuf, cur, args.threshold === undefined ? 24 : args.threshold)
      let diffFile = null
      if (diff.diffBuffer) {
        diffFile = d.saveArtifact(`diffs/visual-diff-${stamp()}.png`, diff.diffBuffer)
      }
      const ratioThreshold = args.ratioThreshold === undefined ? 0.005 : args.ratioThreshold
      const passed = diff.sizeMismatch ? false : diff.diffRatio <= ratioThreshold
      const content = [
        jsonText({
          ...diff,
          diffBuffer: undefined,
          baseline: resolvePath(args.baseline),
          currentFile,
          diffFile,
          ratioThreshold,
          passed
        })
      ]
      // 证据图只回路径；只有对比不通过（或显式要求）时才内联缩放图
      const inline = args.inline === undefined || args.inline === 'auto' ? !passed : args.inline !== false
      if (inline) {
        const scale = args.clip ? 1 : 0.5
        content.push({ type: 'image', data: (scale === 1 ? cur : await d.screenshot({ scale })).toString('base64'), mimeType: 'image/png' })
      }
      return { content }
    }
  },
  {
    name: 'wxgame_report',
    description:
      '生成单文件 HTML 测试报告与 JUnit XML：含运行摘要、自动判异常、异常聚类与修复建议、性能与基线对比、视觉判定、异常堆栈与源码行定位、覆盖率、时间线、截图与复现命令。数据取自最近一次 run / autoplay / explore / ci。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '报告标题' },
        analysis: { type: 'string', description: '可选的 AI 归因文本，会写入报告' },
        embedImages: { type: 'boolean', description: '是否内嵌异常截图，默认 true' },
        baseName: { type: 'string', description: '输出文件名（不含扩展名）' }
      }
    },
    handler: async (args) => {
      if (!lastRun) throw new Error('还没有运行记录，请先执行 wxgame_run / wxgame_autoplay / wxgame_explore / wxgame_ci')
      const artifactsDir =
        (driver && driver.artifactsDir) || process.env.MINIGAME_ARTIFACTS_DIR || path.join(TOOL_DIR, 'artifacts')
      const { baseline } = baselineFor(driver)
      const perf = lastRun.perf || lastPerf || (lastRun.run && lastRun.run.performance) || null
      const analysis = analyzeRun({
        anomalies: lastRun.anomalies,
        coverage: lastRun.coverage,
        perf,
        baseline
      })
      lastRun.analysis = analysis
      const out = writeReport({
        artifactsDir,
        title: args.title,
        run: lastRun.run,
        anomalies: lastRun.anomalies,
        trace: lastRun.trace,
        coverage: lastRun.coverage,
        analysis,
        analysisText: args.analysis,
        embedImages: args.embedImages !== false,
        baseName: args.baseName,
        visual: lastRun.visual || visualFindings
      })
      return { content: [jsonText({ ...out, analysis })] }
    }
  },
  {
    name: 'wxgame_analyze',
    description:
      '对最近一次运行做自动异常归因、异常聚类与修复建议、覆盖盲区、性能回退分析（规则引擎），返回假设、聚类、置信度、代码定位与建议补测点。',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      if (!lastRun) throw new Error('还没有运行记录，请先执行 wxgame_run / wxgame_autoplay / wxgame_explore / wxgame_ci')
      const { baseline } = baselineFor(driver)
      const perf = lastRun.perf || lastPerf || (lastRun.run && lastRun.run.performance) || null
      const analysis = analyzeRun({
        anomalies: lastRun.anomalies,
        coverage: lastRun.coverage,
        perf,
        baseline
      })
      lastRun.analysis = analysis
      return { content: [jsonText(analysis)] }
    }
  },
  {
    name: 'wxgame_visual_ai',
    description:
      '多模态视觉判定。action=check 截取当前画面，做启发式检查（纯色未渲染区块等）并在配置了视觉模型时调用模型识别 UI 重叠/缺失/错位；action=submit 由上层多模态 agent 看完内联截图后回传 findings；action=get 读取已记录结论；action=clear 清空。error 级别会并入最近一次运行的异常。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['check', 'submit', 'get', 'clear'], description: 'check | submit | get | clear，默认 check' },
        clip: {
          type: 'object',
          description: '判定区域（游戏坐标），默认整屏',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' }
          }
        },
        inline: {
          oneOf: [{ type: 'boolean' }, { type: 'string', enum: ['auto'] }],
          description: 'check 时是否内联截图：auto（默认）仅在发现问题或未配置视觉模型时内联缩放图；true 总是；false 从不'
        },
        scale: { type: 'number', description: '内联图缩放比例，整屏默认 0.5，传 clip 时默认 1' },
        save: { type: 'string', description: '截图保存文件名（相对 artifacts，截图统一放 shots/ 下）' },
        prompt: { type: 'string', description: '自定义视觉模型提示词' },
        findings: {
          type: 'array',
          description: 'submit 时提交的结论数组，元素含 severity/title/detail/region',
          items: {
            type: 'object',
            properties: {
              severity: { type: 'string' },
              title: { type: 'string' },
              detail: { type: 'string' },
              region: {
                type: 'object',
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                  width: { type: 'number' },
                  height: { type: 'number' }
                }
              }
            }
          }
        },
        screenshot: { type: 'string', description: 'submit 时关联的截图路径' }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'check'
      if (action === 'clear') {
        visualFindings = []
        if (lastRun) lastRun.visual = []
        return { content: [jsonText({ ok: true, cleared: true })] }
      }
      if (action === 'get') {
        return { content: [jsonText({ findings: visualFindings, count: visualFindings.length })] }
      }
      if (action === 'submit') {
        const list = Array.isArray(args.findings) ? args.findings : []
        const shot = args.screenshot ? resolvePath(args.screenshot) : null
        const normalized = list.map((f) => ({
          at: new Date().toISOString(),
          source: 'agent',
          severity: ['error', 'warn', 'info'].indexOf(f.severity) >= 0 ? f.severity : 'warn',
          title: String(f.title || '视觉问题').slice(0, 120),
          detail: String(f.detail || '').slice(0, 600),
          region: f.region || null,
          screenshot: shot
        }))
        recordVisual(normalized)
        return { content: [jsonText({ ok: true, count: normalized.length, findings: normalized })] }
      }

      const full = await d.screenshot({ clip: args.clip })
      const L = await d.layout()
      // 先跑启发式，再（在配置了视觉模型时）调模型；两者都没发现问题就不必让上层看图
      const result = await analyzeImage(full, { dpr: L.dpr, prompt: args.prompt })
      const shotFile = args.save ? d.saveArtifact(args.save, full) : d.saveArtifact(`shots/visual-${stamp()}.png`, full)
      const issues = (result.issues || []).map((i) => ({
        ...i,
        at: new Date().toISOString(),
        screenshot: shotFile
      }))
      if (issues.length) recordVisual(issues)
      const visionReady = !!(result.vision && result.vision.configured)
      const needLook = issues.length > 0 || !visionReady
      const inline = args.inline === undefined || args.inline === 'auto' ? needLook : args.inline !== false
      const content = [
        jsonText({
          screenshot: shotFile,
          issueCount: issues.length,
          issues,
          heuristic: result.heuristic,
          vision: result.vision,
          inline: inline ? 'scaled' : false,
          hint: needLook
            ? visionReady
              ? '已发现疑似问题，内联图为缩放版；需要看细节时用 wxgame_screenshot {clip, scale:1} 裁剪原图'
              : '未配置视觉模型（MINIGAME_VISION_ENDPOINT / MINIGAME_VISION_MODEL）。请查看内联截图，再用 wxgame_visual_ai {action:"submit", findings:[...]} 回传结论。'
            : null
        })
      ]
      if (inline) {
        // 看图前先缩小：整屏默认 0.5，小区域（clip）保持原尺寸
        const scale = args.scale === undefined ? (args.clip ? 1 : 0.5) : args.scale
        const view = scale === 1 ? full : await d.screenshot({ clip: args.clip, scale })
        content.push({ type: 'image', data: view.toString('base64'), mimeType: 'image/png' })
      }
      return { content }
    }
  },
  {
    name: 'wxgame_perf',
    description:
      '性能：基线对比、帧稳定性分析、低端机 CPU 降速、CPU 火焰定位。action=frames 统计 P95/P99 帧时间与长帧占比并在卡顿时截图；action=throttle 按倍率降低 CPU（rate=1 恢复），传 seconds 则降速后顺带做一次帧统计；action=profile 采样 seconds 秒给出自耗时 top-N 函数（带 sourceMap 源码行），完整 .cpuprofile 落盘可拖进 Chrome DevTools。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'baseline', 'compare', 'frames', 'throttle', 'profile'], description: 'get | baseline | compare | frames | throttle | profile，默认 get' },
        file: { type: 'string', description: '基线文件名（相对 artifacts 目录，不能含 ..），默认 baselines/perf-baseline.json' },
        fpsDropPct: { type: 'number', description: 'FPS 下降判定阈值（%），默认 15' },
        heapGrowPct: { type: 'number', description: '堆内存增长判定阈值（%），默认 30' },
        seconds: { type: 'number', description: 'frames / throttle / profile 的采样时长（秒），默认 5' },
        longFrameRatioMax: { type: 'number', description: 'frames：长帧（>33ms）占比上限，默认 0.05' },
        p99MaxMs: { type: 'number', description: 'frames：P99 帧时间上限（毫秒），默认 50' },
        rate: { type: 'number', description: 'throttle：CPU 降速倍率，低端机常用 4 或 6，1 表示恢复' },
        topN: { type: 'number', description: 'profile：返回自耗时前 N 的函数，默认 10' }
      }
    },
    outputSchema: SCHEMA_OBJ,
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'get'
      const { file: defaultFile, baseline } = baselineFor(d)
      // 基线文件只能写在 artifacts 目录内（绝对路径需显式开关）
      const file = args.file ? safeWritePath(args.file, d.artifactsDir) : defaultFile
      const perf = (lastRun && lastRun.perf) || lastPerf || (lastRun && lastRun.run && lastRun.run.performance) || null
      if (action === 'frames') {
        const seconds = args.seconds === undefined ? 5 : args.seconds
        const res = await measureFrames(d, { seconds, longFrameRatioMax: args.longFrameRatioMax, p99MaxMs: args.p99MaxMs })
        res.cpuThrottle = await getCpuThrottle(d)
        attachSection('frames', res, res.anomalies)
        return { content: [jsonText(res)] }
      }
      if (action === 'profile') {
        const seconds = args.seconds === undefined ? 5 : args.seconds
        const topN = args.topN === undefined ? 10 : args.topN
        const saveFile = safeWritePath('cpuprofile/cpu-' + stamp() + '.cpuprofile', d.artifactsDir)
        const res = await profileCpu(d, { seconds, topN, resolver: await getResolver(d).catch(() => null), saveFile })
        if (!res.ok) throw new Error(res.reason)
        attachSection('cpuProfile', res, [])
        return { content: [jsonText(res)] }
      }
      if (action === 'throttle') {
        const throttle = await setCpuThrottle(d, args.rate === undefined ? 4 : args.rate)
        const out = { ...throttle }
        if (throttle.throttled && args.seconds !== 0) {
          out.frames = await measureFrames(d, {
            seconds: args.seconds === undefined ? 5 : args.seconds,
            longFrameRatioMax: args.longFrameRatioMax,
            p99MaxMs: args.p99MaxMs
          })
          attachSection('framesThrottled', out.frames, out.frames.anomalies)
        }
        if (throttle.throttled) {
          out.hint = 'CPU 已降速：现在跑 wxgame_autoplay / wxgame_perf {action:"compare"} 对比降速后的表现；测完用 {action:"throttle", rate:1} 恢复'
        }
        return { content: [jsonText(out)] }
      }
      if (action === 'baseline') {
        if (!perf) throw new Error('还没有性能数据，请先执行 wxgame_explore / wxgame_autoplay / wxgame_ci')
        const saved = saveBaseline(file, perf, {
          mode: (lastRun && lastRun.run && lastRun.run.mode) || null,
          source: 'wxgame_perf'
        })
        return { content: [jsonText({ saved, performance: perf })] }
      }
      if (action === 'compare') {
        const result = comparePerf(perf, baseline, {
          fpsDropPct: args.fpsDropPct,
          heapGrowPct: args.heapGrowPct
        })
        return { content: [jsonText({ ...result, baselineFile: file, performance: perf })] }
      }
      return {
        content: [
          jsonText({
            performance: perf,
            baselineFile: file,
            baseline: baseline ? { at: baseline.at, mode: baseline.mode, performance: baseline.performance } : null
          })
        ]
      }
    }
  },
  {
    name: 'wxgame_ci',
    description:
      '一条命令跑完整流水线（追踪 + 覆盖率 + 性能 + 探索/自动游玩 + 异常归因聚类 + 基线对比 + HTML/JUnit 报告），返回 passed 与 exitCode。玩法参数不传时继承最近一次 autoplay / explore 的配置。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['explore', 'autoplay'], description: 'explore | autoplay，默认 explore' },
        seconds: { type: 'number', description: '运行时长（秒），默认 20' },
        maxActions: { type: 'number', description: 'explore 最多动作数，0 表示只按时长' },
        maxGames: { type: 'number', description: 'autoplay 最多局数，0 表示只按时长' },
        coverageGuided: { type: 'boolean', description: 'explore 是否覆盖率增益驱动，默认 true' },
        updateBaseline: { type: 'boolean', description: '是否更新性能基线（基线不存在时自动更新）' },
        fpsDropPct: { type: 'number', description: 'FPS 下降判定阈值（%），默认 15' },
        heapGrowPct: { type: 'number', description: '堆内存增长判定阈值（%），默认 30' },
        title: { type: 'string', description: '报告标题' },
        baseName: { type: 'string', description: '报告文件名（不含扩展名）' },
        embedImages: { type: 'boolean', description: '报告是否内嵌图片，默认 true' },
        strictWarnings: { type: 'boolean', description: '是否把 console.warn 告警也判为失败，默认 false' },
        summaryOnly: { type: 'boolean', description: '只返回摘要（聚类明细落盘，路径见 detailFile），默认 true' },
        ...SCREENCAST_PARAMS
      }
    },
    outputSchema: {
      type: 'object',
      properties: {
        passed: { type: 'boolean' },
        exitCode: { type: 'number' },
        mode: { type: 'string' },
        anomalies: { type: 'number' },
        anomalyKinds: { type: 'array', items: { type: 'string' } },
        anomalyPreview: { type: 'array', items: { type: 'object', additionalProperties: true } },
        warnings: { type: 'number' },
        clusters: { type: 'array', items: { type: 'object', additionalProperties: true } },
        clusterCount: { type: 'number' },
        coverage: { type: ['object', 'null'], additionalProperties: true },
        coverageDelta: { type: ['object', 'null'], additionalProperties: true },
        perf: { type: ['object', 'null'], additionalProperties: true },
        perfBaseline: { type: ['object', 'null'], additionalProperties: true },
        perfRegression: { type: ['object', 'null'], additionalProperties: true },
        report: { type: ['object', 'null'], additionalProperties: true },
        baselineFile: { type: 'string' },
        baselineSaved: { type: ['object', 'null'], additionalProperties: true },
        summaryOnly: { type: 'boolean' },
        detailFile: { type: ['string', 'null'] }
      },
      required: ['passed', 'exitCode'],
      additionalProperties: true
    },
    handler: async (args) => {
      const d = await ensureDriver()
      // 未传的玩法参数继承最近一次 autoplay / explore 的配置
      const gameplay = inheritGameplay(args)
      // 先停掉可能仍在运行的后台追踪/覆盖率，避免 Profiler 重复启动
      if (tracer) {
        await tracer.stop().catch(() => null)
        tracer = null
      }
      if (coverage) {
        await coverage.stop().catch(() => null)
        coverage = null
      }

      const { file: baseFile } = baselineFor(d)
      const bundle = await screencast.wrap(d, args, () =>
        runSession(d, {
          mode: args.mode,
          seconds: args.seconds,
          maxActions: args.maxActions,
          maxGames: args.maxGames,
          coverageGuided: args.coverageGuided,
          ...gameplay,
          thresholds: { fpsDropPct: args.fpsDropPct, heapGrowPct: args.heapGrowPct },
          baselineFile: baseFile,
          title: args.title,
          baseName: args.baseName,
          embedImages: args.embedImages,
          visual: visualFindings,
          invariants: getInvariants().list().length ? getInvariants() : null,
          strictWarnings: args.strictWarnings === true,
          onLog: (line) => process.stderr.write(line + '\n')
        })
      )

      const baselineExists = fs.existsSync(baseFile)
      let baselineSaved = null
      if (bundle.perf && (args.updateBaseline || !baselineExists)) {
        baselineSaved = saveBaseline(baseFile, bundle.perf, { mode: bundle.mode, source: 'wxgame_ci' })
      }

      // 复用流水线里的追踪/覆盖率实例，方便后续 wxgame_trace / wxgame_coverage 读取
      tracer = bundle._tracer || null
      coverage = bundle._coverage || null
      lastPerf = bundle.perf || null
      lastRun = {
        run: bundle.summary,
        anomalies: bundle.summary.anomalies || [],
        trace: bundle.summary.trace || [],
        coverage: bundle.coverage || null,
        perf: lastPerf,
        visual: visualFindings
      }

      // 主动更新基线时忽略性能回退，但仍要求没有功能异常
      const anomalyList = bundle.summary.anomalies || []
      const warningCount = (bundle.warnings || []).length
      const strictWarnFail = args.strictWarnings === true && warningCount > 0
      const passed = bundle.passed || (args.updateBaseline === true && anomalyList.length === 0 && !strictWarnFail)

      const clusters = bundle.analysis.clusters
      const out = {
        passed,
        exitCode: passed ? 0 : 1,
        mode: bundle.mode,
        anomalies: anomalyList.length,
        anomalyKinds: bundle.summary.anomalyKinds || [],
        anomalyPreview: anomalyList.slice(0, 5).map((a) => ({ kind: a.kind, brief: a.brief || a.message || '' })),
        warnings: warningCount,
        clusterCount: Array.isArray(clusters) ? clusters.length : 0,
        coverage: bundle.coverage && bundle.coverage.totals ? bundle.coverage.totals : null,
        coverageDelta: bundle.summary.coverageDelta || null,
        perf: bundle.perf,
        perfBaseline: bundle.baseline ? bundle.baseline.performance : null,
        perfRegression: bundle.perfRegression,
        report: bundle.report,
        baselineFile: baseFile,
        baselineSaved,
        screencast: bundle.screencast || undefined,
        inheritedGameplay: Object.keys(pickGameplay(args)).length ? undefined : gameplay
      }
      if (out.coverageDelta && Array.isArray(out.coverageDelta.cells)) {
        const { cells, ...rest } = out.coverageDelta
        out.coverageDelta = { ...rest, cellCount: cells.length }
      }
      // 默认只回摘要：聚类、异常明细、告警全部落盘
      if (args.summaryOnly !== false) {
        try {
          out.detailFile = d.saveArtifact(
            `traces/ci-${stamp()}.json`,
            Buffer.from(
              JSON.stringify({ ...out, clusters, warnings: bundle.warnings || [], analysis: bundle.analysis }, null, 2)
            )
          )
        } catch (e) {
          // 落盘失败时回传聚类，避免信息丢失
          out.clusters = clusters
        }
        out.summaryOnly = true
      } else {
        out.clusters = clusters
      }
      return {
        content: [jsonText(out), ...screencastImages({ screencast: out.screencast, anomalyCount: out.anomalies }, inlineKeyframeCount(args, { screencast: out.screencast, anomalyCount: out.anomalies }))],
        structuredContent: out
      }
    }
  },
  {
    name: 'wxgame_preflight',
    description:
      '上线前自检：检查必需 wx API、基础库版本、窗口信息与首帧/首屏耗时。action=check 检测当前页面；action=startup 先重载再测冷启动（会销毁当前页面，放流程最后）。若当前开发者工具版本重载后不重建模拟器，返回 restartUnsupported:true 与恢复提示。缺失 API 或启动过慢会产出高优先级异常。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['check', 'startup'], description: 'check | startup，默认 check' },
        apis: { type: 'array', items: { type: 'string' }, description: '自定义必需 API 列表' },
        firstFrameTimeoutMs: { type: 'number', description: '首帧检测超时，默认 10000' },
        slowStartMs: { type: 'number', description: '首帧慢启动阈值，默认 5000' }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'check'
      if (action === 'startup') {
        if (tracer) {
          await tracer.stop().catch(() => null)
          tracer = null
        }
        // 重载页面测冷启动；部分开发者工具版本重载会销毁模拟器渲染页且不自动重建
        let reloaded = false
        try {
          await d.cdp.reload({ timeoutMs: 8000 })
          reloaded = true
        } catch (e) {
          // 连接随页面销毁关闭，属于可预期失败
        }
        if (!reloaded) {
          const target = await waitForTarget({ port: d.port || 9222, timeoutMs: 12000 })
          if (!target) {
            const res = {
              action,
              at: new Date().toISOString(),
              mode: 'preflight',
              ok: false,
              restartUnsupported: true,
              hint:
                '当前开发者工具版本 Page.reload 后不会重建模拟器页面（目标已消失）。请在开发者工具中重新“编译”，等首屏出现后调用 wxgame_attach，再用 action=check 测首帧；或改用 wxgame_lifecycle trigger 验证前后台。',
              anomalies: [{ at: new Date().toISOString(), kind: 'restart_failed', brief: 'Page.reload 后模拟器页面未恢复', severity: 'high' }],
              anomalyCount: 1
            }
            attachSection('preflight', res, res.anomalies)
            return { content: [jsonText(res)] }
          }
          await d.attach({ calibrate: false }).catch(() => null)
        }
      }
      const res = await runPreflight(d, {
        apis: args.apis,
        firstFrameTimeoutMs: args.firstFrameTimeoutMs,
        slowStartMs: args.slowStartMs
      })
      res.action = action
      attachSection('preflight', res, res.anomalies)
      return { content: [jsonText(res)] }
    }
  },
  {
    name: 'wxgame_network',
    description:
      '网络：监测请求与失败、弱网/离线模拟、资源加载失败注入、请求录制与回放。action=emulate 弱网 | record 录制 | recordStop 停止并落盘 | replay 回放 | injectFail 注入失败 | restore 恢复全部网络设置。失败会并入报告与 CI 判定。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['start', 'stop', 'get', 'emulate', 'restore', 'clear', 'record', 'recordStop', 'replay', 'injectFail'],
          description: 'start | stop | get | emulate | restore | clear | record | recordStop | replay | injectFail，默认 get'
        },
        latencyMs: { type: 'number', description: 'emulate：模拟延迟（毫秒）' },
        downloadKbps: { type: 'number', description: 'emulate：下载限速 KB/s，0 不限速' },
        uploadKbps: { type: 'number', description: 'emulate：上传限速 KB/s，0 不限速' },
        offline: { type: 'boolean', description: 'emulate：是否模拟离线' },
        file: { type: 'string', description: 'recordStop / replay：录制文件名（相对 artifacts 目录，录制文件统一放 traces/ 下）' },
        strict: { type: 'boolean', description: 'replay：未录制的请求是否判为失败，默认 false（放行）' },
        urlPattern: { type: 'string', description: 'injectFail：URL 正则，如 "\\.png(\\?|$)"，默认匹配全部' },
        resourceType: { type: 'string', description: 'injectFail：资源类型，如 Image / Media / Script / XHR / Font，不传则不限' },
        mode: { type: 'string', enum: ['fail', 'slow'], description: 'injectFail：fail 直接失败（默认），slow 延迟放行模拟超时' },
        errorReason: { type: 'string', description: 'injectFail：失败原因，如 Failed / TimedOut / ConnectionRefused / InternetDisconnected，默认 Failed' },
        delayMs: { type: 'number', description: 'injectFail：slow 模式的延迟毫秒，默认 30000' }
      }
    },
    outputSchema: SCHEMA_OBJ,
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'get'
      if (action === 'start') {
        if (networkMonitor) await networkMonitor.stop().catch(() => null)
        networkMonitor = new NetworkMonitor(d)
        const started = await networkMonitor.start()
        return { content: [jsonText(started)] }
      }
      if (action === 'stop') {
        if (!networkMonitor) return { content: [jsonText({ stopped: false, reason: '未启动网络监测' })] }
        const summary = await networkMonitor.stop()
        networkMonitor = null
        attachSection('network', summary)
        return { content: [jsonText({ stopped: true, ...summary })] }
      }
      if (action === 'emulate') {
        const net = await ensureNetwork(d)
        const throttle = await net.emulate({
          offline: args.offline === true,
          latencyMs: args.latencyMs,
          downloadKbps: args.downloadKbps,
          uploadKbps: args.uploadKbps
        })
        return { content: [jsonText({ emulated: true, throttle })] }
      }
      if (action === 'record') {
        const net = await ensureNetwork(d)
        return { content: [jsonText({ ...(await net.startRecord()), hint: '操作游戏产生请求后，用 {action:"recordStop"} 停止并落盘' })] }
      }
      if (action === 'recordStop') {
        if (!networkMonitor || !networkMonitor.recording) {
          return { content: [jsonText({ recorded: false, reason: '当前没有在录制，先执行 {action:"record"}' })] }
        }
        return { content: [jsonText(await networkMonitor.stopRecord(d.artifactPath(args.file || `traces/network-rec-${stamp()}.json`)))] }
      }
      if (action === 'replay') {
        const net = await ensureNetwork(d)
        const r = await net.startReplay(resolvePath(args.file), { strict: args.strict === true })
        return {
          content: [
            jsonText({
              ...r,
              hint: '回放只拦截开启后发出的请求；已缓存的资源不会重新请求，需要确定性结果时可先重载页面'
            })
          ]
        }
      }
      if (action === 'injectFail') {
        const net = await ensureNetwork(d)
        const r = await net.injectFail({
          urlPattern: args.urlPattern,
          resourceType: args.resourceType || null,
          mode: args.mode,
          delayMs: args.delayMs === undefined ? 30000 : args.delayMs,
          errorReason: args.errorReason
        })
        return {
          content: [
            jsonText({
              ...r,
              hint: '注入只影响之后发出的请求；已加载的资源不会重新请求，可配合重载页面验证。测完用 {action:"restore"} 恢复'
            })
          ]
        }
      }
      if (action === 'restore') {
        const net = await ensureNetwork(d)
        const r = await net.restore()
        return { content: [jsonText(r)] }
      }
      if (action === 'clear') {
        const net = await ensureNetwork(d)
        return { content: [jsonText(net.clear())] }
      }
      if (!networkMonitor) return { content: [jsonText({ running: false, note: '未启动网络监测，先 action=start' })] }
      const summary = networkMonitor.summary()
      attachSection('network', summary)
      return { content: [jsonText({ running: networkMonitor.running, ...summary })] }
    }
  },
  {
    name: 'wxgame_fuzz',
    description:
      '输入鲁棒性测试：随机执行多点触控、连点、越界点击、长按与快速拖拽，并做点击响应性（死区）检测。可指定 seed 复现；异常仍走 tracer 与源码行定位。',
    inputSchema: {
      type: 'object',
      properties: {
        seconds: { type: 'number', description: '运行时长（秒），默认 15' },
        maxActions: { type: 'number', description: '最多动作数，0 表示只按时长' },
        intervalMs: { type: 'number', description: '动作间隔，默认 120' },
        seed: { type: 'number', description: '随机种子，用于复现' },
        checkResponse: { type: 'boolean', description: '是否检测点击后画面是否变化，默认 true' },
        responseEvery: { type: 'number', description: '每 N 个动作抽检一次响应性，默认 2' },
        flagDeadZones: { type: 'boolean', description: '是否把疑似死区判为异常，默认 false' },
        strictWarnings: { type: 'boolean', description: '是否把 console.warn 判为失败，默认 false' }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      await getResolver(d)
      if (tracer) await tracer.stop().catch(() => null)
      tracer = new Tracer(d, { captureCdp: true })
      await tracer.start().catch(() => null)
      const out = await runFuzz(d, {
        seconds: args.seconds,
        maxActions: args.maxActions,
        intervalMs: args.intervalMs,
        seed: args.seed,
        checkResponse: args.checkResponse !== false,
        responseEvery: args.responseEvery,
        flagDeadZones: args.flagDeadZones === true,
        strictWarnings: args.strictWarnings === true,
        tracer,
        onLog: (line) => process.stderr.write(line + '\n')
      })
      attachSection('fuzz', out, out.anomalies)
      return { content: [jsonText(out)] }
    }
  },
  {
    name: 'wxgame_soak',
    description:
      '长稳测试：持续运行并采样 FPS 与堆内存，检测内存增长趋势、错误累积与低帧率；restartEveryMs>0 时周期性重启验证恢复能力。',
    inputSchema: {
      type: 'object',
      properties: {
        seconds: { type: 'number', description: '运行时长（秒），默认 60' },
        intervalMs: { type: 'number', description: '主循环间隔，默认 200' },
        sampleMs: { type: 'number', description: '内存采样间隔，默认 2000' },
        heapGrowPct: { type: 'number', description: '堆增长告警阈值（%），默认 25' },
        restartEveryMs: { type: 'number', description: '每隔多久重启一次（毫秒），0 不重启' },
        restartMode: {
          type: 'string',
          enum: ['reload', 'tap'],
          description: 'reload = Page.reload；tap = 点击游戏内重开按钮（更通用），默认 reload'
        },
        restartX: { type: 'number', description: 'restartMode=tap 时的重开按钮 X（游戏坐标）' },
        restartY: { type: 'number', description: 'restartMode=tap 时的重开按钮 Y（游戏坐标）' },
        fpsSource: {
          type: 'string',
          enum: ['auto', 'probe', 'databus'],
          description: 'FPS 来源：auto 优先游戏帧号、其次渲染探针；probe 只看渲染探针；databus 只看游戏帧号'
        },
        leakCheck: { type: 'boolean', description: '是否监控监听器/定时器泄漏（净增长超阈值判为 listener_leak），默认 false' },
        leakThreshold: { type: 'number', description: '泄漏判定：净增长超过多少算泄漏，默认 50' },
        strictWarnings: { type: 'boolean', description: '是否把 console.warn 判为失败，默认 false' }
      }
    },
    outputSchema: SCHEMA_OBJ,
    handler: async (args) => {
      const d = await ensureDriver()
      await getResolver(d)
      if (tracer) await tracer.stop().catch(() => null)
      tracer = new Tracer(d, { captureCdp: true })
      await tracer.start().catch(() => null)
      const out = await runSoak(d, {
        seconds: args.seconds,
        intervalMs: args.intervalMs,
        sampleMs: args.sampleMs,
        heapGrowPct: args.heapGrowPct,
        restartEveryMs: args.restartEveryMs,
        restartMode: args.restartMode,
        restartX: args.restartX,
        restartY: args.restartY,
        fpsSource: args.fpsSource,
        leakCheck: args.leakCheck === true,
        leakThreshold: args.leakThreshold,
        strictWarnings: args.strictWarnings === true,
        tracer,
        onLog: (line) => process.stderr.write(line + '\n')
      })
      attachSection('stability', out, out.anomalies)
      return { content: [jsonText(out)] }
    }
  },
  {
    name: 'wxgame_lifecycle',
    description:
      '生命周期测试：安装钩子后合成触发 hide/show/memoryWarning/audioInterruption*/windowResize，验证状态可读、帧继续推进且不黑屏。注意触发的是游戏注册的回调，不等同真机前后台。action=restart 为实验性能力：通过 Page.reload 尝试恢复，微信开发者工具下可能无法重新拉起游戏，失败时会返回替代操作提示。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['install', 'trigger', 'restart', 'get'],
          description: 'install | trigger | restart | get，默认 get'
        },
        event: {
          type: 'string',
          enum: ['hide', 'show', 'memoryWarning', 'audioInterruptionBegin', 'audioInterruptionEnd', 'windowResize'],
          description: 'hide | show | memoryWarning | audioInterruptionBegin | audioInterruptionEnd | windowResize'
        },
        settleMs: { type: 'number', description: '触发后等待时间，默认 400' },
        observeMs: { type: 'number', description: '观察帧推进的等待时间，默认 600' }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'get'
      if (action === 'install') {
        const r = await lifecycle.install(d)
        return { content: [jsonText(r)] }
      }
      if (action === 'trigger') {
        const r = await lifecycle.trigger(d, args.event || 'hide', { settleMs: args.settleMs, observeMs: args.observeMs })
        appendLifecycle(r)
        return { content: [jsonText(r)] }
      }
      if (action === 'restart') {
        const r = await lifecycle.restart(d)
        if (r.ok === false) {
          r.hint =
            'Page.reload 在微信开发者工具下可能无法重新拉起游戏：请在开发者工具中手动点击“编译”，等首屏出现后重新调用 wxgame_attach；或改用 wxgame_tap 点击游戏内重开按钮验证恢复。'
        }
        appendLifecycle({ event: 'restart', ...r })
        return { content: [jsonText(r)] }
      }
      const st = await lifecycle.status(d)
      const lr = ensureLastRun('lifecycle')
      return { content: [jsonText({ ...st, recent: lr.run.lifecycle || [] })] }
    }
  },
  {
    name: 'wxgame_invariants',
    description:
      '业务不变量：action=set 设置「每步都必须成立」的断言表达式（返回真值即通过），clear 清除，check 立即校验，get 列出。builtin 列出内置模板（数值有限、非负、区间、数组长度上限），带 name + expr 时按模板登记；mine 在正常运行中采样数值路径并生成区间候选；load 批量登记。设置后 autoplay/explore/ci 每轮自动检查，违反记录 invariant_violation。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['set', 'clear', 'check', 'get', 'mine', 'load', 'builtin'], description: 'set | clear | check | get | mine | load | builtin，默认 get' },
        name: { type: 'string', description: '不变量名称' },
        expr: { type: 'string', description: '在游戏上下文求值的表达式，真值表示成立' },
        message: { type: 'string', description: '失败时的说明' },
        severity: { type: 'string', enum: ['high', 'medium', 'low'], description: 'high | medium | low，默认 high' },
        exprs: { type: 'array', items: { type: 'string' }, description: 'mine 时采样的根表达式（返回对象或数组），默认取最近一次探索的状态表达式或 GameGlobal.databus' },
        samples: { type: 'number', description: 'mine 时的采样次数，默认 20' },
        intervalMs: { type: 'number', description: 'mine 时的采样间隔毫秒，默认 200' },
        depth: { type: 'number', description: 'mine 时对象展开层数，默认 3' },
        register: { type: 'boolean', description: 'mine 时是否直接把生成的区间登记为不变量，默认 false（只返回候选）' },
        min: { type: 'number', description: 'builtin=range 的下界' },
        max: { type: 'number', description: 'builtin=range 的上界 / builtin=arrayMax 的长度上限' },
        items: { type: 'array', items: { type: 'object' }, description: 'load 时批量登记的不变量 [{name, expr, severity}]' }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const engine = getInvariants()
      if (args.action === 'builtin') {
        if (!args.name) return { content: [jsonText({ templates: Object.entries(BUILTIN).map(([name, t]) => ({ name, desc: t.desc })) })] }
        const item = engine.builtin(args.name, { expr: args.expr, message: args.message, severity: args.severity, min: args.min, max: args.max })
        return { content: [jsonText({ set: item, total: engine.list().length })] }
      }
      if (args.action === 'mine') {
        const roots = Array.isArray(args.exprs) && args.exprs.length ? args.exprs.map(String) : [lastGameplay.stateExpr || 'GameGlobal.databus']
        const r = await engine.mineRanges(d, { exprs: roots, samples: args.samples, intervalMs: args.intervalMs, depth: args.depth })
        if (args.register === true) r.loaded = engine.load(r.items)
        return { content: [jsonText(r)] }
      }
      if (args.action === 'load') {
        if (!Array.isArray(args.items)) throw new Error('load 需要 items（[{name, expr, severity}]）')
        return { content: [jsonText(engine.load(args.items))] }
      }
      const action = args.action || 'get'
      if (action === 'set') {
        if (!args.name) throw new Error('set 需要 name')
        const item = engine.set(args.name, args.expr || 'true', { message: args.message, severity: args.severity })
        const lr = ensureLastRun('invariants')
        lr.run.invariants = engine.list()
        return { content: [jsonText({ set: item, total: engine.list().length })] }
      }
      if (action === 'clear') {
        const r = engine.clear(args.name)
        const lr = ensureLastRun('invariants')
        lr.run.invariants = engine.list()
        return { content: [jsonText({ ...r, total: engine.list().length })] }
      }
      if (action === 'check') {
        const r = await engine.check(d)
        const lr = ensureLastRun('invariants')
        lr.run.invariants = engine.list()
        if (r.violations.length) {
          mergeAnomalies(r.violations.map((v) => ({ at: new Date().toISOString(), kind: 'invariant_violation', brief: `${v.message}（${v.name}）`, expr: v.expr, severity: v.severity, error: v.error })))
        }
        return { content: [jsonText(r)] }
      }
      return { content: [jsonText({ items: engine.list(), total: engine.list().length })] }
    }
  },
  {
    name: 'wxgame_checkpoint',
    description:
      '命名截图检查点：action=save 保存黄金基线，compare 按名字对比并输出差异比例与差异图，list 列出。适合关键界面视觉回归。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'compare', 'list'], description: 'save | compare | list，默认 list' },
        name: { type: 'string', description: '检查点名称' },
        threshold: { type: 'number', description: '像素差异阈值，默认 24' },
        ratioThreshold: { type: 'number', description: '允许的差异比例，默认 0.005' },
        limit: { type: 'number', description: 'list 时最多返回条数，不传则返回全部' },
        offset: { type: 'number', description: 'list 时跳过的条数，默认 0' },
        clip: {
          type: 'object',
          description: '可选截图区域（游戏坐标）',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' }
          }
        }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'list'
      if (action === 'save') {
        if (!args.name) throw new Error('save 需要 name')
        const r = await checkpoint.save(d, args.name, { clip: args.clip })
        return { content: [jsonText(r)] }
      }
      if (action === 'compare') {
        if (!args.name) throw new Error('compare 需要 name')
        const r = await checkpoint.compare(d, args.name, {
          clip: args.clip,
          threshold: args.threshold,
          ratioThreshold: args.ratioThreshold
        })
        const lr = ensureLastRun('checkpoint')
        const list = Array.isArray(lr.run.checkpoints) ? lr.run.checkpoints : []
        list.push({ name: r.name, passed: r.passed, diffRatio: r.diffRatio, diffFile: r.diffFile, baselineFile: r.baselineFile, at: new Date().toISOString() })
        lr.run.checkpoints = list
        if (!r.passed) {
          mergeAnomalies([{ at: new Date().toISOString(), kind: 'checkpoint_mismatch', brief: `检查点 ${r.name} 不一致，差异比例 ${r.diffRatio}`, diffFile: r.diffFile }])
        }
        return { content: [jsonText(r)] }
      }
      const data = checkpoint.list(d)
      if (args.limit == null && args.offset == null) return { content: [jsonText(data)] }
      const offset = Math.max(0, Number(args.offset) || 0)
      const limit = args.limit == null ? data.items.length : Math.max(0, Number(args.limit))
      const items = data.items.slice(offset, offset + limit)
      return {
        content: [
          jsonText({
            ...data,
            total: data.count,
            offset,
            limit,
            hasMore: offset + items.length < data.count,
            items
          })
        ]
      }
    }
  },
  {
    name: 'wxgame_emulate',
    description:
      '设备与环境模拟：action=apply 切换视口与 DPR 并重新校准触控（尺寸同步到 wx.getSystemInfoSync / getWindowInfo / getSystemInfo）| device 模拟电量/定位/网络类型 | info 列出预设 | restore 恢复 | safeArea 读取胶囊按钮/安全区并检查元素是否被遮挡 | rotate 运行中横竖屏互换并触发 wx.onWindowResize。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['apply', 'restore', 'info', 'safeArea', 'rotate', 'device'], description: 'apply | restore | info | safeArea | rotate | device，默认 info' },
        deviceKind: { type: 'string', enum: ['battery', 'location', 'network'], description: 'device：模拟类型，必填' },
        level: { type: 'number', description: 'device=battery：电量 0-100，默认 20' },
        charging: { type: 'boolean', description: 'device=battery：是否充电中，默认 false' },
        latitude: { type: 'number', description: 'device=location：纬度，默认 31.2304' },
        longitude: { type: 'number', description: 'device=location：经度，默认 121.4737' },
        accuracy: { type: 'number', description: 'device=location：精度（米），默认 30' },
        speed: { type: 'number', description: 'device=location：速度，默认 0' },
        networkType: { type: 'string', enum: ['wifi', '2g', '3g', '4g', '5g', 'none', 'unknown'], description: 'device=network：网络类型，默认 wifi' },
        preset: {
          type: 'string',
          enum: [
            'iphone6',
            'iphone12',
            'iphone14promax',
            'pixel',
            'ipad',
            'small',
            'iphone12_landscape',
            'iphone14promax_landscape',
            'pixel_landscape',
            'ipad_landscape',
            'small_landscape'
          ],
          description: 'apply/rotate：预设名，含 *_landscape 横屏预设'
        },
        width: { type: 'number', description: 'apply：视口宽（CSS 像素）' },
        height: { type: 'number', description: 'apply：视口高（CSS 像素）' },
        dpr: { type: 'number', description: 'apply：设备像素比' },
        mobile: { type: 'boolean', description: 'apply：是否移动端视口，默认 true' },
        elements: {
          type: 'array',
          description: 'safeArea：要检查的 UI 元素（游戏坐标），如 [{name:"设置按钮", x:300, y:20, w:44, h:44}]',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }
          }
        },
        checkpoint: { type: 'string', description: 'rotate：旋转后与该检查点对比（可选）' },
        settleMs: { type: 'number', description: 'rotate：切换后等待界面稳定的时间（毫秒）' }
      }
    },
    outputSchema: SCHEMA_OBJ,
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'info'
      if (action === 'device') {
        if (!args.deviceKind) throw new Error('device 需要 deviceKind（battery | location | network）')
        const specs = inject.deviceSpec(args.deviceKind, args)
        const wanted = new Set(specs.reduce((all, s) => all.concat(s.apis), []))
        // 返回本次涉及的 API 里已生效的（注入状态里的 patched 是累计列表）
        const patched = []
        const missing = []
        for (const spec of specs) {
          const r = await inject.patchWxApis(d, spec)
          for (const name of r.patched || []) if (wanted.has(name) && !patched.includes(name)) patched.push(name)
          if (r.missing && r.missing.length) missing.push(...r.missing)
        }
        attachSection('inject', { device: { kind: args.deviceKind, patched } })
        return {
          content: [
            jsonText({
              emulated: true,
              kind: args.deviceKind,
              patched,
              missing,
              hint: (missing.length ? 'missing 表示当前基础库没有这些 API；' : '') + '游戏重新读取对应接口时生效（已缓存的旧值不会变）；用 wxgame_inject {action:"restore", scope:"wxApi"} 还原'
            })
          ]
        }
      }
      if (action === 'safeArea') {
        const r = await emulate.safeArea(d, { elements: args.elements })
        attachSection('safeArea', { ...r, anomalies: undefined }, r.anomalies)
        return { content: [jsonText(r)] }
      }
      if (action === 'rotate') {
        const r = await emulate.rotate(d, { preset: args.preset, checkpoint: args.checkpoint, settleMs: args.settleMs })
        attachSection('emulate', { ...r, anomalies: undefined }, r.anomalies)
        return { content: [jsonText(r)] }
      }
      if (action === 'apply') {
        const r = await emulate.apply(d, {
          preset: args.preset,
          width: args.width,
          height: args.height,
          dpr: args.dpr,
          mobile: args.mobile
        })
        attachSection('emulate', r, r.anomalies)
        return { content: [jsonText(r)] }
      }
      if (action === 'restore') {
        const r = await emulate.restore(d)
        return { content: [jsonText(r)] }
      }
      return { content: [jsonText(emulate.info(d))] }
    }
  },
  {
    name: 'wxgame_plan_behavior',
    description:
      '生成《行为测试实施方案》：扫描被测工程里的单元测试，结合当前运行状态，产出一份含可执行用例 JSON 的 Markdown 文档。文档需要用户审核后才能执行（见 wxgame_run_behavior）。先 attach 并进入要测的页面再调用。',
    inputSchema: {
      type: 'object',
      properties: {
        projectRoot: { type: 'string', description: '被测工程根目录（与 wxgame_attach 的 projectRoot 一致）；未传时沿用 attach 时传入的值' }
      }
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const project = args.projectRoot || d.projectRoot
      if (!project) throw new Error('缺少工程目录：请先以 projectRoot 参数 wxgame_attach，或在本调用里传入 projectRoot')
      const tests = behavior.scanUnitTests(project)
      const L = await d.layout()
      const runtime = { gameW: L.gameW, gameH: L.gameH }
      const globals = await d.eval('JSON.stringify(Object.keys(GameGlobal).filter(function (k) { return !/^__/.test(k) }))').catch(() => '[]')
      let keys = []
      try { keys = JSON.parse(globals) } catch (e) { /* 取不到全局变量时按没有状态对象处理 */ }
      const STATE_KEYS = ['databus', 'store', 'state', 'app', 'gameState']
      const key = STATE_KEYS.find((k) => keys.includes(k))
      Object.assign(runtime, { stateExpr: key ? `JSON.stringify(GameGlobal.${key})` : null, hasDatabus: key === 'databus' })
      const planName = 'plans/behavior-plan-' + stamp() + '.md'
      const { md, cases } = behavior.buildPlanMd({ project, tests, runtime, planFile: d.artifactPath(planName) })
      const planFile = d.saveArtifact(planName, Buffer.from(md, 'utf8'))
      const ready = cases.filter((c) => !behavior.isDraft(c)).length
      const out = {
        ok: true,
        file: planFile,
        projectRoot: project,
        unitTests: { files: tests.files.length, cases: tests.cases.length, active: tests.cases.filter((c) => !c.skipped).length },
        cases: { total: cases.length, ready, draft: cases.length - ready },
        runtime,
        note: '方案已生成，需要用户审核。把方案内容（用例清单和待补充项）展示给用户；用户确认或补充后调用 wxgame_run_behavior {file, approved: true} 执行。未获确认不要执行。'
      }
      return { content: [jsonText(out)], isError: false }
    }
  },
  {
    name: 'wxgame_run_behavior',
    description:
      '按审核通过的《行为测试实施方案》执行行为测试。必须先由用户审核方案，再带 approved: true 调用；用例的 steps 写法与 wxgame_run 相同。逐条执行用例，每条用例失败即停止该条并继续下一条，返回每条用例的步骤结果。',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '方案文档路径（wxgame_plan_behavior 返回的 file）' },
        approved: { type: 'boolean', description: '用户已审核通过方案。必须为 true 才会执行' },
        only: { type: 'array', items: { type: 'string' }, description: '只执行标题在此列表中的用例（可选）' }
      },
      required: ['file', 'approved']
    },
    handler: async (args) => {
      if (args.approved !== true) throw new Error('未获确认：行为测试方案需要用户审核通过后才能执行。请把方案内容给用户确认，确认后带 approved: true 重新调用')
      const d = await ensureDriver()
      const file = resolvePath(args.file)
      const plan = behavior.parsePlan(file)
      const only = Array.isArray(args.only) && args.only.length ? new Set(args.only.map(String)) : null
      const cases = plan.cases.map((c, i) => ({ ...c, n: i + 1 })).filter((c) => !only || only.has(c.title) || only.has(String(c.n)))
      if (!cases.length) throw new Error('方案里没有符合条件的用例（only 没有匹配到任何用例标题）')
      const results = []
      const t0 = Date.now()
      for (const c of cases) {
        if (behavior.isDraft(c)) { results.push({ n: c.n, title: c.title, status: 'draft', reason: '步骤为空，待补充' }); continue }
        process.stderr.write(`[behavior] #${c.n} ${c.title}\n`)
        const res = await runSteps(d, c.steps, { captureOnFail: false, resolve: resolvePath, onLog: (line) => process.stderr.write(line + '\n') })
        results.push({ n: c.n, title: c.title, status: res.ok ? 'passed' : 'failed', steps: res.steps, executed: res.executed, failed: res.failed || null, results: res.results })
      }
      const passed = results.filter((r) => r.status === 'passed').length
      const failed = results.filter((r) => r.status === 'failed').length
      // 与 wxgame_run 相同的运行记录结构：跑完可以直接 wxgame_report / wxgame_analyze
      lastRun = {
        run: { at: new Date().toISOString(), mode: 'behavior', title: plan.name || null, durationMs: Date.now() - t0, steps: results.reduce((s, r) => s + (r.steps || 0), 0), executed: results.length, ok: failed === 0, failed: failed ? `${failed} 条用例失败` : null, failShot: null, anomalyCount: 0, anomalyKinds: [] },
        anomalies: [],
        trace: [],
        coverage: null,
        perf: lastPerf,
        runResults: results.flatMap((r) => (r.results || []).map((s) => ({ ...s, case: r.title })))
      }
      const out = {
        ok: failed === 0,
        plan: file,
        cases: { total: results.length, passed, failed, draft: results.filter((r) => r.status === 'draft').length },
        results,
        note: results.some((r) => r.status === 'draft') ? '状态为 draft 的用例步骤为空，执行时已跳过；需要补齐步骤后重新执行。' : undefined
      }
      return { content: [jsonText(out)], isError: failed > 0 }
    }
  },
  {
    name: 'wxgame_compare_design',
    description:
      '设计图还原度测试：把设计稿与运行中的游戏画面比对。design 传 Pencil 设计稿（.pen）时，按名字把设计图层对应到运行中的节点，逐层比对位置与尺寸；design 传图片（PNG 路径或 URL）时，与当前截图做像素差异（仅供参考）。先用 wxgame_node_tree 确认节点名与设计图层名一致。',
    inputSchema: {
      type: 'object',
      properties: {
        design: { type: 'string', description: '设计稿来源：.pen 文件绝对路径、PNG 图片路径或可直接下载的图片地址。来源由用户提供' },
        frame: { type: 'string', description: '设计稿里作为画布的根图层 id 或名称（.pen 有多个画板时使用）；默认取第一个带尺寸的图层' },
        tolerance: { type: 'number', description: '位置与尺寸允许的偏差（像素，默认 2）' }
      },
      required: ['design']
    },
    handler: async (args) => {
      if (!args.design) throw new Error(design.NO_DESIGN)
      const d = await ensureDriver()
      const des = await design.loadDesign(args.design)
      if (des.kind === 'image') {
        const shot = await d.screenshot()
        const diff = design.imageDiff(des.image, shot)
        const out = { ok: !diff.error, design: { source: des.source, kind: 'image' }, image: { diffRatio: diff.diffRatio, changedPixels: diff.changedPixels, compared: diff.compared, boundingBox: diff.boundingBox, error: diff.error, referenceOnly: true }, note: '图片比对只作参考：像素差异受字体渲染、模拟器缩放和动态内容影响，不能作为还原度的结论。' }
        return { content: [jsonText(out)], isError: false }
      }
      const L = await d.layout()
      const tree = await nodes.fetchTree(d, { inject: true })
      const flat = nodes.flatten(tree.tree || tree, { includeInvisible: false })
      const scale = design.scaleOf(des.frame, L.gameW)
      const layers = design.comparable(des.layers)
      const { rows, unmatched, globalOffset } = design.compareGeometry(layers, design.matcher(flat), { scale, tolerance: args.tolerance })
      const passed = rows.filter((r) => r.ok).length
      const out = {
        ok: rows.length > 0 && passed === rows.length,
        design: { source: des.source, kind: 'pen', frame: des.frame },
        scale,
        rows,
        summary: { compared: rows.length, passed, failed: rows.length - passed, unmatchedLayers: unmatched },
        globalOffset,
        note: rows.length ? undefined : '设计图层没有对应到任何运行中的节点：请确认游戏停在设计稿对应的画面，并且节点名与设计图层名一致（用 wxgame_node_tree 查看）。'
      }
      // 比对结果本身是正常返回：有差异体现在 ok:false 里，不按工具错误处理
      return { content: [jsonText(out)], isError: false }
    }
  },
  {
    name: 'wxgame_run',
    description:
      '批量脚本：一次调用按顺序执行多步操作（截图/找图/点击/拖拽/长按/等待/断言/取状态），只回传最终结果，是省 token 的首选方式。步骤失败即停止并自动截图留证（原图落盘，缩放图内联）。',
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          description: '步骤列表，按顺序执行；坐标可引用之前用 as 保存的变量',
          items: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: ['screenshot', 'findImage', 'tap', 'longPress', 'drag', 'waitFor', 'assert', 'state', 'eval', 'sleep', 'nodeFind', 'nodeTap', 'assertNode'],
                description: 'screenshot | findImage | tap | longPress | drag | waitFor | assert | state | eval | sleep | nodeFind | nodeTap | assertNode'
              },
              as: { type: 'string', description: '把本步结果存为变量，供后续步骤引用（如找图结果 "btn"）' },
              onFail: { type: 'string', enum: ['stop', 'continue', 'skip'], description: '失败处理：stop 停止（默认）| continue 继续 | skip 跳过后续 N 步（见 skip）' },
              skip: { type: 'number', description: 'onFail=skip 时跳过的步数，默认 1' },
              settleMs: { type: 'number', description: '本步成功后等待的毫秒数' },
              template: { type: 'string', description: 'findImage：模板图片路径（之前截图 save 的文件可直接用）' },
              clip: {
                type: 'object',
                description: 'findImage：从当前画面裁剪作为模板；screenshot：只截取该区域（游戏坐标）',
                properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }
              },
              threshold: { type: 'number', description: 'findImage：匹配阈值，默认 0.9' },
              scales: { type: 'array', items: { type: 'number' }, description: 'findImage：多尺度匹配，如 [0.8,1,1.25]' },
              save: { type: 'string', description: 'screenshot：保存文件名（相对 artifacts）' },
              inline: { type: 'boolean', description: 'screenshot：是否内联该截图，默认 false（只回路径）' },
              scale: { type: 'number', description: 'screenshot：内联时的缩放比例，默认 1' },
              x: { type: 'number', description: 'tap/longPress：X 坐标（游戏坐标）' },
              y: { type: 'number', description: 'tap/longPress：Y 坐标（游戏坐标）' },
              use: { type: 'string', description: 'tap/longPress：使用某变量的坐标（取 centerX/centerY 或 x/y），如 "btn"' },
              dx: { type: 'number', description: 'tap：使用变量坐标时 X 的偏移' },
              dy: { type: 'number', description: 'tap：使用变量坐标时 Y 的偏移' },
              holdMs: { type: 'number', description: 'longPress：按压时长，默认 800' },
              fromX: { type: 'number', description: 'drag：起点 X' },
              fromY: { type: 'number', description: 'drag：起点 Y' },
              toX: { type: 'number', description: 'drag：终点 X' },
              toY: { type: 'number', description: 'drag：终点 Y' },
              fromUse: { type: 'string', description: 'drag：起点使用变量坐标' },
              toUse: { type: 'string', description: 'drag：终点使用变量坐标' },
              expr: { type: 'string', description: 'waitFor/assert/eval：在游戏上下文求值的表达式；assert 要求返回 true' },
              timeoutMs: { type: 'number', description: 'waitFor：超时毫秒，默认 5000' },
              message: { type: 'string', description: 'assert/assertNode：失败时的说明' },
              name: { type: 'string', description: 'nodeFind/nodeTap/assertNode：节点名（包含匹配）' },
              path: { type: 'string', description: 'nodeFind/nodeTap/assertNode：节点路径（node_find 返回的 path）' },
              nodeType: { type: 'string', description: 'nodeFind/assertNode：节点语义类型（button/label/sprite…）' },
              index: { type: 'number', description: 'nodeTap：多匹配时的序号（0 起）' },
              force: { type: 'boolean', description: 'nodeTap：responsible=false 时强制点击' },
              minCount: { type: 'number', description: 'assertNode：最少匹配数，默认 1' },
              ms: { type: 'number', description: 'sleep：等待毫秒，默认 500' }
            },
            required: ['type']
          }
        },
        captureOnFail: { type: 'boolean', description: '失败时是否截图留证，默认 true' },
        title: { type: 'string', description: '用例标题，写进运行记录与后续 wxgame_report' },
        ...SCREENCAST_PARAMS
      },
      required: ['steps']
    },
    handler: async (args) => {
      const d = await ensureDriver()
      const res = await screencast.wrap(d, args, () =>
        runSteps(d, args.steps, { captureOnFail: args.captureOnFail, resolve: resolvePath, onLog: (line) => process.stderr.write(line + '\n') })
      )
      const { failInline, ...out } = res
      // run 也是一次运行：写入运行记录，跑完直接 wxgame_report / wxgame_analyze 出报告
      const anomalies = tracer && tracer.all ? tracer.all() : []
      lastRun = {
        run: {
          at: new Date().toISOString(),
          mode: 'run',
          title: args.title || null,
          durationMs: res.durationMs,
          steps: res.steps,
          executed: res.executed,
          ok: res.ok,
          failed: res.failed || null,
          failShot: res.failShot || null,
          anomalies,
          anomalyCount: anomalies.length,
          anomalyKinds: [...new Set(anomalies.map((a) => a.kind))],
          performance: null
        },
        anomalies,
        trace: anomalies,
        coverage: null,
        perf: lastPerf,
        runResults: res.results || []
      }
      const content = [jsonText(out)]
      if (failInline) content.push({ type: 'image', data: failInline.toString('base64'), mimeType: 'image/png' })
      if (res.screencast) {
        content.push(...screencastImages(res, res.ok ? 0 : inlineKeyframeCount(args, { screencast: res.screencast, anomalyCount: 1 })))
      }
      return { content, isError: !res.ok }
    }
  },
  {
    name: 'wxgame_inject',
    description:
      '故障注入与环境沙箱（不改游戏源码，可还原）。action=wxApi 让指定 wx API 失败/成功/抛错/挂起 | sandbox 沙箱化支付/广告/分享/登录（不产生真实扣费与唤起）| calls 查看被拦截的调用与入参 | clock 时钟快进 | storage 存档注入/损坏/备份还原 | leak 监听器与定时器泄漏计数 | status 当前注入状态 | restore 还原。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['wxApi', 'sandbox', 'calls', 'clock', 'storage', 'leak', 'status', 'restore'],
          description: 'wxApi | sandbox | calls | clock | storage | leak | status | restore'
        },
        apis: { type: 'array', items: { type: 'string' }, description: 'wxApi：要替换的 API 名，如 ["login","getStorage"]' },
        mode: { type: 'string', enum: ['fail', 'success', 'throw', 'hang'], description: 'wxApi：fail 回调失败（默认）| success 回调成功 | throw 同步抛错 | hang 永不回调' },
        errorMessage: { type: 'string', description: 'wxApi：失败时的 errMsg / Error 信息' },
        delayMs: { type: 'number', description: 'wxApi：回调延迟毫秒，默认 0（立即）' },
        kind: { type: 'string', enum: ['pay', 'ad', 'share', 'login', 'all'], description: 'sandbox：沙箱类别，默认 all' },
        result: { type: 'string', enum: ['success', 'fail', 'cancel'], description: 'sandbox：模拟结果，默认 success' },
        api: { type: 'string', description: 'calls：只看某个 API 的调用' },
        clear: { type: 'boolean', description: 'calls：查看后是否清空已记录的调用' },
        rate: { type: 'number', description: 'clock：时间倍率（60 表示 1 秒模拟 1 分钟），1 还原' },
        storageMode: { type: 'string', enum: ['backup', 'set', 'corrupt', 'restore', 'get', 'clear', 'matrix'], description: 'storage：backup 备份 | set 写入 | corrupt 损坏 | restore 还原备份（file 指定备份文件，不传取最新备份）| get 读取 | clear 清空 | matrix 存档矩阵' },
        file: { type: 'string', description: 'storage restore：备份文件路径，不传则用最近一次备份' },
        saves: { type: 'array', items: { type: 'object' }, description: 'storage matrix：要逐个验证的存档 [{name, data}]，或 {name, clear:true} 空存档、{name, corrupt:true} 损坏的存档；不传默认验证空存档与损坏的存档' },
        each: { type: 'array', items: { type: 'object' }, description: 'storage matrix：每份存档启动后执行的 wxgame_run 步骤（如 eval + assert），不传则只检查能否正常启动' },
        reload: { type: 'boolean', description: 'storage matrix：写入存档后是否重启游戏（通过开发者工具关闭并重新打开工程，约 45 秒一份）。false 则只写入不重启，默认 true' },
        data: { type: 'object', additionalProperties: true, description: 'storage set：要写入的键值（如旧版本存档结构）' },
        key: { type: 'string', description: 'storage corrupt：要损坏的键，不传则处理全部键' },
        value: { description: 'storage corrupt：指定的损坏值；不传则按原值做截断/类型错乱' },
        leakMode: { type: 'string', enum: ['start', 'read', 'stop'], description: 'leak：start 安装计数并返回基线 | read 读取当前计数 | stop 读取并还原，默认 start' },
        scope: { type: 'string', enum: ['wxApi', 'clock', 'leak', 'all'], description: 'restore：还原范围，默认 all' }
      }
    },
    outputSchema: SCHEMA_OBJ,
    handler: async (args) => {
      const d = await ensureDriver()
      const action = args.action || 'status'
      const reloadHint = '注入在页面重载后自然失效；需要验证启动/加载路径时可先 wxgame_preflight {action:"startup"}'
      if (action === 'wxApi') {
        if (!Array.isArray(args.apis) || !args.apis.length) throw new Error('wxApi 需要 apis 参数，如 ["login","requestPayment"]')
        const r = await inject.patchWxApis(d, { apis: args.apis, mode: args.mode || 'fail', errorMessage: args.errorMessage, delayMs: args.delayMs || 0 })
        attachSection('inject', { wxApi: { apis: r.patched, mode: args.mode || 'fail' } })
        return {
          content: [
            jsonText({
              injected: true,
              ...r,
              hint: r.missing && r.missing.length ? 'missing 表示当前基础库没有这些 API（名称需与 wx.xxx 完全一致）' : '触发对应操作后用 {action:"calls"} 查看被拦截的调用；用 {action:"restore"} 还原'
            })
          ]
        }
      }
      if (action === 'sandbox') {
        const kind = args.kind || 'all'
        const result = args.result || 'success'
        const spec = inject.sandboxSpec(kind, result)
        const r = await inject.patchWxApis(d, spec)
        attachSection('inject', { sandbox: { kind, result, apis: r.patched } })
        return { content: [jsonText({ sandboxed: true, kind, result, apis: spec.apis, ...r, hint: '触发支付/广告/分享后用 {action:"calls"} 核对入参（errMsg 含 sandbox 标记）' })] }
      }
      if (action === 'calls') {
        const r = await inject.listCalls(d, { api: args.api })
        if (args.clear) await inject.clearCalls(d)
        return { content: [jsonText(r)] }
      }
      if (action === 'clock') {
        if (args.rate != null && Number(args.rate) <= 1) {
          const r = await inject.restoreClock(d)
          return { content: [jsonText({ fastForward: false, ...r })] }
        }
        const r = await inject.setClock(d, args.rate)
        if (!r.ok) throw new Error('时钟注入失败: ' + (r.reason || '未知原因'))
        return {
          content: [
            jsonText({
              fastForward: true,
              rate: r.rate,
              failed: r.failed,
              ...(await inject.clockStatus(d)),
              hint: r.failed && r.failed.length ? 'failed 中的全局对象不可写，相关时钟未被替换' : '定时器、Date 与帧时间戳已按倍率加速；渲染探针的 FPS 读数在快进期间不可信'
            })
          ]
        }
      }
      if (action === 'storage') {
        const mode = args.storageMode || 'get'
        if (mode === 'matrix') {
          const r = await archive.storageMatrix(
            {
              backup: () => inject.storageOp(d, { mode: 'backup' }, { artifactsDir: d.artifactsDir }),
              reset: () => inject.storageOp(d, { mode: 'restore' }, { artifactsDir: d.artifactsDir }),
              apply: (save) => inject.storageOp(d, { mode: save.clear ? 'clear' : save.corrupt ? 'corrupt' : 'set', data: save.data, key: save.key, value: save.value }),
              // 重启 = 让开发者工具重新打开工程（约 10-20 秒），再等游戏代码启动完成。
              // 重新打开后本工程的渲染页要过一会儿才出现；附着只认本工程的渲染页，出现之前重试
              restart: async () => {
                await archive.devtoolsRestart(d.projectRoot, d.port)
                let lastError = null
                for (let waited = 0; waited < 60000; waited += 2000) {
                  await sleep(2000)
                  try {
                    await d.attach({ calibrate: false, projectRoot: d.projectRoot })
                    lastError = null
                    break
                  } catch (e) {
                    lastError = e
                  }
                }
                if (lastError) throw lastError
                await d.waitForExpr('typeof GameGlobal !== "undefined" && !!(GameGlobal.canvas || (typeof canvas !== "undefined" && canvas))', { timeout: 60000, reprobe: true })
                await sleep(1500)
              },
              anomalies: async (fn) => {
                const t = new Tracer(d, { captureCdp: true })
                await t.start().catch(() => null)
                try {
                  await fn()
                } finally {
                  await t.stop().catch(() => null)
                }
                // 开发者工具自己请求内部接口失败（如 apihelper）与游戏无关，不计入
                return t.all().filter((a) => !/\/apihelper\//.test((a.raw && a.raw.url) || a.url || ''))
              },
              run: (steps) => runSteps(d, steps, { captureOnFail: true, resolve: resolvePath }),
              shot: async (name, index) => {
                const file = `shots/storage-matrix-${stamp()}-${index}.png`
                await d.screenshot({ file })
                return path.join(d.artifactsDir, file)
              }
            },
            { saves: args.saves, each: args.each, reload: args.reload }
          )
          attachSection('storageMatrix', { ...r, saves: r.saves.map((s) => ({ ...s, anomalies: undefined })) }, r.saves.flatMap((s) => s.anomalies || []))
          return { content: [jsonText({ ...r, hint: '每份存档启动后都检查了运行时异常与检查步骤；结束时已还原到运行前的存档' })] }
        }
        const r = await inject.storageOp(d, { mode, data: args.data, key: args.key, value: args.value, file: args.file }, { artifactsDir: d.artifactsDir })
        if (!r.ok) throw new Error('存储操作失败: ' + (r.error || r.reason || '未知原因'))
        return {
          content: [
            jsonText({
              ...r,
              // backup 的完整数据已在备份文件里，不重复回传；get 正常返回 data
              ...(mode === 'backup' && r.data ? { data: undefined, keys: Object.keys(r.data).length } : {}),
              hint: mode === 'set' || mode === 'corrupt' ? '存档已改写，重载后生效；' + reloadHint + '，再用 wxgame_trace 检查是否崩溃' : null
            })
          ]
        }
      }
      if (action === 'leak') {
        const m = args.leakMode || 'start'
        if (m === 'read') return { content: [jsonText(await inject.readLeakCounters(d))] }
        if (m === 'stop') {
          const counters = await inject.readLeakCounters(d)
          return { content: [jsonText({ counters, ...(await inject.restoreLeakCounters(d)) })] }
        }
        return { content: [jsonText({ ...(await inject.installLeakCounters(d)), ...(await inject.readLeakCounters(d)) })] }
      }
      if (action === 'restore') {
        const scope = args.scope || 'all'
        const out = { restored: true }
        if (scope === 'all' || scope === 'wxApi') out.wxApi = await inject.restoreWxApis(d).catch((e) => ({ ok: false, error: e.message }))
        if (scope === 'all' || scope === 'clock') out.clock = await inject.restoreClock(d).catch((e) => ({ ok: false, error: e.message }))
        if (scope === 'all' || scope === 'leak') out.leak = await inject.restoreLeakCounters(d).catch((e) => ({ ok: false, error: e.message }))
        return { content: [jsonText(out)] }
      }
      const clock = await inject.clockStatus(d)
      const leak = await inject.readLeakCounters(d)
      return { content: [jsonText({ clock, leak, sandbox: (lastRun && lastRun.run && lastRun.run.inject) || null })] }
    }
  }
]

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]))

// ---------- 工具注解 ----------
// 供 MCP 客户端判断是否只读/破坏性，决定是否需要二次确认与并行调度
const ANNOTATIONS = {
  wxgame_attach: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_layout: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_node_tree: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  wxgame_calibrate: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_node_find: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  wxgame_node_tap: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_node_hittest: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_screenshot: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_find_image: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_stitch: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  wxgame_tap: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_drag: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_state: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_eval: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_wait_for: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_assert: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_install_probe: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_autoplay: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_trace: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  wxgame_coverage: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  wxgame_explore: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_replay: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_visual_check: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  wxgame_report: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_analyze: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_visual_ai: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  wxgame_perf: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  wxgame_ci: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_preflight: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_network: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_fuzz: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_soak: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_lifecycle: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_invariants: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  wxgame_state_graph: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  wxgame_checkpoint: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_emulate: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_run: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  wxgame_inject: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
}

// 有 outputSchema 的工具默认双份返回：content 里保留同一份 JSON 文本 + structuredContent。
// MCP 规范建议 content 继续承载序列化输出以兼容旧客户端；只读 content 的客户端（如 Trae）
// 才能正常显示结果。要省 token 可设环境变量 MINIGAME_TOOL_TEXT=0 只回 structuredContent。
function normalizeResult(tool, result) {
  if (!result || !tool.outputSchema) return result
  // handler 只回了 JSON 文本时，转成结构化结果（客户端按 outputSchema 取 structuredContent）
  if (!result.structuredContent && Array.isArray(result.content) && result.content.length === 1 && result.content[0] && result.content[0].type === 'text') {
    let parsed
    try {
      parsed = JSON.parse(result.content[0].text)
    } catch (e) {
      return result
    }
    if (!parsed || typeof parsed !== 'object') return result
    result = { ...result, structuredContent: parsed }
  }
  if (!result.structuredContent) return result
  if (process.env.MINIGAME_TOOL_TEXT !== '0') return result
  const images = (result.content || []).filter((c) => c && c.type !== 'text')
  const out = { content: images, structuredContent: result.structuredContent }
  if (result.isError) out.isError = true
  return out
}

// 基础参数校验：必填项与 enum；手写协议层没有 SDK 校验，这里兜住明显的参数错误
function validateArgs(tool, args) {
  const schema = tool.inputSchema || {}
  const errors = []
  for (const key of schema.required || []) {
    if (args[key] === undefined || args[key] === null) errors.push('缺少必填参数: ' + key)
  }
  for (const [key, prop] of Object.entries(schema.properties || {})) {
    const v = args[key]
    if (v === undefined || !prop || !Array.isArray(prop.enum)) continue
    if (!prop.enum.includes(v)) {
      errors.push(key + ' 取值非法: ' + JSON.stringify(v) + '（可选 ' + prop.enum.join(' | ') + '）')
    }
  }
  return errors
}

// 把常见错误翻译成下一步操作建议
function hintForError(message) {
  const msg = String(message || '')
  if (/小游戏渲染页|CDP 端口|WebSocket|9222/.test(msg)) {
    return '请在微信开发者工具中开启服务端口 9222 并打开小游戏工程，确认 gamePage.html 已加载。'
  }
  if (/等待游戏上下文|GameGlobal/.test(msg)) {
    return '游戏上下文未就绪：先在开发者工具点击“编译”，等首屏出现后重试；刚刚 reload 过请重新调用 wxgame_attach。'
  }
  if (/驱动层未连接|未连接/.test(msg)) return '先调用 wxgame_attach 建立连接。'
  if (/找不到文件|ENOENT/.test(msg)) return '相对路径会依次尝试当前目录与工具目录，请确认文件存在或改用绝对路径。'
  if (/不允许写入绝对路径/.test(msg)) return '写入只允许落在 artifacts 目录内：改用相对文件名，或在 MCP 配置里设置环境变量 MINIGAME_ALLOW_ABS_PATH=1 显式开启绝对路径。'
  if (/不能包含 \.\./.test(msg)) return '文件名不能包含 ..，请使用 artifacts 目录以内的相对路径。'
  if (/urlPattern 不是合法正则/.test(msg)) return 'urlPattern 按正则书写，特殊字符需要转义，例如 "\\.png(\\?|$)"。'
  if (/没有可用的存储备份/.test(msg)) return '先执行 wxgame_inject {action:"storage", storageMode:"backup"}。'
  if (/缺少必填参数: steps/.test(msg)) return 'steps 至少要有一步，每步必须有 type；可参考 tools/list 里 wxgame_run 的参数说明。'
  if (/检查点不存在/.test(msg)) return '先用 wxgame_checkpoint {action:"save", name:"..."} 创建基线。'
  if (/尚未启动覆盖率/.test(msg)) return '先调用 wxgame_coverage {action:"start"}。'
  if (/还没有运行记录|还没有性能数据/.test(msg)) return '先执行 wxgame_run / wxgame_autoplay / wxgame_explore / wxgame_ci。'
  if (/还没有(可保存的)?状态图/.test(msg)) return '先执行 wxgame_explore（可传 seed 复现、resume 续跑）累积状态图，再调用 wxgame_state_graph。'
  if (/未识别到 .*Pixi 引擎/.test(msg)) return 'Pixi 游戏需能找到带 stage 的应用实例：把应用实例挂到全局后重新 wxgame_attach，或调用 wxgame_node_tree 时传 pixiExpr（如 "GameGlobal.app"）。'
  if (/超时/.test(msg)) return '可适当增大超时参数，或确认游戏已进入可交互状态。'
  return null
}

// ---------- JSON-RPC over stdio ----------
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function replyError(id, code, message, data) {
  send({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } })
}

async function handleCall(id, name, args) {
  const tool = TOOL_MAP.get(name)
  if (!tool) {
    replyError(id, -32602, '未知工具: ' + name + '（可用工具见 tools/list）')
    return
  }
  const input = args || {}
  const invalid = validateArgs(tool, input)
  if (invalid.length) {
    reply(id, {
      content: [
        {
          type: 'text',
          text: '参数校验失败:\n- ' + invalid.join('\n- ') + '\n建议: 检查参数名与取值范围，可调用 tools/list 查看 inputSchema。'
        }
      ],
      isError: true
    })
    return
  }
  try {
    const result = await tool.handler(input)
    reply(id, normalizeResult(tool, result))
  } catch (e) {
    const message = e && e.message ? e.message : String(e)
    const hint = hintForError(message)
    reply(id, {
      content: [{ type: 'text', text: '工具执行失败: ' + message + (hint ? '\n建议: ' + hint : '') }],
      isError: true
    })
  }
}

async function handle(msg) {
  const { id, method, params } = msg
  const isNotification = id === undefined || id === null

  switch (method) {
    case 'initialize':
      reply(id, {
        protocolVersion: (params && params.protocolVersion) || '2024-11-05',
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions:
          '微信小游戏自动化测试工具。先 wxgame_attach；多步操作优先用 wxgame_run 批量执行（一次调用完成截图→找图→点击→等待→断言）；单个动作用 layout/screenshot/find_image/tap/drag/state/wait_for/assert；回归用 wxgame_autoplay，覆盖率增益探索用 wxgame_explore（可传 goal 做目标导向探索）；运行时异常用 wxgame_trace（默认分页），覆盖率用 wxgame_coverage；视觉判定用 wxgame_visual_ai / wxgame_visual_check，性能与帧稳定性用 wxgame_perf（frames / throttle）；故障注入、沙箱、时钟快进、存档损坏与存档矩阵用 wxgame_inject；探索状态图用 wxgame_state_graph（analyze / cases）；分支级覆盖看 wxgame_coverage stop 返回的 branchPct 与 partialBranches；网络失败注入与录制回放用 wxgame_network；输入鲁棒性用 wxgame_fuzz；长稳与泄漏用 wxgame_soak；生命周期用 wxgame_lifecycle；业务约束用 wxgame_invariants；分辨率与安全区用 wxgame_emulate；上线前用 wxgame_preflight；wxgame_ci 一条命令跑完整流水线并返回 passed/exitCode（玩法参数继承最近的 autoplay/explore 配置）；wxgame_analyze 输出异常归因，wxgame_report 生成 HTML + JUnit 报告。标准流程可从 prompts/list 获取（smoke / regression / preflight / deep），报告与最近运行结果可从 resources/list 读取。仅支持微信开发者工具模拟器。'
      })
      return
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return
    case 'ping':
      if (!isNotification) reply(id, {})
      return
    case 'tools/list':
      reply(id, {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
          ...(ANNOTATIONS[t.name] ? { annotations: ANNOTATIONS[t.name] } : {})
        }))
      })
      return
    case 'tools/call':
      await handleCall(id, params && params.name, params && params.arguments)
      return
    case 'resources/list':
      reply(id, { resources: listResources() })
      return
    case 'resources/templates/list':
      reply(id, { resourceTemplates: [] })
      return
    case 'resources/read': {
      const uri = params && params.uri
      const res = uri ? readResource(String(uri)) : null
      if (!res) {
        replyError(id, -32002, '资源不存在: ' + uri + '（可用资源见 resources/list，uri 形如 minigame://runs/latest 或 minigame://artifacts/<文件名>）')
        return
      }
      reply(id, { contents: [res] })
      return
    }
    case 'prompts/list':
      reply(id, { prompts: PROMPTS.list() })
      return
    case 'prompts/get': {
      const prompt = PROMPTS.get(params && params.name)
      if (!prompt) {
        replyError(id, -32602, '未知 prompt: ' + (params && params.name) + '（可用 prompt 见 prompts/list）')
        return
      }
      reply(id, { messages: prompt.messages })
      return
    }
    case 'logging/setLevel':
      if (!isNotification) reply(id, {})
      return
    default:
      if (!isNotification) replyError(id, -32601, '未实现的方法: ' + method)
  }
}

// ---------- MCP resources ----------
// 把报告与最近运行结果做成资源，按需读取，避免整段内容常驻上下文
const SCHEME = 'minigame://'
const MAX_RESOURCE_CHARS = 200 * 1024

function artifactsDirOf() {
  return (driver && driver.artifactsDir) || process.env.MINIGAME_ARTIFACTS_DIR || path.join(TOOL_DIR, 'artifacts')
}

function listResources() {
  const list = []
  if (lastRun) {
    list.push({
      uri: SCHEME + 'runs/latest',
      name: '最近一次运行结果',
      mimeType: 'application/json',
      description: '最近一次 autoplay / explore / ci / 诊断的完整结果（含异常明细、聚类分析与性能）'
    })
  }
  list.push({
    uri: SCHEME + 'config/gameplay',
    name: '玩法配置',
    mimeType: 'application/json',
    description: 'wxgame_ci 会继承的玩法参数（来自最近一次 autoplay / explore）'
  })
  const dir = path.join(artifactsDirOf(), 'reports')
  let files = []
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => /\.(html|xml)$/.test(f))
      .map((f) => ({ f: 'reports/' + f, mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 20)
  } catch (e) {
    // 目录不存在时返回空
  }
  for (const { f } of files) {
    const isXml = f.endsWith('.xml')
    list.push({
      uri: SCHEME + 'artifacts/' + encodeURIComponent(f),
      name: f,
      mimeType: isXml ? 'application/xml' : 'text/html',
      description: isXml ? 'JUnit 报告' : 'HTML 测试报告（读取时会去掉内嵌图片以控制体积）'
    })
  }
  return list
}

function readResource(uri) {
  if (uri === SCHEME + 'runs/latest') {
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(lastRun ? { run: lastRun.run, anomalies: lastRun.anomalies, perf: lastRun.perf } : { note: '还没有运行记录' })
    }
  }
  if (uri === SCHEME + 'config/gameplay') {
    return { uri, mimeType: 'application/json', text: JSON.stringify(lastGameplay) }
  }
  const prefix = SCHEME + 'artifacts/'
  if (!uri.startsWith(prefix)) return null
  let rel
  try {
    rel = decodeURIComponent(uri.slice(prefix.length))
  } catch (e) {
    return null
  }
  // 只允许读取 artifacts 目录内的文件（禁止 ..）
  const file = safeWritePath(rel, artifactsDirOf())
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null
  const isXml = file.endsWith('.xml')
  let text = fs.readFileSync(file, 'utf8')
  if (!isXml) text = text.replace(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]+/g, '[image]')
  let truncated = false
  if (text.length > MAX_RESOURCE_CHARS) {
    text = text.slice(0, MAX_RESOURCE_CHARS)
    truncated = true
  }
  return { uri, mimeType: isXml ? 'application/xml' : 'text/html', text, truncated }
}

function start() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false })
  rl.on('line', (line) => {
    const text = line.trim()
    if (!text) return
    let msg
    try {
      msg = JSON.parse(text)
    } catch (e) {
      replyError(null, -32700, 'JSON 解析失败')
      return
    }
    handle(msg).catch((e) => {
      process.stderr.write('[minigame-autotest] 处理消息失败: ' + (e && e.stack ? e.stack : e) + '\n')
      if (msg && msg.id !== undefined && msg.id !== null) {
        replyError(msg.id, -32603, e && e.message ? e.message : String(e))
      }
    })
  })
  rl.on('close', () => {
    if (driver) driver.close()
    process.exit(0)
  })
  process.stderr.write(`[minigame-autotest] MCP 服务已启动（stdio），工具 ${TOOLS.length} 个\n`)
}

if (require.main === module) start()

module.exports = {
  TOOLS,
  start,
  // 离线测试钩子：不连 CDP 也能替换驱动、注入运行记录（仅测试使用）
  __test: {
    setDriver: (d) => {
      driver = d
    },
    setGameplay: (g) => {
      lastGameplay = { ...g }
    },
    setLastRun: (r) => {
      lastRun = r
    },
    reset: () => {
      resetAnalyzers()
      lastRun = null
      lastGameplay = {}
    },
    handle: (name, args) => {
      const tool = TOOL_MAP.get(name)
      return tool.handler(args || {})
    }
  }
}
