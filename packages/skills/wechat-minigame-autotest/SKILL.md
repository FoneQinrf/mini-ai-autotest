---
name: wechat-minigame-autotest
description: 微信小游戏全自动测试：通过 MCP 工具驱动微信开发者工具模拟器，完成截图、找图、点击、拖拽、断言、批量脚本、自动游玩、覆盖率增益探索、目标导向探索、异常追踪与源码行定位、性能基线/帧稳定性/CPU 节流、网络监测/弱网/录制回放、wx API 故障注入、时钟快进、支付广告沙箱、泄漏监控、长稳、生命周期、视觉判定、上线前自检、HTML/JUnit 报告与一条命令 CI。当需要测试/回归任意微信小游戏、定位报错代码行、复现卡死黑屏、验证高可用性、对比性能基线、验证点击是否生效时调用。
---

# 微信小游戏自动化测试

配套 MCP 服务 `wechat-minigame-autotest`（npm 包同名，源码在 `packages/mcp/wechat-minigame-autotest`）。附着到微信开发者工具
模拟器的渲染页，用 CDP 做截图 / 找图 / 触摸注入 / 状态读取，不改游戏源码，适用于任意玩法。

## 前置条件

1. 微信开发者工具以调试端口启动，并打开要测的工程：

```bash
open -a /Applications/wechatwebdevtools.app --args --remote-debugging-port=9222
```

2. 工程已在模拟器中运行（CDP 目标里有 `gamePage.html`）。
3. MCP 已注册（安装方式见仓库根目录 `README.md`）。仓库内优先用单文件产物 `dist/server.js`
   （包目录 `npm run build` 生成，零依赖，MCP 配置 `args` 指向它即可）。工具没出现时检查 MCP 配置并重启会话。

## 标准：一条 `wxgame_run` 跑完冒烟

多个动作用一次调用完成，只回传最终结果；任何玩法都适用：

```
wxgame_run {steps:[
  {type:"state",  as:"st"},
  {type:"findImage", clip:{x:147,y:348,width:120,height:44}, as:"btn"},
  {type:"tap", use:"btn"},
  {type:"waitFor", expr:"<界面已切换>", timeoutMs:5000, message:"等待主界面"},
  {type:"assert", expr:"<关键状态>", message:"..."}
]}
```

- 步骤类型：`screenshot` `findImage` `tap` `longPress` `drag` `waitFor` `assert` `state` `eval` `sleep`，
  以及节点树步骤 `nodeFind` `nodeTap` `assertNode`（引擎游戏优先用，见下节）。
- `as` 保存结果，后续用 `use:"名字"` 取坐标；`onFail`：`stop`（默认）/ `continue` / `skip`。
- 失败时 `isError:true` 并自动截图留证。详见 [reference/tools.md](reference/tools.md)。

单个动作才用 `wxgame_tap` / `wxgame_drag` / `wxgame_wait_for` / `wxgame_assert`。

## 引擎节点树（Cocos / Laya / Egret 优先通道）

对齐官方 MiniGameTest 接入规范（`GameGlobal.engineTest.getSceneTree`）；游戏没适配时自动注入运行时适配器，不改游戏源码：

```
wxgame_node_tree                    # 读树（source=engine 或 injected-cocos/laya/egret）
wxgame_node_find {name:"start"}     # 语义查找，返回带 centerX/centerY 的匹配
wxgame_node_tap  {path:"main/Canvas/Btn"}   # 按节点点击，中心坐标自动换算
wxgame_node_hittest {x:195,y:400}   # 命中预判：点击是否被浮层拦截（responsible）
```

- **比截图找图稳**：按名字/类型找节点，不怕换皮肤、改分辨率。
- **点前知道点不点得动**：`responsible=false` 说明被遮挡/无监听，`node_tap` 默认拒绝并给出拦截者。
- 节点树不可用（自研/旧引擎）时回退图像/状态通道——`available:false` 是正常降级，不是错误。
- 支持 Cocos / Laya / Egret / Pixi。Pixi 游戏的 `source` 为 `injected-pixi`；找不到应用实例时用 `wxgame_node_tree {pixiExpr:"GameGlobal.app"}` 指定。
- `wxgame_run` 里同样可用：`{type:"nodeFind", path:"...", as:"btn"}` → `{type:"tap", use:"btn"}`。

## 行为测试与设计图还原度

