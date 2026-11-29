// 整页长截图：CDP 渲染层全页渲染 + 工程窗口分段裁剪 + 确定性拼接。
// 原理（实测于微信开发者工具 2.02 / Electron 36 / Chromium 136）：
//   1. 每个页面的渲染层是工程窗口 DOM 里的一个 <webview>（真实页面 src 为
//      __pageframe__/<pagePath>）。刚切换页面时它先是 instanceframe.html 骨架（画的是白屏），
//      真实页面 webview 出现才算就绪（等最多 12s，内容要真画出来）。
//   2. 全页渲染要两步：webview 的 style.height 撑到 scrollHeight（布局），
//      再 Emulation.setDeviceMetricsOverride 把渲染层视口也撑到整页高（只撑元素时
//      视口不一定跟着变，渲染层只画「可见区」，平移后是白图）。
//   3. webview 类型目标的 CDP Page.captureScreenshot 返回黑图（渲染表面拿不到），
//      但工程窗口（page 类型目标）的截图正常：截工程窗口、裁 webview 区域即得页面像素。
//   4. 内容超出 IDE 可视区的部分：用 position:relative + top 把 webview 逐段平移进
//      窗口里的无遮挡带（模拟器状态栏/导航/Home 条是覆盖元素，逐点扫描避开），
//      每段截一次工程窗口并裁剪。
//   5. 段落按「实测内容偏移」拼接：平移量确定，无需图像配准；状态栏/导航栏在 webview 之外，
//      长图里天然不重复。输出约 1.88 设备像素/CSS（与模拟器整屏截图同倍率），不含设备边框。
// 工程窗口被遮挡/失焦时 Electron 的窗口截图会空白：每段截图前 Page.bringToFront 拉起窗口，
// 首段再用 automator 整屏截图做「页面是否真没内容」的判别（防误报）。
// 限制：只覆盖页面级滚动；scroll-view 组件内部滚动的内容不会因撑高视口而渲染出来。
const fs = require('fs')
const http = require('http')
const path = require('path')
const WebSocket = require('ws')
const { PNG } = require('pngjs')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const safeDecode = (s) => { try { return decodeURIComponent(s) } catch (e) { return s } }
// 工程窗口里找「指定页面的真实渲染层 webview」的表达式（返回元素或 null）。
// 只认真实页面（src 为 __pageframe__/<pagePath>）；instanceframe.html 是加载骨架（白屏），
// appservice webview 不带 __pageframe__，都不能要。src 属性可能滞后于实际导航，getURL() 兜底。
const wvExpr = (pagePath) => `(function(){
  var sel = [].slice.call(document.querySelectorAll('webview'))
  var want = ${JSON.stringify('__pageframe__/' + pagePath)}
  for (var i = 0; i < sel.length; i++) {
    var x = sel[i]
    var s = String(x.src || '') + ' ' + (typeof x.getURL === 'function' ? String(x.getURL()) : '')
    if (s.indexOf('__pageframe__') > -1 && s.indexOf(want) > -1) return x
  }
  return null
})()`
const INSET = 3      // 裁剪内缩（设备像素）：避开 webview 边缘混入的模拟器边框像素
const MIN_BAND = 200 // 无遮挡带最小高度（视觉 px），低于它视为模拟器区域被遮挡
const MAX_SEGS = 120 // 分段上限（maxHeight 兜底之外的保护）

