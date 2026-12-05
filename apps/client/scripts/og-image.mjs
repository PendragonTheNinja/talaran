// Draws public/images/og-image.png, the picture a shared link shows (Open Graph,
// index.html). 1200x630. Run from apps/client: node scripts/og-image.mjs [out.png] [width height]
// Another size keeps the 1200-wide layout and scales it (Google Play's feature
// graphic: OG_FOOT='Sixteen skills · Two islands · talaran.net' node scripts/og-image.mjs
// ../android/store/feature-graphic.png 1024 500).
// A tilted wall of the game's own item icons with the name over a dark middle
// (Nathan chose it for 1.0, 2026-12-05). The icons are drawn from a fixed seed,
// so a rerun gives the same wall until items are added; change SEED for another.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
// Loaded the CommonJS way, as e2e/new-player.mjs does: a local install or one on
// NODE_PATH (NODE_PATH=$(npm root -g) for a global install).
const { chromium } = createRequire(import.meta.url)('playwright')

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public')
const url = (p) => 'file://' + path.join(root, p)

const KICKER = 'Version 1.0 · Taiar &amp; Antura'
const LINE = 'Hundreds of things to gather, make, trade, and keep.'
// OG_FOOT replaces the last line (Play's graphic must not say "No download").
const FOOT = process.env.OG_FOOT || 'Sixteen skills · No download · talaran.net'
const SEED = 7

// The wall is wider and taller than the picture, so the tilt leaves no bare corner.
const COLS = 23
const ROWS = 13
const TILE = 62
const GAP = 4

const items = fs.readdirSync(path.join(root, 'images', 'items')).filter((f) => f.endsWith('.png')).sort()
let seed = SEED
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const wall = [...items]
for (let i = wall.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [wall[i], wall[j]] = [wall[j], wall[i]]
}
while (wall.length < COLS * ROWS) wall.push(...wall)
const wallW = COLS * TILE + (COLS - 1) * GAP
const wallH = ROWS * TILE + (ROWS - 1) * GAP

const OUT_W = Number(process.argv[3]) || 1200
const OUT_H = Number(process.argv[4]) || 630
const PAGE_H = Math.round(1200 * OUT_H / OUT_W)

const html = `<!doctype html><html><head><style>
@font-face { font-family: Dumbledor; src: url('${url('fonts/dum1.ttf')}'); }
@font-face { font-family: Garamond; src: url('${url('fonts/EBGaramond-Regular.ttf')}'); }
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: ${PAGE_H}px; background: #0c0a08; overflow: hidden; position: relative; }
.wall { position: absolute; left: ${600 - wallW / 2}px; top: ${PAGE_H / 2 - wallH / 2}px; display: grid;
  grid-template-columns: repeat(${COLS}, ${TILE}px); gap: ${GAP}px; transform: rotate(-4deg); }
.wall img { width: ${TILE}px; height: ${TILE}px; border-radius: 4px; background: #1a1510; opacity: .9; }
.veil { position: absolute; inset: 0; background: radial-gradient(ellipse 52% 58% at center,
  rgba(12,10,8,.96) 55%, rgba(12,10,8,.55) 80%, rgba(12,10,8,.35) 100%); }
.text { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
.kicker { font-family: Dumbledor; color: #c4a25a; font-size: 21px; letter-spacing: .18em; text-transform: uppercase; }
h1 { font-family: Dumbledor; font-weight: normal; color: #e8b547; font-size: 140px; line-height: 1; margin: 14px 0 10px;
  text-shadow: 0 0 34px rgba(232,181,71,.28); }
.line { font-family: Garamond; color: #ecdcb8; font-size: 33px; }
.foot { font-family: Dumbledor; color: #c4a25a; font-size: 22px; letter-spacing: .1em; text-transform: uppercase; margin-top: 24px; }
</style></head><body>
<div class="wall">${wall.slice(0, COLS * ROWS).map((f) => `<img src="${url('images/items/' + f)}">`).join('')}</div>
<div class="veil"></div>
<div class="text"><div class="kicker">${KICKER}</div><h1>Talaran</h1><div class="line">${LINE}</div><div class="foot">${FOOT}</div></div>
</body></html>`

const out = process.argv[2] || path.join(root, 'images', 'og-image.png')
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: PAGE_H }, deviceScaleFactor: OUT_W / 1200 })
// Loaded from a file, not setContent: about:blank may not read file:// pictures.
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'og-')), 'og.html')
fs.writeFileSync(tmp, html)
await page.goto('file://' + tmp, { waitUntil: 'load' })
await page.evaluate(() => document.fonts.ready)
await page.screenshot({ path: out })
await browser.close()
fs.rmSync(path.dirname(tmp), { recursive: true })
console.log('wrote', out)
