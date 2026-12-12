# 工具速查：wechat-miniprogram-autotest

所有工具都接受 `format: markdown | json`（默认 markdown），返回里可能带 `truncated`、`note`。
标 ✎ 的会改动小程序状态；`wxmp_attach_project` 另标破坏性（会打开/重开项目），`wxmp_generate_report` 会写文件。

| 工具 | 作用 | 只读 |
|---|---|---|
| `wxmp_attach_project` | 连接项目，启动自动化会话。每个流程的第一步 | ✎ |
| `wxmp_inspect_page` | 列出当前页可交互元素与可用选择器，支持分页；传 `selector` 看单个元素 | ✓ |
| `wxmp_run_steps` | 批量执行测试步骤（核心） | ✎ |
| `wxmp_run_scenario` | 按场景文件执行用例 | ✎ |
| `wxmp_plan_behavior` | 生成《行为测试实施方案》（扫描单元测试、逐页采集元素） | ✎ |
| `wxmp_run_behavior` | 按审核通过的方案执行，必须 `approved: true` | ✎ |
| `wxmp_compare_design` | 设计图还原度比对（`.pen` 图层对元素；或图片对截图） | ✓ |
| `wxmp_smoke_pages` | 逐页冒烟巡检（含分包），统计页面访问覆盖率 | ✎ |
| `wxmp_list_exceptions` | 本次会话的异常（带源码行）与 warn/error 日志，不清空 | ✓ |
| `wxmp_generate_report` | 单文件 HTML + JUnit，可重复生成 | ✎ |
| `wxmp_reset_session` | 还原 mock、回首页 | ✎ |
| `wxmp_capture_screenshot` | 截图，返回文件路径 | ✓ |
| `wxmp_test_page` | 单页测试：mock → 重新打开页面 → 执行步骤 → 该页的 JS 行覆盖率 | ✎ |
| `wxmp_check_perf` | 页面性能检查：`setData` 次数 / 数据量、路由与首屏耗时，对比基线或阈值 | ✎ |
| `wxmp_explore_pages` | 自动点击遍历页面，把不报错的路径生成为场景文件 | ✎ |
| `wxmp_fuzz_form` | 表单 fuzz：向输入框填入超长 / 特殊字符 / 空值等，检查是否抛异常 | ✎ |
| `wxmp_close_project` | 关闭项目并等端口释放 | ✎ |

## 各工具参数

### `wxmp_attach_project`

| 参数 | 说明 |
|---|---|
| `project` | 源码根目录或产物目录的绝对路径（必填）。Taro / uni-app 传源码根目录，原生小程序传含 `project.config.json` 的目录 |
| `port` | 自动化端口，默认 9420 |
| `coverage` | 开启 JS 精确覆盖率，默认 false。需要开发者工具以 `--remote-debugging-port` 启动；开启时会关闭并重开项目 |
| `debugPort` | 远程调试端口，默认 9222（仅 `coverage: true` 时用） |

返回：框架、产物目录、源码目录、页面清单、tab 页、入口页、sourcemap 情况、仍在生效的 mock、是否复用会话、`artifactsDir`（产物目录，默认 `<被测工程>/.wx-autotest/`）、`jsCoverage` 是否开启（失败时 `coverageError`）。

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
| `rerun` | 整批重跑次数，1 到 10，默认 1。用于发现不稳定用例 |
| `isolation` | 重跑前的隔离，默认 true；false 关闭；也可传步骤数组，每次重跑前执行这些步骤 |

通用字段：`expectException: true`（本步预期抛异常，只记录不判失败）、`screenshot: true`（通过时也截图）。

带 `rerun` 时返回 `passRate`（通过率）、`failedRuns`（失败的轮次编号）、`runs`（每轮结果与隔离方式）、`setData`（`calls` 次数、`bytes` 总量、`maxBytes` 单次最大）。默认隔离会清空页面上的 mock 调用记录并回首页。

`tap`、`input`、`switch`、`trigger`、`slide`、`waitFor`、`assertText` 可用 `text`（文本包含）和 `index`（从 0 起）缩小范围：`selector` 命中多个元素时先按 `text` 过滤，再取第 `index` 个。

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
- longpress {selector, duration?: 700}  长按，触发 longpress 事件
- swipe {selector, direction?: up|down|left|right, distance?: 80, duration?: 300}  从元素中心滑动
- scroll {selector?, x?, y?}            不带 selector 是页面级滚动；带 selector 滚动该 scroll-view 内部（需调试端口）
- network {mode: online|offline|throttle|block, latencyMs?, downloadKbps?, uploadKbps?, block?}  网络模拟（需调试端口）；用完切回 online
- callVm {selector, method, args?}      调用组件实例上的方法，仅 uni-app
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

产出 `<产物目录>/reports/wxmp-report-<时间>.html` 与同名 `.xml`（JUnit），产物目录默认 `<被测工程>/.wx-autotest/`。开启过 JS 覆盖率时另有 `<产物目录>/coverage/jscoverage-<时间>/`。

