import { useState } from 'react'

// Ordering and filtering a grid of items, for display only: nothing is written
// back. One rule for every grid that offers it (the pack in LeftPanel.tsx,
// property, shop, and guild hall storage through StoreSortBar.tsx), so a
// "Name" sort or a "Food" chip means the same thing anywhere.
//
// `category` groups by KIND first, in the order a player reaches for things
// (gear, tools, food, provisions, materials, seeds, the rest), then by type,
// subtype, tier, and name. Type alone is too coarse: `material` is roughly half
// the item table, so without the later passes a "sorted" bag is still one
// enormous undifferentiated block.
//
// The filter is words, all of which must match (name, type, subtype, or kind);
// "t2" or "tier 2" keeps only that tier (2026-12-03).

export type ItemSortMode = 'category' | 'name' | 'quantity' | 'recent' | 'tier' | 'value'
export type ItemSortDir = 'asc' | 'desc'

export interface SortableItem {
    name: string
    quantity: number
    type?: string | null
    subtype?: string | null
    tier?: number | null
    /** Worth of one, in gold (items.value). */
    value?: number | null
    /** Ascends with when the stack was gained, where a grid has it (the pack). */
    id?: number | string
}

// ── Kinds: the chips ─────────────────────────────────────────────────────────

export type ItemKind = 'gear' | 'tools' | 'food' | 'provisions' | 'materials' | 'seeds' | 'other'

/** The chips, in the order Category sorts them. */
export const ITEM_KINDS: { kind: ItemKind; label: string }[] = [
    { kind: 'gear', label: 'Gear' },
    { kind: 'tools', label: 'Tools' },
    { kind: 'food', label: 'Food' },
    { kind: 'provisions', label: 'Provisions' },
    { kind: 'materials', label: 'Materials' },
    { kind: 'seeds', label: 'Seeds' },
]

const KIND_ORDER: Record<ItemKind, number> = {
    gear: 0, tools: 1, food: 2, provisions: 3, materials: 4, seeds: 5, other: 6,
}

const GEAR_TYPES = new Set(['weapon', 'armor', 'armour', 'jewelry', 'mount', 'ammo'])
const MATERIAL_TYPES = new Set(['material', 'log', 'plank', 'ore', 'ingot', 'rock', 'gem', 'fuel'])

/** Which chip an item falls under, from its type and subtype. */
export function itemKind(item: Pick<SortableItem, 'type' | 'subtype'>): ItemKind {
    const type = (item.type || '').toLowerCase()
    const subtype = (item.subtype || '').toLowerCase()
    if (GEAR_TYPES.has(type)) return 'gear'
    if (type === 'tool') return 'tools'
    if (type === 'food') return subtype === 'provision' ? 'provisions' : 'food'
    if (type === 'material' && subtype === 'seed') return 'seeds'
    if (MATERIAL_TYPES.has(type)) return 'materials'
    return 'other'
}

// ── The filter ───────────────────────────────────────────────────────────────

export interface ItemFilterOptions {
    /** A chip: only items of this kind. */
    kind?: ItemKind | null
    /** Any further test a grid wants (the pack's "Not yet given"). */
    keep?: (item: SortableItem) => boolean
}

/** Words to match, and a tier if the text names one ("t2", "tier 2"). */
function parseFilter(text: string): { words: string[]; tier: number | null } {
    const raw = text.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const words: string[] = []
    let tier: number | null = null
    for (let i = 0; i < raw.length; i++) {
        const w = raw[i]
        const short = /^t(\d)$/.exec(w)
        if (short) { tier = Number(short[1]); continue }
        if (w === 'tier' && /^\d$/.test(raw[i + 1] ?? '')) { tier = Number(raw[i + 1]); i++; continue }
        words.push(w)
    }
    return { words, tier }
}

/** Is any filter on? (So a grid can say "Showing N of M".) */
export function filterActive(text: string, opts: ItemFilterOptions = {}): boolean {
    return !!text.trim() || !!opts.kind || !!opts.keep
}

