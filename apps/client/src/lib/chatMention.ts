import { useSyncExternalStore } from 'react'

// A chat line that says the reader's name (Nathan, 2026-12-03): marked in the
// chat box, and the bell's "Someone says your name" moment (lib/bell.ts) rings
// for it. Whole words only, any case: "Tom" is not found in "tomato". Whether
// lines are marked is a switch in Settings > Chat, kept on this device.

const KEY = 'talaran-chat-highlight-name'

function escape(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Whether `text` names `name` as a whole word. */
export function mentions(text: string, name: string | null | undefined): boolean {
    if (!name || name.length < 2) return false
    return new RegExp(`(^|[^\\p{L}\\p{N}_])${escape(name)}($|[^\\p{L}\\p{N}_])`, 'iu').test(text)
}

let on = (() => { try { return localStorage.getItem(KEY) !== 'off' } catch { return true } })()
const listeners = new Set<() => void>()

export function highlightNameOn(): boolean { return on }

export function setHighlightName(next: boolean) {
    on = next
    try { localStorage.setItem(KEY, next ? 'on' : 'off') } catch { /* private mode: this visit only */ }
    listeners.forEach(l => l())
}

export function useHighlightName(): boolean {
    return useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => on)
}
