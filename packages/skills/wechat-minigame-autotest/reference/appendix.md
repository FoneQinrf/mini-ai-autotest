# 附录

## 状态表达式

通用（不依赖游戏内部实现）：

```js
// 探针是否收到触摸
typeof GameGlobal !== 'undefined' && GameGlobal.__autoTestProbe.count > 0
```

飞机大战类模板（含 `GameGlobal.databus`）：

```js
GameGlobal.databus.isGameOver === false            // 游戏进行中
GameGlobal.databus.score >= 10                     // 分数达标
GameGlobal.databus.frame > 100                     // 帧循环在推进
```

自定义游戏先 `wxgame_eval {expr:"Object.keys(GameGlobal).join(',')"}` 探明全局对象再写表达式。
`wxgame_state` 通用字段为 `undefined` 说明该游戏没有 `databus`，属正常现象。

## 找图定位示例

1. 看截图确定按钮大致区域，例如重新开始按钮在 `(150,350)` 附近。
2. `wxgame_find_image {clip:{x:147,y:348,width:120,height:44}, threshold:0.9}` 截该区域做模板，再整屏匹配，
   返回 `centerX/centerY` 与得分。
3. 用中心点点击，再用 `wxgame_wait_for` 验证状态变化。

## 玩法动作画像

| actionProfile | 适用玩法 | 默认行为 |
| --- | --- | --- |
| `generic` | 未知 / 混合玩法 | 点击为主，少量滑动 / 长按 |
| `shooter` | 飞机大战、弹幕射击 | 优先拖动玩家 + 射击点击 |
| `runner` | 跑酷、横版闯关 | 大量向上 / 向目标滑动 |
| `match3` | 三消、消除 | 点击 + 相邻格交换滑动 |
| `card` | 卡牌、策略 | 高比例点击 + 少量长按 |
| `idle` | 放置、点击挂机 | 几乎全点击 |

- `dragFrom`：`player`（玩家位置为起点）/ `cell`（目标格滑向相邻格）/ `random`。
- `swipeChance` / `longPressChance` 可对任意画像微调。

## 异常类型

运行时异常：`onError`、`jsException`、`unhandledRejection`、`consoleError`、`consoleWarn`、
`networkError`、`networkFail`、`socketError`、`memoryWarning`、`resourceError`、`audioError`、
`storageError`、`adError`、`loginError`。

诊断类异常：`invariant_violation`、`lifecycle_issue`、`soak_heap_growth`、`soak_low_fps`、`listener_leak`、
`frame_jank`、`frame_p99_high`、`frame_stats_unavailable`、`preflight_missing_api`、`preflight_slow_start`、
`checkpoint_mismatch`、`emulate_layout_issue`、`visual_issue`、`fuzz_deadzone`、`fuzz_action_failed`。

画面 / 逻辑异常：`frame_frozen`、`screen_frozen`、`black_screen`、`white_screen`、
`score_regression`、`restart_failed`、`touch_not_received`、`state_unavailable`、`screenshot_failed`、`fatal`。

`consoleWarn` 默认只记录不判失败，`wxgame_ci {strictWarnings:true}` 才纳入失败。
同一错误同时来自 `wx.onError` 与 `console.error` 时按指纹合并，优先保留带堆栈、可定位代码行的事件。

## 产物与证据

产物默认写到**被测工程**下的 `.wx-autotest/`（隐藏目录）：`wxgame_attach` 时自动从开发者工具工程窗口（`electron-project.html?projectpath=…`）
解析被测工程根目录；解析不到时回退到 MCP 包目录的 `artifacts/`（装进 node_modules 时为当前工作目录）。
目录优先级：`wxgame_attach {artifactsDir}` 显式指定 > `MINIGAME_ARTIFACTS_DIR` > 被测工程 `.wx-autotest/` > 包目录回退。
产物目录未被 git 忽略时会自动往被测工程 `.gitignore` 追加 `.wx-autotest/`（工程没有 `.git` 时跳过）。

产物按类型分目录，不平铺在根目录：

```
<被测工程>/.wx-autotest/          # 隐藏目录（或包目录 artifacts/ 回退）
├── shots/                  # 截图证据
├── baselines/              # 基线
│   └── checkpoints/        # 命名检查点基线 + index.json
├── diffs/                  # 差异图
├── traces/                 # 过程数据
├── coverage/               # 原始覆盖率
├── reports/                # HTML 报告 + JUnit
└── screencast/<时间>/       # 录屏关键帧
```

- `shots/`：`run-shot-<时间>-<序号>.png`（流程截图）、`run-fail-<时间>.png`（失败现场）、
  `anomaly-<类型>-<时间戳>.png`（autoplay / explore 异常现场）、`visual-<时间>.png`（视觉判定现场）、
  `jank-<时间戳>.png`（卡顿帧）
