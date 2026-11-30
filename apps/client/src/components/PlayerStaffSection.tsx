import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import ErrorLine from './ErrorLine'
import { describeAction, type StaffAction } from '../lib/staffActions'
import './AdminAntiCheat.css'

// On a player's admin page: trade hold, staff notes, reports about them,
// taking items back, and what staff have done to this account (server
// routes/adminStaff.ts). Keyed by player in AdminPanel.

interface Data {
    tradeHold: { since: string; reason: string | null } | null
    notes: { id: number; note: string; created_at: string; staff_name: string | null }[]
    log: StaffAction[]
    reports: { id: number; reasonText: string; reporter: string; note: string | null; status: string; outcome: string | null; created_at: string }[]
    noteMax: number
}

const when = (t: string) => new Date(t).toLocaleString()

export default function PlayerStaffSection({ playerId, isAdmin }: { playerId: number; isAdmin: boolean }) {
    const [data, setData] = useState<Data | null>(null)
    const [hidden, setHidden] = useState(false)
    const [note, setNote] = useState('')
    const [holdReason, setHoldReason] = useState('')
    const [items, setItems] = useState<{ id: number; name: string }[]>([])
    const [removal, setRemoval] = useState({ itemId: '', quantity: '', reason: '', tellThem: true })
    const [error, setError] = useState<string | null>(null)
    const [done, setDone] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)

    const load = useCallback(() => {
        apiFetch<Data>(`/api/admin/staff/player/${playerId}`).then(setData)
            .catch(e => { if ((e as { status?: number }).status === 403) setHidden(true); else setError(e.message) })
    }, [playerId])
    useEffect(() => { load() }, [load])
    useEffect(() => {
        if (isAdmin) apiFetch<{ items: { id: number; name: string }[] }>('/api/admin/items').then(d => setItems(d.items)).catch(() => { /* none */ })
    }, [isAdmin])

    const act = async (path: string, body: unknown, after?: (r: { message?: string }) => void) => {
        setBusy(true); setError(null); setDone(null)
        try { const r = await apiFetch<{ message?: string }>(path, { method: 'POST', body: JSON.stringify(body) }); after?.(r); load() }
        catch (e) { setError((e as Error).message) }
        finally { setBusy(false) }
    }

    if (hidden) return null
    if (!data) return error ? <ErrorLine message={error} className="aq-error" /> : null

    return (
        <div className="admin-section ac-investigation">
            <p className="admin-section-title">🗂 Staff</p>
            <ErrorLine message={error} className="aq-error" />
            {done && <p className="guild-success">{done}</p>}

            <div className="ac-block">
                <p className="ac-block-title">Trade hold</p>
                {data.tradeHold ? (
                    <>
                        <p>On since {when(data.tradeHold.since)}{data.tradeHold.reason ? `: ${data.tradeHold.reason}` : ''}. They can play, but cannot trade, sell, drop, give, or use a guild storehouse.</p>
                        <button className="btn ac-small-btn" disabled={busy} onClick={() => act('/api/admin/staff/trade-hold', { playerId, on: false })}>Lift the hold</button>
                    </>
                ) : (
                    <span className="ac-row-head">
                        <input className="aq-input" style={{ flex: 1 }} placeholder="Why (kept in the staff log)" value={holdReason} onChange={e => setHoldReason(e.target.value)} />
                        <button className="btn ac-small-btn" disabled={busy} onClick={() => act('/api/admin/staff/trade-hold', { playerId, on: true, reason: holdReason })}>Put on trade hold</button>
                    </span>
                )}
            </div>

            <div className="ac-block">
                <p className="ac-block-title">Notes ({data.notes.length})</p>
                {data.notes.map(n => (
                    <div key={n.id} className="ac-link">
                        <span>{n.note}</span>
                        <span className="muted-text ac-small">
                            {n.staff_name ?? 'staff'}, {when(n.created_at)}{' '}
                            <button className="ac-member" onClick={() => act(`/api/admin/staff/notes/${n.id}/delete`, {})}>Remove</button>
                        </span>
                    </div>
                ))}
                <textarea className="chat-input" rows={2} maxLength={data.noteMax} value={note} onChange={e => setNote(e.target.value)}
                    placeholder="A note other staff should see" style={{ width: '100%', boxSizing: 'border-box' }} />
                <button className="btn ac-small-btn" disabled={busy || !note.trim()} onClick={() => act('/api/admin/staff/notes', { playerId, note }, () => setNote(''))}>Add note</button>
            </div>

            {data.reports.length > 0 && (
                <div className="ac-block">
                    <p className="ac-block-title">Reports about them ({data.reports.length})</p>
                    {data.reports.map(r => (
                        <div key={r.id} className="ac-link">
                            <span><strong>{r.reasonText}</strong> from {r.reporter}, {when(r.created_at)}{r.note ? `: "${r.note}"` : ''}</span>
                            <span className="muted-text ac-small">{r.status === 'open' ? 'Open (Admin > Staff > Reports)' : `Closed${r.outcome ? `: ${r.outcome}` : ''}`}</span>
                        </div>
                    ))}
                </div>
            )}

            {isAdmin && (
                <div className="ac-block">
                    <p className="ac-block-title">Take items back</p>
                    <p className="muted-text ac-small">From their pack first, then storage. Worn items and shop shelves are left alone.</p>
                    <span className="ac-row-head">
                        <select className="chat-input" value={removal.itemId} onChange={e => setRemoval(r => ({ ...r, itemId: e.target.value }))}>
                            <option value="">Choose an item</option>
                            {items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                        </select>
                        <input className="chat-input" style={{ width: 90 }} type="number" min={1} placeholder="How many" value={removal.quantity}
                            onChange={e => setRemoval(r => ({ ...r, quantity: e.target.value }))} />
                    </span>
                    <input className="aq-input" placeholder="Why (required, kept in the staff log)" value={removal.reason} onChange={e => setRemoval(r => ({ ...r, reason: e.target.value }))} />
                    <label className="muted-text ac-small"><input type="checkbox" checked={removal.tellThem} onChange={e => setRemoval(r => ({ ...r, tellThem: e.target.checked }))} /> Tell them in a message</label>
                    <button className="btn btn-red ac-small-btn" disabled={busy || !removal.itemId || !removal.quantity || !removal.reason.trim()}
                        onClick={() => act('/api/admin/staff/remove-items', { playerId, itemId: Number(removal.itemId), quantity: Number(removal.quantity), reason: removal.reason, tellThem: removal.tellThem },
                            r => { setDone(r.message ?? null); setRemoval(x => ({ ...x, quantity: '', reason: '' })) })}>
                        Take back
                    </button>
                </div>
            )}

            <div className="ac-block">
                <p className="ac-block-title">What staff have done ({data.log.length})</p>
                {data.log.length === 0 && <p className="muted-text">Nothing yet.</p>}
                {data.log.length > 0 && (
                    <table className="ac-table"><tbody>
                        {data.log.map(a => <tr key={a.id}><td>{when(a.created_at)}</td><td>{a.staff_name ?? ''}</td><td className="ac-ua">{describeAction(a)}</td></tr>)}
                    </tbody></table>
                )}
            </div>
        </div>
    )
}
