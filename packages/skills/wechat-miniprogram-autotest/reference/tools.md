# 工具速查：wechat-miniprogram-autotest

所有工具都接受 `format: markdown | json`（默认 markdown），返回里可能带 `truncated`、`note`。
标 ✎ 的会改动小程序状态；`wxmp_attach_project` 另标破坏性（会打开/重开项目），`wxmp_generate_report` 会写文件。

| 工具 | 作用 | 只读 |
|---|---|---|
| `wxmp_attach_project` | 连接项目，启动自动化会话。每个流程的第一步 | ✎ |
| `wxmp_inspect_page` | 列出当前页可交互元素与可用选择器，支持分页；传 `selector` 看单个元素 | ✓ |
| `wxmp_run_steps` | 批量执行测试步骤（核心） | ✎ |
| `wxmp_smoke_pages` | 逐页冒烟巡检（含分包），统计页面访问覆盖率 | ✎ |
| `wxmp_list_exceptions` | 本次会话的异常（带源码行）与 warn/error 日志，不清空 | ✓ |
| `wxmp_generate_report` | 单文件 HTML + JUnit，可重复生成 | ✎ |
| `wxmp_reset_session` | 还原 mock、回首页 | ✎ |
| `wxmp_capture_screenshot` | 截图，返回文件路径 | ✓ |
| `wxmp_close_project` | 关闭项目并等端口释放 | ✎ |

## 各工具参数

### `wxmp_attach_project`

| 参数 | 说明 |
|---|---|
| `project` | 源码根目录或产物目录的绝对路径（必填）。Taro / uni-app 传源码根目录，原生小程序传含 `project.config.json` 的目录 |
| `port` | 自动化端口，默认 9420 |
| `coverage` | 开启 JS 精确覆盖率，默认 false。需要开发者工具以 `--remote-debugging-port` 启动；开启时会关闭并重开项目 |
| `debugPort` | 远程调试端口，默认 9222（仅 `coverage: true` 时用） |

返回：框架、产物目录、源码目录、页面清单、tab 页、入口页、sourcemap 情况、仍在生效的 mock、是否复用会话、`artifactsDir`（产物目录，默认 `<被测工程>/test-artifacts/`）、`jsCoverage` 是否开启（失败时 `coverageError`）。

### `wxmp_inspect_page`

| 参数 | 说明 |
|---|---|
| `selector` | 只看这个元素，如 `"#submit"`、`".item-title"` |
| `limit` / `offset` | 分页，默认 50 条，最大 200 |

返回当前页路径、可交互元素（标签、选择器、文本、placeholder、类型）。没有 id/class 的元素标「无法定位」。

### `wxmp_run_steps`

| 参数 | 说明 |
|---|---|
| `title` | 用例名，写入报告（必填） |
| `steps` | 步骤数组，每项 `{action, ...参数}`，1 到 200 步（必填） |
| `stopOnFail` | 失败即停止后续步骤，默认 false |
| `timeoutMs` | 整批总超时，默认 300000，最大 1800000 |

通用字段：`expectException: true`（本步预期抛异常，只记录不判失败）、`screenshot: true`（通过时也截图）。

每步返回 `i / action / target / status(PASS|FAIL|ERROR) / message / hint / detail / screenshot / ms / exceptions`。

#### 步骤 DSL

```
- navigate {method?: navigateTo|redirectTo|reLaunch|switchTab|navigateBack, url}
    导航并等页面就绪（自动校验页面栈；除 navigateBack 外 url 必填）
- tap {selector, settleMs?}            点击；若触发跳转自动等新页面就绪
- input {selector, value}              仅 input / textarea
- switch {selector}                    仅 switch
- trigger {selector, type?: change, detail?}   picker / radio-group / checkbox-group 等
- slide {selector, value}              仅 slider
- back / wait {ms≤30000}
- waitFor {selector, timeout?: 8000, gone?: true}   接口返回后才渲染的节点必加
- assertText {selector, contains|equals|matches|missing|notEmpty 五选一}   断言渲染文本（推荐）
- assertExists {selector} / assertMissing {selector} / assertPage {path} / assertStorage {key, equals?}
- assertMockCalled {method, contains?: string, times?: number}   断言被 mock 的 wx API 的调用
- mock {method, result|reject|function 三选一, delay?} / restore {method} / restoreAll
- callFunction {fn, args?}             在小程序里执行 JS；uni-app 可用 getCurrentPages().pop().$vm
- callWx {method, args?} / setStorage {key, value}
- screenshot {name?}
```