- `baselines/`：`baseline-<时间>.png`（视觉回归基线）、`perf-baseline.json`（性能基线）、
  `checkpoints/<name>.png` + `checkpoints/index.json`（命名检查点）
- `diffs/`：`visual-diff-<时间>.png`、`checkpoint-diff-<name>-<时间>.png`
- `traces/`：`autoplay-<时间>.jsonl`（attach / game_over / restart / status / anomaly / summary 事件流）、
  `explore-<时间>.json`（探索动作序列 + 状态 + 异常，可直接 `wxgame_replay`）、
  `ci-<时间>.json`（CI 聚类、归因与告警明细）、`<label>-<时间>.json`（各次运行的完整结果，即 `detailFile`）、
  `network-rec-<时间>.json`（网络录制）、`storage-backup-<时间>.json`（存储备份）、
  `state-graph.json`（探索状态图：节点、转移、历次运行的 seed）
- `coverage/`：`coverage-<时间>.json`（原始覆盖率数据）
- `reports/`：`report-<时间>.html` / `report-<时间>.xml`（单文件测试报告与 JUnit）
- `screencast/<时间>/`：`key-*.jpg` 关键帧 + `index.json`

规则：工具返回的路径都是相对产物目录的路径（如 `shots/run-fail-20260101-120000.png`）；
自定义 `save` / `file` / `saveCurrent` 参数也按类型放对应子目录，不要平铺在产物根目录下。
`wxgame_attach` 返回里有 `projectRoot` 与 `artifactsDir`，可确认本次产物落盘位置。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `MINIGAME_ARTIFACTS_DIR` | 产物目录（优先级高于被测工程 .wx-autotest/ 默认值） |
| `MINIGAME_CDP_PORT` | CDP 端口，默认 9222 |
| `MINIGAME_PROJECT_ROOT` | 工程根目录（sourceMap 缺 sourcesContent 时读取源码） |
| `MINIGAME_VISION_ENDPOINT` / `MINIGAME_VISION_MODEL` / `MINIGAME_VISION_API_KEY` | 视觉模型 |
| `MINIGAME_TOOL_TEXT` | 设为 `0` 时带 outputSchema 的工具只返回 `structuredContent`（不在 `content` 里重复文本，省 token） |
| `MINIGAME_ALLOW_ABS_PATH` | 设为 `1` 时允许 `save` / `file` 写绝对路径 |

## 源码行定位

- 通过 CDP `Debugger.scriptParsed` 缓存每个脚本的内联 sourceMap。
- 异常堆栈的「转译文件:行:列」还原为原始文件（如 `js/main.js:121:31`）。
- 源码片段优先取 sourceMap 的 `sourcesContent`；工程没有内联 sourceMap 时回退为运行时 URL 与行列号，
  并标记 `mapped:false`。

## 局限

- 仅支持微信开发者工具模拟器，不接云测 / 真机。
- 部分开发者工具版本 `Page.reload` 会销毁模拟器渲染页且不自动重建：`wxgame_preflight {action:"startup"}` /
  `wxgame_lifecycle {action:"restart"}` 会先等目标重建（约 12s），仍失败时返回 `restartUnsupported:true` 与恢复提示，
  需在开发者工具里重新“编译”后再 `wxgame_attach`。这两项放在流程最后执行。
- 触控偏移优先由画布矩形推导（不点击）；拿不到矩形时才用探针点击校准，仍异常可重新 `wxgame_attach`。
- 重启游戏：当前开发者工具版本下 `Page.reload` 不可用，需要重启的能力（存档矩阵、带重启的流程）改为用开发者工具 CLI 关闭工程再重新打开，
  每次约 30 到 45 秒，期间不要操作开发者工具。同一工程不要重复用 CLI 打开，否则会多开窗口。
- 多个游戏工程窗口：`wxgame_attach` 默认附着它找到的第一个游戏渲染页，可能不是要测的工程。同时打开多个工程时一律传 `projectRoot`。
- 分支覆盖率依赖 V8 的代码区间；游戏代码没有可分辨的分支区间时分支总数为 0，`branchPct` 为 0。
- 同一会话里先采集 JS 覆盖率再做 CPU Profile，之后读页面全局可能取到另一个执行上下文（取不到游戏全局对象）。遇到时重新 `wxgame_attach`，或把两者分开在两次附着里做。
- 视觉模型是可选项：未配置时只做启发式检查，需要 agent 看内联截图后回传结论。
- 「自动判异常」是规则引擎 + 覆盖率 / 堆栈 / 性能关联；更深入的语义归因由聚类结果 + 源码片段辅助完成，
  也可由上层 AI 生成文本后通过 `wxgame_report {analysis}` 写回报告。
