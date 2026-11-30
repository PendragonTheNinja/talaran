/** The countdown bar's shape and clock text (CountdownBar.tsx, AdminCountdown.tsx). */
export interface Countdown { id: number; message: string; endsAt: string; showMinutes: number }

/** "42:10" under an hour, "2 h 05 m" under a day, "3 d 4 h" beyond. */
export function formatLeft(ms: number): string {
    const s = Math.max(0, Math.ceil(ms / 1000))
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    const sec = s % 60
    if (h >= 24) return `${Math.floor(h / 24)} d ${h % 24} h`
    if (h > 0) return `${h} h ${String(m).padStart(2, '0')} m`
    return `${m}:${String(sec).padStart(2, '0')}`
}
