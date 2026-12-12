---
name: wechat-miniprogram-autotest
description: 微信小程序自动化测试（仅开发者工具模拟器，本地运行）：通过 MCP 工具连接 Taro / uni-app / 原生小程序，做导航、元素交互、文本断言、接口 mock、逐页冒烟巡检、异常回源码行、页面/元素访问覆盖率、JS 行/分支/函数精确覆盖率，并生成 HTML + JUnit 报告。当需要测试或回归任意微信小程序、验证某个页面或交互是否正常、排查页面报错对应哪行源码、统计测试覆盖了多少页面和代码时调用。
---

# 微信小程序自动化测试

配套 MCP 服务 `wechat-miniprogram-autotest`（npm 包同名，源码在 `packages/mcp/wechat-miniprogram-autotest`）。
用微信官方 `miniprogram-automator` 驱动开发者工具模拟器，不改被测项目源码，Taro、uni-app、原生小程序都适用。

## 前置条件

1. 本机已安装微信开发者工具，并在其「设置 → 安全设置」里开启服务端口。
2. 小程序已构建出产物（Taro：`dist/`；uni-app：`dist/build/mp-weixin`）。直接传源码根目录即可，工具会自己找产物目录。
3. 要 JS 精确覆盖率时，开发者工具必须以调试模式启动：

```bash
open -a wechatwebdevtools --args --remote-debugging-port=9222
```

4. MCP 已注册（安装方式见仓库根目录 `README.md`）。仓库内优先用单文件产物 `dist/server.js`
   （包目录 `npm run build` 生成，零依赖；MCP 配置 `args` 指向它，`dist/assets/` 需随行）。工具没出现时检查 MCP 配置并重启会话。

## 标准流程

```
wxmp_attach_project {project:"/work/mini-app"}          # 第一步，必须是它
wxmp_inspect_page                                        # 看当前页有哪些可交互元素与可用选择器
wxmp_run_steps {title:"用例名", steps:[...]}             # 核心：一次下发多步
wxmp_list_exceptions                                     # 本次会话的异常（带源码行）与 warn/error 日志
wxmp_generate_report {title:"..."}                       # <被测工程>/.wx-autotest/reports/wxmp-report-<时间>.html + .xml
wxmp_close_project                                       # 结束
```

- `project` 是同一个项目时重复 attach 会复用会话，不会重开。
- 用例之间用 `wxmp_reset_session` 还原 mock、回首页。它和 `wxmp_generate_report` 默认都保留记录，要清必须显式传 `clearRecords: true`。
- 只是先看一眼页面：`wxmp_capture_screenshot`；长页面取证用 `wxmp_capture_screenshot {fullPage:true}`（整页长图，纯页面内容、无状态栏/导航栏；只覆盖页面级滚动，scroll-view 内容不在内）。
- 整站冒烟：`wxmp_smoke_pages` 逐个打开 `app.json` 里的页面（含分包），截图并查异常。依赖接口的页面先 mock，否则会因 `request:fail` 判 FAIL。

## 写用例：`wxmp_run_steps`

每步 `{action, ...参数}`，执行前全量校验，写错整批不执行并指出是第几步哪个字段。常用步骤：

| 类别 | 步骤 |
|---|---|
| 导航 | `navigate {method?, url}`、`back`、`wait {ms}`、`waitFor {selector, timeout?, gone?}` |
| 交互 | `tap {selector}`、`input {selector, value}`、`switch {selector}`、`trigger {selector, type?, detail?}`、`slide {selector, value}` |
| 手势与滚动 | `longpress {selector, duration?}`、`swipe {selector, direction?, distance?, duration?}`、`scroll {selector?, x?, y?}` |
| 网络与组件 | `network {mode, latencyMs?, downloadKbps?, uploadKbps?, block?}`（需调试端口）、`callVm {selector, method, args?}`（仅 uni-app） |
| 断言 | `assertText {selector, contains\|equals\|matches\|missing\|notEmpty}`、`assertExists`、`assertMissing`、`assertPage {path}`、`assertStorage {key, equals?}`、`assertMockCalled {method, contains?, times?}` |
| 接口 | `mock {method, result\|reject\|function, delay?}`、`restore {method}`、`restoreAll` |
| 其它 | `callFunction {fn, args?}`、`callWx {method, args?}`、`setStorage {key, value}`、`screenshot {name?}` |

