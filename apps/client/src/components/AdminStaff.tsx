import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import ErrorLine from './ErrorLine'
import { describeAction, type StaffAction } from '../lib/staffActions'
import './AdminAntiCheat.css'
import { askConfirm } from '../lib/confirm'

// Admin > Staff (server routes/adminStaff.ts; Nathan, 2026-11-30): alerts,
// reports, the staff log, the item census, server health, and staff-only
// mode. Moderators see the parts their permissions open; the server decides.

type View = 'alerts' | 'reports' | 'log' | 'census' | 'health' | 'server'

interface Alert { id: number; kind: string; label: string; player_id: number | null; username: string | null; text: string; created_at: string; handled_at: string | null; handled_by: string | null }
interface Report {
    id: number; reason: string; reasonText: string; note: string | null; chat: { channel: string; message: string; sent_at: string }[] | null
    status: string; outcome: string | null; created_at: string; reporter_id: number; reporter: string; target_id: number; target: string
    handled_by: string | null; openAgainst: number
}
const when = (t: string) => new Date(t).toLocaleString()

export default function AdminStaff({ isAdmin, onOpenPlayer }: { isAdmin: boolean; onOpenPlayer: (id: number) => void }) {
    const [view, setView] = useState<View>('alerts')
    const views: [View, string, boolean][] = [
        ['alerts', 'Alerts', true], ['reports', 'Reports', true], ['log', 'Staff Log', isAdmin],
        ['census', 'Item Census', true], ['health', 'Health', isAdmin], ['server', 'Server', isAdmin],
    ]
    return (
        <div className="ac-tab">
            <div className="ac-subtabs">
                {views.filter(v => v[2]).map(([key, label]) => (
                    <button key={key} className={`admin-tab ${view === key ? 'active' : ''}`} onClick={() => setView(key)}>{label}</button>
                ))}
            </div>
            {view === 'alerts' && <Alerts onOpenPlayer={onOpenPlayer} />}
            {view === 'reports' && <Reports onOpenPlayer={onOpenPlayer} />}
            {view === 'log' && <StaffLog onOpenPlayer={onOpenPlayer} />}
            {view === 'census' && <Census onOpenPlayer={onOpenPlayer} />}
            {view === 'health' && <Health />}
            {view === 'server' && <Server />}
        </div>
    )
}

function Alerts({ onOpenPlayer }: { onOpenPlayer: (id: number) => void }) {
    const [all, setAll] = useState(false)
    const [alerts, setAlerts] = useState<Alert[] | null>(null)
    const [error, setError] = useState<string | null>(null)
    const load = useCallback(() => {
        apiFetch<{ alerts: Alert[] }>(`/api/admin/staff/alerts${all ? '?all=1' : ''}`).then(d => setAlerts(d.alerts)).catch(e => setError(e.message))
    }, [all])
    useEffect(() => { load() }, [load])
    const handled = async (id: number) => {
        try { await apiFetch(`/api/admin/staff/alerts/${id}/handled`, { method: 'POST' }); load() } catch (e) { setError((e as Error).message) }
    }
    return (
        <div className="ac-list">
            <ErrorLine message={error} className="aq-error" />
            <label className="muted-text ac-hint"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Show handled alerts too</label>
            {alerts?.length === 0 && <p className="muted-text">Nothing waiting.</p>}
            {alerts?.map(a => (
                <div key={a.id} className="ac-row">
                    <span className="ac-row-head">
                        <strong>{a.label}</strong>
                        <span className="muted-text">{when(a.created_at)}</span>
                        {a.player_id && a.username && <button className="ac-member" onClick={() => onOpenPlayer(a.player_id!)}>{a.username}</button>}
                        {a.handled_at
                            ? <span className="ac-tag ac-tag-ok">handled by {a.handled_by}</span>
                            : <button className="btn ac-small-btn" onClick={() => handled(a.id)}>Handled</button>}
                    </span>
                    <span>{a.text}</span>
                </div>
            ))}
        </div>
    )
}

