import { useSyncExternalStore } from 'react'
import { apiFetch } from './api'
import { getSocket, SOCKET_RESYNC_EVENT } from './socket'

// Friends (server services/friends.ts), held once for the whole page: the
// Friends tab lists them, a profile asks or accepts, and the tab's mark counts
// requests waiting. The server pushes `friends_changed` to both players on
// every change; the list is read again on it, and on every reconnect.

export interface Friend {
    id: number
    username: string
    kind: 'friend' | 'incoming' | 'outgoing'
    online: boolean
    place: string | null
    island: string | null
    since: string
}

/** Open the chat box with a whisper started to this name (GameLayout listens). */
export const WHISPER_TO_EVENT = 'talaran:whisper-to'
/** Open this player's profile (GameLayout listens). */
export const OPEN_PROFILE_EVENT = 'talaran:open-profile'

interface State { list: Friend[]; loaded: boolean; incoming: number }

let state: State = { list: [], loaded: false, incoming: 0 }
const listeners = new Set<() => void>()
let loading: Promise<void> | null = null
let watching = false

function set(list: Friend[]) {
    state = { list, loaded: true, incoming: list.filter(f => f.kind === 'incoming').length }
    listeners.forEach(l => l())
}

export function loadFriends(force = false): Promise<void> {
    watch()
    if (state.loaded && !force) return Promise.resolve()
    if (!loading || force) {
        loading = apiFetch<{ friends: Friend[] }>('/api/friends')
            .then(d => set(d.friends))
            .catch(() => { /* not signed in, or offline */ })
            .finally(() => { loading = null })
    }
    return loading
}

/** Listen for changes once the socket exists; it is made after the page mounts. */
function watch() {
    if (watching) return
    watching = true
    const reload = () => { loadFriends(true) }
    window.addEventListener(SOCKET_RESYNC_EVENT, reload)
    const timer = setInterval(() => {
        const socket = getSocket()
        if (!socket) return
        clearInterval(timer)
        socket.on('friends_changed', reload)
    }, 500)
}

async function act(path: string, method: string, body?: unknown): Promise<string | null> {
    const d = await apiFetch<{ message?: string }>(path, { method, body: body ? JSON.stringify(body) : undefined })
    await loadFriends(true)
    return d.message ?? null
}

export const askFriend = (target: { playerId?: number; username?: string }) => act('/api/friends/request', 'POST', target)
export const acceptFriend = (playerId: number) => act('/api/friends/accept', 'POST', { playerId })
/** Decline a request, cancel your own, or remove a friend. */
export const endFriend = (playerId: number) => act(`/api/friends/${playerId}`, 'DELETE')

function subscribe(l: () => void) {
    listeners.add(l)
    return () => { listeners.delete(l) }
}

export function useFriends(): State {
    return useSyncExternalStore(subscribe, () => state)
}
