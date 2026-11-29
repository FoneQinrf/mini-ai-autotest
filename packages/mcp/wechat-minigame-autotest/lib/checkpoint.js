// 命名截图检查点：把关键界面保存为黄金基线，后续按名字对比。
// 基线放在 artifacts/baselines/checkpoints/，索引文件记录尺寸、布局与创建时间。
const fs = require('fs')
const path = require('path')
const { decode } = require('./matcher')
const { diffPng } = require('./diff')

function dirOf(driver) {
  return path.join(driver.artifactsDir, 'baselines', 'checkpoints')
}

function indexFile(driver) {
  return path.join(dirOf(driver), 'index.json')
}

function loadIndex(driver) {
  try {
    const data = JSON.parse(fs.readFileSync(indexFile(driver), 'utf8'))
    return data && data.items ? data : { version: 1, items: {} }
  } catch (e) {
    return { version: 1, items: {} }
  }
}

function saveIndex(driver, idx) {
  fs.mkdirSync(dirOf(driver), { recursive: true })
  fs.writeFileSync(indexFile(driver), JSON.stringify(idx, null, 2))
}

function safeName(name) {
  const n = String(name || '')
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    .slice(0, 80)
  return n || 'checkpoint'
}

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

async function save(driver, name, opts = {}) {
  const n = safeName(name)
  const buf = await driver.screenshot({ clip: opts.clip })
  const png = decode(buf)
  const file = path.join(dirOf(driver), n + '.png')
  fs.mkdirSync(dirOf(driver), { recursive: true })
  fs.writeFileSync(file, buf)
  const layout = await driver.layout()
  const idx = loadIndex(driver)
  idx.items[n] = {
    name: n,
    file,
    at: new Date().toISOString(),
    width: png.width,
    height: png.height,
    layout: { gameW: layout.gameW, gameH: layout.gameH, dpr: layout.dpr },
    clip: opts.clip || null
  }
  saveIndex(driver, idx)
  return { saved: true, name: n, file, width: png.width, height: png.height, bytes: buf.length }
}

async function compare(driver, name, opts = {}) {
  const n = safeName(name)
  const idx = loadIndex(driver)
  const item = idx.items[n]
  if (!item) throw new Error('检查点不存在: ' + n + '（先用 action=save 创建）')
  const baseBuf = fs.readFileSync(item.file)
  const cur = await driver.screenshot({ clip: opts.clip || item.clip })
  const threshold = opts.threshold === undefined ? 24 : opts.threshold
  const ratioThreshold = opts.ratioThreshold === undefined ? 0.005 : opts.ratioThreshold
  const diff = diffPng(baseBuf, cur, threshold)
  let diffFile = null
  if (diff.diffBuffer) {
    diffFile = driver.saveArtifact(`diffs/checkpoint-diff-${n}-${stamp()}.png`, diff.diffBuffer)
  }
  const passed = !diff.sizeMismatch && diff.diffRatio <= ratioThreshold
  return {
    name: n,
    passed,
    baselineFile: item.file,
    baselineAt: item.at,
    ratioThreshold,
    threshold,
    ...diff,
    diffBuffer: undefined,
    diffFile
  }
}

function list(driver) {
  const idx = loadIndex(driver)
  const items = Object.values(idx.items || {}).sort((a, b) => String(b.at).localeCompare(String(a.at)))
  return { count: items.length, dir: dirOf(driver), items }
}

module.exports = { save, compare, list, safeName }
