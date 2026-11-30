import { getSocket } from './socket'

/**
 * How the page is being used, for staff (docs/anti-cheat-plan.md step 7;
 * Nathan, 2026-11-30). Only timing and counts, never which keys or what was
 * typed. Once a minute a summary goes to the server (services/inputTelemetry.ts
 * there), which adds it to the hour.
 *
 *   untrusted   clicks and keys a script made (event.isTrusted false)
 *   stillClicks mouse clicks with no movement since the last one
 *   sameSpot    clicks on the same thing at the same pixel as the last
 *   intervals   the gaps between clicks: a person's vary, a macro's barely do
 *
 * inputAgeMs() also rides on every request (lib/api.ts), so the server knows
 * whether a person's input came before what was asked.
 */

let lastInputAt: number | null = null
let lastClickAt: number | null = null
let lastSpot: { el: EventTarget | null; dx: number; dy: number } | null = null
let movesSinceClick = 0

const fresh = () => ({ clicks: 0, untrusted: 0, mouseClicks: 0, stillClicks: 0, sameSpot: 0, keys: 0, ivN: 0, ivSum: 0, ivSumSq: 0, ivMin: null as number | null })
let minute = fresh()

/** Milliseconds since the last real click or key on this page; -1 for none yet. */
export function inputAgeMs(): number {
    return lastInputAt === null ? -1 : Math.max(0, Date.now() - lastInputAt)
}

function onPointerDown(e: PointerEvent) {
    if (!e.isTrusted) { minute.untrusted++; return }
    const now = Date.now()
    lastInputAt = now
    minute.clicks++
    if (lastClickAt !== null) {
        const gap = now - lastClickAt
        if (gap > 0 && gap < 60_000) {
            minute.ivN++
            minute.ivSum += gap
            minute.ivSumSq += gap * gap
            minute.ivMin = minute.ivMin === null ? gap : Math.min(minute.ivMin, gap)
        }
    }
    lastClickAt = now
    if (e.pointerType === 'mouse') {
        minute.mouseClicks++
        if (movesSinceClick === 0) minute.stillClicks++
    }
    movesSinceClick = 0
    const el = e.target instanceof Element ? e.target : null
    if (el) {
        const r = el.getBoundingClientRect()
        const dx = Math.round(e.clientX - r.left)
        const dy = Math.round(e.clientY - r.top)
        if (lastSpot && lastSpot.el === el && lastSpot.dx === dx && lastSpot.dy === dy) minute.sameSpot++
        lastSpot = { el, dx, dy }
    }
}

function onSynthetic(e: Event) {
    if (!e.isTrusted) minute.untrusted++
}

function onKey(e: KeyboardEvent) {
    if (!e.isTrusted) { minute.untrusted++; return }
    lastInputAt = Date.now()
    minute.keys++
}

function onMove(e: PointerEvent) {
    if (e.isTrusted && e.pointerType === 'mouse') movesSinceClick++
}

function send() {
    const m = minute
    if (m.clicks === 0 && m.keys === 0 && m.untrusted === 0) return
    const s = getSocket()
    if (!s || !s.connected) return
    minute = fresh()
    s.emit('telemetry', m)
}

if (typeof document !== 'undefined') {
    const opts = { capture: true, passive: true } as const
    document.addEventListener('pointerdown', onPointerDown, opts)
    document.addEventListener('pointermove', onMove, opts)
    document.addEventListener('keydown', onKey, opts)
    // A script's click() or dispatchEvent fires click without a pointerdown.
    document.addEventListener('click', onSynthetic, opts)
    setInterval(send, 60_000)
}
