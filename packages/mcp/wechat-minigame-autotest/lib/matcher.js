// 图像匹配：PNG 解码 + 灰度 + 降采样 NCC 模板匹配 + 均值哈希（用于冻结/黑屏检测）
const { PNG } = require('pngjs')

function decode(buf) {
  return PNG.sync.read(buf)
}

function toGray(png) {
  const { width, height, data } = png
  const g = new Float32Array(width * height)
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    // 透明像素按白色处理，避免模板里的透明边角被当成纯黑
    const a = data[i + 3] / 255
    const v = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    g[p] = v * a + 255 * (1 - a)
  }
  return { w: width, h: height, g }
}

function downscale(img, f) {
  const w = Math.floor(img.w / f)
  const h = Math.floor(img.h / f)
  const g = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0
      for (let dy = 0; dy < f; dy++) {
        for (let dx = 0; dx < f; dx++) s += img.g[(y * f + dy) * img.w + (x * f + dx)]
      }
      g[y * w + x] = s / (f * f)
    }
  }
  return { w, h, g }
}

// 归一化互相关搜索，返回最佳位置与得分（-1 ~ 1）
function nccSearch(S, T, x0, y0, x1, y1) {
  const tw = T.w
  const th = T.h
  const n = tw * th
  let tSum = 0
  for (let i = 0; i < n; i++) tSum += T.g[i]
  const tMean = tSum / n
  const tz = new Float32Array(n)
  let tVar = 0
  for (let i = 0; i < n; i++) {
    tz[i] = T.g[i] - tMean
    tVar += tz[i] * tz[i]
  }

  // 积分图：sum 与 sum^2，O(1) 取窗口均值和方差
  const W = S.w + 1
  const sum = new Float64Array(W * (S.h + 1))
  const sum2 = new Float64Array(W * (S.h + 1))
  for (let y = 0; y < S.h; y++) {
    let rs = 0
    let rs2 = 0
    for (let x = 0; x < S.w; x++) {
      const v = S.g[y * S.w + x]
      rs += v
      rs2 += v * v
      sum[(y + 1) * W + (x + 1)] = sum[y * W + (x + 1)] + rs
      sum2[(y + 1) * W + (x + 1)] = sum2[y * W + (x + 1)] + rs2
    }
  }
  const rect = (ii, ax, ay, bx, by) =>
    ii[by * W + bx] - ii[ay * W + bx] - ii[by * W + ax] + ii[ay * W + ax]

  let best = { x: -1, y: -1, score: -2 }
  const maxY = Math.min(S.h - th, y1)
  const maxX = Math.min(S.w - tw, x1)
  for (let y = Math.max(0, y0); y <= maxY; y++) {
    for (let x = Math.max(0, x0); x <= maxX; x++) {
      const sSum = rect(sum, x, y, x + tw, y + th)
      const sSum2 = rect(sum2, x, y, x + tw, y + th)
      let ts = 0
      for (let ty = 0; ty < th; ty++) {
        const so = (y + ty) * S.w + x
        const to = ty * tw
        for (let tx = 0; tx < tw; tx++) ts += S.g[so + tx] * tz[to + tx]
      }
      const sVar = sSum2 - (sSum * sSum) / n
      const denom = Math.sqrt(Math.max(tVar, 1e-6) * Math.max(sVar, 1e-6))
      const score = denom > 0 ? ts / denom : 0
      if (score > best.score) best = { x, y, score }
    }
  }
  return best
}

/**
 * 在整屏截图中查找模板
 * @param {Buffer} screenBuf 屏幕截图 PNG
 * @param {Buffer} templateBuf 模板截图 PNG（同样由 CDP 截取，像素密度一致）
 * @param {{dpr?: number, coarse?: number, scales?: number[]}} opts dpr = 截图像素 / CSS 像素；
 *   scales 为可选多尺度比例（如 [1, 0.8, 1.2]），逐个缩放模板后取最高分，默认 [1]
 * @returns {{x:number,y:number,score:number,w:number,h:number,scale?:number}} x/y 为 CSS（游戏）坐标
 */
function findTemplate(screenBuf, templateBuf, opts = {}) {
  const scales = Array.isArray(opts.scales) && opts.scales.length ? opts.scales : [1]
  if (scales.length === 1 && scales[0] === 1) return findTemplateSingle(screenBuf, templateBuf, opts)

  let best = null
  for (const s of scales) {
    const scale = Number(s)
    if (!scale || scale <= 0) continue
    let tplBuf = templateBuf
    try {
      if (scale !== 1) tplBuf = resizePng(templateBuf, scale)
    } catch (e) {
      continue
    }
    let found = null
    try {
      found = findTemplateSingle(screenBuf, tplBuf, { ...opts, scales: undefined })
    } catch (e) {
      continue
    }
    if (!best || found.score > best.score) best = { ...found, scale }
  }
  if (!best) throw new Error('多尺度匹配失败：模板尺寸或缩放比例不可用')
  return best
}

