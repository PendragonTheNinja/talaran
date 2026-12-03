import { useState, useEffect, useCallback, useRef } from 'react'
import { getItemIcon } from '../lib/items'
import { apiFetch } from '../lib/api'
import { useItemTooltip } from './ItemTooltip'
import { openChatChannel } from '../lib/chatChannel'
import { fmtAmount } from '../lib/lootAmount'

// Loot log content. The shell (launcher, tabs, close) lives in LogPanel.tsx.
//
// Built as an icon grid rather than a list of names: a session produces hundreds
// of rows of a dozen distinct things, and a picture with a number on it is read
// at a glance where a column of text has to be read line by line.

export interface LootEntry {
    kind: 'item' | 'xp'
    name: string
    amount: number
    lastAt: string
    value: number | null
}

interface Source {
    source: string
    actions: number
    firstAt: string
    lastAt: string
    items: LootEntry[]
    xp: LootEntry[]
    totalValue: number | null
}

interface LootLogData {
    sources: Source[]
    totals: { items: number; xp: Array<{ skill: string; xp: number }>; value: number | null }
    since: string | null
}

interface LootLogProps {
    refreshKey: number
}

const REFETCH_THROTTLE_MS = 2000
const SUMMARY_KEY = 'talaran-loot-summary-shut'


