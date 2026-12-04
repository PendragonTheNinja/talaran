/**
 * The Island Map's place pins (IslandMap.tsx), on or off (Nathan,
 * 2026-12-04): some would rather see the painted map bare. Kept on this
 * device, like place pictures (lib/scenePictures.ts). With the pins off, the
 * map's List button still lists every place and sets off the same journeys.
 */

const STORAGE_KEY = 'talaran-map-pins'
export const MAP_PINS_EVENT = 'talaran:map-pins'

export function mapPinsOn(): boolean {
    try {
        return localStorage.getItem(STORAGE_KEY) !== 'off'
    } catch { return true }
}

export function setMapPins(on: boolean) {
    try { localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off') } catch { /* private mode: this visit only */ }
    window.dispatchEvent(new CustomEvent(MAP_PINS_EVENT, { detail: on }))
}
