/**
 * A random token this browser keeps, sent with logins, registrations, guest
 * starts, claims, and the game connection (server services/connections.ts),
 * so staff can see which accounts are played from one device. Logging out
 * keeps it. A private window or cleared storage makes a new one, so it is a
 * signal, never proof.
 */
const KEY = 'talaran_device'
const PATTERN = /^[A-Za-z0-9-]{8,64}$/

export const DEVICE_HEADER = 'X-Talaran-Device'

function fresh(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

/** For a browser that refuses storage: this page's own, so an account can still be made. */
let pageOnly: string | null = null

export function deviceId(): string {
    try {
        let id = localStorage.getItem(KEY)
        if (!id || !PATTERN.test(id)) {
            id = fresh()
            localStorage.setItem(KEY, id)
        }
        return id
    } catch {
        pageOnly ??= fresh()
        return pageOnly
    }
}

/** The header to send with an auth request. */
export function deviceHeaders(): Record<string, string> {
    const id = deviceId()
    return id ? { [DEVICE_HEADER]: id } : {}
}
