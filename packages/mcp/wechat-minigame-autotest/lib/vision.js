// 视觉判定：先做无需模型的启发式检查（纯色区块、画面细节），
// 再可选调用 OpenAI 兼容的视觉模型做 UI 重叠/缺失/错位判断。
// 未配置模型时仍会返回截图与启发式结果，供上层多模态 agent 直接看图后回调提交结论。
const { decode } = require('./matcher')

const DEFAULT_PROMPT = `你是小游戏 UI 质检员。判断截图中是否存在以下问题：
1) UI 元素重叠或互相遮挡；2) 按钮/文字缺失、被截断；3) 布局明显错位；
4) 明显渲染异常（纯色块、黑块、错位贴图、图片未加载）。
只报告可以明确看出的问题，不要臆测，不要评价美术风格。坐标使用图片像素。
严格只返回 JSON：{"issues":[{"severity":"error|warn|info","title":"简短标题","detail":"具体说明","region":{"x":0,"y":0,"width":0,"height":0}}]}
没有问题时返回 {"issues":[]}。`

function round(n) {
  return Math.round(n * 10) / 10
}

function median(arr) {
  if (!arr.length) return 0
  const s = arr.slice().sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

function sampleCell(png, x0, y0, w, h) {
  let sumR = 0
  let sumG = 0
  let sumB = 0
  let sumSq = 0
  let n = 0
  for (let y = y0; y < y0 + h; y += 2) {
    for (let x = x0; x < x0 + w; x += 2) {
      const i = (y * png.width + x) * 4
      const r = png.data[i]
      const g = png.data[i + 1]
      const b = png.data[i + 2]
      const v = (r + g + b) / 3
      sumR += r
      sumG += g
      sumB += b
      sumSq += v * v
      n += 1
    }
  }
  const mean = [(sumR / n) | 0, (sumG / n) | 0, (sumB / n) | 0]
  const meanV = (mean[0] + mean[1] + mean[2]) / 3
  const variance = Math.max(0, sumSq / n - meanV * meanV)
  return { mean, std: Math.sqrt(variance) }
}

// 无需模型的画面检查：连续纯色网格 + 与主色差异，提示可能的未渲染区域
function inspectPng(buf, opts = {}) {
  const png = decode(buf)
  const dpr = opts.dpr || 1
  const cols = opts.cols || 4
  const rows = opts.rows || 4
  const cw = Math.floor(png.width / cols)
  const ch = Math.floor(png.height / rows)
  const cells = []
  for (let ry = 0; ry < rows; ry++) {
    for (let rx = 0; rx < cols; rx++) {
      const stat = sampleCell(png, rx * cw, ry * ch, cw, ch)
      cells.push({
        rx,
        ry,
        x: rx * cw,
        y: ry * ch,
        width: cw,
        height: ch,
        mean: stat.mean,
        std: round(stat.std),
        luminance: (stat.mean[0] + stat.mean[1] + stat.mean[2]) / 3
      })
    }
  }

  const mainColor = [
    median(cells.map((c) => c.mean[0])),
    median(cells.map((c) => c.mean[1])),
    median(cells.map((c) => c.mean[2]))
  ]
  const uniform = cells.map((c) => c.std < 3.2)
  const visited = new Set()
  const findings = []

  const idx = (rx, ry) => ry * cols + rx
  for (let ry = 0; ry < rows; ry++) {
    for (let rx = 0; rx < cols; rx++) {
      const start = idx(rx, ry)
      if (!uniform[start] || visited.has(start)) continue
      // 4 邻接洪泛，找出连续纯色块
      const comp = []
      const stack = [[rx, ry]]
      visited.add(start)
      while (stack.length) {
        const [cx, cy] = stack.pop()
        comp.push(cells[idx(cx, cy)])
        for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue
          const ni = idx(nx, ny)
          if (!uniform[ni] || visited.has(ni)) continue
          visited.add(ni)
          stack.push([nx, ny])
        }
      }
      if (comp.length < 4) continue
      const avg = [0, 1, 2].map((k) => comp.reduce((a, c) => a + c.mean[k], 0) / comp.length)
      const dist = Math.sqrt(
        (avg[0] - mainColor[0]) ** 2 + (avg[1] - mainColor[1]) ** 2 + (avg[2] - mainColor[2]) ** 2
      )
      if (dist < 48) continue
      const x0 = Math.min(...comp.map((c) => c.x))
      const y0 = Math.min(...comp.map((c) => c.y))
      const x1 = Math.max(...comp.map((c) => c.x + c.width))
      const y1 = Math.max(...comp.map((c) => c.y + c.height))
      findings.push({
        source: 'heuristic',
        severity: 'warn',
        title: '疑似未渲染的纯色区块',
        detail: `检测到 ${comp.length} 个连续纯色网格，与画面主色差异 ${Math.round(dist)}，可能是图片未加载或元素未绘制。`,
        region: {
          x: Math.round(x0 / dpr),
          y: Math.round(y0 / dpr),
          width: Math.round((x1 - x0) / dpr),
          height: Math.round((y1 - y0) / dpr)
        },
        imageRegion: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
      })
    }
  }

  const lums = cells.map((c) => c.luminance)
  const meanLum = lums.reduce((a, b) => a + b, 0) / lums.length
  const overallStd = Math.sqrt(lums.reduce((a, b) => a + (b - meanLum) ** 2, 0) / lums.length)
  if (overallStd < 4) {
    findings.push({
      source: 'heuristic',
      severity: 'info',
      title: '画面细节过少',
      detail: `整屏亮度标准差仅 ${round(overallStd)}，若此时应在游戏中，可能存在渲染停止。`,
      region: { x: 0, y: 0, width: Math.round(png.width / dpr), height: Math.round(png.height / dpr) }
    })
  }

  return {
    width: png.width,
    height: png.height,
    dpr,
    grid: { cols, rows },
    uniformCells: uniform.filter(Boolean).length,
    overallStd: round(overallStd),
    mainColor: mainColor.map((v) => Math.round(v)),
    findings,
    cells: cells.map((c) => ({ rx: c.rx, ry: c.ry, std: c.std, mean: c.mean }))
  }
}

