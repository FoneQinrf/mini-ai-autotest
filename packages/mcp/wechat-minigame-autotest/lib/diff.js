// 截图差异：供视觉回归、检查点对比复用。
// 返回差异比例、变化包围盒与可视化差异图；尺寸不一致时直接标记 sizeMismatch。
const { PNG } = require('pngjs')
const { decode } = require('./matcher')

function diffPng(aBuf, bBuf, threshold = 24) {
  const A = decode(aBuf)
  const B = decode(bBuf)
  if (A.width !== B.width || A.height !== B.height) {
    return {
      sizeMismatch: true,
      baseline: { width: A.width, height: A.height },
      current: { width: B.width, height: B.height }
    }
  }
  const w = A.width
  const h = A.height
  const out = new PNG({ width: w, height: h })
  let changed = 0
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const dr = Math.abs(A.data[i] - B.data[i])
      const dg = Math.abs(A.data[i + 1] - B.data[i + 1])
      const db = Math.abs(A.data[i + 2] - B.data[i + 2])
      const delta = Math.max(dr, dg, db)
      const hit = delta > threshold
      if (hit) {
        changed++
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
        out.data[i] = 255
        out.data[i + 1] = 64
        out.data[i + 2] = 64
        out.data[i + 3] = 255
      } else {
        const g = Math.round((A.data[i] + A.data[i + 1] + A.data[i + 2]) / 3)
        out.data[i] = g
        out.data[i + 1] = g
        out.data[i + 2] = g
        out.data[i + 3] = 128
      }
    }
  }
  return {
    sizeMismatch: false,
    width: w,
    height: h,
    threshold,
    changedPixels: changed,
    diffRatio: Math.round((changed / (w * h)) * 10000) / 10000,
    boundingBox: changed ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
    diffBuffer: PNG.sync.write(out)
  }
}

module.exports = { diffPng }
