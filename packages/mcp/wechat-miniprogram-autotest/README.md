# wechat-miniprogram-autotest

微信小程序自动化测试的 MCP 服务（Model Context Protocol，stdio）。仅驱动本机的微信开发者工具模拟器，不连真机、不连云测。
协议层用官方 `miniprogram-automator` + `@modelcontextprotocol/sdk` + zod。Taro、uni-app、原生小程序都适用。

配套 skill：仓库里的 `packages/skills/wechat-miniprogram-autotest`（给 AI 的使用方法与规则）。

## 能做什么

- 导航、点击、输入、switch、trigger、slider 等元素交互，文本 / 元素 / 页面 / storage / mock 断言。
- 手势：长按、滑动、滚动（页面级与 scroll-view）；按文本和序号定位元素。
- 网络模拟：离线、限速、按 URL 拦截，真实作用于 `wx.request` 等请求。
- 场景文件（`wxmp_run_scenario`）：按 given / when / then 组织多条用例；步骤可重跑并隔离，统计通过率与 `setData` 次数、数据量。
- 行为测试（`wxmp_plan_behavior` → 审核 → `wxmp_run_behavior`）：扫描工程里的单元测试并转换成页面上的行为用例，生成实施方案，用户审核后再执行。
- 设计图还原度（`wxmp_compare_design`）：把 Pencil 设计稿的图层与页面元素逐个比对位置、尺寸、文本和字体，给出评分。
- 单页测试（`wxmp_test_page`）：只测一个页面，带接口 mock，给出该页面的 JS 行覆盖率。
- 性能检查（`wxmp_check_perf`）：`setData` 次数与数据量、路由与首屏耗时，与基线或阈值比较。
- 页面遍历（`wxmp_explore_pages`）：自动点击页面上的可点击元素，把不报错的路径生成为场景文件。
- 表单 fuzz（`wxmp_fuzz_form`）：向表单输入超长文本、特殊字符、空值等，检查是否抛异常。
- `wx.request` 等 `wx` API 的接口 mock。
- 逐页冒烟巡检（含分包），统计页面 / 元素访问覆盖率。
- 异常回源码行（产物带 sourcemap 时）。
- JS 行 / 分支 / 函数精确覆盖率（V8，从启动开始统计；输出 istanbul HTML、lcov、coverage-final.json）。
- 单文件 HTML + JUnit 报告。

## 前置条件

- Node.js ≥ 18
- 微信开发者工具，并在「设置 → 安全设置」里开启服务端口。CLI 默认在 `/Applications/wechatwebdevtools.app/Contents/MacOS/cli`，不在默认位置时设环境变量 `WECHAT_DEVTOOLS_CLI`
- 要 JS 精确覆盖率：开发者工具以调试模式启动，且产物带 sourcemap

```bash
open -a wechatwebdevtools --args --remote-debugging-port=9222
```

## 安装与注册

四种方式任选其一，注册到 MCP 客户端（Claude Code、Codex、Cursor、Trae 等）的配置里。

### 1. 仓库自带产物（推荐日常使用）

`dist/` 已提交进仓库：克隆后免安装、免构建，直接配置 `dist/server.js` 即可。esbuild 把全部依赖打进这一个产物，运行时不需要 `node_modules`：

```json
{
  "mcpServers": {
    "wechat-miniprogram-autotest": {
      "command": "node",
      "args": ["/绝对路径/packages/mcp/wechat-miniprogram-autotest/dist/server.js"]
    }
  }
}
```

改了代码才需要重新构建（构建后记得提交新的 `dist/`）：

```bash
cd packages/mcp/wechat-miniprogram-autotest
pnpm install && npm run build    # 产出 dist/server.js + dist/server.js.map + dist/assets/
```

- 产物约 2.9 MB。**`dist/assets/` 已随仓库提交，必须与 `server.js` 一起存在**——是 JS 覆盖率 istanbul HTML 报告的静态资产，运行时按 `server.js` 同目录的 `assets/` 读取。
- npm 包 / tarball 的 bin 也指向该产物（`prepack` 时自动构建），npx / 全局安装跑的就是同一个文件。

### 2. npm 包 / npx（发包后可用）

```json
{
  "mcpServers": {
    "wechat-miniprogram-autotest": { "command": "npx", "args": ["-y", "wechat-miniprogram-autotest"] }
  }
}
```

已全局安装时把 `command` 换成 `wechat-miniprogram-autotest`。

### 3. tarball

```bash
npm pack                      # 得到 wechat-miniprogram-autotest-<版本>.tgz
npm i -g ./wechat-miniprogram-autotest-<版本>.tgz
```

之后同 npm 方式，`command` 用 `wechat-miniprogram-autotest`。

### 4. 直接跑源码

```bash
cd packages/mcp/wechat-miniprogram-autotest && pnpm install   # 或 npm install
node server.js
```

```json
{
  "mcpServers": {
    "wechat-miniprogram-autotest": {
      "command": "node",
      "args": ["/绝对路径/packages/mcp/wechat-miniprogram-autotest/server.js"]
    }
  }
}
```

注册后重启客户端会话。

## 工具