function extractJson(text) {
  if (!text) return null
  const s = String(text)
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(s.slice(start, end + 1))
  } catch (e) {
    return null
  }
}

// 调用 OpenAI 兼容的视觉接口；未配置时返回 configured:false，不影响启发式结果
async function callVisionModel(buf, opts = {}) {
  const endpoint = opts.endpoint || process.env.MINIGAME_VISION_ENDPOINT
  const model = opts.model || process.env.MINIGAME_VISION_MODEL
  const apiKey = opts.apiKey || process.env.MINIGAME_VISION_API_KEY
  if (!endpoint || !model) {
    return { configured: false, reason: '未配置 MINIGAME_VISION_ENDPOINT / MINIGAME_VISION_MODEL' }
  }
  if (typeof fetch !== 'function') {
    return { configured: false, reason: '当前 Node 不支持 fetch（需要 Node 18+）' }
  }
  const url = String(endpoint).replace(/\/+$/, '') + '/chat/completions'
  const body = {
    model,
    temperature: 0,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: opts.prompt || DEFAULT_PROMPT },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${buf.toString('base64')}` } }
        ]
      }
    ]
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify(body)
    })
    if (!res.ok) return { configured: true, error: `HTTP ${res.status}` }
    const data = await res.json()
    const text = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || ''
    const parsed = extractJson(text)
    return { configured: true, ok: true, raw: text, issues: (parsed && parsed.issues) || [] }
  } catch (e) {
    return { configured: true, error: e.message }
  }
}

function normalizeIssue(issue, dpr, source) {
  const r = issue.region || null
  return {
    source: source || issue.source || 'vision',
    severity: ['error', 'warn', 'info'].indexOf(issue.severity) >= 0 ? issue.severity : 'warn',
    title: String(issue.title || '视觉问题').slice(0, 120),
    detail: String(issue.detail || '').slice(0, 600),
    region: r
      ? {
          x: Math.round((r.x || 0) / dpr),
          y: Math.round((r.y || 0) / dpr),
          width: Math.round((r.width || 0) / dpr),
          height: Math.round((r.height || 0) / dpr)
        }
      : null,
    imageRegion: r || null
  }
}

// 组合：启发式 + 可选视觉模型
async function analyzeImage(buf, opts = {}) {
  const dpr = opts.dpr || 1
  const heuristic = inspectPng(buf, { dpr, cols: opts.cols, rows: opts.rows })
  const vision = await callVisionModel(buf, opts)
  const issues = heuristic.findings.slice()
  for (const it of vision.issues || []) issues.push(normalizeIssue(it, dpr, 'vision'))
  return { size: { width: heuristic.width, height: heuristic.height }, heuristic, vision, issues }
}

module.exports = { analyzeImage, inspectPng, callVisionModel, DEFAULT_PROMPT, extractJson }
