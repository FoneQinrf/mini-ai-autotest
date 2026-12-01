# 工具速查

所有工具名以 `wxgame_` 开头。坐标默认是游戏坐标，工具内部自动加触控偏移。

## 基础操作

| 工具 | 作用 |
| --- | --- |
| `attach` | 附着模拟器、注入触摸 / 渲染探针。触控映射自动校准：rect 先验（零触摸）+ 首次触摸探针校验，偏差超容差自动拟合仿射（page = m·game + t）并重派发，坐标错误自愈。自动解析被测工程，产物默认写到 `<被测工程>/.wx-autotest/`；可用 `projectRoot` 指定工程、`artifactsDir` 指定产物目录 |
| `layout` | 画布尺寸、dpr、触控映射（尺寸优先取 `wx.getSystemInfoSync`，不受 webview 几何影响） |
| `calibrate` | 触控映射读取/设定：`get` 当前仿射与校准状态；`probe` 重跑探针自动校准；`set` 用外部实测样本 `(pageX,pageY,clientX,clientY)` 或直接 `m`/`t` 手动设定（探针失效/特殊布局的兜底）；`reset` 清除后重新自动校准 |
| `node_tree` | 引擎节点树（官方 engineTest 或运行时注入适配器）；完整树落盘 nodes/，内联裁剪到 depth（默认 3） |
| `node_find` | 按 `name`（包含或 /正则/i）、`type`、`class`、`visible`、`responsible` 过滤节点，返回带 centerX/centerY 的匹配 |
| `node_tap` | 按节点 `name` 或 `path` 点击中心；`responsible=false` 默认拒绝（被遮挡点不生效），`force:true` 强制 |
| `node_hittest` | 命中预判：给游戏坐标，返回实际接收事件的节点与 blocking 拦截者——点之前验证「点了会不会生效」 |
| `run` | 批量脚本：一次调用执行多步，只回最终结果 |
| `screenshot` | 截图；`clip` 裁剪、`scale` 缩放（默认 0.5）、`save` 只回路径 |
| `stitch` | 长图拼接：把多张分段 PNG 拼成一张长图（`direction` 纵/横、`overlap` 裁掉相邻重叠） |
| `find_image` | NCC 模板找图：传 `template` 文件，或传 `clip` 现场截图再匹配；`scales` 多尺度 |
| `tap` / `drag` | 点击 / 拖拽 |
| `state` | 通用状态（`GameGlobal.databus`、`__main.player`、触摸探针），或传 `expr`；只读 |
| `eval` | 在游戏上下文执行任意 JS 表达式 |
| `wait_for` / `assert` | 轮询等待 / 立即断言 |
| `record` | 本地录制：start（双点校准坐标变换）→ 人工操作 → stop 导出 replay 文件 |
| `install_probe` | 重新注入触摸探针，确认触摸是否真的到达游戏 |

## 测试与诊断

| 工具 | 作用 |
| --- | --- |
| `autoplay` | 自动游玩 + 异常检测，输出 JSONL 证据与汇总，附覆盖率 |
| `explore` | 状态新颖度 + 覆盖率增益双驱动探索；可 `goal` 目标导向；落盘可回放动作序列 |
| `replay` | 回放 `traces/explore-*.json` 动作序列 |
| `trace` | 运行时异常追踪（onError / Promise 拒绝 / 内存告警 / 网络失败 / CDP 异常），去重、默认分页 |
| `coverage` | JS 覆盖率：start / stop / get |
| `visual_check` | 视觉回归：与基线做像素差异对比 |
| `visual_ai` | 多模态视觉判定：启发式 + 可选视觉模型；可回传 agent 看图结论 |
| `checkpoint` | 命名截图检查点：save / compare / list |
| `invariants` | 业务不变量：set / clear / check / get；autoplay / explore / ci 每轮自动校验 |
| `preflight` | 上线前自检：必需 wx API、基础库版本、首帧耗时（check / startup）；startup 会重载页面，若当前开发者工具版本重载后不重建模拟器，会返回 `restartUnsupported:true` 与恢复提示 |
| `analyze` | 对最近一次运行做异常归因、聚类、修复建议与覆盖盲区 |
| `report` | 单文件 HTML 报告 + JUnit XML |
| `perf` | FPS / 堆内存：get / baseline / compare / frames / throttle / profile（CPU 采样：top 自耗时函数 + sourceMap 源码行，完整 .cpuprofile 落盘可进 Chrome DevTools） |
| `ci` | 一条命令跑完整流水线，返回 `passed` / `exitCode` |
| `export_minigametest` | 把 `run` 的 steps 生成官方 MiniGameTest test.js（云测真机执行）；表达式断言导出为 TODO 注释，返回 unmapped 清单 |

