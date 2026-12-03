// The game's own confirm and notice boxes, called like the browser's:
//
//     if (!(await askConfirm('Delete this post?'))) return
//     await tellPlayer('Copied into your palettes.')
//
// The browser's confirm() and alert() froze the tab, ignored the theme, and
// sat oddly on a phone (2026-12-03). These queue a box that ConfirmHost
// (components/ConfirmHost.tsx, mounted once in main.tsx) draws above every panel.

export interface Ask {
    kind: 'confirm' | 'notice'
    message: string
    title?: string
    confirmLabel?: string
    cancelLabel?: string
    resolve: (ok: boolean) => void
}

let queue: Ask[] = []
const listeners = new Set<() => void>()

function push(a: Ask) {
    queue = [...queue, a]
    listeners.forEach(l => l())
}

export function askConfirm(message: string, opts: { title?: string; confirmLabel?: string; cancelLabel?: string } = {}): Promise<boolean> {
    return new Promise(resolve => push({ kind: 'confirm', message, ...opts, resolve }))
}

export function tellPlayer(message: string, opts: { title?: string } = {}): Promise<void> {
    return new Promise(resolve => push({ kind: 'notice', message, ...opts, resolve: () => resolve() }))
}

/** For ConfirmHost (useSyncExternalStore). */
export function subscribeAsks(l: () => void): () => void {
    listeners.add(l)
    return () => { listeners.delete(l) }
}
export function currentAsk(): Ask | undefined { return queue[0] }
export function answerAsk(ok: boolean): void {
    const a = queue[0]
    if (!a) return
    queue = queue.slice(1)
    listeners.forEach(l => l())
    a.resolve(ok)
}
