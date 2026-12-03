import { useSyncExternalStore } from 'react'
import { onSocket } from './socket'

// XP this session (Nathan, 2026-12-03): every skill_xp_changed the server
// pushes (services/xp.ts) is added up here from the moment the page opens, so
// the Session tab of the log panel (SessionXp.tsx) can say what each skill
// earned, its pace an hour, and how long the next level is at that pace.
// Kept in this tab's sessionStorage, so a refresh keeps the count and closing
// the tab ends it. Reset starts it again.

export interface SkillSession {
    skill: string
    gained: number
    /** When this skill first earned anything this session (ms). */
    since: number
    level: number
    /** XP the next level still wants, as last told. */
    toNext: number
    levelsGained: number
}

interface State { startedAt: number; skills: SkillSession[] }

const KEY = 'talaran-session-xp'

function readState(): State {
    try {
        const raw = JSON.parse(sessionStorage.getItem(KEY) || 'null')
        if (raw && typeof raw.startedAt === 'number' && Array.isArray(raw.skills)) return raw
    } catch { /* a bad entry starts afresh */ }
    return { startedAt: Date.now(), skills: [] }
}

let state = readState()
const listeners = new Set<() => void>()

function commit(next: State) {
    state = next
    try { sessionStorage.setItem(KEY, JSON.stringify(state)) } catch { /* private mode: this page only */ }
    listeners.forEach(l => l())
}

function onXp(p: { skillName?: string; level?: number; toNext?: number; delta?: number; leveledUp?: boolean }) {
    const delta = Number(p.delta)
    // Staff corrections can be negative; only XP earned counts here.
    if (!p.skillName || !Number.isFinite(delta) || delta <= 0) return
    const now = Date.now()
    const found = state.skills.find(s => s.skill === p.skillName)
    const row: SkillSession = found
        ? { ...found, gained: found.gained + delta }
        : { skill: p.skillName, gained: delta, since: now, level: p.level ?? 1, toNext: 0, levelsGained: 0 }
    if (p.level) {
        if (found && p.level > found.level) row.levelsGained += p.level - found.level
        row.level = p.level
    }
    if (typeof p.toNext === 'number') row.toNext = p.toNext
    commit({ ...state, skills: [row, ...state.skills.filter(s => s.skill !== p.skillName)] })
}

let watching = false
/** Start counting: called once the game page mounts (GameLayout). */
export function watchSessionXp() {
    if (watching) return
    watching = true
    onSocket('skill_xp_changed', onXp)
}

export function resetSessionXp() {
    commit({ startedAt: Date.now(), skills: [] })
}

/** XP an hour for a skill, from its first gain this session; null until a few minutes have passed. */
export function paceOf(s: SkillSession, now = Date.now()): number | null {
    const hours = (now - s.since) / 3_600_000
    if (hours < 5 / 60) return null
    return s.gained / hours
}

export function useSessionXp(): State {
    return useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => state)
}