// PNG 头里的宽高（IHDR），避免为量尺寸整张解码
function pngSize(buf) {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

function getJson(url, timeoutMs = 5000) {
  return new Promise((res, rej) => {
    const req = http.get(url, (r) => {
      let s = ''
      r.setEncoding('utf8')
      r.on('data', (d) => (s += d))
      r.on('end', () => { try { res(JSON.parse(s)) } catch (e) { rej(new Error('调试端口返回异常数据')) } })
    })
    req.on('error', rej)
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
  })
}

const NO_DEBUG = (port) => `连不上开发者工具的远程调试端口 127.0.0.1:${port}，fullPage 整页截图依赖它：先完全退出微信开发者工具，再用调试模式启动：
open -a wechatwebdevtools --args --remote-debugging-port=${port}
普通截图（不带 fullPage）不受影响。`

class Ws {
  constructor(url) {
    this.ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 128 * 1024 * 1024 })
    this.seq = 0
    this.pending = new Map()
  }
  connect(timeoutMs = 10000) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('连接调试目标超时')), timeoutMs)
      this.ws.once('open', () => { clearTimeout(t); res() })
      this.ws.once('error', (e) => { clearTimeout(t); rej(new Error('连接调试目标失败: ' + e.message)) })
      this.ws.on('message', (d) => {
        let m
        try { m = JSON.parse(d) } catch (e) { return }
        if (m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id)
          this.pending.delete(m.id)
          clearTimeout(p.t)
          m.error ? p.rej(new Error(m.error.message)) : p.res(m.result)
        }
      })
    })
  }
  send(method, params = {}, timeoutMs = 25000) {
    const id = ++this.seq
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error(method + ' 超时')) }, timeoutMs)
      this.pending.set(id, { res, rej, t })
      this.ws.send(JSON.stringify({ id, method, params }), (e) => { if (e) { clearTimeout(t); this.pending.delete(id); rej(e) } })
    })
  }
  close() { try { this.ws.close() } catch (e) { /* 忽略 */ } }
}

// 区域内容统计：任一通道比纯白低 >12 的像素数（真实内容/彩色背景）。
// 空白截图自带 ~8% 的近白噪声（244~254），容差 12 恰好滤掉；文字/边框/灰色背景都能计入
function contentStats(png, { x0 = 0, y0 = 0, x1, y1 } = {}) {
  x1 = Math.min(x1 == null ? png.width : x1, png.width)
  y1 = Math.min(y1 == null ? png.height : y1, png.height)
  let diff = 0, total = 0
  for (let y = Math.max(0, y0); y < y1; y++) {
    for (let x = Math.max(0, x0); x < x1; x++) {
      const i = (y * png.width + x) * 4
      if (png.data[i] < 243 || png.data[i + 1] < 243 || png.data[i + 2] < 243) diff++
      total++
    }
  }
  return { diff, total }
}
// 区域内是否有真实内容（早退版，用于整屏截图预言机）
function hasContent(png, region) {
  const r = region || {}
  const x1 = Math.min(r.x1 == null ? png.width : r.x1, png.width)
  const y1 = Math.min(r.y1 == null ? png.height : r.y1, png.height)
  const x0 = Math.max(0, r.x0 || 0), y0 = Math.max(0, r.y0 || 0)
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * png.width + x) * 4
      if (png.data[i] < 243 || png.data[i + 1] < 243 || png.data[i + 2] < 243) return true
    }
  }
  return false
}
// 内容像素占比 ≥ 0.2% 视为画出了内容
const BLANK_FRAC = 0.002
const painted = (stats) => stats.total > 0 && stats.diff / stats.total >= BLANK_FRAC

class LongShot {
  // auto: Automator 实例（页面栈、整屏截图预言机）；ideProject: 工程窗口目录；port: CDP 调试端口；log: 诊断日志
  constructor({ auto, ideProject, port = 9222, log = () => {} }) {
    this.auto = auto
    this.ideProject = ideProject
    this.port = port
    this.log = log
  }

