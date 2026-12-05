/**
 * How many rows of the pack show at once on a desktop (Nathan, 2026-12-05):
 * shorter leaves more room for what is under it, taller shows more without
 * scrolling. The grid scrolls past it either way. Kept on this device, like the
 * map pins (lib/mapPins.ts). A phone's pack fills its own tab and ignores it.
 */

export const PACK_ROWS_MIN = 3
export const PACK_ROWS_MAX = 10
export const PACK_ROWS_DEFAULT = 4

const STORAGE_KEY = 'talaran-pack-rows'
export const PACK_ROWS_EVENT = 'talaran:pack-rows'

export function packRows(): number {
    try {
        const n = Math.floor(Number(localStorage.getItem(STORAGE_KEY)))
        if (Number.isFinite(n) && n >= PACK_ROWS_MIN && n <= PACK_ROWS_MAX) return n
    } catch { /* private mode */ }
    return PACK_ROWS_DEFAULT
}

export function setPackRows(rows: number) {
    const n = Math.min(PACK_ROWS_MAX, Math.max(PACK_ROWS_MIN, Math.floor(rows)))
    try { localStorage.setItem(STORAGE_KEY, String(n)) } catch { /* private mode: this visit only */ }
    window.dispatchEvent(new CustomEvent(PACK_ROWS_EVENT, { detail: n }))
}
