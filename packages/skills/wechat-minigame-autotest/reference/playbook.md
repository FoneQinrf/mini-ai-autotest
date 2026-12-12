# 测试剧本

每个场景给出调用顺序。参数默认值见工具定义；这里只写需要关注的参数。

## 内置流程（MCP prompts）

`prompts/list` 可列出，`prompts/get {name}` 取出可直接执行的步骤说明：

| name | 用途 |
| --- | --- |
| `smoke` | 只读冒烟：附着 → 看状态 → 批量找图点击 → 断言 |
| `regression` | 标准回归：`wxgame_ci` → 回退项解读 → 报告 |
| `preflight` | 上线前自检：冷启动、必需 API、弱网、生命周期、多分辨率 |
| `deep` | 深度测试：帧稳定性、CPU 节流、故障注入、沙箱、时钟快进、泄漏 |

报告可用 resource 读取：`resources/list` 列出 `minigame://artifacts/reports/<文件>`（产物目录下的 reports/，默认
`<被测工程>/.wx-autotest/reports/`；HTML 会去掉内嵌图片，避免占上下文）与 `minigame://config/gameplay`（玩法配置）；
跑过一次后有 `minigame://runs/latest`。

## 视觉回归

```
wxgame_visual_check {clip:{x:0,y:0,width:414,height:120}}          # 无 baseline 时保存基线
wxgame_visual_check {baseline:"baselines/baseline-xxx.png", ratioThreshold:0.02}
```

返回 `diffRatio`、`changedPixels`、`boundingBox` 与差异图路径。动态画面只比较稳定的 UI 区域。

## 多模态视觉判定

```
wxgame_visual_ai {clip:{x:0,y:0,width:414,height:120}}
wxgame_visual_ai {action:"submit", findings:[{severity:"error", title:"按钮缺失", detail:"...", region:{x:0,y:0,width:120,height:44}}]}
```

- 默认先跑启发式（连续纯色未渲染区块等），只有可疑时才内联缩放后的截图。
- 配置 `MINIGAME_VISION_ENDPOINT` / `MINIGAME_VISION_MODEL`（可选 `MINIGAME_VISION_API_KEY`）后调用视觉模型。
- `error` 级别并入最近一次运行的异常，参与报告与 CI 判定；`warn` / `info` 只记录。

## 覆盖率增益探索

```
wxgame_explore {seconds:30, coverageGuided:true}
```

- 每 4 个动作或 1.2s 做一次只读覆盖率快照，不重置计数。
- 覆盖率停滞 5 次后切到 3×4 网格扫描，优先尝试次数少的区域。
- 返回 `coverageDelta {from,to,gain,snapshots,sweepMode,cells}`。

## 目标导向探索

```
wxgame_explore {seconds:40, stateExpr:"GameGlobal.myGame", goal:{expr:"GameGlobal.myGame.level >= 5"}}
```

探索过程中记录「状态 → 动作 → 新状态」的图。之后每当当前状态不是访问次数最少的，就沿图重放已知动作序列
回到访问最少的状态（单次最多 `maxHops` 步，默认 6），再从那里随机探索；`goal.expr` 为 true 时提前结束。
适合关卡深、随机探索很难走到后面状态的游戏。需要 `stateExpr` 能区分界面，否则状态图会退化。
返回的 `goal` 里有 `plans`（规划次数）、`hops`（重放步数）、`deviated`（重放与历史不一致的次数）、`reached`。

## 性能基线与帧稳定性

```
wxgame_perf {action:"baseline"}                       # 保存最近一次运行
wxgame_perf {action:"frames", seconds:5}              # 帧时间分布：P95 / P99、>33ms 长帧占比
wxgame_perf {action:"throttle", rate:4}               # 模拟低端机
wxgame_ci {seconds:30, title:"低端机回归"}             # 降速下重跑
wxgame_perf {action:"throttle", rate:1}               # 恢复
wxgame_perf {action:"compare"}                        # 与基线对比
```