## 环境与故障

| 工具 | 作用 |
| --- | --- |
| `network` | 网络采集、弱网、录制回放、资源失败注入 |
| `inject` | wx API 故障注入、支付 / 广告 / 分享沙箱、时钟快进、存档注入、泄漏计数 |
| `fuzz` | 多点触控、连点、越界、长按、快速拖拽、点击死区检测，`seed` 可复现 |
| `soak` | 长稳：FPS / 堆内存 / 错误累积 / 重启恢复，可选泄漏监控 |
| `lifecycle` | 合成触发 hide / show / memoryWarning / audioInterruption / windowResize |
| `emulate` | 多分辨率模拟：apply / restore / info / safeArea / rotate |

## `wxgame_stitch` 长图拼接

滚动 / 长关卡内容取证：先用 `wxgame_run` 的 `drag` + `screenshot` 步骤分段截图（每段之间拖动画布），再把分段图拼成一张长图。

| 参数 | 说明 |
|---|---|
| `files` | 分段截图路径（相对产物目录或绝对路径，**按拼接顺序**），至少 2 张 |
| `out` | 输出文件名，默认 `shots/long-<时间戳>.png`（相对产物目录） |
| `direction` | `vertical`（默认）/ `horizontal` |
| `overlap` | 相邻两段的重叠像素，拼接时裁掉后一段开头对应行/列，默认 0 |

返回拼接结果的尺寸与文件路径。注意：长图适合人工取证/报告展示，不适合做像素 diff（应分段用 `visual_check` 或元素断言）。

## `wxgame_run` 批量脚本

一次调用按顺序执行多步。步骤失败时默认停止并自动截图留证，返回 `isError:true`、`failed`（哪一步、为什么）、
`failShot`（截图路径）。`onFail` 可改为 `continue`（忽略）或 `skip`（跳过后续 N 步，默认 1）。
`settleMs` 表示本步成功后再等待多久。

| type | 参数 | 说明 |
| --- | --- | --- |
| `screenshot` | `save` `inline`(默认 false) `scale`(默认 1) `clip` | 默认只回路径；`save` 的文件可直接当模板 |
| `findImage` | `template` 或 `clip`、`threshold`(默认 0.9) `scales` | 返回 `centerX/centerY`；用 `as` 保存后给 `tap use` |
| `tap` | `x` `y`，或 `use` + `dx` `dy` | `use:"btn"` 取变量里的 `centerX/centerY` 或 `x/y` |
| `longPress` | `x` `y` 或 `use`、`holdMs`(默认 800) | |
| `drag` | `fromX/fromY/toX/toY`，或 `fromUse` `toUse` | |
| `waitFor` | `expr` `timeoutMs`(默认 5000) `message` | 轮询到表达式为 true |
| `assert` | `expr` `message` | 表达式必须为 true |
| `state` | `expr`(可选) `as` | 读状态存入变量 |
| `eval` | `expr` `as` | 执行表达式并存结果 |
| `nodeFind` | `name` / `path` / `nodeType`、`class` `visible` `responsible` | 节点树查找；`as` 保存的变量带 `centerX/centerY`，给 `tap use` 用 |
| `nodeTap` | `name` 或 `path`、`index` `force` `holdMs` | 按节点点击中心；`responsible=false` 默认拒绝 |
| `assertNode` | `name` / `path` / `nodeType`、`minCount`(默认 1) `visible` `responsible` `message` | 断言节点存在/可见/可触达 |
| `sleep` | `ms`(默认 500) | |

所有步骤都支持 `as`（保存结果）。顶层参数：`captureOnFail`（默认 true）、`screencast`、`inlineKeyframes`。

