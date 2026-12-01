import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import ErrorLine from './ErrorLine'

// The admin panel's Islet Names tab: names players have put to the Harbor
// Council, to let stand or turn down (server services/isletNames.ts,
// routes/adminIsletNames.ts). A name let stand goes on the islet's ballot; when
// three stand, the Town Crier puts them to every player, and the vote names the
// islet for good. Turning one down frees its place for the next to land.

interface Proposal {
    id: number; name: string; note: string | null; status: 'pending' | 'approved' | 'rejected' | 'chosen' | 'lost'; reason: string | null
    created_at: string; decided_at: string | null; islet: string; island: string; player: string; decided_by: string | null
}
interface Named { islet: string; island: string; name: string; named_by: string | null; named_at: string }
interface Ballot { id: number; islet: string; island: string; closes_at: string | null; closed_at: string | null }

const when = (t: string | null) => (t ? new Date(t).toLocaleString() : '')

function Waiting({ p, onDone }: { p: Proposal; onDone: () => void }) {
    const [reason, setReason] = useState('')
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState<string | null>(null)
    const decide = async (approve: boolean) => {
        setBusy(true); setErr(null)
        try {
            await apiFetch(`/api/admin/islet-names/${p.id}/decide`, { method: 'POST', body: JSON.stringify({ approve, reason }) })
            onDone()
        } catch (e) {
            setErr((e as Error).message || 'Could not decide.')
        } finally {
            setBusy(false)
        }
    }
    return (
        <div className="aq-stage">
            <p><strong>{p.name}</strong> for {p.islet} ({p.island}), from {p.player}, {when(p.created_at)}</p>
            {p.note && <p className="aq-note">"{p.note}"</p>}
            <input className="aq-input" placeholder="A word to the player (optional; shown if turned down)" value={reason} onChange={e => setReason(e.target.value)} />
            <div className="aq-field-row">
                <button className="btn btn-gold" disabled={busy} onClick={() => decide(true)}>Let it stand</button>
                <button className="btn" disabled={busy} onClick={() => decide(false)}>Turn it down</button>
            </div>
            <ErrorLine message={err} className="aq-error" />
        </div>
    )
}

export default function AdminIsletNames() {
    const [data, setData] = useState<{ proposals: Proposal[]; named: Named[]; ballots: Ballot[]; namesPerBallot: number } | null>(null)
    const [error, setError] = useState<string | null>(null)

    const load = useCallback(() => {
        apiFetch<{ proposals: Proposal[]; named: Named[]; ballots: Ballot[]; namesPerBallot: number }>('/api/admin/islet-names')
            .then(setData)
            .catch(e => setError((e as Error).message || 'Could not load.'))
    }, [])
    useEffect(() => { load() }, [load])

    if (error) return <ErrorLine message={error} className="aq-error" />
    if (!data) return <p className="aq-note">Loading…</p>
    const waiting = data.proposals.filter(p => p.status === 'pending')
    const standing = data.proposals.filter(p => p.status === 'approved')
    const decided = data.proposals.filter(p => p.status !== 'pending' && p.status !== 'approved')
    const ICON: Record<string, string> = { chosen: '🏆', lost: '➖', rejected: '❌' }

    return (
        <div className="aq-editor">
            <div className="admin-action-card">
                <p className="admin-section-title">🏝️ Waiting for the council ({waiting.length})</p>
                {waiting.length === 0 && <p className="aq-note">No names are waiting.</p>}
                {waiting.map(p => <Waiting key={p.id} p={p} onDone={load} />)}
            </div>
            <div className="admin-action-card">
                <p className="admin-section-title">🗳️ Standing for a vote ({standing.length})</p>
                <p className="aq-note">Names let stand wait here until {data.namesPerBallot} stand for one islet; then the Town Crier opens the vote, for three days, to every player.</p>
                {standing.length === 0 && <p className="aq-note">None.</p>}
                {standing.map(p => <p key={p.id}>{p.name} for {p.islet} ({p.island}), from {p.player}</p>)}
                {data.ballots.map(b => (
                    <p key={b.id}>📣 The vote for {b.islet} ({b.island}) {b.closed_at ? 'has closed and is being counted' : `closes ${when(b.closes_at)}`}. <span className="aq-note">It is poll {b.id} on the Polls tab.</span></p>
                ))}
            </div>
            <div className="admin-action-card">
                <p className="admin-section-title">🗺️ Named islets ({data.named.length})</p>
                {data.named.length === 0 && <p className="aq-note">None yet.</p>}
                {data.named.map(n => (
                    <p key={`${n.island}-${n.islet}`}>{n.name} <span className="aq-note">(charted as {n.islet}, {n.island}; put by {n.named_by ?? 'someone gone'}, {when(n.named_at)})</span></p>
                ))}
                <p className="aq-note">Names chosen by vote are for good. The 1.0 wipe clears the alpha's, and 1.0's players name the islets afresh.</p>
            </div>
            <div className="admin-action-card">
                <p className="admin-section-title">📜 Decided</p>
                {decided.length === 0 && <p className="aq-note">Nothing yet.</p>}
                {decided.map(p => (
                    <p key={p.id}>
                        {ICON[p.status] ?? '❔'} {p.name} for {p.islet}, from {p.player}{p.status === 'chosen' ? ' (won the vote)' : p.status === 'lost' ? ' (lost the vote)' : ''}
                        <span className="aq-note"> · {p.decided_by ?? 'staff'}, {when(p.decided_at)}{p.reason ? ` · "${p.reason}"` : ''}</span>
                    </p>
                ))}
            </div>
        </div>
    )
}
