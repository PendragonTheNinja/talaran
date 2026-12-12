import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import ErrorLine from './ErrorLine'
import './IsletActions.css'
import { linkKind } from '../lib/locationLinks'

// What a player standing on an islet can do (server services/voyages.ts):
// sail on to another, while the voyage has landings left, or sail home; and,
// on an unnamed islet, put a name to the Harbor Council (services/isletNames.ts).
// The server decides; this only draws what it is sent.

export interface IsletNaming {
    islet: string
    givenName: string | null
    namedBy: string | null
    /** named: chosen by vote. ballot: with every player. full: three stand before the council. proposed: yours stands. yours: you may put one. */
    status: 'named' | 'ballot' | 'full' | 'proposed' | 'yours'
    yourName: string | null
    standing: number
    namesPerBallot: number
    ballotClosesAt: string | null
    nameMin: number
    nameMax: number
    noteMax: number
}

export interface NameNews { id: number; islet: string; name: string; status: 'approved' | 'rejected' | 'chosen' | 'lost'; reason: string | null }

export interface VoyageState {
    naming: IsletNaming | null
    nameNews: NameNews[]
    onIslet: boolean
    atPort: boolean
    voyage: { boat: string; home: string; landings: number; landingsLeft: number } | null
    islets: { found: boolean; name: string | null; standingName: string | null; kind: string | null; landings: number }[]
}

/** Word from the council on names this player put to them, until it is read. */
export function NameNewsLines({ news, onSeen }: { news: NameNews[]; onSeen: () => void }) {
    if (!news.length) return null
    return (
        <div className="muted-text">
            {news.map(n => (
                <p key={n.id}>
                    {n.status === 'chosen'
                        ? `The vote went your way: ${n.islet} is now ${n.name} on the charts.`
                        : n.status === 'lost'
                            ? `The vote for ${n.islet} went to another name. "${n.name}" was a good try.`
                            : n.status === 'approved'
                                ? `The Harbor Council let "${n.name}" stand for ${n.islet}. When the other names are in, every player votes.`
                                : `The Harbor Council turned down "${n.name}" for ${n.islet}.${n.reason ? ` Their word: ${n.reason}` : ''} The next to land there may put a name.`}
                </p>
            ))}
            <button className="btn" onClick={() => { void apiFetch('/api/voyages/name-news/seen', { method: 'POST' }).then(onSeen).catch(() => {}) }}>
                Noted
            </button>
        </div>
    )
}

function NamingBox({ naming, onDone }: { naming: IsletNaming; onDone: () => void }) {
    const [name, setName] = useState('')
    const [note, setNote] = useState('')
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState<string | null>(null)
    const [said, setSaid] = useState<string | null>(null)

    if (naming.status === 'named') return null
    if (naming.status === 'ballot') {
        return <p className="muted-text">The names for this islet are with the Town Crier, and every player may vote{naming.ballotClosesAt
            ? ` until ${new Date(naming.ballotClosesAt).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}`
            : ''}.{naming.yourName ? ` Yours, ${naming.yourName}, is one of them.` : ''}</p>
    }
    if (naming.status === 'proposed') {
        return <p className="muted-text">Your name, {naming.yourName}, is before the Harbor Council. When {naming.namesPerBallot} names stand, every player votes.</p>
    }
    if (naming.status === 'full') {
        return <p className="muted-text">This islet has no name yet, and {naming.namesPerBallot} names for it are already before the Harbor Council. If one is turned down, the next to land may put another.</p>
    }
    const put = async () => {
        setBusy(true); setErr(null)
        try {
            const r = await apiFetch<{ message: string }>('/api/voyages/name', { method: 'POST', body: JSON.stringify({ name, note }) })
            setSaid(r.message)
            onDone()
        } catch (e) {
            setErr((e as Error).message || 'The council could not take that.')
        } finally {
            setBusy(false)
        }
    }
    return (
        <div className="islet-naming">
            <p className="muted-text">This islet has no name. You may put one to the Harbor Council while you are here.{naming.standing > 0
                ? ` ${naming.standing} ${naming.standing === 1 ? 'name is' : 'names are'} already before them; at ${naming.namesPerBallot}, every player votes.`
                : ` Once ${naming.namesPerBallot} names stand, every player votes.`}</p>
            <input className="chat-input" placeholder={`A name, ${naming.nameMin} to ${naming.nameMax} letters`} maxLength={naming.nameMax}
                value={name} onChange={e => setName(e.target.value)} />
            <input className="chat-input" placeholder="Why this name? (for the council, optional)" maxLength={naming.noteMax}
                value={note} onChange={e => setNote(e.target.value)} />
            <button className="btn btn-gold" disabled={busy || name.trim().length < naming.nameMin} onClick={put}>
                Put It to the Council
            </button>
            <ErrorLine message={err} className="guild-error" />
            {said && <p className="muted-text">{said}</p>}
        </div>
    )
}

export default function IsletActions({ locationId, busy, onVoyage }: {
    /** Re-read when the player lands somewhere else. */
    locationId: number | undefined
    busy: boolean
    /** 'on' or 'home' (GameLayout's handleVoyage). */
    onVoyage: (what: string) => void
}) {
    const [state, setState] = useState<VoyageState | null>(null)

    const load = useCallback(() => {
        void apiFetch<VoyageState>('/api/voyages').then(setState).catch(() => setState(null))
    }, [])
    useEffect(() => { load() }, [locationId, load])

    const v = state?.voyage
    const found = state?.islets.filter(i => i.found).length ?? 0
    return (
        <>
            {state && <NameNewsLines news={state.nameNews} onSeen={load} />}
            {state?.naming && <NamingBox naming={state.naming} onDone={load} />}
            {v && (
                <p className="muted-text">
                    {v.landingsLeft > 0
                        ? `Your ${v.boat} can make ${v.landingsLeft} more landing${v.landingsLeft === 1 ? '' : 's'} before she must make port at ${v.home}.`
                        : `The casks are low. Your ${v.boat} must make port at ${v.home}.`}
                    {state && ` Islets found: ${found} of ${state.islets.length}.`}
                </p>
            )}
            <button {...linkKind('wayfaring')} className="location-action-btn" disabled={busy || !v || v.landingsLeft < 1} onClick={() => onVoyage('on')}>
                Sail On
            </button>
            <button {...linkKind('wayfaring')} className="location-action-btn" disabled={busy || !v} onClick={() => onVoyage('home')}>
                Sail Home
            </button>
        </>
    )
}