例：找图点击并等待

```
wxgame_run {steps:[
  {type:"findImage", clip:{x:147,y:348,width:120,height:44}, as:"btn"},
  {type:"tap", use:"btn"},
  {type:"waitFor", expr:"GameGlobal.myGame.state === 'playing'", message:"等待开局"}
]}
```

## `wxgame_inject` 故障注入与沙箱

在游戏上下文里临时替换 `wx.xxx`，不改源码，`restore` 可还原。先 `status` 查看当前已注入的内容。

| action | 参数 | 说明 |
| --- | --- | --- |
| `wxApi` | `apis`(必填) `mode` `errorMessage` `delayMs` | 让指定 API `fail`（默认）/ `success` / `throw` / `hang`（永不回调） |
| `sandbox` | `kind`(pay/ad/share/login/all) `result`(success/fail/cancel) | 支付、激励视频、分享等只记录入参并直接回调，不产生真实扣费与唤起 |
| `calls` | `api` `clear` | 查看被拦截的调用、入参与结果 |
| `clock` | `rate` | 时间倍率：`Date.now` 与定时器按倍率加速；`rate:1` 还原 |
| `storage` | `storageMode`(backup/set/corrupt/restore/get/clear) `data` `key` `value` | 存档备份、注入旧版结构、损坏容错、还原 |
| `leak` | `leakMode`(start/read/stop) | 包装 `wx.onXxx` / `setTimeout` / `setInterval` 做计数，读净增长 |
| `status` | — | 当前注入状态 |
| `restore` | `scope`(wxApi/clock/leak/all) | 还原 |

典型顺序：

```
wxgame_inject {action:"sandbox", kind:"all"}
wxgame_inject {action:"wxApi", apis:["login"], mode:"fail"}
wxgame_run     {steps:[...]}                                  # 触发登录流程
wxgame_inject {action:"calls", api:"login"}
wxgame_inject {action:"restore"}
```

存档兼容：

```
wxgame_inject {action:"storage", storageMode:"backup"}
wxgame_inject {action:"storage", storageMode:"set", data:{save:{level:1, gold:0}}}   # 旧版本结构
wxgame_lifecycle {action:"restart"}                       # 或 reload 后看是否报错
wxgame_inject {action:"storage", storageMode:"corrupt", key:"save"}
wxgame_inject {action:"storage", storageMode:"restore"}
```

## 新增 action 速查

| 工具 | action | 参数 | 产出 |
| --- | --- | --- | --- |
| `perf` | `frames` | `seconds` `longFrameRatioMax`(0.05) `p99MaxMs`(50) | P95/P99 帧时间、>33ms 长帧占比；`frame_jank` `frame_p99_high` |
| `perf` | `throttle` | `rate`(1~20，低端机用 4 / 6；1 恢复) | CPU 降速，之后跑 `perf` 或 `ci` 对比 |
| `network` | `record` / `recordStop` / `replay` | `file` `strict` | 录制请求响应并落盘；回放时拦截真实请求返回录制结果 |
| `network` | `injectFail` | `urlPattern` `resourceType` `mode`(fail/slow) `delayMs` `errorReason` | 让匹配的请求失败或延迟 |
| `network` | `restore` | — | 同时解除弱网、失败注入与回放 |
| `emulate` | `safeArea` | `elements:[{name,x,y,w,h}]` | 元素是否被刘海 / 胶囊遮挡 |
| `emulate` | `rotate` | `preset` `checkpoint` `settleMs` | 横竖屏切换并触发 windowResize，可与检查点对比 |
| `soak` | — | `leakCheck` `leakThreshold`(50) | 监听器 / 定时器净增长，超阈值记 `listener_leak` |
| `explore` | — | `goal:{expr,maxHops}` | 沿已知状态图回到访问次数最少的状态再随机探索，`goal.expr` 为 true 时停止 |

所有工具都支持 `screencast:true`（autoplay / explore / ci / run）：结束后关键帧落盘到
`<产物目录>/screencast/<时间>/`（默认 `<被测工程>/.wx-autotest/`），有异常时默认内联 1 张异常时刻的帧，`inlineKeyframes` 可调。