function Reports({ onOpenPlayer }: { onOpenPlayer: (id: number) => void }) {
    const [status, setStatus] = useState<'open' | 'closed'>('open')
    const [reports, setReports] = useState<Report[] | null>(null)
    const [outcome, setOutcome] = useState<Record<number, string>>({})
    const [error, setError] = useState<string | null>(null)
    const load = useCallback(() => {
        apiFetch<{ reports: Report[] }>(`/api/admin/staff/reports?status=${status}`).then(d => setReports(d.reports)).catch(e => setError(e.message))
    }, [status])
    useEffect(() => { load() }, [load])
    const close = async (id: number) => {
        try { await apiFetch(`/api/admin/staff/reports/${id}/close`, { method: 'POST', body: JSON.stringify({ outcome: outcome[id] ?? '' }) }); load() }
        catch (e) { setError((e as Error).message) }
    }
    return (
        <div className="ac-list">
            <ErrorLine message={error} className="aq-error" />
            <div className="ac-subtabs">
                <button className={`admin-tab ${status === 'open' ? 'active' : ''}`} onClick={() => setStatus('open')}>Open</button>
                <button className={`admin-tab ${status === 'closed' ? 'active' : ''}`} onClick={() => setStatus('closed')}>Closed</button>
            </div>
            {reports?.length === 0 && <p className="muted-text">No {status} reports.</p>}
            {reports?.map(r => (
                <div key={r.id} className="ac-row">
                    <span className="ac-row-head">
                        <button className="ac-member" onClick={() => onOpenPlayer(r.target_id)}>{r.target}</button>
                        <strong>{r.reasonText}</strong>
                        {r.openAgainst > 1 && <span className="ac-tag ac-tag-bad">{r.openAgainst} open reports</span>}
                        <span className="muted-text">from {r.reporter}, {when(r.created_at)}</span>
                    </span>
                    {r.note && <span>"{r.note}"</span>}
                    {r.chat && r.chat.length > 0 && (
                        <details>
                            <summary className="muted-text ac-small">Their last {r.chat.length} public lines</summary>
                            <ul className="ac-flags">{r.chat.map((c, i) => <li key={i}>[{c.channel}] {c.message} <span className="muted-text">({when(c.sent_at)})</span></li>)}</ul>
                        </details>
                    )}
                    {r.status === 'open' ? (
                        <span className="ac-row-head">
                            <input className="aq-input" style={{ flex: 1 }} placeholder="What was done (kept with the report)" value={outcome[r.id] ?? ''}
                                onChange={e => setOutcome(o => ({ ...o, [r.id]: e.target.value }))} />
                            <button className="btn ac-small-btn" onClick={() => close(r.id)}>Close</button>
                        </span>
                    ) : <span className="muted-text ac-small">Closed by {r.handled_by}{r.outcome ? `: ${r.outcome}` : ''}</span>}
                </div>
            ))}
        </div>
    )
}

function StaffLog({ onOpenPlayer }: { onOpenPlayer: (id: number) => void }) {
    const [actions, setActions] = useState<StaffAction[]>([])
    const [more, setMore] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const load = useCallback((before?: number) => {
        apiFetch<{ actions: StaffAction[] }>(`/api/admin/staff/log${before ? `?before=${before}` : ''}`)
            .then(d => { setActions(a => before ? [...a, ...d.actions] : d.actions); setMore(d.actions.length === 100) })
            .catch(e => setError(e.message))
    }, [])
    useEffect(() => { load() }, [load])
    return (
        <div className="ac-list">
            <ErrorLine message={error} className="aq-error" />
            <table className="ac-table"><thead><tr><th>When</th><th>Staff</th><th>Player</th><th>What</th></tr></thead><tbody>
                {actions.map(a => (
                    <tr key={a.id}>
                        <td>{when(a.created_at)}</td>
                        <td>{a.staff_name ?? ''}</td>
                        <td>{a.target_id && a.target_name ? <button className="ac-member" onClick={() => onOpenPlayer(a.target_id!)}>{a.target_name}</button> : ''}</td>
                        <td className="ac-ua">{describeAction(a)}</td>
                    </tr>
                ))}
            </tbody></table>
            {more && actions.length > 0 && <button className="btn ac-small-btn" onClick={() => load(actions[actions.length - 1].id)}>Older</button>}
        </div>
    )
}