```
wxgame_plan_behavior {projectRoot:"/path/to/game"}   # 扫描单元测试 + 读取运行状态，生成实施方案（Markdown，末尾是用例 JSON）
# …把用例清单和待补充项给用户审核；用户补充 steps…
wxgame_run_behavior {file:"…/plans/behavior-plan-<时间>.md", approved:true, only:["用例标题"]}
wxgame_compare_design {design:"/path/to/design.pen"}  # 设计图层按名字对应到节点，比对位置与尺寸
```

- 方案未经用户确认不会执行：`approved` 不是 true 时 `wxgame_run_behavior` 直接报错。
- 用例的 `steps` 与 `wxgame_run` 相同；`steps` 为空的用例（单元测试转换而来）执行时跳过，结果里状态为 `draft`。
- `wxgame_compare_design` 的 `design` 也可以是 PNG 或图片地址：这时只做与当前截图的像素差异，仅供参考。没有设计稿时先向用户要来源。

## 人工录制 → AI 回放

```
wxgame_record {action:"start"}      # 开始录制（自动双点校准坐标变换）
# …人在模拟器里玩…
wxgame_record {action:"stop"}       # 导出 traces/record-<时间>.json（游戏坐标）
wxgame_replay {file:"traces/record-<时间>.json"}
```

## 性能定位到代码行

```
wxgame_perf {action:"profile", seconds:5}   # CPU Profile：top 自耗时函数 + sourceMap 源码行
```

完整 `.cpuprofile` 落盘（artifacts/cpuprofile/），可拖进 Chrome DevTools Performance 看火焰图；
报告里的 `standards` 字段按微信云测大盘口径（FPS≥30、堆增幅≤30%、冷启动≤5s）给达标判定。

## 云测真机桥接

本地跑通的流程一键生成官方框架脚本，提交「云测试服务 → 自定义测试」在真机执行：

```
wxgame_export_minigametest {steps:[…wxgame_run 的步骤…], title:"…"}
```

tap/drag/节点步骤完整映射；表达式断言导出为 TODO 注释（返回 `unmapped` 清单），改写成
`assertNodeSelector` 后即可上传。

## 自动跑 + 自动判 + 报告

```
wxgame_attach
wxgame_ci {seconds:30, title:"每日回归"}     # 一条命令：探索/游玩 + 异常 + 覆盖率 + 性能 + 报告
```

需要分步控制或要保存动作序列时：

```
wxgame_explore {seconds:30, seed:42}  # 或 wxgame_autoplay {seconds:45}；seed 固定随机序列
wxgame_state_graph {action:"analyze"} # 状态图：死状态、少走的状态、环；cases 生成可回放用例
wxgame_analyze                       # 规则化归因、聚类、覆盖盲区
wxgame_state_graph {action:"analyze"}           # 状态图：死状态、少走的状态、环；cases 生成可回放用例
wxgame_report {title:"..."}          # artifacts/reports/report-<时间>.html + .xml
wxgame_replay {file:"traces/explore-<时间>.json"}   # 精确复现
```

深度测试（自检、网络、模糊、长稳、生命周期、多分辨率、故障注入）的顺序与参数见
[reference/playbook.md](reference/playbook.md)，也可直接用 `prompts/get` 取内置流程：
`smoke`（冒烟）、`regression`（回归）、`preflight`（上线前自检）、`deep`（深度测试）。

## 接入任意玩法：三档适配

| 档位 | 做法 | 用到的参数 |
| --- | --- | --- |
| 1 零适配 | 截图 + 找图 + 点击；FPS 用 `fpsSource:"probe"` | 无 |
| 2 表达式 | 先 `wxgame_eval {expr:"Object.keys(GameGlobal).join(',')"}` 探明全局对象 | `stateExpr` `gameOverExpr` `playerExpr` `restartX/Y` |
| 3 动作画像 | 没有「玩家角色」的玩法按画像决定动作分布 | `actionProfile`：`generic` `shooter` `runner` `match3` `card` `idle` |

- 玩法参数（`stateExpr` `gameOverExpr` `playerExpr` `actionProfile` `dragFrom` `swipeChance` `longPressChance`）
  在 `wxgame_autoplay` / `wxgame_explore` 设一次即可，`wxgame_ci` 自动继承最近一次配置。
- `wxgame_state` 的 `frame/score/isGameOver` 只是有 `databus` 时的便利字段，缺失不是异常。
- 写状态表达式的要点见 [reference/appendix.md](reference/appendix.md)。

## 安全边界

- 只在测试账号 / 测试环境 / 模拟器上运行。
- 自动探索可能点到购买、充值、广告、分享、授权入口。先 `wxgame_inject {action:"sandbox", kind:"all"}`
  把这些接口沙箱化（只记录入参、不产生真实扣费），测完 `restore`。
