import { useState, useEffect, useCallback } from 'react'
import { apiFetch } from '../lib/api'
import { getItemIcon } from '../lib/items'
import './PropertyStorage.css'
import StoreSortBar, { StoreAllShown, StoreNoMatch } from './StoreSortBar'
import { sortStore, useStoreSort } from '../lib/itemSort'
import { useItemTooltip } from './ItemTooltip'
import ErrorLine from './ErrorLine'
import { onSocket } from '../lib/socket'
import SharedLedger, { type LedgerLine } from './SharedLedger'

interface StoredItem { itemId: number; quantity: number; name: string; type: string; subtype?: string }

/** A row of the player's own pack, as /api/inventory returns it. */
interface CarriedItem {
    item_id: number
    quantity: number
    name: string
    type: string
    subtype?: string
    description?: string
    quality?: string
    /** Locked in the pack (server services/itemLocks.ts); "Store all shown" leaves it. */
    locked?: boolean
}

interface StorageState {
    hasProperty: boolean
    propertyType?: string
    propertyId?: number
    slots: number
    used: number
    items: StoredItem[]
    /** Shared stores only: whose it is, the partner being away from it, and the ledger. */
    owner?: string
    away?: boolean
    ledger?: LedgerLine[]
}

interface PropertyStorageProps {
    storeMode: boolean
    onToggleStoreMode: () => void
    storeAmount: number
    onStoreAmountChange: (n: number) => void
    /** bumped by the parent whenever the inventory changes, so the grid refreshes */
    refreshKey?: number
    /**
     * Someone else's homestead store this player holds a key to
     * (services/propertyPartners.ts). The moves go through the shared routes,
     * and Deposit Mode, which taps the real pack into the player's OWN store,
     * is not offered.
     */
    sharedPropertyId?: number
}

