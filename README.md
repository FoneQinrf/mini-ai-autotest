# mini-ai-autotest

微信小程序 / 小游戏自动化测试的工具集：两个可在本机运行的 MCP 服务，加配套的 AI skill。都只驱动微信开发者工具模拟器，不连真机、不连云测、不改被测项目源码。

这份 README 是给 AI 读的安装入口：读完就能把下面的 MCP 或 skill 装进使用者的项目。

## 目录

```
packages/
  mcp/
    wechat-minigame-autotest/      微信小游戏测试 MCP（npm 包同名，44 个工具）
    wechat-miniprogram-autotest/   微信小程序测试 MCP（npm 包同名，13 个工具）
  skills/
    wechat-minigame-autotest/      小游戏测试 skill：SKILL.md + reference/
    wechat-miniprogram-autotest/   小程序测试 skill：SKILL.md + reference/
docs/
  可行性实测报告.md                 小程序通道的可行性、坑与落地结果
  小游戏MCP评审报告.md
.trae/skills/                      Trae 用的软链，指向 packages/skills/（不要在这里改文件）
```

每个 MCP 包自带 `package.json`（`bin` + `files`）和 `README.md`，可以独立安装、独立发布。

## 选哪个

| 被测对象 | MCP 服务 | skill |
|---|---|---|
| 微信小游戏 | `wechat-minigame-autotest` | `wechat-minigame-autotest` |
| 微信小程序（Taro / uni-app / 原生） | `wechat-miniprogram-autotest` | `wechat-miniprogram-autotest` |

MCP 提供工具，skill 教 AI 怎么用。两个一起装，AI 才能按正确的流程和规则测试。

## 前置条件

- Node.js ≥ 18
- 微信开发者工具已安装（macOS：`/Applications/wechatwebdevtools.app`）
  - 小程序：在其「设置 → 安全设置」里开启服务端口
  - 小游戏、以及小程序要 JS 精确覆盖率：以调试模式启动

    ```bash
    open -a wechatwebdevtools --args --remote-debugging-port=9222
    ```

- 被测项目已构建出产物（Taro：`dist/`；uni-app：`dist/build/mp-weixin`）

## 安装 MCP

两种包名不同、步骤完全一样，下面以 `wechat-miniprogram-autotest` 为例，换成 `wechat-minigame-autotest` 即是小游戏。

### 第 1 步：让包可用（任选其一）

| 方式 | 做法 | 适用 |
|---|---|---|
| 仓库自带产物 | 克隆仓库后直接配置 `dist/server.js`，零依赖、免构建（`dist/` 已提交进仓库） | 用本仓库的使用者，日常推荐 |
| npm / npx | 不用做任何事，配置里直接用 `npx -y <包名>`（发包后才可用） | 包已发布到 npm |
| tarball | 在包目录 `npm pack`，然后 `npm i -g ./<包名>-<版本>.tgz` | 未发布，或要用某个固定版本 |
| 源码 | `cd packages/mcp/<包目录> && pnpm install`（小游戏包用 npm 也可） | 本仓库的开发者，改代码调试（改完 `npm run build` 重新产出 `dist/` 并提交） |

### 第 2 步：写进 MCP 配置

找到使用者项目的 MCP 配置文件，按它原有的格式追加一条。

| 客户端 | 配置位置 |
|---|---|
| Claude Code | `.mcp.json`（项目级）或 `~/.claude.json` |
| Codex | `~/.codex/config.toml` |
| Cursor | `.cursor/mcp.json` |
| Trae | `.trae/mcp.json` |

npm / npx 方式：

```json
{
  "mcpServers": {
    "wechat-miniprogram-autotest": { "command": "npx", "args": ["-y", "wechat-miniprogram-autotest"] }
  }
}
```

tarball 全局安装后：`"command": "wechat-miniprogram-autotest"`，不需要 `args`。

单文件产物 / 源码方式（`args` 里写使用者机器上的绝对路径；推荐用打包产物 `dist/server.js`，零依赖，小程序包还须连同 `dist/assets/` 一起放置）：

```json
{
  "mcpServers": {
    "wechat-miniprogram-autotest": {
      "command": "node",
      "args": ["/绝对路径/mini-ai-autotest/packages/mcp/wechat-miniprogram-autotest/dist/server.js"]
    }
  }
}
```

跑源码 `server.js` 时把路径里的 `dist/` 去掉即可（需要包依赖已安装）。

配置文件已存在时只合并 `mcpServers` 里的这一条，不要覆盖其它服务。

