import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import { SOCKET_RESYNC_EVENT } from '../lib/socket'
import { LootCardGrid, type LootEntry } from './LootLog'
import './CrierNotice.css'

/**
 * While you were away (server services/away.ts; Nathan, 2026-12-03): what the
 * work brought in while no page was open, and why it stopped, pinned to the top
 * of the scene like the Crier's notice until the player puts it away. Read on
 * load and on every reconnect.
 */

interface Note {
    from: string
    to: string
    actions: number
    stopReason: string | null
    stoppedAt: string | null
    gains: { kind: 'item' | 'xp' | 'gold'; name: string; amount: number }[]
}

function span(ms: number): string {
    const m = Math.max(1, Math.round(ms / 60_000))
    if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`
    const h = Math.floor(m / 60)
    return `${h} hour${h === 1 ? '' : 's'}${m % 60 ? ` ${m % 60} minutes` : ''}`
}

export default function AwayNote() {
    const [note, setNote] = useState<Note | null>(null)

    const load = useCallback(() => {
        apiFetch<{ note: Note | null }>('/api/away').then(d => setNote(d.note)).catch(() => { /* nothing to show */ })
    }, [])
    useEffect(() => {
        load()
        window.addEventListener(SOCKET_RESYNC_EVENT, load)
        return () => window.removeEventListener(SOCKET_RESYNC_EVENT, load)
    }, [load])

    if (!note) return null

    const dismiss = () => {
        setNote(null)
        apiFetch('/api/away', { method: 'DELETE' }).catch(() => { /* shown again next time */ })
    }

    const at = new Date(0).toISOString()
    const items: LootEntry[] = note.gains.filter(g => g.kind !== 'xp')
        .map(g => ({ kind: 'item', name: g.name, amount: g.amount, lastAt: at, value: null }))
    const xp: LootEntry[] = note.gains.filter(g => g.kind === 'xp')
        .map(g => ({ kind: 'xp', name: g.name, amount: g.amount, lastAt: at, value: null }))
    const lasted = new Date(note.to).getTime() - new Date(note.from).getTime()

    return (
        <div className="crier-notice crier-card away-note" role="dialog" aria-label="While you were away">
            <div className="crier-head">
                <span className="crier-kicker">While you were away</span>
                <button className="crier-x" onClick={dismiss} aria-label="Put it away">×</button>
            </div>
            <div className="crier-body">
                <p className="away-note-line">
                    {note.actions > 0
                        ? <>Your work ran on for {span(lasted)} and finished {note.actions.toLocaleString()} time{note.actions === 1 ? '' : 's'}.</>
                        : <>Nothing was finished while you were gone.</>}
                    {note.stopReason && <> {note.stopReason}</>}
                </p>
                {(items.length > 0 || xp.length > 0) && <LootCardGrid items={items} xp={xp} />}
            </div>
            <div className="away-note-actions">
                <button className="btn btn-gold" onClick={dismiss}>Put it away</button>
            </div>
        </div>
    )
}