function Census({ onOpenPlayer }: { onOpenPlayer: (id: number) => void }) {
    const [data, setData] = useState<{ today: string | null; yesterday: string | null; items: { id: number; name: string; value: number; today: string; yesterday: string; rise: string }[] } | null>(null)
    const [items, setItems] = useState<{ id: number; name: string }[]>([])
    const [itemId, setItemId] = useState('')
    const [holders, setHolders] = useState<{ item: { name: string }; holders: { playerId: number; username: string; place: string; quantity: number }[] } | null>(null)
    const [error, setError] = useState<string | null>(null)
    useEffect(() => {
        apiFetch<typeof data>('/api/admin/staff/census').then(setData).catch(e => setError(e.message))
        apiFetch<{ items: { id: number; name: string }[] }>('/api/admin/items').then(d => setItems(d.items)).catch(() => { /* lookup stays empty */ })
    }, [])
    const lookUp = async () => {
        if (!itemId) return
        try { setHolders(await apiFetch(`/api/admin/staff/items/${itemId}/holders`)) } catch (e) { setError((e as Error).message) }
    }
    return (
        <div className="ac-list">
            <ErrorLine message={error} className="aq-error" />
            <p className="muted-text ac-hint">
                Every item in the world is counted once a day: packs, worn, storage, shop shelves, the ground, guild storehouses, and build materials.
                A jump far past an item's usual daily rise raises an alert.
            </p>
            <div className="ac-block">
                <p className="ac-block-title">Who holds an item</p>
                <span className="ac-row-head">
                    <select className="chat-input" value={itemId} onChange={e => setItemId(e.target.value)}>
                        <option value="">Choose an item</option>
                        {items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                    </select>
                    <button className="btn ac-small-btn" disabled={!itemId} onClick={lookUp}>Look up</button>
                </span>
                {holders && (
                    holders.holders.length === 0 ? <p className="muted-text">Nobody holds any {holders.item.name}.</p> : (
                        <table className="ac-table"><thead><tr><th>Player</th><th>Where</th><th>How many</th></tr></thead><tbody>
                            {holders.holders.map((h, i) => (
                                <tr key={i}><td><button className="ac-member" onClick={() => onOpenPlayer(h.playerId)}>{h.username}</button></td><td>{h.place}</td><td>{h.quantity.toLocaleString()}</td></tr>
                            ))}
                        </tbody></table>
                    )
                )}
            </div>
            <div className="ac-block">
                <p className="ac-block-title">Biggest risers{data?.today ? `, ${data.yesterday ?? '?'} to ${data.today}` : ''}</p>
                {data && data.items.length === 0 && <p className="muted-text">{data.yesterday ? 'Nothing changed.' : 'Two days of counts are needed. The first is taken a minute after the server starts.'}</p>}
                {data && data.items.length > 0 && (
                    <table className="ac-table"><thead><tr><th>Item</th><th>Yesterday</th><th>Today</th><th>Change</th><th>Value of change</th></tr></thead><tbody>
                        {data.items.map(i => (
                            <tr key={i.id}><td>{i.name}</td><td>{Number(i.yesterday).toLocaleString()}</td><td>{Number(i.today).toLocaleString()}</td>
                                <td>{Number(i.rise) > 0 ? '+' : ''}{Number(i.rise).toLocaleString()}</td><td>{(Number(i.rise) * Number(i.value)).toLocaleString()}</td></tr>
                        ))}
                    </tbody></table>
                )}
            </div>
        </div>
    )
}

interface HealthReport {
    uptimeMinutes: number; staffOnly: boolean; openAlerts: number; node: string; lastBackup: string | null
    players: { online: number; sockets: number | null }
    tick: { lastRunSecondsAgo: number | null; medianMs: number | null; p95Ms: number | null; maxMs: number | null; skipped: number; overdueActions: number }
    eventLoopMs: { mean: number; p99: number; max: number }
    database: { used: number; free: number; waiting: number; max: number } | null
    errors: { lastMinute: number; lastHour: number }
    memoryMb: { rss: number; heapUsed: number }
}

function Health() {
    const [h, setH] = useState<HealthReport | null>(null)
    const [error, setError] = useState<string | null>(null)
    useEffect(() => {
        const load = () => apiFetch<HealthReport>('/api/admin/staff/health').then(setH).catch(e => setError(e.message))
        load()
        const t = setInterval(load, 10_000)
        return () => clearInterval(t)
    }, [])
    if (!h) return <ErrorLine message={error} className="aq-error" />
    const rows: [string, string][] = [
        ['Players online', `${h.players.online} (${h.players.sockets ?? '?'} connections)`],
        ['Staff-only mode', h.staffOnly ? 'ON' : 'off'],
        ['Game tick', `last ran ${h.tick.lastRunSecondsAgo ?? '?'} s ago; middle ${h.tick.medianMs ?? '?'} ms, slow ${h.tick.p95Ms ?? '?'} ms, slowest ${h.tick.maxMs ?? '?'} ms; skipped ${h.tick.skipped}`],
        ['Actions overdue', String(h.tick.overdueActions)],
        ['Event loop delay', `${h.eventLoopMs.mean} ms average, ${h.eventLoopMs.p99} ms at worst 1%`],
        ['Database', h.database ? `${h.database.used} in use, ${h.database.free} free, ${h.database.waiting} waiting (of ${h.database.max})` : 'unknown'],
        ['Errors logged', `${h.errors.lastMinute} in the last minute, ${h.errors.lastHour} in the last hour`],
        ['Open alerts', String(h.openAlerts)],
        ['Last backup', h.lastBackup ? (isNaN(Date.parse(h.lastBackup)) ? h.lastBackup : when(h.lastBackup)) : 'unknown'],
        ['Memory', `${h.memoryMb.rss} MB (${h.memoryMb.heapUsed} MB heap)`],
        ['Up for', `${Math.floor(h.uptimeMinutes / 60)} h ${h.uptimeMinutes % 60} m`],
        ['Node', h.node],
    ]
    return (
        <div className="ac-list">
            <p className="muted-text ac-hint">Refreshes every 10 seconds. Overdue actions and waiting database connections should sit at or near 0.</p>
            <table className="ac-table"><tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>
        </div>
    )
}

interface ServerState { on: boolean; message: string; guestCap: number; guestCapDefault: number; guestsNow: number }

function Server() {
    const [state, setState] = useState<ServerState | null>(null)
    const [cap, setCap] = useState('')
    const [message, setMessage] = useState('')
    const [error, setError] = useState<string | null>(null)
    useEffect(() => {
        apiFetch<ServerState>('/api/admin/staff/staff-only').then(s => { setState(s); setMessage(s.message); setCap(String(s.guestCap)) }).catch(e => setError(e.message))
    }, [])
    const set = async (on: boolean) => {
        if (on && !(await askConfirm('Close the game to everyone but staff? Players online are let go at once.'))) return
        try {
            const next = await apiFetch<{ on: boolean; message: string }>('/api/admin/staff/staff-only', { method: 'POST', body: JSON.stringify({ on, message }) })
            setState(st => st ? { ...st, ...next } : st)
        } catch (e) { setError((e as Error).message) }
    }
    const saveCap = async (value: number | null) => {
        try {
            const r = await apiFetch<{ guestCap: number }>('/api/admin/staff/guest-cap', { method: 'POST', body: JSON.stringify({ cap: value }) })
            setState(st => st ? { ...st, guestCap: r.guestCap } : st)
            setCap(String(r.guestCap))
        } catch (e) { setError((e as Error).message) }
    }
    if (!state) return <ErrorLine message={error} className="aq-error" />
    return (
        <div className="ac-list">
            <ErrorLine message={error} className="aq-error" />
            <div className="ac-block">
                <p className="ac-block-title">Staff-only mode: {state.on ? 'ON' : 'off'}</p>
                <p className="muted-text ac-hint">
                    While on, only admins and moderators can log in or play; everyone else sees the message below. It stays on across a restart,
                    so for the wipe: switch it on, stop the server, wipe, start it, look around, then switch it off.
                </p>
                <input className="aq-input" maxLength={200} value={message} onChange={e => setMessage(e.target.value)} placeholder="What players see" />
                <span className="ac-row-head">
                    {state.on
                        ? <button className="btn btn-gold" onClick={() => set(false)}>Open the game to everyone</button>
                        : <button className="btn btn-red" onClick={() => set(true)}>Close to everyone but staff</button>}
                </span>
            </div>
            <div className="ac-block">
                <p className="ac-block-title">Guest trials at once: {state.guestCap} ({state.guestsNow} running now)</p>
                <p className="muted-text ac-hint">
                    The most guest trials that may run at the same time; the next visitor is asked to try again or register.
                    The usual is {state.guestCapDefault}. Raise it for launch week, then put it back.
                </p>
                <span className="ac-row-head">
                    <input className="chat-input" style={{ width: 100 }} type="number" min={10} max={5000} value={cap} onChange={e => setCap(e.target.value)} />
                    <button className="btn ac-small-btn" disabled={!cap} onClick={() => saveCap(Number(cap))}>Save</button>
                    {state.guestCap !== state.guestCapDefault && <button className="btn ac-small-btn" onClick={() => saveCap(null)}>Back to {state.guestCapDefault}</button>}
                </span>
            </div>
        </div>
    )
}
