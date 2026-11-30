// 把本包的 step DSL（wxgame_run steps / 录制导出的动作）生成官方 MiniGameTest 框架的 test.js，
// 提交到微信云测即可在真机（推荐/自选设备、冷/热启动）上跑同一套流程。
// 官方 JS API 只有 findPath/findImg/select/tap/swipe/sleep/waitForNode + 节点/图片两种断言，
// 表达式类步骤（assert/waitFor/state/eval）导出为 TODO 注释，人工改写为节点断言。
const fs = require('fs')
const path = require('path')

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function jsStr(s) {
  return JSON.stringify(String(s))
}

function num(n) {
  return isFinite(n) ? String(Math.round(n * 100) / 100) : '0'
}

// 单步 → 代码行（返回 null 表示无法映射）
function stepToCode(step, i) {
  const label = `await c.setLabel("s${i}_${step.type}")`
  switch (step.type) {
    case 'findImage': {
      const lines = []
      if (step.template) {
        const v = step.as || 'tpl' + i
        lines.push(`let ${v} = await c.findImg(${jsStr(step.template)})`)
        lines.push(`c.assertImgSelector(${v}, ${jsStr(step.message || 'findImage ' + v)})`)
      } else {
        lines.push(`// findImage（clip 截取模板）无法直接导出：先用截图保存模板，再 c.findImg("<模板相对路径>")`)
      }
      return lines.join('\n')
    }
    case 'tap': {
      if (step.use) {
        return `${label}\nawait ${step.use}.tap() // 引用上一步 findImage/nodeFind 保存的变量`
      }
      return `${label}\nawait c.tap(${num(step.x)}, ${num(step.y)}, false) // false = 绝对坐标（游戏坐标系）`
    }
    case 'longPress':
      return `${label}\n// longPress 官方 JS API 无长按：以点击近似，需长按语义时改用节点按压或补充自定义实现\nawait c.tap(${num(step.x)}, ${num(step.y)}, false)`
    case 'drag':
      return `${label}\nawait c.swipe(${num(step.fromX)}, ${num(step.fromY)}, ${num(step.toX)}, ${num(step.toY)}, false)`
    case 'nodeFind': {
      if (!step.path) {
        return `// nodeFind（按 name/type 查找）无法直接导出：在开发者工具 Game Inspector 里选中该节点，把 Path 填到 findPath`
      }
      const v = step.as || 'ns' + i
      return `${label}\nlet ${v} = await c.findPath(${jsStr(step.path)})`
    }
    case 'nodeTap': {
      if (!step.path) {
        return `// nodeTap（按 name 查找）无法直接导出：换成 path 形式（Game Inspector 选中节点复制 Path）`
      }
      return `${label}\nlet ns${i} = await c.findPath(${jsStr(step.path)})\nawait ns${i}.tap()`
    }
    case 'assertNode': {
      if (!step.path) {
        return `// assertNode（按 name/type 断言）无法直接导出：换成 path 形式后用 assertNodeSelector`
      }
      return `let ns${i} = await c.findPath(${jsStr(step.path)})\nc.assertNodeSelector(ns${i}, ${jsStr(step.message || step.path)})`
    }
    case 'waitFor':
      return `// waitFor（表达式等待）无法直接导出：改用 c.waitForNode("<nodePath>", 1000, 5)，或保留固定等待\nawait c.sleep(${step.timeoutMs || 5000})`
    case 'assert':
      return `// assert（表达式断言）无法直接导出：改用 c.assertNodeSelector(ns, ${jsStr(step.message || step.expr)})，或转成节点存在性检查`
    case 'state':
    case 'eval':
      return `// ${step.type}：云测运行环境里没有求值通道，本步只做注释保留`
    case 'sleep':
      return `await c.sleep(${step.ms || 500})`
    default:
      return null
  }
}

function exportMinigametest(steps, { title = 'exported case' } = {}) {
  const list = Array.isArray(steps) ? steps : []
  const body = []
  const unmapped = []
  list.forEach((step, i) => {
    const code = stepToCode(step, i)
    if (code == null) {
      unmapped.push({ i, type: step.type })
      body.push(`// 步骤 #${i}（${step.type}）无对应官方 API，已跳过`)
      return
    }
    body.push(`// #${i} ${step.type}`)
    body.push(code)
  })

  const code = `// 由 wechat-minigame-autotest 导出：${title}
// 生成时间：${new Date().toISOString()}
// 用法：
//   1. path/to/cli auto --project <小游戏工程> --auto-port 9421
//   2. node test.js -t ide -p 9421
// 或上传到微信开发者工具「云测试服务 → 自定义测试」在真机上执行
// 依赖官方测试框架 mini_game_test（详见文档 minigame-testtool/api/javascript）
const mini_game_test = require("mini_game_test")
const BaseCase = mini_game_test.BaseCase
const logger = mini_game_test.logger

class Test extends BaseCase {
  async run(c) {
    logger.info("start")
${body.map((l) => l.split('\n').map((x) => '    ' + x).join('\n')).join('\n')}
    logger.info("end")
  }
}

const t = new Test()
t.start()
`
  return { code, unmapped, steps: list.length, mapped: list.length - unmapped.length }
}

function saveExport(driver, code, meta, name) {
  const file = path.join(driver.artifactsDir, 'exports', name || 'minigametest-' + stamp() + '.js')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, code)
  return { file, ...meta }
}

module.exports = { exportMinigametest, saveExport, stamp }
