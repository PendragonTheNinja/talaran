import { useState, useEffect, useCallback } from 'react'
import { apiFetch } from '../lib/api'
import { onWorldEventsChanged, timeLeft } from '../lib/worldEvents'
import ConfirmModal from './ConfirmModal'
import ErrorLine from './ErrorLine'
import './AdminEvents.css'

/**
 * Tears (docs/invasions-spec.md §3): send one, and watch or close those sent.
 * Inside the admin Events tab, and the whole Tears tab for a moderator with
 * can_run_events. The server checks who is asking and validates every number;
 * this form only collects them.
 */

interface Realm {
    id: number
    key: string
    name: string
    description: string | null
    warning_line: string
    open_line: string
    is_active: boolean
    creatures: { id: number; name: string; level: number; tier: number; warningLine: string | null; openLine: string | null }[]
}

interface Tear {
    id: number
    name: string
    location: string | null
    island: string | null
    pool_total: number
    pool_left: number
    xp_multiplier: string | number
    min_kills: number | null
    per_player_cap: number | null
    starts_at: string
    ends_at: string
    warn_at: string | null
    warned_at: string | null
    opened_at: string | null
    ended_at: string | null
    end_reason: 'pool' | 'time' | 'admin' | null
    standings: { name: string; kills: number }[]
    rewards: { place: number; name: string; kills: number; gold: number }[]
}

interface Overview {
    realms: Realm[]
    tears: Tear[]
    locations: { id: number; name: string; region: string | null; tier: number }[]
}

const ENDED: Record<string, string> = { pool: 'held', time: 'closed on its own', admin: 'closed by staff' }

export default function AdminTears() {
    const [data, setData] = useState<Overview | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [success, setSuccess] = useState<string | null>(null)
    const [now, setNow] = useState(() => Date.now())

    const load = useCallback(() => {
        apiFetch<Overview>('/api/admin/events/tears')
            .then(setData)
            .catch(() => setError('Could not load tears.'))
    }, [])

    useEffect(() => {
        load()
        const unsubscribe = onWorldEventsChanged(load)
        // The horde drains with every kill; re-read it now and then.
        const refresh = setInterval(load, 15_000)
        const clock = setInterval(() => setNow(Date.now()), 5_000)
        return () => { unsubscribe(); clearInterval(refresh); clearInterval(clock) }
    }, [load])

    const post = async (path: string, body: unknown, done: string): Promise<boolean> => {
        setError(null); setSuccess(null)
        try {
            await apiFetch(`/api/admin/events${path}`, { method: 'POST', body: JSON.stringify(body) })
            setSuccess(done)
            load()
            return true
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : 'That did not work.')
            return false
        }
    }

    if (!data) return <div className="admin-action-card"><p className="ev-admin-note">{error ?? 'Loading tears…'}</p></div>

    return (
        <>
            <ErrorLine message={error} className="guild-error" />
            {success && <p className="guild-success">{success}</p>}
            <SendCard data={data} post={post} />
            <div className="admin-action-card">
                <p className="admin-section-title">🌀 Tears ({data.tears.length})</p>
                {data.tears.length === 0
                    ? <p className="ev-admin-note">No tear is sent or open, and none closed today.</p>
                    : data.tears.map(t => <TearCard key={t.id} tear={t} now={now} post={post} />)}
            </div>
        </>
    )
}

type Post = (path: string, body: unknown, done: string) => Promise<boolean>

