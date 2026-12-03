import { useSyncExternalStore } from 'react'
import { apiFetch } from './api'

// The ignore list (server services/ignores.ts), held once for the whole page:
// the chat box hides ignored players' lines by sender id, a profile offers
// Ignore and Unignore, and Settings > Chat lists everyone ignored.

export interface IgnoredPlayer { id: number; username: string; since: string }

interface State { list: IgnoredPlayer[]; ids: Set<number>; loaded: boolean }

let state: State = { list: [], ids: new Set(), loaded: false }
const listeners = new Set<() => void>()
let loading: Promise<void> | null = null

function set(list: IgnoredPlayer[]) {
    state = { list, ids: new Set(list.map(p => p.id)), loaded: true }
    listeners.forEach(l => l())
}

/** Fetch the list once per page load (again with `force`). */
export function loadIgnores(force = false): Promise<void> {
    if (state.loaded && !force) return Promise.resolve()
    if (!loading || force) {
        loading = apiFetch<{ ignored: IgnoredPlayer[] }>('/api/ignores')
            .then(d => set(d.ignored))
            .catch(() => { /* not signed in, or offline: nothing hidden */ })
            .finally(() => { loading = null })
    }
    return loading
}

export async function ignorePlayer(target: { playerId?: number; username?: string }): Promise<IgnoredPlayer> {
    const d = await apiFetch<{ player: { id: number; username: string } }>('/api/ignores', { method: 'POST', body: JSON.stringify(target) })
    const added = { ...d.player, since: new Date().toISOString() }
    set([added, ...state.list.filter(p => p.id !== added.id)])
    return added
}

export async function unignorePlayer(id: number): Promise<void> {
    await apiFetch(`/api/ignores/${id}`, { method: 'DELETE' })
    set(state.list.filter(p => p.id !== id))
}

function subscribe(l: () => void) {
    listeners.add(l)
    return () => { listeners.delete(l) }
}

/** The list and a set of ids, kept current across the page. */
export function useIgnores(): State {
    return useSyncExternalStore(subscribe, () => state)
}
