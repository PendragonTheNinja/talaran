/**
 * Work pictures (Nathan, 2026-12-09): while a skill's work runs, a picture of
 * that work fills the scene behind the words, as the islets' landings do. One
 * picture for each kind of work, found by name:
 *
 *   /images/work/<Skill>/<Thing>.webp
 *
 * where <Thing> is what the game itself calls it, spaces to underscores and
 * apostrophes dropped (lib/scenePictures.ts's rule):
 *   Woodcutting  the tree node        Woodcutting/Lanai_Tree.webp
 *   Mining       the rock node        Mining/Granite_Rock.webp (Taiar), Mining/Granite.webp (Underway)
 *                the vein's ore       Mining/Ambren_Ore.webp
 *   Foraging     the habitat          Foraging/Sunlit_Meadow.webp
 *   Fishing      the place            Fishing/Luxmere.webp
 * and, failing that, /images/work/<Skill>.webp for the skill as a whole.
 * Work with no picture keeps the scene as it was, so pictures can arrive one
 * at a time and need no code.
 *
 * On or off per device, like the place pictures: a slow phone may want them off.
 */

const STORAGE_KEY = 'talaran-work-pictures'
export const WORK_PICTURES_EVENT = 'talaran:work-pictures'

export function workPicturesOn(): boolean {
    try {
        return localStorage.getItem(STORAGE_KEY) !== 'off'
    } catch { return true }
}

export function setWorkPictures(on: boolean) {
    try { localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off') } catch { /* private mode: this visit only */ }
    window.dispatchEvent(new CustomEvent(WORK_PICTURES_EVENT, { detail: on }))
}

/** The folder each kind of work's pictures live in, by action type. */
const SKILL_FOLDER: Record<string, string> = {
    woodcutting: 'Woodcutting',
    mining_rock: 'Mining',
    mining_vein: 'Mining',
    foraging: 'Foraging',
    fishing_rod: 'Fishing',
    fishing_net: 'Fishing',
}

function fileName(name: string): string {
    return name.trim().replace(/ /g, '_').replace(/'/g, '')
}

/**
 * The pictures that could stand behind this work, best first: the thing
 * worked, then the skill as a whole. Empty for work that has none.
 */
export function workPictureCandidates(actionType: string | null | undefined, thing: string | null | undefined): string[] {
    const folder = actionType ? SKILL_FOLDER[actionType] : undefined
    if (!folder) return []
    const out: string[] = []
    if (thing) out.push(`/images/work/${folder}/${fileName(thing)}.webp`)
    out.push(`/images/work/${folder}.webp`)
    return out
}
