# wechat-minigame-autotest

微信小游戏自动化测试的 MCP 服务（Model Context Protocol，stdio）。附着到本机微信开发者工具模拟器的渲染页，用 CDP 做截图 / 找图 / 触摸注入 / 状态读取，不改游戏源码，适用于任意玩法。
依赖只有 `ws`（CDP）和 `pngjs`（图像匹配），协议层手写 JSON-RPC。

配套 skill：仓库里的 `packages/skills/wechat-minigame-autotest`（给 AI 的使用方法、测试剧本与规则）。

## 能做什么

- 截图、找图（像素级匹配）、点击、长按、拖拽、等待、断言，以及一次下发多步的 `wxgame_run`。
- **引擎节点树**（对齐官方 MiniGameTest 接入规范）：自带 engineTest 直接读；Cocos/Laya/Egret 未适配时运行时注入适配器，语义节点选择、点击命中预判（浮层遮挡判定）。
- 自动游玩、探索式测试（`seed` 可复现、`resume` 续跑）、回放、**本地录制**（人工玩一遍，AI 回放断言）、视觉判定、模糊测试。
- **探索状态图**：`wxgame_state_graph` 把「状态 → 动作 → 新状态」落盘，找出死状态、少走的状态、环，并生成到达少见状态的可回放用例。
- 异常追踪与源码行定位、覆盖率（行 / 函数 / **分支**，列出只走了部分分支结果的位置）、性能基线 / 帧稳定性 / **CPU Profile**（top 函数 + 源码行，.cpuprofile 可进 Chrome DevTools）、网络监测 / 弱网 / 录制回放。
- wx API 故障注入、支付广告沙箱、**存档矩阵**（逐份存档启动验证，结束后还原）、泄漏监控、长稳、生命周期、上线前自检。
- 多分辨率模拟时 `wx.getSystemInfoSync` 等 API 同步返回模拟后的尺寸；可模拟电量、定位、网络类型。
- 节点树支持 Cocos / Laya / Egret / Pixi。
- HTML + JUnit 报告（含微信云测大盘口径达标判定），`wxgame_ci` 一条命令跑完。
- **云测桥接**：`wxgame_export_minigametest` 把本地跑通的步骤生成官方 MiniGameTest test.js，提交云测真机执行。

## 前置条件

- Node.js ≥ 18
- 微信开发者工具以调试端口启动，并打开要测的工程：

```bash
open -a /Applications/wechatwebdevtools.app --args --remote-debugging-port=9222
```

## 安装与注册

四种方式任选其一，注册到 MCP 客户端（Claude Code、Codex、Cursor、Trae 等）的配置里。

### 1. 仓库自带产物（推荐日常使用）

`dist/` 已提交进仓库：克隆后免安装、免构建，直接配置 `dist/server.js` 即可。esbuild 把全部依赖打进这一个零依赖文件，运行时不需要 `node_modules`：

```json
{
  "mcpServers": {
    "wechat-minigame-autotest": {
      "command": "node",
      "args": ["/绝对路径/packages/mcp/wechat-minigame-autotest/dist/server.js"]
    }
  }
}
```

改了代码才需要重新构建（构建后记得提交新的 `dist/`）：

```bash
cd packages/mcp/wechat-minigame-autotest
npm install && npm run build     # 产出 dist/server.js + dist/server.js.map（约 720 KB）
```

- `dist/server.js` 自带 shebang，也可直接 `./dist/server.js` 运行；整个 `dist/` 目录复制到别的机器同样可用。
- npm 包 / tarball 的 bin 也指向该产物（`prepack` 时自动构建），npx / 全局安装跑的就是同一个文件。
- 产物回归入口：`npm run smoke:dist`（等价于源码模式的 `npm run smoke`）。

### 2. npm 包 / npx（发包后可用）

```json
{
  "mcpServers": {
    "wechat-minigame-autotest": { "command": "npx", "args": ["-y", "wechat-minigame-autotest"] }
  }
}
```

已全局安装时把 `command` 换成 `wechat-minigame-autotest`。

### 3. tarball

```bash
npm pack                      # 得到 wechat-minigame-autotest-<版本>.tgz
npm i -g ./wechat-minigame-autotest-<版本>.tgz
```

之后同 npm 方式，`command` 用 `wechat-minigame-autotest`。

### 4. 直接跑源码

```bash
cd packages/mcp/wechat-minigame-autotest && npm install
node server.js
```

```json
{
  "mcpServers": {
    "wechat-minigame-autotest": {
      "command": "node",
      "args": ["/绝对路径/packages/mcp/wechat-minigame-autotest/server.js"]
    }
  }
}
```

注册后重启客户端会话。

## 工具（41 个）