export function filterItems<T extends SortableItem>(items: T[], text: string, opts: ItemFilterOptions = {}): T[] {
    const { words, tier } = parseFilter(text)
    if (!words.length && tier == null && !opts.kind && !opts.keep) return items
    return items.filter(i => {
        const kind = itemKind(i)
        if (opts.kind && kind !== opts.kind) return false
        if (tier != null && Number(i.tier) !== tier) return false
        if (opts.keep && !opts.keep(i)) return false
        if (!words.length) return true
        const hay = [i.name, i.type, i.subtype, kind].map(s => (s || '').toLowerCase().replace(/_/g, ' ')).join(' | ')
        return words.every(w => hay.includes(w))
    })
}

// ── The sort ─────────────────────────────────────────────────────────────────

export function sortItems<T extends SortableItem>(items: T[], mode: ItemSortMode, dir: ItemSortDir, filter: string, opts: ItemFilterOptions = {}): T[] {
    const filtered = filterItems(items, filter, opts)

    const byName = (a: T, b: T) => a.name.localeCompare(b.name)
    const tierOf = (i: T) => Number(i.tier ?? 0)
    const worth = (i: T) => Number(i.value ?? 0) * Number(i.quantity ?? 0)
    const idOf = (i: T) => (typeof i.id === 'number' ? i.id : 0)

    // Comparators are written ascending; direction is applied once at the end,
    // so every mode reverses consistently and there is one place to get wrong.
    let cmp: (a: T, b: T) => number
    switch (mode) {
        case 'name':
            cmp = byName
            break
        case 'quantity':
            cmp = (a, b) => (a.quantity - b.quantity) || byName(a, b)
            break
        case 'recent':
            cmp = (a, b) => (idOf(a) - idOf(b)) || byName(a, b)
            break
        case 'tier':
            cmp = (a, b) => (tierOf(a) - tierOf(b)) || (KIND_ORDER[itemKind(a)] - KIND_ORDER[itemKind(b)]) || byName(a, b)
            break
        case 'value':
            // The whole stack's worth: what the pack is carrying, not one coin's.
            cmp = (a, b) => (worth(a) - worth(b)) || byName(a, b)
            break
        case 'category':
        default:
            cmp = (a, b) =>
                (KIND_ORDER[itemKind(a)] - KIND_ORDER[itemKind(b)]) ||
                (a.type || '').localeCompare(b.type || '') ||
                (a.subtype || '').localeCompare(b.subtype || '') ||
                (tierOf(a) - tierOf(b)) ||
                byName(a, b)
    }

    const sorted = [...filtered].sort(cmp)
    return dir === 'desc' ? sorted.reverse() : sorted
}

/** The direction a mode starts in when chosen. */
export function defaultDirFor(mode: ItemSortMode): ItemSortDir {
    return mode === 'quantity' || mode === 'recent' || mode === 'value' || mode === 'tier' ? 'desc' : 'asc'
}

// ── A storage grid's sort, remembered per grid (StoreSortBar.tsx) ────────────

export interface StoreSort { mode: ItemSortMode; dir: ItemSortDir; filter: string; kind: ItemKind | null }

export const SORT_MODES: { mode: ItemSortMode; label: string }[] = [
    { mode: 'category', label: 'Category' },
    { mode: 'name', label: 'Name' },
    { mode: 'quantity', label: 'Quantity' },
    { mode: 'tier', label: 'Tier' },
    { mode: 'value', label: 'Value' },
]

function remembered(key: string): Pick<StoreSort, 'mode' | 'dir'> {
    try {
        const saved = JSON.parse(localStorage.getItem(key) || 'null')
        if (saved && SORT_MODES.some(m => m.mode === saved.mode) && (saved.dir === 'asc' || saved.dir === 'desc')) return saved
    } catch { /* private window or bad data: the default */ }
    return { mode: 'category', dir: 'asc' }
}

/** The sort state for one grid, remembered under `key`. The search and chip are not. */
export function useStoreSort(key: string): [StoreSort, (next: StoreSort) => void] {
    const [sort, setSort] = useState<StoreSort>(() => ({ ...remembered(key), filter: '', kind: null }))
    const update = (next: StoreSort) => {
        setSort(next)
        try { localStorage.setItem(key, JSON.stringify({ mode: next.mode, dir: next.dir })) } catch { /* not saved */ }
    }
    return [sort, update]
}

/** Sort and filter a storage grid by its StoreSort. */
export function sortStore<T extends SortableItem>(items: T[], sort: StoreSort): T[] {
    return sortItems(items, sort.mode, sort.dir, sort.filter, { kind: sort.kind })
}