- 平均 58 帧但每秒卡 2 次的问题，只有 `frames` 能发现：`frame_jank`、`frame_p99_high`。
- 性能指标：FPS（均值 / 最低 / P5 / P95）与 JS 堆内存。
- 基线默认 `<产物目录>/baselines/perf-baseline.json`；阈值 `fpsDropPct`(15) `heapGrowPct`(30)。
- 命令行：`node ci.js --seconds 30 [--mode autoplay] [--update-baseline]`，退出码 0 通过 / 1 异常或回退 / 2 运行失败。

## 资源加载失败注入

```
wxgame_trace {action:"start"}
wxgame_network {action:"injectFail", urlPattern:"\\.png(\\?|$)", resourceType:"Image"}
wxgame_lifecycle {action:"restart"}
wxgame_screenshot {save:"inject-png.png"}
wxgame_network {action:"restore"}
wxgame_trace {action:"stop"}
```

逐类资源各做一次（`Image` / `Media` / `Script` / `XHR` / `Font`），检查是否白屏、崩溃或有兜底图。
`mode:"slow"` 配 `delayMs` 模拟超时；`urlPattern` 不传则匹配全部。

## wx API 故障注入

```
wxgame_inject {action:"wxApi", apis:["login","getStorage"], mode:"fail"}
wxgame_run {steps:[...]}                        # 走一遍依赖这些接口的流程
wxgame_inject {action:"calls", clear:true}
wxgame_inject {action:"restore"}
```

`mode`：`fail`（回调失败）、`success`（强制成功，用于没有测试账号时打通流程）、`throw`（同步抛错）、
`hang`（永不回调，检查是否有加载遮罩卡死）。

## 支付 / 广告 / 分享沙箱

```
wxgame_inject {action:"sandbox", kind:"all"}
wxgame_run {steps:[...]}                        # 点到购买 / 激励视频 / 分享
wxgame_inject {action:"calls"}
wxgame_inject {action:"sandbox", kind:"ad", result:"fail"}   # 再验证失败分支
wxgame_inject {action:"restore"}
```

只验证入参与回调处理，不产生真实扣费与唤起。

## 时钟快进

```
wxgame_inject {action:"clock", rate:60}         # 1 秒模拟 1 分钟
wxgame_run {steps:[{type:"sleep", ms:5000}]}
wxgame_state {expr:"GameGlobal.myGame.offlineReward"}
wxgame_inject {action:"restore", scope:"clock"}
```

适合放置类游戏的收益结算、离线奖励、倒计时到期。倍率过高会让每帧工作量骤增，先用 60 试，再往上调。

## 网络录制回放

```
wxgame_network {action:"record"}
wxgame_run {steps:[...]}                        # 走一遍主流程
wxgame_network {action:"recordStop", file:"session-main.json"}
wxgame_network {action:"replay", file:"session-main.json", strict:true}
wxgame_run {steps:[...]}                        # 同样流程，结果确定
wxgame_network {action:"restore"}
```

弱网测试不可重复、或要在离线环境测时用。`strict:true` 时未录制的请求直接失败，用来发现隐藏依赖。
回放优先于失败注入。

## 可复现探索与状态图

```
wxgame_explore {seconds:30, seed:42}                 # 固定随机种子
wxgame_state_graph {action:"analyze"}                 # 死状态、少走的状态、环、高频转移
wxgame_state_graph {action:"cases", maxCases:5}       # 生成到达少见状态的可回放用例
wxgame_explore {seconds:30, seed:7, resume:true}      # 在已累积的状态图上续跑
```

- 状态图落盘在 `traces/state-graph.json`，每次探索都会合并进去；`resume:true` 时先加载已保存的图，优先去访问次数少的状态。
- 分辨率与上次保存时不一致，状态签名全部对不上，工具放弃续跑并返回 `graph_layout_mismatch`。
- 同一个 `seed` 只在游戏状态固定时保证动作序列一致。游戏里有随时间变化的内容（计时、动画、随机刷怪）时，即使 `seed` 相同，两次运行去到的状态也可能不同。需要严格复现时先用 `wxgame_inject {action:"clock"}` 等手段固定时间，或直接用 `wxgame_replay` 回放已落盘的动作序列。
- `cases` 生成的用例里 `actions` 可直接交给 `wxgame_replay`，用来稳定回到某个少见状态复现问题。

## 分支级覆盖率

```
wxgame_coverage {action:"start"}
wxgame_explore {seconds:30}
wxgame_coverage {action:"stop"}                       # totals.branchPct、files[].branchPct、partialBranches
```