- 参数写错（未知字段、缺必填、类型不对）整批不执行并逐条报错。
- 选择器只支持 `#id`、`.class`、标签名。
- ⚠ `callFunction` 与 `mock.function` 会执行传入的任意 JS，只对可信代码使用。

### `wxmp_smoke_pages`

| 参数 | 说明 |
|---|---|
| `title` | 用例名，默认「页面巡检」 |
| `only` | 只巡检路径包含这些关键字的页面 |
| `pageParams` | 页面 query，如 `{"pages/detail/index": "id=42"}` |

依赖接口的页面先用 `wxmp_run_steps` mock request（mock 在会话内持续生效）。

### `wxmp_list_exceptions`

| 参数 | 说明 |
|---|---|
| `includeExpected` | 是否包含 `expectException` 标记的预期内异常，默认 false |
| `limit` / `offset` | 分页，默认 50 条，最大 200；分别作用于异常与日志两个列表 |

只读，不清空记录。清空用 `wxmp_reset_session {clearRecords: true}`。
会话已失效时返回失效前的记录并提示重新 attach。

### `wxmp_generate_report`

| 参数 | 说明 |
|---|---|
| `title` | 报告标题，默认「小程序自动化测试报告 · <项目名>」 |
| `embedAll` | 通过步骤的截图也内嵌进 HTML，默认只内嵌失败步骤 |
| `clearRecords` | 生成后清空用例与异常记录，默认 false |

产出 `<产物目录>/reports/wxmp-report-<时间>.html` 与同名 `.xml`（JUnit），产物目录默认 `<被测工程>/test-artifacts/`。开启过 JS 覆盖率时另有 `<产物目录>/coverage/jscoverage-<时间>/`。

### `wxmp_reset_session`

| 参数 | 说明 |
|---|---|
| `home` | 回到首页，默认 true |
| `clearRecords` | 同时清空用例、异常、日志与 mock 调用记录，默认 false |

返回还原了哪些 mock。

### `wxmp_capture_screenshot`

无必填参数。保存到 `<产物目录>/shots/`（默认 `<被测工程>/test-artifacts/shots/`），返回文件路径。

| 参数 | 说明 |
|---|---|
| `fullPage` | 整页长图：把页面渲染层视口撑到整页高一次渲染，逐段平移截图后确定性拼接。输出为纯页面内容（无状态栏/导航栏，约 1.88 设备像素/CSS，与整屏截图同倍率）。适合长列表/长页面取证 |
| `settleMs` | fullPage 每段平移后等渲染的毫秒，默认 400；懒加载图多可调大 |
| `maxHeight` | fullPage 页面总高安全上限（CSS px），默认 30000 |

fullPage 注意事项：

- 需要开发者工具以 `--remote-debugging-port=9222` 启动（普通截图不受影响）
- 只覆盖**页面级滚动**；`scroll-view` 组件内部滚动的内容不在长图里（用元素断言或分段滚动截图代替）
- 页面刚切换时渲染层先是骨架页（白屏），工具会等真实页面画出来（最多 15s），页面很慢时在截图前先 `wait` 一步
- 撑高视口期间 vh 类布局会按大视口渲染，还原后页面回到正常布局
- 长图适合人工取证/报告展示，不适合做像素 diff（应分段对比或用文本/元素断言）

### `wxmp_close_project`

无参数。关闭当前项目并等端口释放。

## 环境变量

| 变量 | 作用 |
|---|---|
| `WECHAT_DEVTOOLS_CLI` | 开发者工具 CLI 路径，默认 `/Applications/wechatwebdevtools.app/Contents/MacOS/cli` |
| `WXMP_ARTIFACTS_DIR` | 产物目录（优先级高于被测工程 `test-artifacts/` 默认值）。不设时默认写到被测工程下；无工程上下文时回退包目录 `artifacts/`（装进 node_modules 时为当前工作目录） |
