/**
 * Where the scene's log, bell, and bot check buttons stand (Nathan,
 * 2026-12-05): in a drawer at the bottom middle of the scene (the default),
 * or in its corners as they always stood, for players who would rather not
 * pull a drawer. Kept on this device, like the map pins (lib/mapPins.ts).
 */

export type SceneButtonsMode = 'drawer' | 'corners'

const STORAGE_KEY = 'talaran-scene-buttons'
export const SCENE_BUTTONS_EVENT = 'talaran:scene-buttons'

export function sceneButtonsMode(): SceneButtonsMode {
    try {
        return localStorage.getItem(STORAGE_KEY) === 'corners' ? 'corners' : 'drawer'
    } catch { return 'drawer' }
}

export function setSceneButtonsMode(mode: SceneButtonsMode) {
    try { localStorage.setItem(STORAGE_KEY, mode) } catch { /* private mode: this visit only */ }
    window.dispatchEvent(new CustomEvent(SCENE_BUTTONS_EVENT, { detail: mode }))
}
