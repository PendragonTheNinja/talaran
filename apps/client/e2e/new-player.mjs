/**
 * The new player's first minutes, in a real browser (Nathan, 2026-11-30).
 * Run it after the wipe (on a copy, or on the box behind staff-only mode with
 * a staff account's help) and before every launch-sized deploy:
 *
 *   node e2e/new-player.mjs                       # the dev client on :5173
 *   WALKTHROUGH_URL=https://talaran.net node e2e/new-player.mjs
 *
 * Needs Playwright with Chromium (npx -y playwright@1 install chromium once).
 * It makes two new accounts (one on a desktop screen, one on a phone screen)
 * and walks each through: the home page, registering, the welcome, Quank's
 * first talk, the empty pack, world chat, the Manual, Settings (the
 * bot check's wait), the Quests menu, logging out, and logging back in.
 *
 * It fails on any page error, any server error (a 5xx), and any step that
 * does not appear, and saves a screenshot of every step in e2e/out/. The
 * accounts it makes are named Walk<number>; delete them afterwards on a live
 * server (Admin > Players).
 */
import { createRequire } from 'module'
// Loaded the CommonJS way, which finds a local install or one on NODE_PATH
// (NODE_PATH=$(npm root -g) for a global install).
const { chromium, devices } = createRequire(import.meta.url)('playwright')
import fs from 'fs'

const BASE = process.env.WALKTHROUGH_URL || 'http://localhost:5173'
const OUT = new URL('./out/', import.meta.url).pathname
fs.mkdirSync(OUT, { recursive: true })

const problems = []
let step = 0