  async capture(opts = {}) {
    const settleMs = Math.max(0, Number(opts.settleMs) || 400)
    const maxHeight = Math.max(500, Number(opts.maxHeight) || 30000)
    const file = opts.file
    if (!file) throw new Error('capture 需要指定输出文件')

    // ---- 连接工程窗口（像素来源）----
    let targets
    try { targets = await getJson(`http://127.0.0.1:${this.port}/json`) } catch (e) { throw new Error(NO_DEBUG(this.port)) }
    const proj = targets.find((t) => t.type === 'page' && /electron-project\.html/.test(t.url) && safeDecode(t.url).includes(this.ideProject))
    if (!proj) throw new Error('调试端口里没找到本项目的工程窗口目标（electron-project.html）。请确认开发者工具正打开该工程')
    const win = new Ws(proj.webSocketDebuggerUrl)
    await win.connect()
    const evW = async (expr) => (await win.send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value
    const resetScroll = () => evW(`document.documentElement.scrollTop = 0; document.body.scrollTop = 0; 'ok'`)
    const captureWin = async () => PNG.sync.read(Buffer.from((await win.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    const dpr = Number(await evW('devicePixelRatio')) || 2

    let page = null
    let restore = null // { WFIND, prevH }：出 try 也要能还原
    try {
      // ---- 等渲染层就绪：栈顶页面 + 真实页面 webview + 内容已画出，三者齐备 ----
      // 刚切换页面时渲染层先是 instanceframe 骨架；webview 的 src 先换成新页面、内容后画出来（实测差几秒），
      // 只看 src 会截到白图。用「窗口截图里 webview 区域有内容」判定已画出；等满 8s 还没内容就按空白页放行
      let pagePath = ''
      let pfUrl = ''
      let lastNote = '页面栈为空'
      const t0 = Date.now()
      while (Date.now() - t0 < 15000 && !pfUrl) {
        const top = await this.auto.top().catch(() => null)
        const p = top ? String(top.path).replace(/^\//, '').split('?')[0] : ''
        if (p) {
          const rect = await evW(`(function(){ var e = ${wvExpr(p)}; if (!e) return ''; var r = e.getBoundingClientRect(); return JSON.stringify({ x: r.x, y: r.y, w: r.width, h: r.height }) })()`).catch(() => '')
          if (rect) {
            let ok = Date.now() - t0 > 12000 // 等太久了：可能是纯色空页，放行交给首段空白检测
            if (!ok) {
              const shot = await captureWin().catch(() => null)
              if (shot) {
                const r = JSON.parse(rect)
                const stats = contentStats(shot, {
                  x0: Math.round(r.x * dpr) + INSET, y0: Math.round(r.y * dpr),
                  x1: Math.round((r.x + r.w) * dpr) - INSET, y1: Math.min(shot.height, Math.round((r.y + Math.min(r.h, 400)) * dpr))
                })
                ok = painted(stats)
                if (!ok) lastNote = `${p} 的渲染层还没画出内容`
              }
            }
            if (ok) {
              try { targets = await getJson(`http://127.0.0.1:${this.port}/json`, 3000) } catch (e) { /* 稍后再试 */ }
              const target = targets.find((t) => safeDecode(t.url).includes('__pageframe__/' + p))
              if (target) { pagePath = p; pfUrl = target.webSocketDebuggerUrl; break }
              lastNote = '调试目标里还没有该页面的 __pageframe__'
            }
          } else lastNote = `工程窗口里还没有 ${p} 的真实渲染层 webview（可能还在 instanceframe 骨架）`
        }
        await sleep(400)
      }
      if (!pfUrl) {
        const srcs = String(await evW(`JSON.stringify([].slice.call(document.querySelectorAll('webview')).map(function(x){ return String(x.src || '').slice(0, 90) }))`).catch(() => '[]'))
        throw new Error(`页面渲染层 15s 内未就绪（${lastNote}）。页面刚切换时骨架页要几秒加载，稍后重试或在截图前加一步 wait。当前 webview: ${srcs}`)
      }

      // ---- 连接页面渲染层（几何与滚动复位）----
      page = new Ws(pfUrl)
      await page.connect()
      const evP = async (expr) => (await page.send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value
      const WFIND = wvExpr(pagePath)

      // 逻辑视口（对外报告用）：优先 windowHeight，读不到再用渲染层当前 innerHeight
      const sys = await this.auto.send('App.callWxMethod', { method: 'getSystemInfoSync', args: [] }, 8000).catch(() => null)
      const ih0 = Number(await evP('innerHeight')) || 0
      const viewport = Number(sys && sys.result && sys.result.windowHeight) || ih0

      // 记住 webview 原始内联高度（devtools 自己在管理它，还原时必须写回原值）
      const prevH = String(await evW(`${WFIND} ? ${WFIND}.style.height : ''`) || '')
      restore = { WFIND, prevH }

      // ---- 尺寸：撑高 webview 元素 + 把渲染层视口撑到整页高，让内容一次全渲染 ----
      let total = Number(await evP('document.documentElement.scrollHeight')) || 0
      if (!ih0 || !total) throw new Error(`读不到页面尺寸（innerHeight=${ih0}，scrollHeight=${total}）`)
      if (total > maxHeight) throw new Error(`页面总高 ${total}px 超过安全上限 ${maxHeight}px，可用 maxHeight 放宽；过长页面建议分段取证`)
      const setH = (h) => evW(`${WFIND}.style.height = '${h}px'; 'ok'`)
      const iw = Number(await evP('innerWidth')) || 390
      // 只撑元素不够：视口若不跟着变（不同版本行为不一），渲染层只画「可见区」，平移后带区是白图。
      // setDeviceMetricsOverride 把渲染层视口直接撑到整页高，实测画全、平移生效
      const setViewport = (h) => page.send('Emulation.setDeviceMetricsOverride', { width: iw, height: Math.round(h), deviceScaleFactor: 0, mobile: true })
      await setH(total)
      await setViewport(total)
      await sleep(Math.max(300, settleMs)) // 等重排与懒加载
      let total2 = Number(await evP('document.documentElement.scrollHeight')) || total
      this.log(`forced: ih=${ih0} sh=${total}→${total2} 视口=${await evP('innerHeight')}`)
      if (total2 > total + 1) { // 视口变高后内容又长了一截（vh/懒加载）
        if (total2 > maxHeight) throw new Error(`撑高视口后页面总高 ${total2}px 超过上限 ${maxHeight}px，可用 maxHeight 放宽`)
        total = total2
        await setH(total)
        await setViewport(total)
        await sleep(Math.max(300, settleMs))
        total2 = Number(await evP('document.documentElement.scrollHeight')) || total
      }
      await evP(`window.scrollTo(0, 0); 'ok'`)
      await resetScroll()

      // ---- 几何：对齐基准位、测缩放 ----
      await evW(`${WFIND}.style.top = ''; 'ok'`)
      await sleep(150)
      await resetScroll(); await sleep(120)
      let g = JSON.parse(await evW(`JSON.stringify((function(){
        var e = ${WFIND}; var r = e.getBoundingClientRect()
        var p = e.parentElement ? e.parentElement.getBoundingClientRect() : null
        return { x: r.x, y: r.y, w: r.width, h: r.height, offH: e.offsetHeight, winH: innerHeight,
          parentY: p ? p.y : r.y }
      })())`))
      const scale = g.h / g.offH // 视觉像素 / 渲染层 CSS 像素（实测 ≈0.94）
      if (!(scale > 0.2) || !(g.w > 10)) throw new Error('渲染层 webview 几何异常: ' + JSON.stringify(g))
      const layoutY0 = g.y / scale
      // 平移基准：优先渲染层的自然槽位（父容器位置，通常在导航栏下方）
      const baseY = Math.max(0, Math.min(g.parentY, g.winH - MIN_BAND))
      const setTop = (topPx) => evW(`${WFIND}.style.position = 'relative'; ${WFIND}.style.top = '${topPx}px'; 'ok'`)
      await setTop((baseY - g.y) / scale)
      await sleep(250)
      await resetScroll(); await sleep(120)
      g = JSON.parse(await evW(`JSON.stringify((function(){
        var e = ${WFIND}; var r = e.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height, winH: innerHeight }
      })())`))
      const totalVisual = g.h

      // ---- 无遮挡带：逐点扫覆盖元素（状态栏/导航/Home 条等），取最大连续干净段 ----
      const scan = JSON.parse(await evW(`JSON.stringify((function(){
        var e = ${WFIND}; var r = e.getBoundingClientRect()
        var cols = [r.x + r.width * 0.2, r.x + r.width * 0.5, r.x + r.width * 0.8]
        var top = r.y, bottom = Math.min(r.y + r.height, innerHeight)
        var covered = []; // 每 4px 一格：1=有覆盖
        for (var y = Math.ceil(top); y < bottom; y += 4) {
          var hit = false
          for (var k = 0; k < cols.length; k++) {
            var t = document.elementFromPoint(cols[k], y)
            if (t && t !== e) { hit = true; break }
          }
          covered.push(hit ? 1 : 0)
        }
        var best = null, run = 0, start = -1
        for (var i = 0; i <= covered.length; i++) {
          if (i < covered.length && !covered[i]) { if (start < 0) start = i; run++ }
          else { if (run > 0 && (!best || run > best.h)) best = { y: Math.ceil(top) + start * 4, h: run * 4 }; run = 0; start = -1 }
        }
        return { y: r.y, bottom: bottom, band: best }
      })())`))
      const band = scan.band || { y: Math.round(scan.y), h: Math.round(scan.bottom - scan.y) }
      const bandTop = Math.max(0, Math.round(band.y))
      const bandH = Math.min(Math.round(band.h), Math.round(scan.bottom) - bandTop, Math.round(totalVisual))
      if (bandH < MIN_BAND) throw new Error(`工程窗口里渲染层的无遮挡区只有 ${bandH}px（需要 ≥${MIN_BAND}px）。请把开发者工具窗口调大，或确认模拟器区域没被其它面板遮挡`)
      const cropX = Math.round(g.x * dpr) + INSET
      const cropW = Math.max(1, Math.round(g.w * dpr) - INSET * 2)
      const cropH = Math.round(bandH * dpr)
      this.log(`geometry: totalVisual=${Math.round(totalVisual)} band=${bandTop}~${bandTop + bandH} crop=${cropW}x${cropH} dpr=${dpr}`)

      // ---- 分段：平移 → 复位窗口滚动 → 拉起窗口（防遮挡）→ 截图 → 裁剪 ----
      const segs = []
      const shotSeg = async () => {
        await win.send('Page.bringToFront').catch(() => null) // 窗口被遮挡/失焦时 Electron 截图会空白，先拉到前台
        await sleep(150)
        const shot = await captureWin()
        const crop = new PNG({ width: cropW, height: cropH })
        if (bandTop * dpr + cropH > shot.height || cropX + cropW > shot.width) throw new Error('工程窗口截图尺寸与预期不符，无法裁剪渲染层区域')
        PNG.bitblt(shot, crop, cropX, Math.round(bandTop * dpr), cropW, cropH, 0, 0)
        return crop
      }
      for (let i = 0, content = 0; ; i++) {
        const show = Math.min(content, Math.max(0, totalVisual - bandH))
        // 每段都重新断言高度：开发者工具会把 webview 的高度改回视口高（实测在首次平移后 1~2s 内发生），
        // 元素一旦变矮，平移后带区超出元素的部分全是白图
        await setH(total)
        await setTop((bandTop - show) / scale - layoutY0)
        await sleep(Math.max(300, settleMs))
        await resetScroll(); await sleep(120)
        const cur = JSON.parse(await evW(`(function(){ var e = ${WFIND}; var r = e.getBoundingClientRect(); return JSON.stringify({ y: r.y, h: r.height }) })()`))
        if (cur.h < totalVisual - 8) {
          this.log(`seg${i}: 高度被重置(${Math.round(cur.h)}), 重新撑高`)
          await setH(total)
          await sleep(400)
        }
        const contentOffset = bandTop - cur.y
        const crop = await shotSeg()
        this.log(`seg${i}: show=${Math.round(show)} offset=${Math.round(contentOffset)} h=${Math.round(cur.h)} 内容=${JSON.stringify(contentStats(crop))}`)

        // 首段空白检测：窗口被隐藏/完全遮挡时（bringToFront 也救不回）截图几乎是单一纯色。
        // 用 automator 整屏截图判断页面是否真没内容：有内容才报错。
        if (i === 0 && !painted(contentStats(crop))) {
          const oracleHas = await this.appShotHasContent()
          if (oracleHas) throw new Error('工程窗口截图内容为空：微信开发者工具窗口可能被隐藏或最小化，请把它恢复显示后重试（普通截图不受影响）')
        }

        segs.push({ crop, contentOffset })
        if (show + bandH >= totalVisual) break
        content += bandH
        if (segs.length >= MAX_SEGS) throw new Error(`分段数超过 ${MAX_SEGS}（页面总高 ${total}px），可用 maxHeight 收窄后分段取证`)
        if (i > 0 && Math.abs(contentOffset - segs[i - 1].contentOffset) < 2) throw new Error('渲染层平移未生效（内容偏移不前进），整页截图中止')
      }

      // ---- 拼接：段内第 r 行 = 内容第 (contentOffset + r/dpr) 视觉行 ----
      const outW = cropW
      const outH = Math.max(1, Math.round(totalVisual * dpr))
      const out = new PNG({ width: outW, height: outH })
      for (const s of segs) {
        const dst0 = Math.round(s.contentOffset * dpr)
        if (dst0 < 0 || dst0 >= outH) continue
        const rows = Math.min(s.crop.height, outH - dst0)
        s.crop.data.copy(out.data, dst0 * outW * 4, 0, rows * outW * 4)
      }
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, PNG.sync.write(out))

      return {
        file, width: outW, height: outH, segments: segs.length,
        scrollHeight: total, viewport,
        ratio: Math.round(scale * dpr * 1000) / 1000,
        note: '整页长图：已去掉状态栏/导航栏等固定区域（纯页面内容）；页面级滚动，scroll-view 组件内滚动不在内'
      }
    } finally {
      // ---- 还原：渲染层视口、webview 内联样式（写回原值）、渲染层滚动、窗口滚动 ----
      try {
        if (page) await page.send('Emulation.clearDeviceMetricsOverride').catch(() => null)
        if (restore) {
          const { WFIND, prevH } = restore
          await evW(`(function(){ var e = ${WFIND}; if (e) { e.style.top = ''; e.style.position = ''; e.style.height = ${JSON.stringify(prevH)} } return 'ok' })()`)
        }
        if (page) await page.send('Runtime.evaluate', { expression: `window.scrollTo(0, 0); 'ok'`, returnByValue: true }).catch(() => null)
        await resetScroll()
      } catch (e) { /* 尽力还原 */ }
      win.close()
      if (page) page.close()
    }
  }

  // automator 整屏截图（不依赖工程窗口渲染的通道）的中部是否有内容。
  // false=页面中部真的没内容（纯色），窗口截图空白也属正常
  async appShotHasContent() {
    const tmp = path.join(require('os').tmpdir(), 'wxmp-longshot-oracle-' + Date.now() + '.png')
    try {
      await this.auto.screenshot(tmp)
      const png = PNG.sync.read(fs.readFileSync(tmp))
      // 中部 30%~80%（避开状态栏/导航栏/Home 条），左右各让 10%
      return hasContent(png, {
        x0: Math.round(png.width * 0.1), y0: Math.round(png.height * 0.3),
        x1: Math.round(png.width * 0.9), y1: Math.round(png.height * 0.8)
      })
    } catch (e) {
      return false // 拿不到预言机时不误伤：当作「可能真的没内容」
    } finally {
      try { fs.unlinkSync(tmp) } catch (e) { /* 忽略 */ }
    }
  }
}

module.exports = { LongShot, pngSize }