### `wxmp_reset_session`

| 参数 | 说明 |
|---|---|
| `home` | 回到首页，默认 true |
| `clearRecords` | 同时清空用例、异常、日志与 mock 调用记录，默认 false |
| `clearStorage` | 同时清空小程序本地缓存，默认 false |

返回还原了哪些 mock。网络状态（`network` 步骤设置过的）也会一并还原为 online。

### `wxmp_run_scenario`

| 参数 | 说明 |
|---|---|
| `file` | 场景文件路径，JSON 格式（必填） |
| `only` | 只执行标题包含这些关键字的用例 |
| `rerun` | 每条用例的重跑次数，默认 1；用例里写了 `rerun` 时以用例为准 |
| `timeoutMs` | 单条用例的总超时，默认 300000 |

场景文件格式：

```json
{
  "name": "购物流程",
  "given": [{ "action": "navigate", "url": "/pages/cart/index" }],
  "cases": [
    {
      "title": "加入购物车",
      "given": [{ "action": "tap", "selector": "#add" }],
      "when": [{ "action": "tap", "selector": "#checkout" }],
      "then": [{ "action": "assertText", "selector": "#total", "equals": "99" }],
      "rerun": 3
    }
  ]
}
```

- `given`、`when`、`then` 都是 `wxmp_run_steps` 的步骤数组，按 前置 → 操作 → 断言 的顺序拼成一批执行。
- 顶层的 `given` 会加在每条用例自己的 `given` 前面。
- 同一份场景文件可以在 Taro、uni-app、原生小程序的夹具上通用，选择器写法一致时不需要改。

### `wxmp_capture_screenshot`

无必填参数。保存到 `<产物目录>/shots/`（默认 `<被测工程>/.wx-autotest/shots/`），返回文件路径。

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

### `wxmp_plan_behavior` / `wxmp_run_behavior` 行为测试

流程：生成方案 → 用户审核 → 执行。方案未经用户确认不会执行。

| 工具 | 参数 | 说明 |
|---|---|---|
| `wxmp_plan_behavior` | `pages` | 只采集这些页面的元素；默认 app.json 里的全部页面（最多 30 个） |
| | `inspectPages` | 是否逐页打开页面采集可交互元素，默认 true |
| `wxmp_run_behavior` | `file` | 方案文档路径（`wxmp_plan_behavior` 返回的 `file`，必填） |
| | `approved` | 用户已审核通过方案，必须为 true |
| | `only` / `rerun` / `timeoutMs` | 与 `wxmp_run_scenario` 相同 |

方案文档（Markdown）末尾有一段 ```json 代码块，结构与场景文件相同：`{name, given, cases}`。用例分两类：

- **页面基线**：打开页面不报异常（`navigate` → `wait` → `assertPage`），可直接执行。
- **单元测试转换**：由工程里的单元测试（`*.test.*`、`*.spec.*`、`__tests__/`）转换而来，只有 `given`（打开对应页面），`when` 和 `then` 待补充。没有操作也没有预期的用例执行时跳过，并在结果的 `skipped` 里列出。

文档第 4 节列出各页面的可交互元素（选择器、文本），补 `when` / `then` 时从这里取选择器。

### `wxmp_compare_design` 设计图还原度

| 参数 | 说明 |
|---|---|
| `design` | 设计稿来源（必填）：`.pen` 文件绝对路径、PNG 图片路径或可直接下载的图片地址 |
| `frame` | `.pen` 有多个画板时，作为画布的根图层 id 或名称 |
| `page` | 设计稿对应的页面路径（如 `pages/index/index`）：传入时先打开该页面再比对；不传则比对当前页面 |
| `offsetY` | 页面内容相对设计稿的纵向偏移，默认 `auto`（自定义导航栏为 0，否则状态栏高度 + 44） |
| `offsetX` / `tolerance` | 横向偏移（默认 0）/ 允许的偏差像素（默认 2） |

- `.pen`：图层名是 `#id` 或 `.class` 时按选择器对应到页面元素；否则按图层文本对应到页面上文本相同的元素。逐层比对位置、尺寸、文本、字体颜色与字号。返回 `score`（0–100：位置尺寸 60% + 文本 25% + 字体样式 15%）、逐层结果 `rows` 和未对应的图层 `unmatched`。
- 图片：把设计图缩放到截图宽度后做像素差异，返回 `diffRatio`、差异区域和差异图路径。状态栏、导航栏和字体渲染与设计稿不同，结果只作参考。
- 元素位置通过开发者工具远程调试端口量取，需要以 `--remote-debugging-port=9222` 启动开发者工具。先让小程序停在设计稿对应的页面。

### `wxmp_test_page` 单页测试

