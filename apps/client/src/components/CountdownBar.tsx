import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import { onSocket } from '../lib/socket'
import { formatLeft, type Countdown } from '../lib/countdownBar'
import './CountdownBar.css'

/**
 * The countdown at the top of the game (server services/countdown.ts): staff
 * set a message and a moment, and for its last stretch every page shows
 * "<message> in 42:10". Set, moved, or cleared live over the socket.
 */
export default function CountdownBar() {
    const [countdown, setCountdown] = useState<Countdown | null>(null)
    const [now, setNow] = useState(() => Date.now())

    useEffect(() => {
        apiFetch<{ countdown: Countdown | null }>('/api/countdown').then(d => setCountdown(d.countdown)).catch(() => { /* none shown */ })
        return onSocket('countdown_changed', ((d: { countdown: Countdown | null }) => setCountdown(d.countdown)) as never)
    }, [])

    useEffect(() => {
        if (!countdown) return
        const t = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(t)
    }, [countdown])

    if (!countdown) return null
    const ends = new Date(countdown.endsAt).getTime()
    const left = ends - now
    if (left <= 0 || left > countdown.showMinutes * 60_000) return null

    return (
        <div className={`countdown-bar ${left <= 60_000 ? 'countdown-bar-last' : ''}`} role="timer" aria-live="off">
            <span>{countdown.message} in <strong className="countdown-left">{formatLeft(left)}</strong></span>
        </div>
    )
}