写法要点（都是实测得到的规则）：

- **断言只看渲染文本**：两个框架都读不到页面实例上的业务状态字段，用 `assertText`。
- **接口返回后才渲染的节点必加 `waitFor`**，否则会因元素不存在而失败。
- **只 restore 自己 mock 过的 API**：对未 mock 的 API 执行 restore 会把它置成 `undefined`。
- 选择器只支持 `#id`、`.class`、标签名；`[data-*]` 和复杂 xpath 不可用。没有 id/class 的元素无法定位，需要给被测项目补。
- 导航和 tap 之后工具会自动等页面就绪，不用手动 sleep。
- 单批最多 200 步、默认总超时 5 分钟；更长的用例拆成多批。
- 任何步骤出现未预期的页面异常都会判 FAIL；预期内的异常在该步加 `expectException: true`。
- `tap`、`input`、`switch`、`trigger`、`slide`、`waitFor`、`assertText` 可带 `text` 和 `index` 定位，例如 `tap {selector:".btn", text:"提交"}`。
- uni-app 下可用 `callFunction {fn:"getCurrentPages().pop().$vm.方法名(...)"}` 直接调页面方法；组件方法用 `callVm {selector, method, args}`。
- 怀疑用例不稳定时给 `wxmp_run_steps` 传 `rerun:3`，看返回的 `passRate` 和 `failedRuns`。
- 多条相关用例写成场景文件，用 `wxmp_run_scenario {file}` 一次执行，格式见 [reference/tools.md](reference/tools.md)。
- 行为测试：`wxmp_plan_behavior` 扫描工程里的单元测试并生成实施方案 → 把用例清单和待补充项给用户审核 → 用户确认后 `wxmp_run_behavior {file, approved:true}` 执行。没有 `approved:true` 不会执行。
- 只测一个页面并要看它的 JS 行覆盖率：`wxmp_test_page {page, mocks?, steps?}`（mock 随调用生效并恢复）。整次会话的覆盖率仍看 `wxmp_generate_report`。
- 性能检查：`wxmp_check_perf {page}`，与基线比较；第一次用 `updateBaseline: true` 录入基线，也可用 `thresholds` 指定上限。
- 页面多、手写用例工作量大时：`wxmp_explore_pages {pages:[...]}` 自动点一遍并把不报错的路径生成场景文件，再用 `wxmp_run_scenario {file}` 执行。生成的用例没有业务断言。
- 表单页稳定性：`wxmp_fuzz_form {page}`，用超长文本、特殊字符、空值等输入并提交，检查是否抛异常。
- 设计图还原度：用户给了设计稿来源（`.pen` / PNG / 图片地址）后，让小程序停在对应页面，调用 `wxmp_compare_design {design}`。没有设计稿时先向用户要，不要自行猜测。

完整参数见 [reference/tools.md](reference/tools.md)。

## 覆盖率（两种，不要混）

| | 页面/元素访问覆盖率 | JS 精确覆盖率 |
|---|---|---|
| 怎么开 | 默认就有 | `wxmp_attach_project {project, coverage: true}` |
| 含义 | 访问了几页、点过几个可定位元素 | V8 统计的源码行 / 分支 / 函数执行次数 |
| 前置 | 无 | 开发者工具以 `--remote-debugging-port` 启动；产物带 sourcemap |
| 产物 | 报告里的一行汇总 | 报告里的逐文件表 + `<被测工程>/.wx-autotest/coverage/jscoverage-<时间>/`（istanbul HTML、lcov、coverage-final.json） |

- JS 覆盖率从启动开始统计，首页初始渲染也算在内；开启时会关闭并重开项目。
- 只做功能测试时不要开。连不上调试端口会直接报错并给出启动命令，不会静默降级。
- 口径：行 = 源码 AST 的语句行（`.vue` 只看 `<script>`）；函数、分支 = istanbul。
- 已知局限：Taro 的 `src/app.js` 被 entry-cache 编译掉，无法统计；未访问页面的顶层代码在启动时就被求值，行覆盖不是 0%，判断页面是否访问过看函数覆盖；`import` 行可能显示未覆盖。

## 异常回源码行

`wxmp_list_exceptions` 返回的异常会带 `源码文件:行号` 与该行代码，前提是产物带 sourcemap（uni-app 构建时开启 sourcemap）。映射不上时标注「未映射到源码」；标注「前缀匹配」的仅供参考。