| 工具 | 作用 |
|---|---|
| `wxmp_attach_project` | 连接项目，启动自动化会话。每个流程的第一步 |
| `wxmp_inspect_page` | 列出当前页可交互元素与可用选择器 |
| `wxmp_run_steps` | 批量执行测试步骤（核心），支持 `rerun` 重跑与 `isolation` 隔离 |
| `wxmp_run_scenario` | 按场景文件批量执行用例 |
| `wxmp_plan_behavior` | 生成《行为测试实施方案》：扫描单元测试、逐页采集元素，产出含可执行用例的文档（需用户审核） |
| `wxmp_run_behavior` | 按审核通过的方案执行，必须带 `approved: true` |
| `wxmp_compare_design` | 设计图还原度比对：`.pen` 图层对元素的位置 / 尺寸 / 文本 / 字体比对；或设计图对截图的像素差异（参考） |
| `wxmp_smoke_pages` | 逐页冒烟巡检，统计页面访问覆盖率 |
| `wxmp_list_exceptions` | 本次会话的异常（带源码行）与 warn / error 日志 |
| `wxmp_generate_report` | 单文件 HTML + JUnit |
| `wxmp_reset_session` | 还原 mock、回首页 |
| `wxmp_capture_screenshot` | 截图；`fullPage:true` 整页长图（纯页面内容，无状态栏/导航栏；页面级滚动，scroll-view 不在内） |
| `wxmp_test_page` | 单页测试：接口 mock + 重新打开页面 + 该页面的 JS 行覆盖率 |
| `wxmp_check_perf` | 性能检查：`setData` 次数 / 数据量、路由与首屏耗时，对比基线或阈值 |
| `wxmp_explore_pages` | 自动点击遍历页面，把不报错的路径生成为场景文件 |
| `wxmp_fuzz_form` | 表单 fuzz：超长文本、特殊字符、空值等输入后提交，检查是否抛异常 |
| `wxmp_close_project` | 关闭项目 |

步骤 DSL 与各工具参数见 [tools.md](../../skills/wechat-miniprogram-autotest/reference/tools.md)。

## 快速开始

```
wxmp_attach_project {project:"/work/mini-app"}
wxmp_inspect_page
wxmp_run_steps {title:"首页计数", steps:[
  {action:"assertText", selector:"#count", equals:"0"},
  {action:"tap", selector:"#inc"},
  {action:"assertText", selector:"#count", equals:"1"}
]}
wxmp_list_exceptions
wxmp_generate_report {title:"冒烟"}
wxmp_close_project
```

## 产物

默认写到**被测工程**下的 `.wx-autotest/`（隐藏目录，attach 时按 `project` 参数确定，目录未被 git 忽略时自动往被测工程
`.gitignore` 追加一行）。优先级：`WXMP_ARTIFACTS_DIR` > `<被测工程>/.wx-autotest/` > 包目录 `artifacts/`
（被安装进 `node_modules` 时为当前工作目录）。`wxmp_attach_project` 返回里有 `artifactsDir`。

- `reports/wxmp-report-<时间>.html` / `.xml`：HTML 报告与 JUnit
- `shots/`：截图
- `coverage/jscoverage-<时间>/`：istanbul HTML、lcov-info、coverage-final.json（仅开启 JS 覆盖率时）

## 环境变量

| 变量 | 作用 |
|---|---|
| `WECHAT_DEVTOOLS_CLI` | 开发者工具 CLI 路径 |
| `WXMP_ARTIFACTS_DIR` | 产物目录（优先级高于被测工程 `.wx-autotest/` 默认值） |

## 已知限制

- 仅支持开发者工具模拟器；macOS 之外的平台未验证。
- 选择器只支持 `#id`、`.class`、标签名；没有 id/class 的元素无法定位。
- 断言只看渲染文本，读不到页面实例上的业务状态字段（uni-app 可用 `callFunction` 经 `$vm` 直调）。
- JS 覆盖率：Taro 的 `src/app.js` 被 entry-cache 编译掉，无法统计；未访问页面的顶层代码在启动时已被求值，行覆盖不是 0%。
- `callFunction` 与 `mock.function` 会在小程序里执行传入的任意 JS，只对可信代码使用。
- 手势是合成事件（touchstart / touchmove / touchend），不经过系统手势识别。
- `callVm` 只在 uni-app 下可用，Taro 取不到组件实例，改用 `callFunction`。
- uni-app 下 `callVm` 间歇性失败：出现过一次通过、随后三次 `selectComponent` 返回空（组件节点存在但取不到实例），原因未定位。依赖它的用例请先小规模验证，不稳定时改用 `callFunction`。
- scroll-view 内部滚动、`network` 步骤依赖开发者工具以 `--remote-debugging-port` 启动；没开时这两类步骤会直接报错，页面级 `scroll` 不受影响。
- `setData` 统计在页面挂载后才开始，首页初次渲染的调用统计不到，报告里标 `partial:true`。
- 客户端取消请求后，按 MCP 协议服务不回包。

## 开发

```bash
pnpm install
npm run build                  # 产出 dist/server.js（见「安装与注册」方式 1）
pnpm start                     # 启动服务（stdio）
node e2e.js <含 project.config.json 的项目目录> taro            # 53 项端到端检查
node e2e.js <项目目录> uni                                   # 同样 53 项；callVm 一项见「已知限制」
node e2e.js <项目目录> taro --coverage                           # 53 项，另含 12 项 JS 覆盖率检查
pnpm pack                      # 打包
```

构建用的 esbuild 优先取本包 `node_modules`，没有时自动用兄弟包 `wechat-minigame-autotest/node_modules` 里的
（本仓库 pnpm 工作区内无需单独安装；独立使用本包时自行 `npm i -D esbuild`）。

e2e 会自己打开 / 关闭开发者工具，需要在能写 `~/Library/Application Support/微信开发者工具/` 的环境里跑。

## License

MIT
