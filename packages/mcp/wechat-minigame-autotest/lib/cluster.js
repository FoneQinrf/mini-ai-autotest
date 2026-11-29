// 异常聚类与修复建议：把同一类错误（类型 + 代码位置 + 归一化消息）合并，
// 降低报告噪音，并基于堆栈/源码片段给出可执行的排查方向。
const LEVEL_ORDER = { high: 3, medium: 2, low: 1 }

const LEVEL_BY_KIND = {
  onError: 'high',
  jsException: 'high',
  unhandledRejection: 'high',
  consoleError: 'medium',
  networkError: 'medium',
  networkFail: 'medium',
  socketError: 'medium',
  memoryWarning: 'medium',
  frame_frozen: 'high',
  screen_frozen: 'high',
  black_screen: 'high',
  white_screen: 'high',
  score_regression: 'medium',
  restart_failed: 'medium',
  touch_not_received: 'high',
  state_unavailable: 'high',
  visual_issue: 'medium',
  fatal: 'high',
  consoleWarn: 'low',
  resourceError: 'medium',
  audioError: 'medium',
  storageError: 'medium',
  adError: 'medium',
  loginError: 'medium',
  invariant_violation: 'high',
  lifecycle_issue: 'high',
  soak_heap_growth: 'medium',
  soak_low_fps: 'medium',
  preflight_missing_api: 'high',
  preflight_slow_start: 'medium',
  checkpoint_mismatch: 'medium',
  emulate_layout_issue: 'high',
  fuzz_deadzone: 'low',
  fuzz_action_failed: 'medium',
  screenshot_failed: 'low'
}

// 去掉数字、地址、空白差异，让同一条错误的多次出现落到同一个聚类
function normalizeMessage(message) {
  return String(message || '')
    .replace(/0x[0-9a-f]+/gi, '0xX')
    .replace(/\d+/g, 'N')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180)
}

function suggestion(title, detail, confidence) {
  return { title, detail, confidence: confidence === undefined ? 0.6 : confidence }
}

function snippetLine(cluster) {
  const lines = (cluster.snippet && cluster.snippet.lines) || []
  const hit = lines.find((l) => l.hit)
  return hit ? hit.text.trim() : ''
}

