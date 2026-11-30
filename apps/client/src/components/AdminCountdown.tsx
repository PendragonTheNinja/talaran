import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import type { Countdown } from '../lib/countdownBar'

/**
 * Admin > Players sidebar: set or clear the countdown bar (server
 * routes/countdown.ts). The moment is in this computer's own time zone.
 */
export default function AdminCountdown({ onDone }: { onDone: (msg: string | null, err: string | null) => void }) {
    const [live, setLive] = useState<Countdown | null>(null)
    const [message, setMessage] = useState('The alpha closes')
    const [endsAt, setEndsAt] = useState('')
    const [showMinutes, setShowMinutes] = useState('60')

    useEffect(() => {
        apiFetch<{ countdown: Countdown | null }>('/api/countdown').then(d => setLive(d.countdown)).catch(() => { /* none */ })
    }, [])

    const set = async () => {
        try {
            const d = await apiFetch<{ countdown: Countdown }>('/api/countdown', {
                method: 'POST',
                body: JSON.stringify({ message, endsAt: new Date(endsAt).toISOString(), showMinutes: Number(showMinutes) }),
            })
            setLive(d.countdown)
            onDone('Countdown set.', null)
        } catch (e) { onDone(null, (e as Error).message) }
    }
    const clear = async () => {
        try {
            await apiFetch('/api/countdown/clear', { method: 'POST' })
            setLive(null)
            onDone('Countdown cleared.', null)
        } catch (e) { onDone(null, (e as Error).message) }
    }

    return (
        <div className="admin-section">
            <p className="admin-section-title">⏳ Countdown Bar</p>
            {live && (
                <p className="muted-text" style={{ fontSize: '13px', margin: '0 0 6px' }}>
                    "{live.message}" at {new Date(live.endsAt).toLocaleString()}, shown for its last {live.showMinutes} minutes. Chat hears it at 30, 10, and 1 minute.
                </p>
            )}
            <input className="chat-input" style={{ width: '100%', fontSize: '14px' }} value={message} maxLength={120}
                onChange={e => setMessage(e.target.value)} placeholder="What is coming, e.g. The alpha closes" />
            <input className="chat-input" style={{ width: '100%', fontSize: '14px', marginTop: '6px' }} type="datetime-local"
                value={endsAt} onChange={e => setEndsAt(e.target.value)} />
            <label className="muted-text" style={{ fontSize: '13px', display: 'flex', gap: '6px', alignItems: 'center', marginTop: '6px' }}>
                Show for the last
                <input className="chat-input" style={{ width: '70px', fontSize: '14px' }} type="number" min={1}
                    value={showMinutes} onChange={e => setShowMinutes(e.target.value)} />
                minutes
            </label>
            <div style={{ display: 'flex', gap: '6px', marginTop: '6px' }}>
                <button className="btn btn-gold" style={{ flex: 1 }} disabled={!message.trim() || !endsAt} onClick={set}>Set</button>
                {live && <button className="btn" style={{ flex: 1 }} onClick={clear}>Clear</button>}
            </div>
        </div>
    )
}