function fmtSince(iso: string | null): string {
    if (!iso) return ''
    const d = new Date(iso)
    const sameDay = d.toDateString() === new Date().toDateString()
    return sameDay
        ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' '
        + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** Initials for an item with no art yet, so a tile is never an empty square. */
function initials(name: string): string {
    return name.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()
}

/**
 * One tile: art, or a labelled placeholder when the art does not exist yet.
 *
 * Hiding a broken image (the pattern used elsewhere in the client) leaves the
 * count floating over nothing in a grid. Talaran has far more items than icons,
 * and every new skill ships before its art, so missing art is a permanent state
 * that has to look deliberate rather than broken.
 */
function Tile({ src, label, amount, title, hover }: {
    src: string; label: string; amount: number; title?: string
    /** Item tiles get the shared tooltip; the XP tiles are not items. */
    hover?: Record<string, unknown>
}) {
    const [failed, setFailed] = useState(false)
    return (
        <div className="loot-tile" title={title} {...hover}>
            {failed
                ? <span className="loot-tile-fallback">{initials(label)}</span>
                : <img src={src} alt="" className="loot-tile-img" onError={() => setFailed(true)} />}
            <span className="loot-tile-count">{fmtAmount(amount)}</span>
        </div>
    )
}

/**
 * One source's tiles: its items, then the experience it paid. Drawn the same
 * in your own log and in a log someone shared to chat (LootShareChip.tsx), so
 * the two can never disagree about what a haul looks like.
 */
export function LootCardGrid({ items, xp }: { items: LootEntry[]; xp: LootEntry[] }) {
    // Item tooltips, shared with the pack.
    const { hoverProps, tooltipEl } = useItemTooltip()
    return (
        <>
            <div className="loot-grid">
                {items.map(it => (
                    <Tile
                        key={`i-${it.name}`}
                        src={getItemIcon(it.name)}
                        label={it.name}
                        amount={it.amount}
                        hover={hoverProps(
                            { name: it.name },
                            it.value !== null
                                ? `×${it.amount.toLocaleString()} · worth ${it.value.toLocaleString()}g`
                                : `×${it.amount.toLocaleString()}`,
                        )}
                    />
                ))}
                {xp.map(x => (
                    <Tile
                        key={`x-${x.name}`}
                        src={`/images/skills/${x.name.replace(/ /g, '_')}Skill.png`}
                        label={x.name}
                        amount={x.amount}
                        title={`${x.amount.toLocaleString()} ${x.name} experience`}
                    />
                ))}
            </div>
            {tooltipEl}
        </>
    )
}

export default function LootLog({ refreshKey }: LootLogProps) {
    const [data, setData] = useState<LootLogData | null>(null)
    const [error, setError] = useState('')
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
    const [sort, setSort] = useState<'recent' | 'largest'>('recent')
    const [confirmClear, setConfirmClear] = useState(false)
    // Search (Nathan, 2026-12-03): words, all of which must match a source's
    // name or something it brought in. Not remembered.
    const [query, setQuery] = useState('')
    // The totals at the top fold down to their first line, remembered on this device.
    const [summaryShut, setSummaryShut] = useState(() => {
        try { return localStorage.getItem(SUMMARY_KEY) === '1' } catch { return false }
    })
    const toggleSummary = () => setSummaryShut(s => {
        try { localStorage.setItem(SUMMARY_KEY, s ? '0' : '1') } catch { /* this visit only */ }
        return !s
    })
    // What the Share button last said for each source: shared, or why not.
    const [shareNote, setShareNote] = useState<Record<string, { ok: boolean; text: string }>>({})
    const lastFetch = useRef(0)

    const load = useCallback(async () => {
        try {
            setData(await apiFetch<LootLogData>('/api/loot-log'))
            setError('')
        } catch {
            setError('Could not read the log.')
        }
    }, [])

    useEffect(() => { load() }, [load])

    // Actions complete every few seconds on a fast skill, so refetching on each
    // one would hammer the endpoint for a panel nobody is staring at that hard.
    useEffect(() => {
        const now = Date.now()
        const wait = Math.max(0, REFETCH_THROTTLE_MS - (now - lastFetch.current))
        const id = setTimeout(() => { lastFetch.current = Date.now(); load() }, wait)
        return () => clearTimeout(id)
    }, [refreshKey, load])

    async function clear(source?: string) {
        try {
            setData(await apiFetch<LootLogData>('/api/loot-log/clear', {
                method: 'POST',
                body: JSON.stringify(source ? { source } : {}),
            }))
            setConfirmClear(false)
        } catch {
            setError('Could not clear the log.')
        }
    }

    // Share one source to the chat channel open now (Nathan, 2026-12-01). The
    // server builds the line and a frozen copy from this player's own log
    // (server services/lootShares.ts); only the source's name is sent.
    async function share(source: string) {
        const channel = openChatChannel()
        try {
            await apiFetch('/api/chat/send', { method: 'POST', body: JSON.stringify({ channel, lootShare: source }) })
            setShareNote(n => ({ ...n, [source]: { ok: true, text: `Shared to ${channel[0].toUpperCase()}${channel.slice(1)}` } }))
        } catch (err) {
            setShareNote(n => ({ ...n, [source]: { ok: false, text: err instanceof Error ? err.message : 'Could not share that.' } }))
        }
        setTimeout(() => setShareNote(n => { const rest = { ...n }; delete rest[source]; return rest }), 4000)
    }

    if (error) return <p className="loot-empty">{error}</p>
    if (!data) return <p className="loot-empty">Reading the log…</p>

    if (data.sources.length === 0) {
        return (
            <p className="loot-empty">
                Nothing gathered yet. Everything you earn from here on will be listed.
            </p>
        )
    }

    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const matches = (s: Source) => {
        if (!words.length) return true
        const hay = [s.source, ...s.items.map(i => i.name), ...s.xp.map(x => x.name)].join(' | ').toLowerCase()
        return words.every(w => hay.includes(w))
    }
    const sources = data.sources.filter(matches).sort((a, b) => (
        sort === 'recent'
            ? b.lastAt.localeCompare(a.lastAt)
            : b.items.reduce((n, i) => n + i.amount, 0) - a.items.reduce((n, i) => n + i.amount, 0)
    ))

    return (
        <div className="loot-wrap">
            <div className="loot-summary">
                <div className="loot-summary-line">
                    <span className="loot-total">{data.totals.items.toLocaleString()} items</span>
                    {/* Base worth, not a merchant's offer: a pawnbroker pays 35%
                        of this and a player shop lands nearer it. Null when
                        nothing in the log has a derived value yet. */}
                    {data.totals.value !== null && (
                        <span className="loot-value">{data.totals.value.toLocaleString()}g worth</span>
                    )}
                    {data.since && <span className="loot-since">since {fmtSince(data.since)}</span>}
                    <button className="loot-summary-toggle" onClick={toggleSummary}
                        aria-expanded={!summaryShut} title={summaryShut ? 'Show the totals' : 'Fold the totals away'}>
                        {summaryShut ? '▾' : '▴'}
                    </button>
                </div>
                {!summaryShut && data.totals.xp.length > 0 && (
                    <div className="loot-xp-row">
                        {data.totals.xp.map(x => (
                            <span key={x.skill} className="loot-xp-chip">
                                {x.skill} <strong>{fmtAmount(x.xp)}</strong>
                            </span>
                        ))}
                    </div>
                )}
                {!summaryShut && <div className="loot-controls">
                    <button
                        className="loot-btn"
                        onClick={() => setSort(s => (s === 'recent' ? 'largest' : 'recent'))}
                        title="Change the order these are listed in"
                    >
                        {sort === 'recent' ? 'Recent' : 'Largest'}
                    </button>
                    {confirmClear ? (
                        <>
                            <button className="loot-btn danger" onClick={() => clear()}>Confirm</button>
                            <button className="loot-btn" onClick={() => setConfirmClear(false)}>Keep</button>
                        </>
                    ) : (
                        <button className="loot-btn" onClick={() => setConfirmClear(true)}>Clear all</button>
                    )}
                </div>}
            </div>

            <input
                className="loot-search"
                type="text"
                placeholder="Search the log…"
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Escape') setQuery('') }}
            />
            {sources.length === 0 && <p className="loot-empty">Nothing in the log matches.</p>}

            {sources.map(s => {
                const shut = collapsed[s.source]
                return (
                    <div key={s.source} className="loot-source">
                        <button
                            className="loot-source-head"
                            onClick={() => setCollapsed(c => ({ ...c, [s.source]: !c[s.source] }))}
                        >
                            <span className="loot-source-name">{s.source}</span>
                            {/* Worth of this source's haul, visible while the
                                section is collapsed so a long log can be scanned
                                for where the gold actually came from. */}
                            {s.totalValue !== null && (
                                <span className="loot-source-value">{s.totalValue.toLocaleString()}g</span>
                            )}
                            <span className="loot-source-actions">×{s.actions.toLocaleString()}</span>
                            <span className="loot-source-caret">{shut ? '▾' : '▴'}</span>
                        </button>

                        {!shut && (
                            <>
                                <LootCardGrid items={s.items} xp={s.xp} />
                                <div className="loot-source-actions-row">
                                    <button
                                        className="loot-btn subtle"
                                        onClick={() => clear(s.source)}
                                        title="Remove just this activity from the log"
                                    >
                                        Clear this
                                    </button>
                                    <button
                                        className="loot-btn subtle"
                                        onClick={() => share(s.source)}
                                        title="Post this to the chat channel you have open"
                                    >
                                        Share
                                    </button>
                                    {shareNote[s.source] && (
                                        <span className={`loot-share-note${shareNote[s.source].ok ? '' : ' bad'}`}>
                                            {shareNote[s.source].text}
                                        </span>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                )
            })}
        </div>
    )
}