- 行、函数、分支三种覆盖率都由 V8 的区间计数得出；分支按每个函数内嵌套的代码区间统计。
- `partialBranches` 列出只走了部分分支结果的位置（文件、行、列），是补测点的直接线索。
- 游戏代码里没有可分辨的分支区间时，分支总数为 0，`branchPct` 也是 0，这是口径的固有特性，不是采集失败。

## 存档矩阵

```
wxgame_inject {action:"storage", storageMode:"matrix",
  saves:[{name:"v1", data:{save:{level:1}}}, {name:"v2", data:{save:{level:9}}}, {name:"empty", clear:true}, {name:"broken", corrupt:true}],
  each:[{type:"eval", expr:"GameGlobal.databus.save.level >= 1", as:"ok"}, {type:"assert", expr:"ok"}]}
```

逐份存档启动游戏，检查旧版本存档、空存档、损坏存档能否正常加载。过程中会改写被测工程在模拟器里的本地存储，结束后恢复到开始前的备份。
只对测试工程使用；同一开发者工具里还开着别的游戏工程时，先 `wxgame_attach {projectRoot:"<被测工程>"}` 确认附着对象。

## 存档兼容与损坏容错

见 [tools.md](tools.md) 的 `wxgame_inject` 一节：`backup` → `set` 旧版结构 → 重启 → `corrupt` → `restore`。

## 安全区与动态旋转

```
wxgame_emulate {action:"apply", preset:"iphone14promax"}
wxgame_emulate {action:"safeArea", elements:[{name:"设置按钮", x:300, y:20, w:44, h:44}]}
wxgame_checkpoint {action:"save", name:"land-main"}
wxgame_emulate {action:"rotate", preset:"iphone14promax_landscape", checkpoint:"land-main", settleMs:800}
wxgame_emulate {action:"restore"}
```

## 监听器与定时器泄漏

```
wxgame_soak {seconds:120, leakCheck:true, leakThreshold:50, restartEveryMs:20000, restartMode:"tap", restartX:207, restartY:486}
```

前后台切换、重复进入界面时 `wx.onXxx` 是否重复注册、定时器是否清理，看返回的 `listeners.growth`。

## 录屏取证

`wxgame_run` / `autoplay` / `explore` / `ci` 传 `screencast:true`。结束后关键帧落盘，
有异常时内联异常时刻的帧；比连续多张截图便宜，也能看清操作过程。

## 高可用深水区

按下面的顺序把错误面补齐：

```
wxgame_preflight {action:"startup"}                 # 冷启动：API/基础库/首帧（会重载；放最后跑）
wxgame_network   {action:"start"}                   # 开始采集网络失败
wxgame_invariants{action:"set", name:"score_num", expr:"typeof GameGlobal.databus.score === 'number'"}
wxgame_fuzz      {seconds:15, seed:42}               # 多点/连点/越界/长按/拖拽
wxgame_soak      {seconds:120, heapGrowPct:25, leakCheck:true}
wxgame_lifecycle {action:"trigger", event:"hide"}    # 前后台/内存告警/音频中断
wxgame_checkpoint{action:"save", name:"main-menu"}   # 关键界面基线
wxgame_emulate   {action:"apply", preset:"iphone12"} # 多分辨率适配
wxgame_network   {action:"emulate", latencyMs:800, downloadKbps:200}  # 弱网
wxgame_network   {action:"restore"}
wxgame_network   {action:"stop"}
wxgame_report
```

- `wxgame_preflight` 缺必需 API / 基础库信息 / 首帧超过 5s 产出高优先级异常。
- 网络失败请求并入 `anomalies` 与 CI 判定，按 `kind+url` 去重。
- `wxgame_fuzz` 的疑似死区默认只记录，`flagDeadZones:true` 才判失败。
- `wxgame_soak` 堆增长超过 `heapGrowPct`(25%) 记 `soak_heap_growth`，平均 FPS < 20 记 `soak_low_fps`。
- `wxgame_lifecycle` 的 `trigger` 是调用游戏注册的回调来**模拟**生命周期，不等同真机前后台。
- `wxgame_ci {strictWarnings:true}` 时 `console.warn` 也会导致失败。