function SendCard({ data, post }: { data: Overview; post: Post }) {
    // The creatures that come through: any of them, to any place (Nathan, 2026-11-30).
    const [picked, setPicked] = useState<number[]>([])
    const [locationId, setLocationId] = useState('')
    const [horde, setHorde] = useState('')
    const [minutes, setMinutes] = useState('')
    const [mult, setMult] = useState('')
    const [minKills, setMinKills] = useState('')
    const [warnMinutes, setWarnMinutes] = useState('')
    const [opensIn, setOpensIn] = useState('')
    const [cap, setCap] = useState('')
    const [warningLine, setWarningLine] = useState('')
    const [openLine, setOpenLine] = useState('')
    const [confirm, setConfirm] = useState(false)

    const place = data.locations.find(l => String(l.id) === locationId)
    const allCreatures = data.realms.flatMap(r => r.creatures.map(c => ({ ...c, realm: r })))
    const chosen = picked.map(id => allCreatures.find(c => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c)
    // The first creature picked speaks for the tear, with its own lines or its
    // realm's, as the server does.
    const lead = chosen[0]
    const first = lead?.realm
    const leadWarning = lead?.warningLine ?? first?.warning_line ?? ''
    const leadOpen = lead?.openLine ?? first?.open_line ?? ''
    // A tear that opens now has no warning: the server drops one.
    const opensLater = Number(opensIn) > 0
    const toggle = (id: number) => setPicked(ps => ps.includes(id) ? ps.filter(p => p !== id) : [...ps, id])
    const setMany = (ids: number[], on: boolean) => setPicked(ps => on ? [...ps, ...ids.filter(id => !ps.includes(id))] : ps.filter(p => !ids.includes(p)))
    // Picked creatures whose levels are not the island's: allowed, only said.
    const offBand = place ? chosen.filter(c => c.tier !== Number(place.tier)) : []

    const send = async () => {
        setConfirm(false)
        const ok = await post('/tears/send', {
            creatures: picked, locationId, horde, minutes, multiplier: mult, minKills, warnMinutes: opensLater ? warnMinutes : '', opensInMinutes: opensIn,
            perPlayerCap: cap, warningLine: warningLine || undefined, openLine: openLine || undefined,
        }, `Tear sent to ${place?.name ?? 'that place'}.`)
        if (ok) { setWarningLine(''); setOpenLine('') }
    }

    return (
        <div className="admin-action-card">
            <p className="admin-section-title">🌀 Send a Tear</p>
            <p className="ev-admin-note">
                Tick the creatures that come through: any of them, from either realm, to any place. Players choose which to fight.
                Blank numbers take the defaults: a horde of 300 on Taiar and 250 on Antura, twelve hours open, +25%, five kills to place. A tear may stay open as long as you like.
            </p>
            {data.realms.map(r => (
                <div key={r.key} className="tear-realm">
                    <p className="tear-realm-head">
                        <strong>{r.name}</strong>
                        <button className="btn" onClick={() => setMany(r.creatures.map(c => c.id), true)}>All</button>
                        <button className="btn" onClick={() => setMany(r.creatures.map(c => c.id), false)}>None</button>
                    </p>
                    {[...new Set(r.creatures.map(c => c.tier))].sort((a, b) => a - b).map(tier => (
                        <div key={tier} className="tear-tier">
                            <span className="tear-tier-label">Tier {tier}</span>
                            {r.creatures.filter(c => c.tier === tier).map(c => (
                                <label key={c.id} className="ev-admin-check">
                                    <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
                                    {c.name} <span className="muted-text">{c.level}</span>
                                </label>
                            ))}
                        </div>
                    ))}
                </div>
            ))}
            <p className="ev-admin-note">
                {chosen.length
                    ? <>Coming through: {chosen.map(c => `${c.name} (${c.level})`).join(', ')}.</>
                    : <>No creatures picked yet.</>}
                {place && (
                    <>{' '}<button className="btn" onClick={() => setPicked(allCreatures.filter(c => c.tier === Number(place.tier)).map(c => c.id))}>
                        Pick {place.region ?? 'the island'}'s own (tier {place.tier})
                    </button></>
                )}
            </p>
            {offBand.length > 0 && place && (
                <p className="ev-admin-note tear-offband">
                    Not {place.region ?? 'this island'}'s levels (tier {place.tier}): {offBand.map(c => `${c.name} ${c.level}`).join(', ')}. They will come through all the same.
                </p>
            )}
            <div className="ev-admin-fields">
                <label>Place
                    <select className="chat-input" value={locationId} onChange={e => setLocationId(e.target.value)}>
                        <option value="">Choose…</option>
                        {data.locations.map(l => <option key={l.id} value={l.id}>{l.region ? `${l.region}: ` : ''}{l.name}</option>)}
                    </select>
                </label>
                <label>Horde<input className="chat-input" type="number" min={10} value={horde} placeholder="300 / 250" onChange={e => setHorde(e.target.value)} /></label>
                <label>Minutes open<input className="chat-input" type="number" min={10} value={minutes} placeholder="720" onChange={e => setMinutes(e.target.value)} /></label>
                <label>Multiplier<input className="chat-input" type="number" step={0.05} min={1} value={mult} placeholder="1.25" onChange={e => setMult(e.target.value)} /></label>
                <label>Kills to place<input className="chat-input" type="number" min={1} value={minKills} placeholder="5" onChange={e => setMinKills(e.target.value)} /></label>
                <label>Opens in (minutes)<input className="chat-input" type="number" min={0} value={opensIn} placeholder="now" onChange={e => setOpensIn(e.target.value)} /></label>
                <label>Warning (minutes before)<input className="chat-input" type="number" min={0} value={opensLater ? warnMinutes : ''} disabled={!opensLater} placeholder={opensLater ? 'none' : 'opens now'} onChange={e => setWarnMinutes(e.target.value)} /></label>
                <label>Kills a player may count<input className="chat-input" type="number" min={1} value={cap} placeholder="no limit" onChange={e => setCap(e.target.value)} /></label>
            </div>
            {opensLater && Number(warnMinutes) > 0 && (
                <label className="ev-admin-wide">
                    Warning line (blank uses {lead ? `the ${lead.name}'s` : 'the first creature\'s'}); {'{location}'} is filled in
                    <textarea className="chat-input" rows={2} value={warningLine} onChange={e => setWarningLine(e.target.value)} placeholder={leadWarning} />
                </label>
            )}
            <label className="ev-admin-wide">
                Opening line (blank uses {lead ? `the ${lead.name}'s` : 'the first creature\'s'})
                <textarea className="chat-input" rows={2} value={openLine} onChange={e => setOpenLine(e.target.value)} placeholder={leadOpen} />
            </label>
            <div className="ev-admin-actions">
                <button className="btn btn-gold" disabled={!picked.length || !locationId} onClick={() => setConfirm(true)}>Send</button>
            </div>
            {confirm && (
                <ConfirmModal
                    message={`Send a tear to ${place?.name ?? 'that place'} with ${chosen.map(c => c.name).join(', ')}${Number(opensIn) > 0 ? `, opening in ${opensIn} minutes` : ', opening now'}? Only one tear may be sent or open over a place at a time.`}
                    confirmLabel="Send It"
                    onConfirm={send}
                    onCancel={() => setConfirm(false)}
                />
            )}
        </div>
    )
}

function TearCard({ tear: t, now, post }: { tear: Tear; now: number; post: Post }) {
    const [confirm, setConfirm] = useState(false)
    const state = t.ended_at ? `${ENDED[t.end_reason ?? ''] ?? 'closed'}`
        : t.opened_at ? `open, ${timeLeft(t.ends_at, now)} left`
        : `opens in ${timeLeft(t.starts_at, now)}${t.warn_at && !t.warned_at ? `, warning in ${timeLeft(t.warn_at, now)}` : t.warned_at ? ', warned' : ''}`
    const bonus = Math.round((Number(t.xp_multiplier) - 1) * 100)
    return (
        <div className="ev-admin-live">
            <div className="ev-admin-live-head">
                <span className="ev-admin-name">{t.name}</span>
                <span>over {t.location ?? 'nowhere'}{t.island ? ` (${t.island})` : ''}</span>
                <span className="gold-text">+{bonus}%</span>
                <span className="tabular-num">{t.pool_left.toLocaleString()} of {t.pool_total.toLocaleString()} left</span>
                <span>{state}</span>
                <span className="ev-admin-muted">
                    {t.min_kills ?? 5} kills to place{t.per_player_cap ? `, ${t.per_player_cap} a player at most` : ''}
                </span>
            </div>
            {t.standings.length > 0 && (
                <p className="ev-admin-note">
                    {t.standings.map((s, i) => `${i + 1}. ${s.name} ${s.kills}`).join(' · ')}
                </p>
            )}
            {t.rewards.length > 0 && (
                <p className="ev-admin-note">
                    Paid: {t.rewards.map(r => `${r.name} ${r.gold.toLocaleString()}g for ${r.kills}`).join(', ')}
                </p>
            )}
            {!t.ended_at && (
                <div className="ev-admin-actions">
                    <button className="btn btn-red" onClick={() => setConfirm(true)}>Close It</button>
                </div>
            )}
            {confirm && (
                <ConfirmModal
                    message={`Close the tear over ${t.location ?? 'nowhere'} now? Fights there end after the creature in hand, and the top three are paid for what they have.`}
                    confirmLabel="Close It"
                    onConfirm={() => { setConfirm(false); post(`/tears/${t.id}/end`, {}, 'The tear is closed.') }}
                    onCancel={() => setConfirm(false)}
                />
            )}
        </div>
    )
}