export default function PropertyStorage({
    storeMode, onToggleStoreMode, storeAmount, onStoreAmountChange, refreshKey, sharedPropertyId,
}: PropertyStorageProps) {
    const shared = sharedPropertyId !== undefined
    const base = shared ? '/api/property/shared' : '/api/property/storage'
    const [data, setData] = useState<StorageState | null>(null)
    const [loading, setLoading] = useState(true)
    // Stored items get the same tooltip the pack does.
    const { hoverProps, tooltipEl } = useItemTooltip()
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    // Kept as text so the field can be cleared/retyped; only valid values commit.
    const [amountText, setAmountText] = useState(String(storeAmount))
    useEffect(() => { setAmountText(String(storeAmount)) }, [storeAmount])

    /**
     * The pack, shown beneath the store.
     *
     * Deposit Mode works by tapping the real inventory panel, which is fine on
     * a desktop where both are on screen at once. On a phone they cannot be:
     * the homestead window covers the inventory, so there was NO way to deposit
     * anything at all until you got to a computer. A copy of the pack here,
     * tapped to send items up, is how the shop already solves it.
     */
    const [carried, setCarried] = useState<CarriedItem[]>([])
    const [sort, setSort] = useStoreSort('storageSort')

    const load = useCallback(() => {
        return Promise.all([
            apiFetch<StorageState>(shared ? `/api/property/shared/storage?propertyId=${sharedPropertyId}` : '/api/property/storage'),
            apiFetch<{ inventory: CarriedItem[] }>('/api/inventory'),
        ])
            .then(([store, pack]) => {
                setData(store)
                setCarried(pack.inventory ?? [])
            })
            .catch(() => setError('Could not open storage.'))
            .finally(() => setLoading(false))
    }, [shared, sharedPropertyId])
    useEffect(() => { load() }, [load, refreshKey])
    // The other keyholder of a shared store moved something.
    useEffect(() => onSocket('property_storage_changed', () => { load() }), [load])

    async function deposit(item: CarriedItem) {
        setBusy(true); setError('')
        try {
            const qty = Math.min(storeAmount || 1, item.quantity)
            await apiFetch(`${base}/deposit`, {
                method: 'POST',
                body: JSON.stringify({ itemId: item.item_id, quantity: qty, propertyId: sharedPropertyId }),
            })
            await load()
            // The inventory panel hears about this from the server's
            // inventory_changed socket event, which the deposit path now
            // emits the same way withdraw always has.
        } catch (e: any) {
            setError(e.message || 'That did not work.')
        } finally {
            setBusy(false)
        }
    }

    /** Every stack the filter shows, whole (StoreAllShown). */
    async function depositShown(itemIds: number[]) {
        setBusy(true); setError('')
        try {
            const r = await apiFetch<{ message?: string; skipped?: number; locked?: number }>('/api/property/storage/deposit-many', {
                method: 'POST',
                body: JSON.stringify({ itemIds }),
            })
            await load()
            // Said only when something was left behind (no room, or locked).
            if ((r.skipped || r.locked) && r.message) setError(r.message)
        } catch (e) {
            setError(e instanceof Error ? e.message : 'That did not work.')
        } finally {
            setBusy(false)
        }
    }

    async function withdraw(item: StoredItem) {
        setBusy(true); setError('')
        try {
            const qty = Math.min(storeAmount || 1, item.quantity)
            await apiFetch(`${base}/withdraw`, {
                method: 'POST',
                body: JSON.stringify({ itemId: item.itemId, quantity: qty, propertyId: sharedPropertyId }),
            })
            await load()
        } catch (e: any) {
            setError(e.message || 'That did not work.')
        } finally {
            setBusy(false)
        }
    }

    if (loading) return <p className="store-empty">Opening the store…</p>
    if (!data?.hasProperty) {
        return <p className="store-empty">
            {shared
                ? (data?.away ? `Stand at ${data.owner ?? 'their'}'s homestead to use its storage.` : 'That homestead is no longer shared with you.')
                : 'You have nothing of your own here.'}
        </p>
    }

    const full = data.used >= data.slots


    return (
        <div className="store">
            <div className="store-head">
                <span className={full ? 'store-full' : ''}>{data.used} / {data.slots} slots</span>
                <div className="store-controls">
                    <label className="store-amt-label">
                        Amount
                        <input
                            className="store-amt"
                            type="number"
                            min={1}
                            value={amountText}
                            onChange={e => {
                                const text = e.target.value
                                setAmountText(text)
                                const n = parseInt(text)
                                if (!Number.isNaN(n) && n >= 1) onStoreAmountChange(n)
                            }}
                            onBlur={() => {
                                const n = parseInt(amountText)
                                if (Number.isNaN(n) || n < 1) { setAmountText('1'); onStoreAmountChange(1) }
                            }}
                        />
                    </label>
                    {!shared && <button
                        className={`store-mode-btn ${storeMode ? 'active' : ''}`}
                        onClick={onToggleStoreMode}
                        title={storeMode
                            ? 'Deposit Mode ON. Tap items in your inventory to store them'
                            : 'Turn on Deposit Mode, then tap items in your inventory to store them'}
                    >
                        {storeMode ? 'Deposit Mode: ON' : 'Deposit Mode: OFF'}
                    </button>}
                </div>
            </div>

            {!shared && storeMode && (
                <p className="store-note">Tap items in your inventory to store them. Tap items in storage to take them back.</p>
            )}
            {full && <p className="store-note">The store is full, though existing stacks can still be topped up.</p>}
            <ErrorLine message={error} className="store-error" />

            <StoreSortBar sort={sort} onChange={setSort} items={data.items} />

            <div className="store-grid panel-inset">
                {data.items.length === 0 && <p className="store-empty">Nothing stored here yet.</p>}
                <StoreNoMatch items={data.items} sort={sort} />
                {sortStore(data.items, sort).map(item => (
                    <div
                        key={item.itemId}
                        className="inventory-slot occupied store-slot"
                        {...hoverProps(item, `Left-click to take ${Math.min(storeAmount || 1, item.quantity)}`)}
                        onClick={() => !busy && withdraw(item)}
                    >
                        <img
                            src={getItemIcon(item.name)}
                            alt={item.name}
                            className="inventory-item-icon"
                            onError={e => {
                                e.currentTarget.style.display = 'none'
                                e.currentTarget.nextElementSibling?.setAttribute('style', '')
                            }}
                        />
                        <span className="store-fallback" style={{ display: 'none' }}>{item.name}</span>
                        <span className="inventory-item-qty">{item.quantity.toLocaleString()}</span>
                    </div>
                ))}
            </div>

            {/* Carrying. Works on any screen and needs no mode: tap to store,
                tap above to take back. Deposit Mode still works for tapping the
                real inventory panel on a desktop. */}
            <div className="store-section-row">
                <p className="store-section">Carrying</p>
                {!shared && <StoreAllShown items={carried} sort={sort} idOf={i => i.item_id} onStore={depositShown} disabled={busy} />}
            </div>
            <div className="store-grid panel-inset">
                {carried.length === 0 && <p className="store-empty">Your pack is empty.</p>}
                <StoreNoMatch items={carried} sort={sort} />
                {sortStore(carried, sort).map(item => (
                    <div
                        key={item.item_id}
                        className="inventory-slot occupied store-slot"
                        {...hoverProps(item, `Left-click to store ${Math.min(storeAmount || 1, item.quantity)}`)}
                        onClick={() => !busy && deposit(item)}
                    >
                        <img
                            src={getItemIcon(item.name)}
                            alt={item.name}
                            className="inventory-item-icon"
                            onError={e => {
                                e.currentTarget.style.display = 'none'
                                e.currentTarget.nextElementSibling?.setAttribute('style', '')
                            }}
                        />
                        <span className="store-fallback" style={{ display: 'none' }}>{item.name}</span>
                        <span className="inventory-item-qty">{item.quantity.toLocaleString()}</span>
                    </div>
                ))}
            </div>
            {shared && data.ledger && <SharedLedger lines={data.ledger} />}
            {tooltipEl}
        </div>
    )
}
