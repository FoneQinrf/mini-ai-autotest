#!/usr/bin/env node
// 单文件打包（esbuild，与 vite 同底层）：把 server.js + 全部依赖打进 dist/server.js。
// 实际使用只需要这一个文件：node dist/server.js（或直接执行），不需要 node_modules。
// MCP 配置示例：{ "command": "node", "args": ["<本包绝对路径>/dist/server.js"] }
// 注意：本包 node_modules 是 pnpm 结构，esbuild 装在兄弟包 wechat-minigame-autotest（见下方解析顺序）
// 打包后 __dirname 指向 dist/，无被测工程上下文时产物目录回退到 dist/artifacts（正常路径仍优先写到 <被测工程>/test-artifacts/）
const path = require('path')
const fs = require('fs')

let esbuild
try {
  esbuild = require('esbuild')
} catch (e) {
  esbuild = require(path.join(__dirname, '..', 'wechat-minigame-autotest', 'node_modules', 'esbuild'))
}

const root = __dirname
const outdir = path.join(root, 'dist')
fs.rmSync(outdir, { recursive: true, force: true })

esbuild
  .build({
    // esbuild bundle 后 require.main === module 判断失效，入口照 bin/mcp.js 的方式显式启动
    stdin: {
      contents: [
        `// ${path.basename(root)} 打包入口：bundle 产物即服务本体`,
        "const { start } = require('./server.js')",
        'Promise.resolve().then(start).catch((e) => {',
        "  process.stderr.write('[miniprogram-autotest] 启动失败: ' + (e && e.stack ? e.stack : e) + '\\n')",
        '  process.exit(1)',
        '})'
      ].join('\n'),
      resolveDir: root,
      loader: 'js',
      sourcefile: 'entry.js'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    outfile: path.join(outdir, 'server.js'),
    sourcemap: true, // dist/server.js.map：报错堆栈可回源码
    banner: { js: '#!/usr/bin/env node' },
    external: ['bufferutil', 'utf-8-validate'], // ws 的可选原生依赖，缺失时 ws 自行降级
    logLevel: 'info'
  })
  .then(() => {
    fs.chmodSync(path.join(outdir, 'server.js'), 0o755)
    // istanbul-reports 的 html 报告在运行时用 __dirname/assets 读 css/js 资产；
    // bundle 后 __dirname 指向 dist/，把资产一并放进 dist（运行 dist/server.js 即完整可用）
    const assetsSrc = path.join(root, 'node_modules', 'istanbul-reports', 'lib', 'html', 'assets')
    fs.cpSync(assetsSrc, path.join(outdir, 'assets'), { recursive: true })
    const kb = Math.round(fs.statSync(path.join(outdir, 'server.js')).size / 1024)
    const assets = fs.readdirSync(path.join(outdir, 'assets')).length
    console.log(`✓ 打包完成：dist/server.js（${kb} KB，含 shebang 可直接执行）+ dist/server.js.map + dist/assets（${assets} 个 istanbul 报告资产）`)
  })
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