async function walk(label, contextOptions) {
    const browser = await chromium.launch()
    const context = await browser.newContext(contextOptions)
    const page = await context.newPage()
    const name = `Walk${Date.now().toString().slice(-7)}${label === 'phone' ? 'p' : 'd'}`
    const password = 'walkthrough-password-1'
    page.on('pageerror', e => problems.push(`[${label}] page error: ${e.message}`))
    page.on('response', r => { if (r.status() >= 500) problems.push(`[${label}] ${r.status()} from ${r.url()}`) })
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`[${label}] console: ${m.text().slice(0, 200)}`) })

    const shot = async (what) => { step++; await page.screenshot({ path: `${OUT}${String(step).padStart(2, '0')}-${label}-${what}.png` }) }
    const expect = async (what, fn, ms = 10_000) => {
        try { await fn(ms); console.log(`  ok   ${what}`) }
        catch (e) { problems.push(`[${label}] ${what}: ${String(e.message ?? e).split('\n')[0]}`); console.log(`  FAIL ${what}`); await shot(`fail-${what.replace(/\W+/g, '-')}`) }
    }

    const phone = label === 'phone'
    /** Open something from the top bar (desktop) or the ☰ menu (phone). */
    const openMenu = async (item, ms) => {
        if (phone) {
            await page.locator('.mobile-menu-btn').first().click({ timeout: ms })
            await page.locator('.mobile-menu-item', { hasText: item }).first().click({ timeout: ms })
        } else if (item === 'Settings') {
            await page.getByRole('button', { name: /⚙/ }).first().click({ timeout: ms })
        } else if (item === 'Quests') {
            await page.getByText(/^quests$/i).first().click({ timeout: ms })
        } else {
            await page.getByRole('button', { name: new RegExp(`^${item}$`, 'i') }).first().click({ timeout: ms })
        }
    }

    console.log(`\n${label}: ${name}`)
    await page.goto(BASE)
    await shot('home')
    await expect('the home page offers to create a character', ms => page.getByRole('button', { name: /create a character/i }).first().click({ timeout: ms }))
    await expect('register form', async ms => {
        await page.getByPlaceholder('Your character name').fill(name, { timeout: ms })
        await page.getByPlaceholder('your@email.com').fill(`${name.toLowerCase()}@example.com`)
        await page.getByPlaceholder('••••••••').fill(password)
        await page.locator('.rules-agree input').check()
    })
    await shot('register')
    await expect('creating the character lands in the game', async ms => {
        await page.getByRole('button', { name: /^create character$/i }).click({ timeout: ms })
        await page.waitForURL(/\/game/, { timeout: ms })
    })
    await expect('the welcome appears and points to Quank', async ms => {
        await page.getByRole('button', { name: /find quank/i }).click({ timeout: ms })
    }, 15_000)
    await page.waitForTimeout(1500)
    await shot('game')

    await expect('the pack starts empty (Quank hands out the first tools)', async () => {
        if (label === 'phone') return   // the phone keeps the pack in a tab; checked on desktop
        const tools = await page.locator('img[alt="Ambren Hatchet"], img[alt="Ambren Pickaxe"], img[alt="Novice\'s Pony"]').count()
        if (tools) throw new Error(`a new character carries ${tools} starter item(s)`)
    })

    await expect('Quank stands in Players Here and talks', async ms => {
        if (phone) await page.locator('.location-tab', { hasText: 'People' }).first().click({ timeout: ms })
        await page.getByText('Quank', { exact: true }).first().click({ timeout: ms })
        await page.locator('.npc-dialogue .npc-text').first().waitFor({ timeout: ms })
    })
    await shot('quank')
    // Take the first choice each time, as a new player usually does, until he has nothing more to say.
    for (let i = 0; i < 6; i++) {
        const option = page.locator('.npc-dialogue .npc-options button').first()
        if (!(await option.isVisible().catch(() => false))) break
        await option.click()
        await page.waitForTimeout(700)
    }
    await shot('quank-after')
    await page.keyboard.press('Escape')
    const close = page.locator('.npc-dialogue .modal-close-btn')
    if (await close.isVisible().catch(() => false)) await close.click()

    await expect('world chat sends a line', async ms => {
        if (phone) await page.locator('.mobile-nav-btn', { hasText: 'Chat' }).first().click({ timeout: ms })
        const input = page.locator('input.chat-input[placeholder*="Type a message"], textarea.chat-input[placeholder*="Type a message"]').first()
        await input.fill(`Hello from the walkthrough (${label})`, { timeout: ms })
        await input.press('Enter')
        await page.getByText(`Hello from the walkthrough (${label})`).first().waitFor({ timeout: ms })
    })

    await expect('the Manual opens', async ms => {
        await openMenu('Manual', ms)
        await page.getByText(/how actions work|getting started/i).first().waitFor({ timeout: ms })
    })
    await shot('manual')
    await page.keyboard.press('Escape')
    await page.locator('.modal-close-btn').first().click().catch(() => {})

    await expect('Settings shows the bot check wait of 30 minutes', async ms => {
        await openMenu('Settings', ms)
        await page.locator('.settings-tabs button', { hasText: 'Combat' }).first().click({ timeout: ms })
        await page.getByText(/wait between bot checks is 30 minutes/i).first().waitFor({ timeout: ms })
    })
    await shot('settings')
    await page.keyboard.press('Escape')
    await page.locator('.modal-close-btn').first().click().catch(() => {})

    await expect('the Quests menu shows what Quank asked', async ms => {
        await openMenu('Quests', ms)
        // Quank's first errand is a tutorial; the Quests menu names it.
        await page.getByText(/a word from quank/i).last().waitFor({ timeout: ms })
    })
    await shot('quests')
    await page.keyboard.press('Escape')
    await page.locator('.modal-close-btn').first().click().catch(() => {})

    await expect('logging out goes home', async ms => {
        await openMenu('Log Out', ms)
        await page.waitForURL(u => !/\/game/.test(u.toString()), { timeout: ms })
    })
    await expect('logging back in returns to the game', async ms => {
        await page.goto(BASE)
        await page.getByRole('button', { name: /^play$/i }).first().click({ timeout: ms }).catch(() => {})
        await page.getByRole('button', { name: /^log in$/i }).first().click({ timeout: ms })
        await page.getByPlaceholder('Your character name').fill(name)
        await page.getByPlaceholder('••••••••').fill(password)
        await page.getByRole('button', { name: /enter talaran/i }).click()
        await page.waitForURL(/\/game/, { timeout: ms })
    })
    await page.waitForTimeout(1500)
    await shot('back')
    await browser.close()
}

await walk('desktop', { viewport: { width: 1400, height: 900 } })
await walk('phone', { ...devices['iPhone 13'] })

console.log('')
if (problems.length) {
    console.log(`${problems.length} problem(s):`)
    for (const p of problems) console.log(`  - ${p}`)
    console.log(`Screenshots: ${OUT}`)
    process.exit(1)
}
console.log(`The new player's first minutes went cleanly. Screenshots: ${OUT}`)
