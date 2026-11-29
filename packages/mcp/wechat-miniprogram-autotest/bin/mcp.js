#!/usr/bin/env node
'use strict'
// npx / 全局安装时的入口：与 `node server.js` 等价，按 stdio 启动 MCP 服务
const { start } = require('../server.js')

Promise.resolve()
  .then(start)
  .catch((e) => {
    process.stderr.write('[miniprogram-autotest] 启动失败: ' + (e && e.stack ? e.stack : e) + '\n')
    process.exit(1)
  })