### 第 3 步：让使用者重启会话

MCP 配置在会话启动时加载。重启后确认工具已出现（小程序是 `wxmp_` 前缀，小游戏是 `wxgame_` 前缀）。

### 验证

```
wxmp_attach_project {project:"/使用者的项目目录"}
wxmp_capture_screenshot
```

小游戏：

```
wxgame_attach
wxgame_screenshot
```

连不上时的排查顺序：开发者工具是否在运行 → 调试端口 / 服务端口是否开启 → 被测项目是否已构建 → 包的依赖是否已安装。

## 安装 skill

skill 是纯 Markdown 目录，复制过去即可，不需要安装依赖。

| 客户端 | 项目级 skill 目录 | 用户级 |
|---|---|---|
| Trae | `.trae/skills/` | — |
| Claude Code | `.claude/skills/` | `~/.claude/skills/` |
| Codex | `.agents/skills/` | `~/.agents/skills/` |

```bash
# 在使用者的项目根目录执行；<客户端目录> 换成上表里对应的一项
cp -R /路径/mini-ai-autotest/packages/skills/wechat-miniprogram-autotest <客户端目录>/
```

- 复制整个目录，`SKILL.md` 在第一层，`reference/` 在第二层。`SKILL.md` 开头的 front matter（`name`、`description`）决定何时触发，不要改动。
- 目录名必须与 `SKILL.md` 里的 `name` 一致。
- 已存在同名目录时先问使用者是否覆盖。
- 装好后重启会话，让客户端重新扫描 skill。

本仓库自己的 `.trae/skills/` 用的是指向 `packages/skills/` 的软链，git 里存的就是软链，克隆后无需额外操作。

## 环境变量（可选）

| 变量 | 作用 |
|---|---|
| `WECHAT_DEVTOOLS_CLI` | 开发者工具 CLI 路径（小程序包用），默认 `/Applications/wechatwebdevtools.app/Contents/MacOS/cli` |
| `WXMP_ARTIFACTS_DIR` / `MINIGAME_ARTIFACTS_DIR` | 产物目录（优先级高于默认值）。不设时产物默认写到被测工程下的 `.wx-autotest/`（隐藏目录，git 忽略一行即可）；解析不到被测工程时回退包目录 `artifacts/`（包被安装进 `node_modules` 时为当前工作目录下的 `artifacts/`） |

在 MCP 配置的服务条目里加 `"env": { "变量名": "值" }`。

## 发布与打包

每个 MCP 包独立发布，在包目录里操作：

```bash
cd packages/mcp/wechat-miniprogram-autotest
pnpm pack        # 小游戏包是 npm pack：得到 tgz，内容有 bin/ lib/ server.js build.js dist/ README.md
npm publish      # 发到 npm；私有源先 npm config set registry
```

`npm pack` / `npm publish` 会先自动跑 `prepack`（即 `npm run build`）构建 `dist/`；bin 指向 `dist/server.js`，
装包后 `npx` / 全局命令跑的就是打包产物，与源码模式行为一致。

发版前同步改 `package.json` 的 `version` 和 `server.js` 里的 `SERVER_VERSION`。
skill 不需要发布，随仓库复制即可。

## 注意

- 开发者工具 CLI 要写 `~/Library/Application Support/微信开发者工具/` 下的 `.cli` 文件，在受限沙箱里会报 `EPERM`，需要放开这个目录或在沙箱外运行。
- 只在本地测试项目、测试账号、测试环境上运行。小游戏自动探索可能点到购买、充值、广告入口，先做沙箱化。
- 小程序的 `callFunction` 与 `mock.function`、小游戏的 `wxgame_eval` 会在被测程序里执行传入的任意 JS，只对可信代码使用。

## 更多文档

- [packages/mcp/wechat-miniprogram-autotest/README.md](packages/mcp/wechat-miniprogram-autotest/README.md)
- [packages/mcp/wechat-minigame-autotest/README.md](packages/mcp/wechat-minigame-autotest/README.md)
- [packages/skills/wechat-miniprogram-autotest/SKILL.md](packages/skills/wechat-miniprogram-autotest/SKILL.md)
- [packages/skills/wechat-minigame-autotest/SKILL.md](packages/skills/wechat-minigame-autotest/SKILL.md)
- [docs/可行性实测报告.md](docs/可行性实测报告.md)
- [docs/小游戏MCP评审报告.md](docs/小游戏MCP评审报告.md)
