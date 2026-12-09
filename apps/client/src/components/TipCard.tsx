import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import { onSocket, SOCKET_RESYNC_EVENT } from '../lib/socket'
import './CrierNotice.css'

/**
 * One-time tips (server services/tips.ts; The_Bubbleman, forum 2026-12-09):
 * the first time a player meets something the Manual explains, a card says it,
 * pinned to the scene like the Crier's notice and waiting behind it. Each is
 * shown once ever: read on load and on every reconnect, pushed as `tip` when
 * its moment comes, and put away on every device. "No more tips" turns them
 * off (also Settings > Game Options).
 */

interface Tip { key: string; title: string; body: string }

export default function TipCard() {
    const [tips, setTips] = useState<Tip[]>([])

    const load = useCallback(() => {
        apiFetch<{ on: boolean; tips: Tip[] }>('/api/tips').then(d => setTips(d.tips)).catch(() => { /* nothing to show */ })
    }, [])
    useEffect(() => {
        load()
        window.addEventListener(SOCKET_RESYNC_EVENT, load)
        return () => window.removeEventListener(SOCKET_RESYNC_EVENT, load)
    }, [load])
    useEffect(() => onSocket('tip', (t: Tip) => {
        setTips(list => list.some(x => x.key === t.key) ? list : [...list, t])
    }), [])

    const tip = tips[0]
    if (!tip) return null

    const gotIt = () => {
        setTips(list => list.slice(1))
        apiFetch('/api/tips/seen', { method: 'POST', body: JSON.stringify({ key: tip.key }) }).catch(() => { /* shown again next time */ })
    }
    const noMore = () => {
        setTips([])
        apiFetch('/api/tips/switch', { method: 'POST', body: JSON.stringify({ on: false }) }).catch(() => { /* shown again next time */ })
    }

    return (
        <div className="crier-notice crier-card tip-card" role="dialog" aria-label={`Tip: ${tip.title}`}>
            <div className="crier-head">
                <span className="crier-kicker">Tip · {tip.title}</span>
                <button className="crier-x" onClick={gotIt} aria-label="Close">×</button>
            </div>
            <div className="crier-body">
                <p className="away-note-line">{tip.body}</p>
            </div>
            <div className="away-note-actions tip-card-actions">
                <button className="btn" onClick={noMore}>No more tips</button>
                <button className="btn btn-gold" onClick={gotIt}>Got it</button>
            </div>
        </div>
    )
}