function suggestFixes(cluster) {
  const kind = cluster.kind
  const loc = cluster.location ? `${cluster.location.file}:${cluster.location.line}` : null
  const at = loc ? `在 ${loc}` : ''
  const lineText = snippetLine(cluster)
  const excerpt = lineText ? `（当前行：${lineText}）` : ''
  const msg = (cluster.messages || []).join(' ').toLowerCase()
  const out = []

  if (kind === 'onError' || kind === 'jsException') {
    if (/is not a function|not a function/.test(msg)) {
      out.push(suggestion('调用目标不是函数', `${at} 检查被调用对象是否已正确加载/导出，或在运行期被替换为空。${excerpt}`, loc ? 0.75 : 0.5))
    } else if (/cannot read propert|is not an object|reading '|undefined|null/.test(msg)) {
      out.push(suggestion('空值/未初始化访问', `${at} 在访问属性前判空或初始化；确认该对象在场景切换/重开后是否被重置。${excerpt}`, loc ? 0.78 : 0.55))
    }
    out.push(suggestion('按堆栈首帧排查', loc ? `从 ${loc} 开始向上检查调用链，确认入参与生命周期时序。` : '结合异常堆栈首帧与源码片段人工确认。', loc ? 0.65 : 0.4))
    return out
  }

  if (kind === 'unhandledRejection') {
    out.push(suggestion('补全异步错误处理', `${at} 为 Promise 链补 catch/finally，重点检查网络、资源加载与登录等失败分支。`, 0.7))
    return out
  }
  if (kind === 'consoleError') {
    out.push(suggestion('定位被捕获的异常', `${at} 找到打印 error 的位置，确认异常是否被吞掉导致后续状态不一致。`, 0.55))
    return out
  }
  if (kind === 'networkError' || kind === 'networkFail' || kind === 'socketError') {
    out.push(suggestion('检查网络配置', '核对请求域名白名单、HTTPS 证书、超时与鉴权；弱网下应有重试与降级。', 0.7))
    return out
  }
  if (kind === 'frame_frozen' || kind === 'screen_frozen') {
    out.push(suggestion('排查主循环阻塞', `${at} 检查同步重计算、死循环或大对象序列化；在帧循环内加耗时打点。${excerpt}`, 0.72))
    return out
  }
  if (kind === 'black_screen' || kind === 'white_screen') {
    out.push(suggestion('检查渲染初始化', '确认首屏资源加载成功、渲染上下文创建成功，并为加载失败提供兜底 UI。', 0.7))
    return out
  }
  if (kind === 'memoryWarning') {
    out.push(suggestion('降低内存占用', '释放不再使用的纹理/音频，复用对象池，避免每帧创建临时对象。', 0.7))
    return out
  }
  if (kind === 'touch_not_received') {
    out.push(suggestion('检查输入链路', '确认触摸事件绑定正确、UI 层级没有拦截、触控坐标偏移与画布尺寸匹配。', 0.72))
    return out
  }
  if (kind === 'score_regression') {
    out.push(suggestion('检查计分状态', `${at} 确认分数是否在非重开路径被错误重置，例如场景切换或状态机回退。`, 0.65))
    return out
  }
  if (kind === 'restart_failed') {
    out.push(suggestion('检查重开流程', '确认重开按钮命中、场景重置逻辑与状态机都能回到初始状态。', 0.65))
    return out
  }
  if (kind === 'visual_issue') {
    out.push(suggestion('对比视觉基线', '对比基线图对应区域，检查布局、素材加载与分辨率适配。', 0.6))
    return out
  }
  if (kind === 'fatal' || kind === 'state_unavailable') {
    out.push(suggestion('先恢复运行环境', '游戏上下文可能已销毁或崩溃；用 wxgame_replay 复现，再从堆栈首帧排查。', 0.6))
    return out
  }
  if (kind === 'consoleWarn') {
    out.push(suggestion('检查告警内容', '告警通常代表即将失效的用法或可优化点；确认是否命中已废弃 API、超时或降级逻辑。', 0.5))
    return out
  }
  if (kind === 'resourceError') {
    out.push(suggestion('检查资源加载', '确认图片路径、CDN 域名白名单与 CORS；资源失败要有占位图或兜底，避免界面空洞。', 0.72))
    return out
  }
  if (kind === 'audioError') {
    out.push(suggestion('检查音频资源', '确认音频格式（mp3/aac）与路径可访问；播放失败时应有静音兜底且不影响主流程。', 0.7))
    return out
  }
  if (kind === 'storageError') {
    out.push(suggestion('检查本地存储', '确认存储键值合法、容量未超限；读写失败要兜底为内存态，避免流程中断。', 0.68))
    return out
  }
  if (kind === 'adError') {
    out.push(suggestion('检查广告接入', '确认广告位 ID、初始化时机与频次限制；广告失败不能阻塞游戏主流程。', 0.66))
    return out
  }
  if (kind === 'loginError') {
    out.push(suggestion('检查登录流程', '确认 wx.login 成功返回 code、后端换票失败有重试与游客态兜底。', 0.7))
    return out
  }
  if (kind === 'invariant_violation') {
    out.push(suggestion('定位不变量失败', `${at} 该业务约束在某步操作后被打破；结合 expr 与当时的游戏状态复现。${excerpt}`, 0.75))
    return out
  }
  if (kind === 'lifecycle_issue') {
    out.push(suggestion('检查生命周期处理', '前后台切换/内存告警/音频中断时，暂停与恢复逻辑要幂等，且不得让帧循环停摆。', 0.7))
    return out
  }
  if (kind === 'soak_heap_growth') {
    out.push(suggestion('排查内存增长', '长稳期间堆内存持续上涨，检查每帧临时对象、纹理/音频释放与事件监听是否未解绑。', 0.72))
    return out
  }
  if (kind === 'soak_low_fps') {
    out.push(suggestion('排查长稳性能', '长时间运行后帧率偏低，检查对象池、渲染批次与 GC 抖动。', 0.65))
    return out
  }
  if (kind === 'preflight_missing_api') {
    out.push(suggestion('补齐 API 兼容', '缺少必需 wx API 会导致低版本基础库直接白屏；按基础库版本做能力检测与降级。', 0.75))
    return out
  }
  if (kind === 'preflight_slow_start') {
    out.push(suggestion('优化启动性能', '首帧耗时过长多由首包资源过大、同步初始化过多导致；拆分加载并给出加载态。', 0.68))
    return out
  }
  if (kind === 'checkpoint_mismatch') {
    out.push(suggestion('核对视觉基线', '检查布局/素材/分辨率适配是否变化；确认是预期改动后再更新检查点基线。', 0.6))
    return out
  }
  if (kind === 'emulate_layout_issue') {
    out.push(suggestion('检查多分辨率适配', '切换设备尺寸后画布读取失败，检查适配层对 windowInfo/安全区的处理。', 0.7))
    return out
  }
  if (kind === 'fuzz_deadzone') {
    out.push(suggestion('检查点击响应', '这些坐标连续点击画面无变化，可能是可点击区域过小、被遮挡或事件未绑定。', 0.55))
    return out
  }
  out.push(suggestion('结合定位人工确认', loc ? `${at}${excerpt}` : '补充堆栈信息后再判断。', loc ? 0.5 : 0.3))
  return out
}

function clusterAnomalies(anomalies = []) {
  const map = new Map()
  let seq = 0
  for (const a of anomalies) {
    if (!a) continue
    const loc = a.codeLocation || {}
    const file = loc.file || a.url || ''
    const line = loc.line != null ? loc.line : a.line != null ? a.line : ''
    const key = [a.kind, file, line, normalizeMessage(a.message || a.brief || '')].join('|')
    let c = map.get(key)
    if (!c) {
      c = {
        id: `C${++seq}`,
        kind: a.kind,
        level: LEVEL_BY_KIND[a.kind] || 'low',
        count: 0,
        firstAt: a.at || a.t || null,
        lastAt: null,
        location: loc.file
          ? { file: loc.file, line: loc.line, column: loc.column }
          : a.url
            ? { file: a.url, line: a.line, column: a.column }
            : null,
        messages: [],
        frames: a.frames || [],
        snippet: a.snippet || null,
        screenshots: [],
        suggestions: []
      }
      map.set(key, c)
    }
    c.count += 1
    c.lastAt = a.at || a.t || c.lastAt
    const msg = String(a.message || a.brief || '').trim()
    if (msg && c.messages.indexOf(msg) < 0 && c.messages.length < 3) c.messages.push(msg)
    if (a.screenshot) c.screenshots.push(a.screenshot)
    if (!c.snippet && a.snippet) c.snippet = a.snippet
    if ((!c.frames || !c.frames.length) && a.frames && a.frames.length) c.frames = a.frames
  }

  const list = Array.from(map.values())
  for (const c of list) c.suggestions = suggestFixes(c)
  list.sort((a, b) => (LEVEL_ORDER[b.level] || 0) - (LEVEL_ORDER[a.level] || 0) || b.count - a.count)
  return list
}

module.exports = { clusterAnomalies, suggestFixes, normalizeMessage, LEVEL_BY_KIND }