## 安全边界

- 只在本地测试项目、测试账号、测试环境上运行；不会连真机或云测。
- `callFunction` 与 `mock.function` 会在小程序里执行传入的任意 JS，只对可信代码使用。
- `wxmp_attach_project` 会打开或重开项目（切换到另一个项目时，上一个项目未出报告的记录会丢失）；`wxmp_generate_report` 会写文件。
- 步骤会真实改动小程序的页面、storage 和被 mock 的 `wx` API，测完用 `wxmp_reset_session` 还原。

## 省 token 的默认行为

- 所有工具支持 `format: markdown | json`，默认 markdown；要程序处理时传 `json`。
- 单次返回超过 25000 字符会先换成精简版并标 `truncated: true`；`wxmp_inspect_page`、`wxmp_list_exceptions` 支持分页（`limit` / `offset`）。
- 失败步骤自动截图，只回路径，不内联图片。

## 产物目录

产物默认写到**被测工程**下的 `.wx-autotest/`（隐藏目录，attach 时按 `project` 参数确定；该目录未被 git 忽略时会自动往
被测工程 `.gitignore` 追加一行）。可用 `WXMP_ARTIFACTS_DIR` 覆盖（优先级更高）；无工程上下文时回退到包目录
`artifacts/`，被安装进 `node_modules`（npx / npm i）时回退到当前工作目录。产物按类型分目录，不平铺在根目录：

```
<被测工程>/.wx-autotest/          # 隐藏目录，git 忽略一行即可
├── shots/                          # 截图证据
├── coverage/jscoverage-<时间>/      # istanbul HTML、lcov.info、coverage-final.json
└── reports/                        # wxmp-report-<时间>.html + .xml（JUnit）
```

- `shots/`：`shot-<运行序号>-<步骤号>.png`（步骤截图）、`fail-<运行序号>-<步骤号>.png`（失败现场）、
  `step-<运行序号>-<步骤号>.png`（`screenshot: true` 的通过截图）、`<name>.png`（`screenshot {name}` 指定名）
- `coverage/jscoverage-<时间>/`：`index.html`（带源码高亮）、`lcov.info`、`coverage-final.json`
- `reports/`：`wxmp-report-<时间>.html` / `wxmp-report-<时间>.xml`（单文件 HTML 报告与 JUnit）

规则：工具返回的路径都是相对产物目录的路径（如 `reports/wxmp-report-20260101-120000.html`）；
自定义 `screenshot {name}` 的截图同样落在 `shots/` 下，不要写到产物根目录。
`wxmp_attach_project` 返回里有 `artifactsDir`，可确认本次产物落盘位置。


## 环境

- Node.js ≥ 18。
- 开发者工具 CLI 默认 `/Applications/wechatwebdevtools.app/Contents/MacOS/cli`，不在默认位置时设 `WECHAT_DEVTOOLS_CLI`。
- 开发者工具 CLI 要写 `~/Library/Application Support/微信开发者工具/` 下的 `.cli` 文件，在受限沙箱里会报 `EPERM`，需要放开这个目录或在沙箱外运行。
- macOS 之外的平台未验证。

## 局限

- 仅支持开发者工具模拟器。
- 元素访问覆盖率只统计有 id/class 的可交互元素。
- 手势步骤派发的是合成的 touch 事件，不经过系统手势识别。
- `callVm` 只在 uni-app 下可用，Taro 取不到组件实例。
- scroll-view 内部滚动与 `network` 步骤依赖开发者工具以 `--remote-debugging-port` 启动，其它步骤不依赖。
- `setData` 统计从页面挂载后开始，首页初次渲染的调用统计不到（报告标 `partial:true`）；某类页面第一次打开时的调用也不计入，`wxmp_check_perf` 已用预热打开规避。
- `wxmp_check_perf` 不统计启动耗时；耗时受模拟器和机器负载影响，只适合与基线比较。
- `wxmp_explore_pages` 依赖接口的页面需要先 mock，否则会被记为报错路径。
- `wxmp_fuzz_form` 只检查是否抛异常，不校验输入处理是否正确。
- 登录态预置、故障注入、视觉对比暂未提供。
- 客户端取消请求后，按 MCP 协议服务不回包。
