// Draws public/images/og-image.png, the picture a shared link shows (Open Graph,
// index.html). 1200x630. Run from apps/client: node scripts/og-image.mjs [out.png]
// Uses the game's own fonts, maps, and skill icons, so a new island or skill
// is a line here and a rerun, never a hand-made image.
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

const KICKER = 'Taiar &amp; Antura · Version 1.0'
const TAGLINE = 'A medieval skilling game that runs in a browser tab.'
const SUBLINE = 'Sixteen skills. Two islands. No download.'
const SKILLS = [
    'Woodcutting', 'Mining', 'Fishing', 'Foraging', 'Hunting', 'Farming', 'Husbandry', 'Wayfaring',
    'Carpentry', 'Smithing', 'Crafting', 'Cooking', 'Talar', 'Melee', 'Defense', 'Constitution',
]

const html = `<!doctype html><html><head><style>
@font-face { font-family: Dumbledor; src: url('${url('fonts/dum1.ttf')}'); }
@font-face { font-family: Garamond; src: url('${url('fonts/EBGaramond-Regular.ttf')}'); }
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; background: #0d0b08; overflow: hidden; position: relative; }
.map { position: absolute; border-radius: 50%; }
.taiar { width: 540px; height: 540px; left: 710px; top: -50px; z-index: 2;
  background: url('${url('images/maps/Taiar_Island.jpg')}') center/cover;
  -webkit-mask-image: radial-gradient(circle at 50% 50%, #000 42%, transparent 66%); }
.antura { width: 420px; height: 420px; left: 600px; top: 250px; z-index: 1;
  background: url('${url('images/maps/Antura.jpg')}') center/cover;
  -webkit-mask-image: radial-gradient(circle at 50% 50%, #000 40%, transparent 64%); }
.shade { position: absolute; inset: 0;
  z-index: 3; background: linear-gradient(90deg, #0d0b08 0%, #0d0b08 44%, rgba(13,11,8,.7) 51%, rgba(13,11,8,0) 60%); }
.text, .skills, .site { z-index: 4; }
.text { position: absolute; left: 76px; top: 92px; width: 640px; }
.kicker { font-family: Dumbledor; color: #b8964f; font-size: 17px; letter-spacing: .1em; text-transform: uppercase;
  padding-bottom: 14px; border-bottom: 1px solid #4a3b20; width: 430px; }
h1 { font-family: Dumbledor; font-weight: normal; color: #e8b547; font-size: 104px; line-height: 1; margin-top: 34px;
  text-shadow: 0 0 30px rgba(232,181,71,.18); }
.tag { font-family: Dumbledor; color: #efe3c4; font-size: 25px; margin-top: 26px; }
.sub { font-family: Garamond; color: #d8c69c; font-size: 27px; margin-top: 16px; }
.skills { position: absolute; left: 76px; top: 446px; display: grid; grid-template-columns: repeat(8, 50px); gap: 8px 10px; }
.skills img { width: 50px; height: 50px; border-radius: 4px; box-shadow: 0 2px 6px rgba(0,0,0,.6); }
.site { position: absolute; left: 76px; bottom: 26px; font-family: Garamond; color: #b8964f; font-size: 20px; }
</style></head><body>
<div class="map taiar"></div><div class="map antura"></div><div class="shade"></div>
<div class="text"><div class="kicker">${KICKER}</div><h1>Talaran</h1>
<div class="tag">${TAGLINE}</div><div class="sub">${SUBLINE}</div></div>
<div class="skills">${SKILLS.map((s) => `<img src="${url(`images/skills/${s}Skill.png`)}">`).join('')}</div>
<div class="site">talaran.net</div>
</body></html>`

const out = process.argv[2] || path.join(root, 'images', 'og-image.png')
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
// Loaded from a file, not setContent: about:blank may not read file:// pictures.
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'og-')), 'og.html')
fs.writeFileSync(tmp, html)
await page.goto('file://' + tmp, { waitUntil: 'load' })
await page.evaluate(() => document.fonts.ready)
await page.screenshot({ path: out })
await browser.close()
fs.rmSync(path.dirname(tmp), { recursive: true })
console.log('wrote', out)
