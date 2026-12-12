const path = require('path')
const { closeProjectWindows } = require('./cdp')

// 存档矩阵：依次把多份存档写入本地存储并重启游戏，验证每种存档下游戏都能正常启动并通过检查步骤。
// 典型用法：旧版本存档、空存档、损坏的存档各跑一遍，确认升级迁移与容错逻辑。
// 存档写入后需要重启才生效。重启必须通过开发者工具命令行重新打开工程：实测在当前版本的开发者工具里，
// CDP 的 Page.reload 会让模拟器页面消失，页面内的 location.reload() 之后游戏代码也不会重新注入。
// 开发者工具把本地存储同步到主进程有几秒延迟（实测 5 秒内的写入在工程关闭时会丢失，7 秒后保留）。
// 写入存档后先等一等再重启，否则重启后读到的仍是旧存档
const STORAGE_FLUSH_MS = 10000

const DEFAULT_SAVES = [
  { name: '空存档', clear: true },
  { name: '损坏的存档', corrupt: true }
]

// deps:
//   backup() / reset()            备份当前存档 / 还原到备份
//   apply(save)                   写入一份存档
//   restart()                     重启游戏并等待就绪
//   anomalies(fn)                 在异常采集中执行 fn，返回期间捕获的异常列表
//   shot(name, index)            截图，返回文件路径
// opts: { saves, each, reload }
async function storageMatrix(deps, opts = {}) {
  const saves = Array.isArray(opts.saves) && opts.saves.length ? opts.saves : DEFAULT_SAVES
  const each = Array.isArray(opts.each) ? opts.each : []
  const reload = opts.reload !== false
  const backup = await deps.backup()
  const rows = []
  try {
    for (const save of saves) {
      const row = { name: (save && save.name) || '未命名存档', ok: false, anomalies: [], steps: null }
      try {
        await deps.reset()
        await deps.apply(save)
        if (reload) await new Promise((r) => setTimeout(r, STORAGE_FLUSH_MS))
        // 每份存档启动时采到的异常（包含重启期间启动阶段的异常）
        row.anomalies = await deps.anomalies(async () => {
          if (reload) await deps.restart()
          if (each.length) {
            const r = await deps.run(each)
            const bad = Array.isArray(r.failed) ? r.failed : r.ok === false ? (r.results || []).filter((x) => x.ok === false) : []
            row.steps = { total: r.steps, passed: (r.results || []).filter((x) => x.ok !== false).length, failed: bad.length }
            // 检查步骤里 eval / state 的返回值，便于核对每份存档下读到的内容
            row.values = (r.results || []).map((x) => x.value).filter((v) => v !== undefined)
            if (bad.length) row.failed = bad[0].message || bad[0].error || `步骤 ${bad[0].i + 1} 失败`
          }
        })
        row.ok = !row.anomalies.length && (!row.steps || row.steps.failed === 0)
      } catch (e) {
        row.error = String((e && e.message) || e)
      }
      row.screenshot = await deps.shot(row.name, rows.length).catch(() => null)
      rows.push(row)
    }
  } finally {
    // 无论成败都还原存档；重启过的游戏最后再重启一次，回到原始存档下的状态
    await deps.reset().catch(() => null)
    if (reload) await new Promise((r) => setTimeout(r, STORAGE_FLUSH_MS))
    if (reload) await deps.restart().catch(() => null)
  }
  const failed = rows.filter((r) => !r.ok).length
  return {
    mode: 'matrix',
    ok: failed === 0,
    backup: backup.restoredFrom || backup.file || null,
    restarted: reload,
    total: rows.length,
    passed: rows.length - failed,
    failed,
    saves: rows
  }
}

const CLI = process.env.WECHAT_DEVTOOLS_CLI || '/Applications/wechatwebdevtools.app/Contents/MacOS/cli'

// 让开发者工具重新加载工程（游戏代码重新执行，本地存储保留）。
// 实测只执行 open 不会重新加载已打开的工程，需要先 close 再 open
const runCli = (args) =>
  new Promise((resolve, reject) => {
    const { execFile } = require('child_process')
    execFile(CLI, args, { timeout: 90000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`开发者工具命令失败（${args.join(' ')}）: ${(stderr || stdout || err.message || '').toString().slice(0, 200)}`))
      else resolve((stdout || '').toString().trim().slice(-200))
    })
  })

// 同一个工程若同时开着多个窗口（在已打开的工程上又执行过 open 就会多出一个），各窗口各有一份本地存储，
// 会互相覆盖，写入的存档重启后可能读到旧值。命令行 close 只关得掉最近打开的窗口，
// 这里先把该工程残留的工程窗口逐个关掉，再重新打开，保证重启后只有一个窗口
async function devtoolsRestart(projectRoot, port = 9222) {
  if (!projectRoot) throw new Error('不知道工程目录，无法通过开发者工具重启游戏')
  await runCli(['close', '--project', projectRoot]).catch(() => null)
  await new Promise((r) => setTimeout(r, 2000))
  await closeProjectWindows(projectRoot, { port })
  await new Promise((r) => setTimeout(r, 1000))
  await runCli(['open', '--project', projectRoot])
}

module.exports = { storageMatrix, DEFAULT_SAVES, devtoolsRestart }
