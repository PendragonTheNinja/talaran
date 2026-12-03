import './PropertyStorage.css'
import {
    ITEM_KINDS, SORT_MODES, defaultDirFor, filterActive, filterItems,
    type ItemSortMode, type SortableItem, type StoreSort,
} from '../lib/itemSort'

// Search, kind chips, and sort for a storage grid (property, shop, and guild
// hall storage), the same choices the pack offers in LeftPanel.tsx. The sort is
// remembered per grid in this browser only; the search and chip are not.
// Search takes several words, all of which must match, and "t2" or "tier 2".

export default function StoreSortBar({ sort, onChange, items }: {
    sort: StoreSort
    onChange: (next: StoreSort) => void
    /** The store's own items, so the bar can say how many a filter shows. */
    items?: SortableItem[]
}) {
    const on = filterActive(sort.filter, { kind: sort.kind })
    const shown = on && items ? filterItems(items, sort.filter, { kind: sort.kind }).length : 0
    return (
        <div className="store-sortbar-wrap">
            <div className="store-sortbar">
                {/* The count sits inside the search box, over its right
                    edge, so turning a filter on moves nothing on the page. */}
                <span className="store-search-wrap">
                    <input
                        className="store-search"
                        type="text"
                        placeholder="Search, or t2 for a tier…"
                        value={sort.filter}
                        onChange={e => onChange({ ...sort, filter: e.target.value })}
                    />
                    {on && items && (
                        <span className="filter-showing">
                            {shown.toLocaleString()} of {items.length.toLocaleString()}
                            <button type="button" className="filter-clear" onClick={() => onChange({ ...sort, filter: '', kind: null })}>Clear</button>
                        </span>
                    )}
                </span>
                <select
                    className="store-sort-select"
                    value={sort.mode}
                    onChange={e => {
                        const mode = e.target.value as ItemSortMode
                        onChange({ ...sort, mode, dir: defaultDirFor(mode) })
                    }}
                >
                    {SORT_MODES.map(m => <option key={m.mode} value={m.mode}>{m.label}</option>)}
                </select>
                <button
                    type="button"
                    className="store-sort-dir"
                    title={sort.dir === 'asc' ? 'Ascending' : 'Descending'}
                    onClick={() => onChange({ ...sort, dir: sort.dir === 'asc' ? 'desc' : 'asc' })}
                >
                    {sort.dir === 'asc' ? '↑' : '↓'}
                </button>
            </div>
            <div className="kind-chips">
                {ITEM_KINDS.map(k => (
                    <button
                        key={k.kind}
                        type="button"
                        className={`kind-chip ${sort.kind === k.kind ? 'active' : ''}`}
                        onClick={() => onChange({ ...sort, kind: sort.kind === k.kind ? null : k.kind })}
                    >
                        {k.label}
                    </button>
                ))}
            </div>
        </div>
    )
}

/** Said inside a grid when it holds things but the filter hides them all. */
export function StoreNoMatch({ items, sort }: { items: SortableItem[]; sort: StoreSort }) {
    if (!items.length || !filterActive(sort.filter, { kind: sort.kind })) return null
    if (filterItems(items, sort.filter, { kind: sort.kind }).length) return null
    return <p className="store-empty">Nothing here matches.</p>
}

/**
 * "Store all shown" (Nathan, 2026-12-03): with a filter on, every stack of the
 * pack it shows goes into storage whole, in one request (server depositMany in
 * services/property.ts). Shown only while a filter is on, so a stray tap never
 * empties the whole pack; locked items are left behind by the server.
 */
export function StoreAllShown<T extends SortableItem & { locked?: boolean }>({ items, sort, idOf, onStore, disabled }: {
    items: T[]
    sort: StoreSort
    idOf: (item: T) => number
    onStore: (itemIds: number[]) => void
    disabled?: boolean
}) {
    if (!filterActive(sort.filter, { kind: sort.kind })) return null
    const shown = filterItems(items, sort.filter, { kind: sort.kind }).filter(i => !i.locked)
    if (!shown.length) return null
    return (
        <button type="button" className="store-all-btn" disabled={disabled} onClick={() => onStore(shown.map(idOf))}>
            Store all shown ({shown.length.toLocaleString()})
        </button>
    )
}
