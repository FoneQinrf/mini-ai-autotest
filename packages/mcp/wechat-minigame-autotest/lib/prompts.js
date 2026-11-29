// MCP prompts：把标准测试流程做成可复用的提示词，避免整段流程文档常驻上下文。
// 文案里的工具名与参数需要和 server.js 的工具定义保持一致。

const SMOKE = `对当前运行的微信小游戏做冒烟测试（不修改存档、不改设备配置）：

1. wxgame_attach 建立连接，确认已附着到小游戏渲染页。
2. wxgame_trace {action:"start"} 开始收集异常。
3. 用 wxgame_run 一次执行完整流程（最多 8 步）：screenshot 落盘 → state 读取状态 → waitFor 等待可交互 → findImage 找开始按钮（as 保存为变量）→ tap 点击（use 引用变量）→ waitFor 等待进入主界面 → assert 断言状态。步骤失败时先看失败截图，再决定重试或报告。
4. wxgame_trace {action:"get"} 读取异常（默认 20 条，hasMore 为 true 时用 nextOffset 续取）。
5. 有异常时 wxgame_analyze 做归因，最后 wxgame_report 生成报告。

输出：通过 / 失败、失败步骤与截图路径、异常数量与摘要、报告路径。`

const REGRESSION = `对当前运行的微信小游戏做标准回归：

1. wxgame_attach；用 wxgame_state 确认能读到游戏状态。读不到时按游戏架构传 stateExpr / gameOverExpr / playerExpr 或 actionProfile（配置会被 wxgame_ci 继承）。
2. wxgame_autoplay 自动游玩 30 秒（默认只回摘要，明细见 detailFile）。
3. wxgame_explore 覆盖率增益探索 20 秒；需要到达深层状态时加 goal:{expr:"<目标达成的表达式>"}。
4. wxgame_coverage {action:"get"} 查看覆盖率。
5. wxgame_perf {action:"compare"} 与性能基线对比；没有基线时先 {action:"baseline"} 建立。
6. wxgame_analyze 归因异常；wxgame_report 生成 HTML + JUnit 报告。

判定：autoplay / explore 的 anomalyCount 为 0、性能无回退视为通过。
输出：通过 / 失败、异常聚类摘要、覆盖率增量、性能对比、报告路径。`

const PREFLIGHT = `对当前运行的微信小游戏做上线前自检，按顺序执行并汇总结果：

1. wxgame_attach；wxgame_preflight {action:"startup"} 检查必需 wx API、基础库版本、首帧与首屏耗时。
2. wxgame_ci 跑完整流水线（玩法参数继承最近的 autoplay / explore 配置）。
3. 网络：wxgame_network {action:"start"} → wxgame_autoplay 30 秒 → {action:"stop"} 查看失败请求；再 {action:"emulate", latencyMs:800} 弱网下重开一局 → {action:"restore"}。
4. 性能：wxgame_perf {action:"frames"} 看帧稳定性（P95/P99、长帧占比）；{action:"throttle", rate:4} 模拟低端机后跑 wxgame_autoplay，再 {action:"compare"}；最后 {action:"throttle", rate:1} 恢复。
5. 稳定性：wxgame_soak {seconds:60, leakCheck:true} 检查内存趋势与监听器/定时器泄漏。
6. 生命周期：wxgame_lifecycle {action:"install"}，然后逐个 trigger hide / show / memoryWarning / windowResize。
7. 适配：wxgame_emulate {action:"safeArea", elements:[...主要按钮]} 检查胶囊按钮遮挡；有视觉基线时用 wxgame_visual_check 对比。
8. wxgame_report 生成报告。

输出：上线结论（可上线 / 有条件上线 / 阻断）、阻断项与高优先级问题、各项检查结果、报告路径。`

const DEEP = `对当前运行的微信小游戏做深度专项测试（故障注入类操作完成后都要还原）：

1. wxgame_attach；wxgame_trace {action:"start"}。
2. 资源加载失败：wxgame_network {action:"injectFail", urlPattern:"\\\\.png(\\\\?|$)", resourceType:"Image"} 后重载页面，wxgame_trace 检查是否白屏 / 崩溃；音频、配置各重复一次；最后 {action:"restore"}。
3. wx API 故障：wxgame_inject {action:"wxApi", apis:["login"], mode:"fail"} 触发登录流程，再用 {action:"calls"} 看调用；{action:"restore"}。
4. 支付 / 广告 / 分享沙箱：wxgame_inject {action:"sandbox", kind:"pay", result:"success"} 触发一次，再用 result:"fail" / "cancel" 各触发一次；用 {action:"calls"} 核对入参；{action:"restore"}。
5. 时钟快进：wxgame_inject {action:"clock", rate:60} 等待 10 秒后读取状态验证离线收益；{action:"restore", scope:"clock"}。
6. 存档兼容：wxgame_inject {action:"storage", storageMode:"backup"} → {storageMode:"set", data:{...旧版存档}} → 重载检查；{storageMode:"restore"}；再做 {storageMode:"corrupt"} → 重载检查是否崩溃 → {storageMode:"restore"}。
7. 网络录制回放：wxgame_network {action:"record"} → 自动游玩 20 秒 → {action:"recordStop"} → {action:"replay", file:"<录制文件>"} → 重载验证结果确定；{action:"restore"}。
8. 深层状态：wxgame_explore {goal:{expr:"<深层目标>"}}。
9. 输入鲁棒性：wxgame_fuzz 15 秒。
10. 横竖屏：wxgame_emulate {action:"rotate"} 后检查画面与布局，再 {action:"restore"}。
11. wxgame_analyze；wxgame_report。

输出：每个专项的结论、发现的问题与复现步骤、未覆盖项及原因、报告路径。`

const LIST = [
  { name: 'smoke', title: '冒烟测试', description: '只读冒烟：附着 → 批量执行主流程 → 异常检查 → 报告', text: SMOKE },
  { name: 'regression', title: '标准回归', description: '自动游玩 + 探索 + 覆盖率 + 性能对比 + 归因报告', text: REGRESSION },
  { name: 'preflight', title: '上线前自检', description: '启动检查 + CI 流水线 + 网络弱网 + 帧稳定性与低端机 + 长稳泄漏 + 生命周期 + 安全区', text: PREFLIGHT },
  { name: 'deep', title: '深度专项测试', description: '资源失败注入、wx API 故障、支付/广告/分享沙箱、时钟快进、存档兼容、录制回放、目标导向探索、模糊测试、横竖屏', text: DEEP }
]

function list() {
  return LIST.map(({ name, title, description }) => ({ name, title, description, arguments: [] }))
}

function get(name) {
  const p = LIST.find((x) => x.name === name)
  if (!p) return null
  return {
    ...p,
    messages: [{ role: 'user', content: { type: 'text', text: p.text } }]
  }
}

module.exports = { list, get }