| 参数 | 说明 |
|---|---|
| `page` | 页面路径，可带 query，如 `pages/detail/index?id=42`（必填） |
| `mocks` | 接口 mock 数组，每项 `{method?, url?, result\|reject\|function, delay?}`。`url` 是地址子串，同一 `method` 可按 `url` 配多条；不匹配的请求会被拒绝 |
| `steps` | 打开页面后执行的步骤，写法同 `wxmp_run_steps`，可省略 |
| `restoreMocks` | 结束后恢复本工具设置的 mock，默认 true |
| `timeoutMs` | 总超时，默认 300000 |

页面总是用 `reLaunch` 重新打开（`switchTab` 切到当前所在的 tab 页不会重新打开）。返回步骤结果、`mocked`、`mockCalls`（各 API 的调用次数）、`jsCoverage`（`files` 逐文件行 / 分支 / 函数与未覆盖行、`totals`、`shared`）。

- 页面 JS 行覆盖率需要 `wxmp_attach_project {coverage: true}`，否则 `jsCoverage` 为空、`coverageError` 说明原因。
- 只统计打开该页期间执行的代码；页面目录下的源文件计入，共享代码（utils、store 等）只给出文件数和覆盖行数。
- 代码在本会话里执行过时，分支数可能偏少。

### `wxmp_check_perf` 性能检查

| 参数 | 说明 |
|---|---|
| `page` | 页面路径，默认入口页 |
| `repeats` | 重复打开次数，取中位数，默认 3（会先预热打开一次，不计入） |
| `baseline` | 基线文件路径，默认 `<产物目录>/perf-baseline.json` |
| `updateBaseline` | 用本次结果更新该页面的基线，默认 false |
| `tolerance` | 允许比基线高出百分比，默认 20 |
| `thresholds` | 绝对上限：`setDataCalls`、`setDataBytes`、`setDataMaxBytes`、`routeMs`、`firstRenderMs`、`firstScreenMs`，优先于基线 |

每项结果为 通过 / 超标 / `no-baseline`（没有基线也没有阈值）/ `n/a`（模拟器没取到）。有超标时 `ok: false`，`failed` 列出超标项。

- 首屏时间、路由耗时来自 `wx.getPerformance()`，基础库不支持或没有对应条目时为 `n/a`。
- 启动耗时不统计（模拟器里取不到 `appLaunch` 条目）。
- 耗时数值受模拟器与机器负载影响，适合与自己录入的基线比较，不要当作真机性能。

### `wxmp_explore_pages` 页面遍历

| 参数 | 说明 |
|---|---|
| `pages` | 出发页面，默认入口页 |
| `maxDepth` | 最多点几层，默认 2 |
| `maxPaths` | 最多执行多少条路径，默认 80；超出后停止，`truncated: true` |
| `tags` | 要点击的标签，默认 `button / navigator / image / switch / picker` |
| `skip` | 正则：选择器或文本命中的元素不点。默认跳过支付、删除、退出登录、分享、授权、上传、下单等 |
| `file` | 场景文件输出路径，默认 `<产物目录>/scenarios/explore-<时间戳>.json` |
| `timeoutMs` | 遍历总时限，默认 900000 |

从出发页开始，逐个点击可点击元素；点击后发生跳转的，在新页面继续点下一层。返回 `cases`（可用的路径）、`failures`（报错的路径，带异常和源码行）、`pageErrors`（打开就报错的页面）、`skipped`、`truncated`。

- 只有全部不报错的路径才写进场景文件，格式同 `wxmp_run_scenario`。生成的用例只有操作和「停留在目标页面」的断言，业务断言需要手工补充。
- 遍历会真实点击元素，支付、删除等操作靠默认 `skip` 规则避开，有其它敏感操作时先用 `skip` 排除。
- 依赖接口的页面不 mock 会因 `request:fail` 记为报错，遍历前先用 `wxmp_run_steps` 设置 mock。

### `wxmp_fuzz_form` 表单 fuzz

| 参数 | 说明 |
|---|---|
| `page` | 表单页路径，可带 query（必填） |
| `fields` | 输入框选择器，默认自动找出页面上的 input / textarea |
| `submit` | 提交按钮选择器，默认找文本含「提交 / 保存」的按钮；`false` 不点提交 |
| `payloads` | 自定义输入值列表（最多 30 个），替换默认的 10 种 |
| `timeoutMs` | 每种输入的总超时，默认 300000 |

每种输入单独跑一轮：重新打开页面 → 在一个输入框输入 → 点击提交。只检查页面是否抛异常、步骤能否执行；输入是否被正确处理（校验提示、保存结果）需要另写断言。页面上没有输入框时报错。

## 环境变量

| 变量 | 作用 |
|---|---|
| `WECHAT_DEVTOOLS_CLI` | 开发者工具 CLI 路径，默认 `/Applications/wechatwebdevtools.app/Contents/MacOS/cli` |
| `WXMP_ARTIFACTS_DIR` | 产物目录（优先级高于被测工程 `.wx-autotest/` 默认值）。不设时默认写到被测工程下；无工程上下文时回退包目录 `artifacts/`（装进 node_modules 时为当前工作目录） |
