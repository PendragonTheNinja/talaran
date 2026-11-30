import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import ErrorLine from './ErrorLine'
import './AdminAntiCheat.css'

// Staff's anti-cheat views (server routes/adminAntiCheat.ts, docs/anti-cheat-plan.md):
// the Watch tab (accounts with flags this week, and groups of linked accounts),
// and PlayerInvestigation on a player's page. Admins and moderators with
// can_investigate. Nothing here punishes: it shows evidence, staff decide.

type LinkKind = 'device' | 'email' | 'address' | 'network'
interface Flag { key: string; text: string }
interface WatchEntry { playerId: number; username: string; banned: boolean; pinned: boolean; flags: Flag[] }
interface MultiGroup {
    members: { playerId: number; username: string; isGuest: boolean; banned: boolean; createdAt: string }[]
    kinds: LinkKind[]
    moved: number
}
interface Flow { given: number; received: number; talersGiven: number; talersReceived: number; trades: number; shopDeals: number; pickups: number }
interface Link {
    playerId: number; username: string; isGuest: boolean; banned: boolean; kinds: LinkKind[]
    shared: Partial<Record<LinkKind, number>>; household: boolean; minutesAtOnce: number; flow: Flow
}
interface Connection {
    device_id: string; ip: string | null; ip_prefix: string | null; country: string | null; asn: string | null
    user_agent: string | null; registered_here: boolean; times: number; first_seen: string; last_seen: string
}
interface Behaviour {
    input: { clicks: number; untrusted: number; mouseClicks: number; stillClicks: number; sameSpot: number; keys: number; gaps: number; gapMeanMs: number | null; gapSpread: number | null; gapMinMs: number | null }
    days: { day: string; minutes: number; hours: number; clicks: number }[]
    eats: { inFight: number; hpMeanPct: number | null; hpSpreadPct: number | null; hidden: number; noInput: number }
    botChecks: { answered: number; medianMs: number | null; fast: number; noInput: number; wrong: number }
    actions: { started: number; hidden: number; noPage: number }
    flags: Flag[]
}
interface Investigation {
    player: { id: number; username: string }
    botCheck: { minutes: number; pinned: boolean }
    connections: Connection[]
    links: Link[]
    household: { id: number; note: string; maxAccounts: number; members: { playerId: number; username: string }[] } | null
    behaviour: Behaviour | null
    linkStrength: Record<LinkKind, 'strong' | 'medium' | 'weak'>
    watchDays: number
}

