// Crash reports to the server (POST /api/client-errors; server
// routes/clientErrors.ts), which logs each one and raises a staff alert once a
// day per distinct crash. Sent by the error boundaries (components/ErrorBoundary.tsx)
// and by the window's own error event for faults outside a render.
//
// Never through apiFetch: that answers a 401 by sending the browser home, and a
// crash report must never move the player. Signed-out pages send nothing.
//
// Unhandled promise rejections are NOT reported: an uncaught apiFetch refusal
// ("Not enough gold") lands there, and those are the server talking, not a
// crash. A render fault or a thrown error in our own code is.

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000'

/** At most this many reports a page load, so a loop of faults sends a handful, not thousands. */
const MAX_PER_LOAD = 5
const sent = new Set<string>()

export function reportClientError(error: unknown, where: string, componentStack?: string | null): void {
    try {
        const token = localStorage.getItem('talaran_token')
        if (!token) return
        const err = error instanceof Error ? error : new Error(String(error))
        const key = `${where}|${err.message}`
        if (sent.has(key) || sent.size >= MAX_PER_LOAD) return
        sent.add(key)
        fetch(`${BASE_URL}/api/client-errors`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
                message: err.message,
                stack: err.stack ?? '',
                componentStack: componentStack ?? '',
                where,
                path: window.location.pathname,
                build: typeof __TALARAN_BUILD__ === 'string' ? __TALARAN_BUILD__ : '',
            }),
            keepalive: true,
        }).catch(() => { })
    } catch {
        // A report that fails is dropped: it must never become a second fault.
    }
}

/** Faults outside a render (a click handler, a timer). Only our own scripts: an extension's errors are not ours to chase. */
export function watchWindowErrors(): void {
    window.addEventListener('error', (e: ErrorEvent) => {
        const msg = e.message || ''
        if (!e.error || msg.includes('ResizeObserver loop') || msg === 'Script error.') return
        if (e.filename && !e.filename.startsWith(window.location.origin)) return
        reportClientError(e.error, 'script')
    })
}