- 附着与校准不产生触摸；`wxgame_fuzz` 与显式校准会真实点击，执行前确认界面安全。
- 联机 / 排行榜玩法用独立测试服。

## 省 token 的默认行为

- 截图：内联默认缩放 0.5，`save` 时只回路径（文件是原图）；看细节用 `clip`。
- 长页面/滚动关卡取证：`drag` + `screenshot` 分段截图后用 `wxgame_stitch` 拼成一张长图（长图适合人工取证，不适合像素 diff）。
- `wxgame_autoplay` / `wxgame_explore` / `wxgame_ci` 默认 `summaryOnly:true`，明细落盘，路径见 `detailFile`；
  需要全量时传 `summaryOnly:false`。
- `wxgame_trace` 默认一页 20 条，用 `nextOffset` 翻页；回传均为紧凑 JSON。
- 带 outputSchema 的工具默认双份返回（`content` 文本 + `structuredContent`），兼容只读 `content` 的客户端。
- 视觉判定先跑启发式，只在有可疑区域时内联缩放后的图。
- 长流程开 `screencast:true` 用录屏关键帧代替多张截图。
- 写文件只能在产物目录内；确需绝对路径时设 `MINIGAME_ALLOW_ABS_PATH=1`。

## 产物目录

产物默认写到**被测工程**下的 `.wx-autotest/`（隐藏目录）：attach 时自动从开发者工具工程窗口解析被测工程根目录。
该目录未被 git 忽略时会自动往被测工程 `.gitignore` 追加一行（无 `.git` 的目录跳过）。目录结构：

```
<被测工程>/.wx-autotest/          # 隐藏目录，git 忽略一行即可
├── shots/                  # 截图证据
├── baselines/              # 基线（视觉、性能、命名检查点）
├── diffs/                  # 差异图
├── traces/                 # 过程数据（explore / autoplay / ci / 网络录制 / 录制回放 record-*）
├── coverage/               # 原始覆盖率
├── nodes/                  # 节点树 JSON
├── cpuprofile/             # CPU Profile（可进 Chrome DevTools）
├── exports/                # 导出的官方 MiniGameTest test.js
├── reports/                # HTML 报告 + JUnit
└── screencast/<时间>/       # 录屏关键帧
```

- 优先级：`wxgame_attach {artifactsDir}` 显式指定 > `MINIGAME_ARTIFACTS_DIR` 环境变量 > 被测工程 `.wx-autotest/`。
- 解析不到工程根目录（或想集中存放）时回退到包目录 `artifacts/`（装进 node_modules 时为当前工作目录）。
- 工具回传的路径都是相对产物目录的相对路径（如 `shots/run-fail-….png`）；`wxgame_attach` 的返回里有 `projectRoot` 与 `artifactsDir` 可确认落盘位置。

## 按需参考

- [reference/tools.md](reference/tools.md)：工具速查、`wxgame_run` 步骤参数、`wxgame_inject` 故障注入与沙箱、
  perf / network / emulate / soak / explore 的新增 action。
- [reference/playbook.md](reference/playbook.md)：各测试场景的调用顺序（视觉回归、覆盖率探索、性能、
  帧稳定性、CPU 节流、资源失败注入、网络录制回放、存档兼容、安全区/旋转、泄漏监控、深水区全流程）。
- [reference/appendix.md](reference/appendix.md)：状态表达式、异常类型清单、产物文件、环境变量、源码行定位、局限。

## 局限

- 仅支持微信开发者工具模拟器；依赖调试端口 `9222`。
- 找图是像素级 NCC 匹配，动态 / 半透明元素请截稳定区域，跨分辨率用 `scales`。
- 覆盖率与源码定位依赖编译时生成的内联 sourceMap。`wxgame_coverage` 的 `stop` 返回行 / 函数 / 分支三种覆盖率，`partialBranches` 是只走了部分分支结果的位置；游戏代码没有可分辨的分支区间时分支总数为 0。
- 同一个开发者工具里打开了多个游戏工程时，`wxgame_attach` 必须传 `projectRoot`，否则可能附着到别的工程。
- `wxgame_explore` 的 `seed` 只在游戏状态固定时保证动作序列一致；游戏内容随时间变化时用 `wxgame_replay` 回放已落盘的动作序列来复现。
- 重启游戏（存档矩阵等）走「关闭工程再重新打开工程」，每次约 30 到 45 秒。
- `Fetch` / `Emulation` / `Screencast` 等 CDP 域能否生效取决于开发者工具内核，首次使用对应能力时先小规模验证。