function findTemplateSingle(screenBuf, templateBuf, opts = {}) {
  const dpr = opts.dpr || 1
  const S = toGray(decode(screenBuf))
  const T = toGray(decode(templateBuf))
  if (T.w > S.w || T.h > S.h) throw new Error('模板尺寸大于屏幕截图，无法匹配')

  // 粗搜：按可整除的最大比例降采样
  const maxFactor = Math.max(1, Math.floor(Math.min(S.w / T.w, S.h / T.h)))
  const f = Math.max(1, Math.min(opts.coarse || 4, maxFactor))
  let coarse
  if (f > 1) {
    const Sf = downscale(S, f)
    const Tf = downscale(T, f)
    coarse = nccSearch(Sf, Tf, 0, 0, Sf.w - Tf.w, Sf.h - Tf.h)
  } else {
    coarse = { x: 0, y: 0, score: -2 }
  }

  // 精搜：粗结果附近 ±2 个粗网格，回到原分辨率
  const cx = coarse.x * f
  const cy = coarse.y * f
  const win = Math.max(2, f * 2)
  const fine = nccSearch(
    S,
    T,
    cx - win,
    cy - win,
    Math.min(cx + win, S.w - T.w),
    Math.min(cy + win, S.h - T.h)
  )

  return {
    x: fine.x / dpr,
    y: fine.y / dpr,
    score: fine.score,
    w: T.w / dpr,
    h: T.h / dpr
  }
}

/**
 * 感知哈希 + 亮度统计，用于画面冻结 / 黑屏 / 白屏检测
 * @returns {{hash:string, mean:number, std:number}}
 */
function aHash(pngBuf) {
  const img = toGray(decode(pngBuf))
  const N = 16
  const cell = new Float32Array(N * N)
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const x0 = Math.floor((x * img.w) / N)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.w) / N))
      const y0 = Math.floor((y * img.h) / N)
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.h) / N))
      let sum = 0
      let cnt = 0
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          sum += img.g[yy * img.w + xx]
          cnt++
        }
      }
      cell[y * N + x] = cnt ? sum / cnt : 0
    }
  }

  let mean = 0
  for (let i = 0; i < cell.length; i++) mean += cell[i]
  mean /= cell.length
  let variance = 0
  for (let i = 0; i < cell.length; i++) variance += (cell[i] - mean) * (cell[i] - mean)
  variance /= cell.length

  let hash = ''
  for (let i = 0; i < cell.length; i += 4) {
    let nib = 0
    for (let b = 0; b < 4; b++) nib = (nib << 1) | (cell[i + b] > mean ? 1 : 0)
    hash += nib.toString(16)
  }
  return { hash, mean, std: Math.sqrt(variance) }
}

// 等比缩小 PNG（用于把 dpr2 截图降到逻辑尺寸，减少返回体积）
function resizePng(buf, scale) {
  if (!scale || scale === 1) return buf
  const src = decode(buf)
  const w = Math.max(1, Math.round(src.width * scale))
  const h = Math.max(1, Math.round(src.height * scale))
  const dst = new PNG({ width: w, height: h })
  const sx = src.width / w
  const sy = src.height / h
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let cnt = 0
      const x0 = Math.floor(x * sx)
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx))
      const y0 = Math.floor(y * sy)
      const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy))
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * src.width + xx) * 4
          r += src.data[i]
          g += src.data[i + 1]
          b += src.data[i + 2]
          a += src.data[i + 3]
          cnt++
        }
      }
      const o = (y * w + x) * 4
      dst.data[o] = Math.round(r / cnt)
      dst.data[o + 1] = Math.round(g / cnt)
      dst.data[o + 2] = Math.round(b / cnt)
      dst.data[o + 3] = Math.round(a / cnt)
    }
  }
  return PNG.sync.write(dst)
}

// 长截图拼接：把多张分段 PNG 拼成一张。纵向取最大宽度（窄图补透明），横向取最大高度；
// overlap 是相邻两段的重叠像素（滚动截图时按视口步长与实际滚动量的差值预留），拼接时裁掉后一段开头的 overlap 行/列。
function stitchPngs(buffers, { direction = 'vertical', overlap = 0 } = {}) {
  if (!Array.isArray(buffers) || !buffers.length) throw new Error('没有可拼接的图片')
  const pngs = buffers.map(decode)
  const ov = Math.max(0, Math.min(Number(overlap) || 0, Math.min(...pngs.map((p) => (direction === 'vertical' ? p.height : p.width))) - 1))
  if (direction === 'horizontal') {
    const h = Math.max(...pngs.map((p) => p.height))
    const w = pngs.reduce((n, p) => n + p.width, 0) - ov * (pngs.length - 1)
    const out = new PNG({ width: w, height: h })
    let x = 0
    for (let k = 0; k < pngs.length; k++) {
      const p = pngs[k]
      const off = k === 0 ? 0 : ov
      for (let y = 0; y < p.height; y++) {
        p.data.copy(out.data, (y * w + x) * 4, (y * p.width + off) * 4, (y * p.width + p.width) * 4)
      }
      x += p.width - off
    }
    return PNG.sync.write(out)
  }
  const w = Math.max(...pngs.map((p) => p.width))
  const h = pngs.reduce((n, p) => n + p.height, 0) - ov * (pngs.length - 1)
  const out = new PNG({ width: w, height: h })
  let y = 0
  for (let k = 0; k < pngs.length; k++) {
    const p = pngs[k]
    const off = k === 0 ? 0 : ov
    for (let r = off; r < p.height; r++) {
      p.data.copy(out.data, (y * w) * 4, (r * p.width) * 4, (r * p.width + p.width) * 4)
      y++
    }
  }
  return PNG.sync.write(out)
}

module.exports = { decode, toGray, downscale, nccSearch, findTemplate, aHash, resizePng, stitchPngs }
