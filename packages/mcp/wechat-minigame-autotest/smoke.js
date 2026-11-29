// MCP 冒烟测试：spawn server.js，用裸 JSON-RPC 走完 initialize → tools/list → attach → state → screenshot → find_image → autoplay
const { spawn } = require('child_process')
const path = require('path')

const SERVER = process.env.MCP_SERVER_FILE || path.join(__dirname, 'server.js')

function createClient() {
  const child = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''
  let seq = 0
  const pending = new Map()
  const logs = []

  child.stdout.on('data', (d) => {
    buf += d.toString()
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch (e) {
        logs.push('非 JSON 输出: ' + line.slice(0, 200))
        continue
      }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(new Error(msg.error.message))
        else p.resolve(msg.result)
      }
    }
  })
  child.stderr.on('data', (d) => logs.push(d.toString().trimEnd()))

  const request = (method, params = {}, timeoutMs = 15000) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`请求超时: ${method}`))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })

  const notify = (method, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  }

  return { child, request, notify, logs }
}

function textOf(result) {
  const block = (result.content || []).find((c) => c.type === 'text')
  return block ? block.text : ''
}

function parseOf(result) {
  try {
    return JSON.parse(textOf(result))
  } catch (e) {
    return result.structuredContent || textOf(result) // content 为空时结果在 structuredContent
  }
}

async function main() {
  const client = createClient()
  const results = []
  const check = (name, ok, detail = '') => {
    results.push({ name, ok, detail })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  —  ' + detail : ''}`)
  }
  const call = async (name, args = {}, timeoutMs) => {
    const r = await client.request('tools/call', { name, arguments: args }, timeoutMs)
    if (r.isError) throw new Error(name + ' 返回失败: ' + textOf(r))
    return r
  }

  try {
    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'smoke', version: '1.0.0' }
    })
    check('initialize', init.serverInfo && init.serverInfo.name === 'wechat-minigame-autotest', JSON.stringify(init.serverInfo))
    client.notify('notifications/initialized')

    const list = await client.request('tools/list')
    const names = list.tools.map((t) => t.name)
    check('tools/list', names.length >= 10, `${names.length} 个: ${names.join(', ')}`)

    const attach = await call('wxgame_attach')
    const attachInfo = parseOf(attach)
    check(
      'wxgame_attach',
      attachInfo.attached === true,
      `target=${attachInfo.target} canvas=${attachInfo.canvas} offset=${attachInfo.touchOffset && `${attachInfo.touchOffset.x},${attachInfo.touchOffset.y}`}`
    )

    const state = parseOf(await call('wxgame_state'))
    check(
      'wxgame_state',
      state.hasGameGlobal === true,
      `isGameOver=${state.isGameOver} score=${state.score} frame=${state.frame} probe=${state.probe ? state.probe.count : '-'}`
    )

    const shotRes = await call('wxgame_screenshot', { inline: false, save: 'shots/smoke-screen.png' })
    const shot = parseOf(shotRes)
    // inline: false 时只返回 { file, dpr, inline }，没有宽高
    check('wxgame_screenshot', !!shot.file && shot.dpr > 0, `${shot.dpr}x → ${shot.file}`)

    // 找图是「先截模板再整屏匹配」，动态画面两次截图会不一致；
    // 测试时先暂停主循环，保证模板与搜索帧一致，再恢复
    await call('wxgame_eval', {
      expr: "(() => { if (typeof GameGlobal !== 'undefined' && GameGlobal.__main) cancelAnimationFrame(GameGlobal.__main.aniId); return true })()"
    })
    await new Promise((r) => setTimeout(r, 300))
    const found = parseOf(
      await call('wxgame_find_image', { clip: { x: 0, y: 0, width: 120, height: 80 }, threshold: 0.8 })
    )
    await call('wxgame_eval', {
      expr: "(() => { if (typeof GameGlobal !== 'undefined' && GameGlobal.__main) GameGlobal.__main.start(); return true })()"
    })
    check(
      'wxgame_find_image',
      found.score > 0.9,
      `NCC=${Number(found.score).toFixed(4)} 命中(${Number(found.x).toFixed(1)},${Number(found.y).toFixed(1)}) 中心(${Number(found.centerX).toFixed(1)},${Number(found.centerY).toFixed(1)})`
    )

    const play = parseOf(await call('wxgame_autoplay', { seconds: 8 }, 60000))
    check(
      'wxgame_autoplay',
      play.anomalyCount === 0,
      `时长 ${(play.durationMs / 1000).toFixed(1)}s 操作 ${play.taps} 次 局数 ${play.games} 异常 ${play.anomalyCount}${play.anomalyKinds && play.anomalyKinds.length ? ': ' + play.anomalyKinds.join(',') : ''}`
    )
  } catch (e) {
    check('smoke', false, e.message)
  } finally {
    client.child.stdin.end()
    client.child.kill()
    if (client.logs.length) {
      console.log('\n--- server stderr ---')
      console.log(client.logs.join('\n').split('\n').slice(-20).join('\n'))
    }
  }

  const failed = results.filter((r) => !r.ok)
  console.log(`\n== 冒烟测试：${results.length - failed.length}/${results.length} 通过 ==`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error('冒烟测试异常:', e && e.message)
  process.exit(1)
})