| 类别 | 工具 |
|---|---|
| 连接 | `wxgame_attach` `wxgame_layout` `wxgame_calibrate` |
| 节点树 | `wxgame_node_tree` `wxgame_node_find` `wxgame_node_tap` `wxgame_node_hittest` |
| 基础动作 | `wxgame_screenshot` `wxgame_stitch` `wxgame_find_image` `wxgame_tap` `wxgame_drag` `wxgame_state` `wxgame_eval` `wxgame_wait_for` `wxgame_assert` `wxgame_run` |
| 自动化 | `wxgame_autoplay` `wxgame_explore` `wxgame_state_graph` `wxgame_replay` `wxgame_record` `wxgame_trace` `wxgame_coverage` `wxgame_visual_check` `wxgame_visual_ai` `wxgame_invariants` `wxgame_checkpoint` `wxgame_plan_behavior` `wxgame_run_behavior` `wxgame_compare_design` |
| 性能与网络 | `wxgame_perf`（含 CPU Profile）`wxgame_network` `wxgame_emulate` |
| 高可用 | `wxgame_fuzz` `wxgame_soak` `wxgame_lifecycle` `wxgame_inject` |
| 一条命令 | `wxgame_ci` `wxgame_preflight` |
| 报告与导出 | `wxgame_report` `wxgame_analyze` `wxgame_export_minigametest` |
| 辅助 | `wxgame_install_probe` |

每个工具的参数见 [tools.md](../../skills/wechat-minigame-autotest/reference/tools.md)。

## 快速开始

```
wxgame_attach
wxgame_run {steps:[
  {type:"state",  as:"st"},
  {type:"findImage", clip:{x:147,y:348,width:120,height:44}, as:"btn"},
  {type:"tap", use:"btn"},
  {type:"waitFor", expr:"<界面已切换>", timeoutMs:5000, message:"等待主界面"},
  {type:"assert", expr:"<关键状态>", message:"..."}
]}
wxgame_ci {seconds:30, title:"每日回归"}
```

## 产物

默认写到**被测工程**下的 `.wx-autotest/`（隐藏目录）：`wxgame_attach` 自动从开发者工具工程窗口解析被测工程根目录，
也可用 `wxgame_attach {projectRoot}` 指定。优先级：`wxgame_attach {artifactsDir}` > `MINIGAME_ARTIFACTS_DIR` >
`<被测工程>/.wx-autotest/` > 包目录 `artifacts/`（被安装进 `node_modules` 时为当前工作目录）。
目录未被 git 忽略时会自动往被测工程 `.gitignore` 追加 `.wx-autotest/`。测试中生成的脚本（导出的 MiniGameTest test.js、
录制回放文件、节点树 JSON 等）也统一落在这个目录下。

- `reports/report-<时间>.html` / `.xml`：HTML 报告与 JUnit
- `traces/autoplay-<时间>.jsonl`、`traces/explore-<时间>.json`：事件流与动作序列（可 `wxgame_replay`）
- `coverage/coverage-<时间>.json`、`baselines/perf-baseline.json`、`shots/`、`diffs/` 等
- `traces/state-graph.json`：探索状态图（节点、转移、历次运行的 seed）

## 环境变量

| 变量 | 作用 |
|---|---|
| `MINIGAME_ARTIFACTS_DIR` | 产物目录 |
| `MINIGAME_CDP_PORT` | CDP 端口，默认 9222 |
| `MINIGAME_PROJECT_ROOT` | 工程根目录（sourceMap 缺 sourcesContent 时读取源码） |
| `MINIGAME_VISION_ENDPOINT` / `MINIGAME_VISION_MODEL` / `MINIGAME_VISION_API_KEY` | 视觉模型 |
| `MINIGAME_TOOL_TEXT=0` | 带 outputSchema 的工具只返回 `structuredContent`，不在 `content` 里重复发 JSON 文本（省 token） |
| `MINIGAME_ALLOW_ABS_PATH=1` | 允许写产物目录以外的绝对路径 |

## 已知限制

- 仅支持微信开发者工具模拟器；依赖调试端口（默认 9222）；macOS 之外的平台未验证。
- 找图是像素级匹配，动态 / 半透明元素请截稳定区域，跨分辨率用 `scales`。
- 覆盖率与源码行定位依赖编译时生成的内联 sourceMap。
- `Fetch` / `Emulation` / `Screencast` 等 CDP 域能否生效取决于开发者工具内核，首次使用先小规模验证。
- 自动探索可能点到购买、充值、广告、分享、授权入口。先 `wxgame_inject {action:"sandbox", kind:"all"}` 沙箱化，测完 `restore`。只在测试账号 / 测试环境上运行。

## 开发

```bash
npm install
npm run build                  # 产出 dist/server.js（见「安装与注册」方式 1）
npm start                      # 启动服务（stdio）
npm run smoke                  # 冒烟自测（需要开发者工具在运行并打开工程）
npm run smoke2                 # 新版能力冒烟，32 项；其中 2 项受「已知限制」里覆盖率与 CPU Profile 的影响
npm pack                       # 打包
```

`smoke.js`、`smoke2.js`、`ci.js` 是开发用脚本，不进发布包。

## License

MIT
