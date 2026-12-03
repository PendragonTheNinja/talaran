import { useState, useEffect, useMemo } from 'react'
import { getItemIcon } from '../lib/items'
import './ManualItemIndex.css'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000'

interface IndexItem {
    name: string
    type: string
    subtype: string | null
    tier: number | null
    quality: string | null
}

const sentence = (v: string) => v.charAt(0).toUpperCase() + v.slice(1)

/** A museum's hold on an item, for the logged-in reader (server museumLedger). */
interface LedgerEntry { museum: string; given: boolean }
type MuseumFilter = 'all' | 'given' | 'missing'

/**
 * Every item, searchable.
 *
 * Item pages were previously reachable only by clicking a name inside a table,
 * which meant most items had a page nobody could get to. This is the front door.
 *
 * The whole list is fetched once and filtered in the browser. At a couple of
 * hundred items that is a few kilobytes and the search responds on the
 * keystroke, which matters far more here than saving the bytes: somebody
 * looking up an item usually knows roughly what it is called and wants to stop
 * typing as soon as they see it.
 *
 * Logged in, it also marks what the reader has given to a museum, and can list
 * only what they have not, by museum (Bubbleman, forum 2026-11-30). The page
 * is public, so the ledger is asked for with the token directly and a refusal
 * is ignored: apiFetch would send a logged-out visitor home.
 */
export default function ManualItemIndex({ onOpen }: { onOpen: (name: string) => void }) {
    const [items, setItems] = useState<IndexItem[]>([])
    const [query, setQuery] = useState('')
    const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
    const [ledger, setLedger] = useState<Map<string, LedgerEntry> | null>(null)
    const [filter, setFilter] = useState<MuseumFilter>('all')

    useEffect(() => {
        fetch(`${API_URL}/api/manual/items`)
            .then(r => (r.ok ? r.json() : Promise.reject()))
            .then(d => { setItems(d.items || []); setState('ready') })
            .catch(() => setState('error'))
        let token: string | null = null
        try { token = localStorage.getItem('talaran_token') } catch { /* no storage: no ledger */ }
        if (!token) return
        fetch(`${API_URL}/api/museum/ledger`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => (r.ok ? r.json() : Promise.reject()))
            .then((d: { items: ({ item: string } & LedgerEntry)[] }) =>
                setLedger(new Map(d.items.map(e => [e.item, { museum: e.museum, given: e.given }]))))
            .catch(() => { /* logged out or expired: the plain index */ })
    }, [])

    const museumCounts = useMemo(() => {
        if (!ledger) return null
        let given = 0
        for (const e of ledger.values()) if (e.given) given++
        return { given, missing: ledger.size - given }
    }, [ledger])

    const groups = useMemo(() => {
        const q = query.trim().toLowerCase()
        // Matches the type and subtype too, so "ore" finds every ore and "bow"
        // finds the bows without anyone having to know the exact name.
        const hits = q
            ? items.filter(i =>
                i.name.toLowerCase().includes(q)
                || i.type.toLowerCase().includes(q)
                || (i.subtype || '').toLowerCase().includes(q))
            : items

        // The museum filter: what is given, or what is still to give, grouped
        // by the museum that wants it, so the list reads as a round of visits.
        if (ledger && filter !== 'all') {
            const want = filter === 'given'
            const byMuseum = new Map<string, IndexItem[]>()
            for (const i of hits) {
                const e = ledger.get(i.name)
                if (!e || e.given !== want) continue
                byMuseum.set(e.museum, [...(byMuseum.get(e.museum) || []), i])
            }
            return [...byMuseum.entries()].sort((a, b) => a[0].localeCompare(b[0]))
        }

        const byType = new Map<string, IndexItem[]>()
        for (const i of hits) {
            byType.set(i.type, [...(byType.get(i.type) || []), i])
        }
        return [...byType.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    }, [items, query, ledger, filter])

    const total = groups.reduce((n, [, list]) => n + list.length, 0)

    return (
        <div className="mindex">
            <div className="mindex-search">
                <input
                    type="search"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder="Search every item"
                    aria-label="Search items"
                    autoComplete="off"
                />
                <span className="mindex-count">
                    {state === 'loading' ? '' : `${total} ${total === 1 ? 'item' : 'items'}`}
                </span>
            </div>

            {ledger && museumCounts && (
                <div className="mindex-museum" role="group" aria-label="Museum">
                    <span className="mindex-museum-label">Museums</span>
                    <button className={`mindex-chip ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>All</button>
                    <button className={`mindex-chip ${filter === 'given' ? 'on' : ''}`} onClick={() => setFilter('given')}>
                        Given <span className="mindex-chip-n">{museumCounts.given}</span>
                    </button>
                    <button className={`mindex-chip ${filter === 'missing' ? 'on' : ''}`} onClick={() => setFilter('missing')}>
                        Not yet given <span className="mindex-chip-n">{museumCounts.missing}</span>
                    </button>
                </div>
            )}

            {state === 'error' && (
                <p className="mindex-message">The index could not be read just now.</p>
            )}

            {state === 'ready' && total === 0 && (
                <p className="mindex-message">Nothing matches that.</p>
            )}

            {groups.map(([type, list]) => (
                <section className="mindex-group" key={type}>
                    <h2 className="mindex-group-title">
                        {filter === 'all' ? sentence(type) : type}
                        {filter === 'missing' && <span className="mindex-group-note"> · {list.length} to give</span>}
                    </h2>
                    <ul className="mindex-list">
                        {list.map(i => {
                            const given = ledger?.get(i.name)?.given ?? false
                            return (
                            <li key={i.name}>
                                <button className={`mindex-item ${given ? 'given' : ''}`} onClick={() => onOpen(i.name)}>
                                    <img
                                        src={getItemIcon(i.name)}
                                        alt=""
                                        aria-hidden="true"
                                        className="mindex-icon"
                                        loading="lazy"
                                        onError={e => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden' }}
                                    />
                                    <span className="mindex-name">{i.name}</span>
                                    {given && <span className="mindex-given">Given</span>}
                                    {i.tier ? <span className="mindex-tier">Tier {i.tier}</span> : null}
                                </button>
                            </li>
                            )
                        })}
                    </ul>
                </section>
            ))}
        </div>
    )
}