const KIND_LABEL: Record<LinkKind, string> = { device: 'device', email: 'inbox', address: 'IP', network: 'network' }
const when = (t: string) => new Date(t).toLocaleString()
const gold = (n: number) => n.toLocaleString()
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((100 * a) / b)}%` : 'n/a')

function Kinds({ kinds, strength }: { kinds: LinkKind[]; strength?: Investigation['linkStrength'] }) {
    return (
        <span className="ac-kinds">
            {kinds.map(k => (
                <span key={k} className={`ac-kind ac-kind-${strength?.[k] ?? (k === 'device' || k === 'email' ? 'strong' : 'medium')}`}>{KIND_LABEL[k]}</span>
            ))}
        </span>
    )
}

/** The Watch tab. */
export default function AdminAntiCheat({ onOpenPlayer }: { onOpenPlayer: (id: number) => void }) {
    const [view, setView] = useState<'watch' | 'multis'>('watch')
    const [watch, setWatch] = useState<{ players: WatchEntry[]; days: number } | null>(null)
    const [multis, setMultis] = useState<{ groups: MultiGroup[]; deviceLimit: number } | null>(null)
    const [error, setError] = useState<string | null>(null)

    const show = (v: 'watch' | 'multis') => { setError(null); setView(v) }
    useEffect(() => {
        if (view === 'watch') apiFetch<{ players: WatchEntry[]; days: number }>('/api/admin/anticheat/watch').then(setWatch).catch(e => setError(e.message))
        else apiFetch<{ groups: MultiGroup[]; deviceLimit: number }>('/api/admin/anticheat/multis').then(setMultis).catch(e => setError(e.message))
    }, [view])

    return (
        <div className="ac-tab">
            <div className="ac-subtabs">
                <button className={`admin-tab ${view === 'watch' ? 'active' : ''}`} onClick={() => show('watch')}>Watch List</button>
                <button className={`admin-tab ${view === 'multis' ? 'active' : ''}`} onClick={() => show('multis')}>Possible Multis</button>
            </div>
            <ErrorLine message={error} className="aq-error" />

            {view === 'watch' && watch && (
                <div className="ac-list">
                    <p className="muted-text ac-hint">
                        Accounts whose last {watch.days} days stand out. A flag is a reason to look, never proof. Open one for the numbers.
                    </p>
                    {watch.players.length === 0 && <p className="muted-text">Nobody stands out.</p>}
                    {watch.players.map(p => (
                        <button key={p.playerId} className="ac-row" onClick={() => onOpenPlayer(p.playerId)}>
                            <span className="ac-row-head">
                                <strong>{p.username}</strong>
                                {p.banned && <span className="ac-tag ac-tag-bad">banned</span>}
                                {p.pinned && <span className="ac-tag">bot check pinned</span>}
                                <span className="muted-text">{p.flags.length} flag{p.flags.length === 1 ? '' : 's'}</span>
                            </span>
                            <ul className="ac-flags">{p.flags.map(f => <li key={f.key}>{f.text}</li>)}</ul>
                        </button>
                    ))}
                </div>
            )}

            {view === 'multis' && multis && (
                <div className="ac-list">
                    <p className="muted-text ac-hint">
                        Accounts joined by a device, an inbox, or an IP address. Known households are left out. A device may make {multis.deviceLimit} accounts; households may hold more.
                    </p>
                    {multis.groups.length === 0 && <p className="muted-text">No linked accounts.</p>}
                    {multis.groups.map((g, i) => (
                        <div key={i} className="ac-row ac-group">
                            <span className="ac-row-head">
                                <Kinds kinds={g.kinds} />
                                {g.moved > 0 && <span className="muted-text">{gold(g.moved)} gold of value moved between them</span>}
                            </span>
                            <span className="ac-members">
                                {g.members.map(m => (
                                    <button key={m.playerId} className="ac-member" onClick={() => onOpenPlayer(m.playerId)}>
                                        {m.username}{m.isGuest ? ' (guest)' : ''}{m.banned ? ' (banned)' : ''}
                                    </button>
                                ))}
                            </span>
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}

/** On a player's page: connections, links, household, behaviour. Hidden from staff without can_investigate. */
export function PlayerInvestigation({ playerId, onOpenPlayer }: { playerId: number; onOpenPlayer: (id: number) => void }) {
    const [data, setData] = useState<Investigation | null>(null)
    const [hidden, setHidden] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [note, setNote] = useState('')
    const [busy, setBusy] = useState(false)
    const [showAllConnections, setShowAllConnections] = useState(false)

    const load = useCallback(() => {
        apiFetch<Investigation>(`/api/admin/anticheat/player/${playerId}`)
            .then(d => { setData(d); setHidden(false) })
            .catch(e => { if ((e as { status?: number }).status === 403) setHidden(true); else setError(e.message) })
    }, [playerId])
    // Keyed by player in AdminPanel, so a new player starts from nothing.
    useEffect(() => { load() }, [load])

    const act = async (path: string, body: unknown) => {
        setBusy(true); setError(null)
        try { await apiFetch(path, { method: 'POST', body: JSON.stringify(body) }); load() }
        catch (e) { setError((e as Error).message) }
        finally { setBusy(false) }
    }

    if (hidden) return null
    if (!data) return error ? <ErrorLine message={error} className="aq-error" /> : null
    const b = data.behaviour
    const connections = showAllConnections ? data.connections : data.connections.slice(0, 8)

    return (
        <div className="admin-section ac-investigation">
            <p className="admin-section-title">🔍 Anti-cheat</p>
            <ErrorLine message={error} className="aq-error" />

            <div className="ac-block">
                <p className="ac-block-title">Bot check</p>
                <p>Every {data.botCheck.minutes} minutes{data.botCheck.pinned ? ', pinned at the base wait by staff' : ''}.</p>
                <button className="btn" disabled={busy} onClick={() => act('/api/admin/anticheat/pin', { playerId, pinned: !data.botCheck.pinned })}>
                    {data.botCheck.pinned ? 'Unpin the bot check' : 'Pin the bot check at 30 minutes'}
                </button>
            </div>

            <div className="ac-block">
                <p className="ac-block-title">Linked accounts ({data.links.length})</p>
                {data.links.length === 0 && <p className="muted-text">None.</p>}
                {data.links.map(l => (
                    <div key={l.playerId} className="ac-link">
                        <span className="ac-row-head">
                            <button className="ac-member" onClick={() => onOpenPlayer(l.playerId)}>{l.username}</button>
                            {l.isGuest && <span className="ac-tag">guest</span>}
                            {l.banned && <span className="ac-tag ac-tag-bad">banned</span>}
                            {l.household && <span className="ac-tag ac-tag-ok">household</span>}
                            <Kinds kinds={l.kinds} strength={data.linkStrength} />
                        </span>
                        <span className="muted-text ac-small">
                            {l.minutesAtOnce > 0 ? `About ${l.minutesAtOnce} minutes connected at once. ` : ''}
                            {l.flow.given + l.flow.received > 0
                                ? `Gave ${gold(l.flow.given)}, received ${gold(l.flow.received)} (gold and items at value; ${count(l.flow.trades, 'trade')}, ${count(l.flow.shopDeals, 'shop deal')}, ${count(l.flow.pickups, 'pickup')}). `
                                : 'No value moved. '}
                            {l.flow.talersGiven + l.flow.talersReceived > 0 ? `Talers gifted ${l.flow.talersGiven}, received ${l.flow.talersReceived}.` : ''}
                        </span>
                        {!l.household && (
                            <button className="btn ac-small-btn" disabled={busy}
                                onClick={() => act('/api/admin/anticheat/household', { playerId, otherId: l.playerId, note })}>
                                Same household
                            </button>
                        )}
                    </div>
                ))}
                {data.links.some(l => !l.household) && (
                    <input className="aq-input" placeholder="Household note, saved with Same household (who they are, how you know)"
                        value={note} onChange={e => setNote(e.target.value)} />
                )}
            </div>

            {data.household && (
                <div className="ac-block">
                    <p className="ac-block-title">Known household</p>
                    <p>{data.household.members.map(m => m.username).join(', ')}. Its devices may hold {data.household.maxAccounts} accounts.</p>
                    {data.household.note && <p className="muted-text">"{data.household.note}"</p>}
                    <span className="ac-row-head">
                        <button className="btn ac-small-btn" disabled={busy}
                            onClick={() => act(`/api/admin/anticheat/household/${data.household!.id}`, { maxAccounts: data.household!.maxAccounts + 1 })}>
                            Allow one more account
                        </button>
                        <button className="btn ac-small-btn" disabled={busy} onClick={() => act('/api/admin/anticheat/household/leave', { playerId })}>
                            Take this account out
                        </button>
                    </span>
                </div>
            )}

            {b && (
                <div className="ac-block">
                    <p className="ac-block-title">Behavior, last {data.watchDays} days</p>
                    {b.flags.length > 0
                        ? <ul className="ac-flags ac-flags-bad">{b.flags.map(f => <li key={f.key}>{f.text}</li>)}</ul>
                        : <p className="muted-text">Nothing stands out.</p>}
                    <table className="ac-table"><tbody>
                        <tr><th>Clicks</th><td>{b.input.clicks.toLocaleString()} ({b.input.untrusted} by script)</td></tr>
                        <tr><th>Gap between clicks</th><td>{b.input.gapMeanMs !== null ? `${(b.input.gapMeanMs / 1000).toFixed(1)} s on average, spread ${b.input.gapSpread !== null ? Math.round(b.input.gapSpread * 100) + '%' : 'n/a'}, shortest ${b.input.gapMinMs ?? 'n/a'} ms` : 'n/a'}</td></tr>
                        <tr><th>Same pixel</th><td>{pct(b.input.sameSpot, b.input.clicks)} of clicks</td></tr>
                        <tr><th>Mouse not moved</th><td>{pct(b.input.stillClicks, b.input.mouseClicks)} of mouse clicks</td></tr>
                        <tr><th>Keys</th><td>{b.input.keys.toLocaleString()}</td></tr>
                        <tr><th>Eating in fights</th><td>{b.eats.inFight} meals{b.eats.hpMeanPct !== null ? ` at ${Math.round(b.eats.hpMeanPct)}% health ± ${(b.eats.hpSpreadPct ?? 0).toFixed(1)}` : ''}; {b.eats.hidden} off screen; {b.eats.noInput} without input before</td></tr>
                        <tr><th>Bot checks</th><td>{b.botChecks.answered} answered{b.botChecks.medianMs !== null ? `, middle answer ${(b.botChecks.medianMs / 1000).toFixed(1)} s` : ''}; {b.botChecks.fast} under 1.5 s; {b.botChecks.wrong} wrong; {b.botChecks.noInput} without input</td></tr>
                        <tr><th>Actions started</th><td>{b.actions.started}; {b.actions.hidden} off screen; {b.actions.noPage} not from the page</td></tr>
                    </tbody></table>
                    {b.days.length > 0 && (
                        <table className="ac-table ac-days"><thead><tr><th>Day</th><th>Hours active</th><th>Minutes</th><th>Clicks</th></tr></thead><tbody>
                            {b.days.map(d => <tr key={d.day}><td>{d.day}</td><td>{d.hours}</td><td>{d.minutes}</td><td>{d.clicks}</td></tr>)}
                        </tbody></table>
                    )}
                </div>
            )}

            <div className="ac-block">
                <p className="ac-block-title">Connections ({data.connections.length})</p>
                <div className="ac-scroll">
                    <table className="ac-table ac-connections"><thead><tr><th>Last seen</th><th>Device</th><th>IP</th><th>Country</th><th>Times</th><th>Browser</th></tr></thead><tbody>
                        {connections.map((c, i) => (
                            <tr key={i}>
                                <td>{when(c.last_seen)}{c.registered_here ? ' (made here)' : ''}</td>
                                <td title={c.device_id}>{c.device_id ? c.device_id.slice(0, 8) : 'none'}</td>
                                <td>{c.ip ?? `${c.ip_prefix ?? ''} (cleared)`}{c.asn ? ` AS${c.asn}` : ''}</td>
                                <td>{c.country ?? ''}</td>
                                <td>{c.times}</td>
                                <td className="ac-ua">{c.user_agent ?? ''}</td>
                            </tr>
                        ))}
                    </tbody></table>
                </div>
                {data.connections.length > 8 && (
                    <button className="btn ac-small-btn" onClick={() => setShowAllConnections(v => !v)}>{showAllConnections ? 'Show fewer' : 'Show all'}</button>
                )}
            </div>
        </div>
    )
}
