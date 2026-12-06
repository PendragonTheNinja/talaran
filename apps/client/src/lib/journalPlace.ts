/**
 * Where the player left their journal (JournalPanel.tsx; The_Bubbleman, forum
 * 2026-12-04): the note that was open, each note's Read or Write mode until the
 * player switches it, and the cursor and scroll inside it. Closing the journal
 * to look something up in the Manual or the forum used to throw all of it away.
 *
 * This device only, like the other remembered choices (lib/mapPins.ts): a
 * cursor position means nothing on another screen.
 */

const KEY = 'talaran-journal-place'

export type JournalMode = 'read' | 'write'

export interface JournalPlace {
    openId: number | null
    /** A note's mode, once the player has chosen one. */
    modes: Record<string, JournalMode>
    /** Where the cursor stood in a note's text. */
    caret: Record<string, number>
    /** How far a note's text box was scrolled, while writing. */
    writeScroll: Record<string, number>
    /** How far the note was scrolled, while reading. */
    readScroll: Record<string, number>
}

function empty(): JournalPlace {
    return { openId: null, modes: {}, caret: {}, writeScroll: {}, readScroll: {} }
}

export function loadJournalPlace(): JournalPlace {
    try {
        const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null')
        if (!raw || typeof raw !== 'object') return empty()
        return {
            openId: Number.isInteger(raw.openId) ? raw.openId : null,
            modes: raw.modes && typeof raw.modes === 'object' ? raw.modes : {},
            caret: raw.caret && typeof raw.caret === 'object' ? raw.caret : {},
            writeScroll: raw.writeScroll && typeof raw.writeScroll === 'object' ? raw.writeScroll : {},
            readScroll: raw.readScroll && typeof raw.readScroll === 'object' ? raw.readScroll : {},
        }
    } catch {
        return empty()
    }
}

export function saveJournalPlace(place: JournalPlace): void {
    try { localStorage.setItem(KEY, JSON.stringify(place)) } catch { /* private mode: the journal still works */ }
}

/** Forget a note that is gone, and any that no longer exist. */
export function pruneJournalPlace(place: JournalPlace, liveIds: number[]): JournalPlace {
    const keep = new Set(liveIds.map(String))
    const only = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([k]) => keep.has(k)))
    return {
        openId: place.openId !== null && keep.has(String(place.openId)) ? place.openId : null,
        modes: only(place.modes),
        caret: only(place.caret),
        writeScroll: only(place.writeScroll),
        readScroll: only(place.readScroll),
    }
}
