import { useState, useEffect, useRef } from 'react'
import { apiFetch } from '../lib/api'
import { getItemIcon } from '../lib/items'
import { listWords } from '../lib/listWords'
import { TRADE_OFFER_EVENT, PACK_OPEN_EVENT, tradeOfferSetting, setTradeOfferSetting, type TradeOfferSetting } from '../lib/tradeOffer'
import { useIsMobile } from '../lib/useIsMobile'
import './TradeWindow.css'
import { useItemTooltip } from './ItemTooltip'
import ErrorLine from './ErrorLine'

/**
 * A trade between two players in a port (Nathan, 2026-12-03, rebuilt): two
 * tables facing each other, what each side puts down shown as the pack's own
 * tiles, gold offered with a button that says when it is on the table, every
 * change the other side makes called out, and a closing card that says what
 * moved. The server is unchanged (routes/trades.ts): every offer bumps a
 * version, and Accept sends back the one on screen (audit H5).
 */

interface TradeItem {
    player_id: number
    item_id: number
    name: string
    type: string
    quantity: number
}

interface TradeGold {
    player_id: number
    gold_amount: number
}

interface TradeWindowProps {
    tradeId: number
    myPlayerId: number
    otherPlayer: { id: number; username: string }
    initialOffers: TradeItem[]
    initialGold: TradeGold[]
    isPlayer1: boolean
    /** The offer version this window opened on. */
    initialOfferVersion: number
    onClose: () => void
    onInventoryClick: (enabled: boolean) => void
}

const GOLD_STEPS = [10, 100, 1000]

/** "3 Granite, 2 Wolf Pelt, and 250 gold", or "nothing". */
function describe(items: TradeItem[], gold: number): string {
    const parts = items.map(i => (i.quantity > 1 ? `${i.quantity.toLocaleString()} ${i.name}` : i.name))
    if (gold > 0) parts.push(`${gold.toLocaleString()} gold`)
    return parts.length ? listWords(parts) : 'nothing'
}

/** "3 items and 250 gold", short, for the line above Accept. */
function tally(items: TradeItem[], gold: number): string {
    const n = items.reduce((s, i) => s + i.quantity, 0)
    const parts = [...(n > 0 ? [`${n.toLocaleString()} item${n === 1 ? '' : 's'}`] : []), ...(gold > 0 ? [`${gold.toLocaleString()} gold`] : [])]
    return parts.length ? listWords(parts) : 'nothing'
}

export default function TradeWindow({
    tradeId,
    myPlayerId,
    otherPlayer,
    initialOffers,
    initialGold,
    isPlayer1,
    initialOfferVersion,
    onClose,
    onInventoryClick,
}: TradeWindowProps) {
    const [offerVersion, setOfferVersion] = useState(initialOfferVersion)
    const { hoverProps, tooltipEl } = useItemTooltip()
    const [offers, setOffers] = useState<TradeItem[]>(initialOffers)
    const [gold, setGold] = useState<TradeGold[]>(initialGold)
    const [myAccepted, setMyAccepted] = useState(false)
    const [theirAccepted, setTheirAccepted] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [completed, setCompleted] = useState(false)
    const [cancelled, setCancelled] = useState<string | null>(null)
    // Their side changed since you last looked: a line, and the changed tiles glow.
    const [theirChange, setTheirChange] = useState(false)
    const [changedIds, setChangedIds] = useState<Set<number>>(new Set())
    // The gold box, and the purse it may not exceed.
    const [goldDraft, setGoldDraft] = useState('')
    const [purse, setPurse] = useState<number | null>(null)
    const [goldBusy, setGoldBusy] = useState(false)
    // How much one tap on a pack item offers (lib/tradeOffer.ts).
    const [offerSetting, setOfferSetting] = useState<TradeOfferSetting>(tradeOfferSetting())
    // On a phone the window covers the pack, so it folds to a bar at the foot
    // while the player taps items in (Items tab), and opens again from the bar.
    const isMobile = useIsMobile()
    const [folded, setFolded] = useState(false)
    const foldToPack = () => {
        setFolded(true)
        window.dispatchEvent(new Event(PACK_OPEN_EVENT))
    }

    const isPlayer1Ref = useRef(isPlayer1)
    useEffect(() => { isPlayer1Ref.current = isPlayer1 }, [isPlayer1])
    const lastTheirsRef = useRef<string>('')

    const myOffers = offers.filter(o => o.player_id === myPlayerId)
    const theirOffers = offers.filter(o => o.player_id === otherPlayer.id)
    const myGoldOffer = gold.find(g => g.player_id === myPlayerId)?.gold_amount || 0
    const theirGoldOffer = gold.find(g => g.player_id === otherPlayer.id)?.gold_amount || 0

    useEffect(() => {
        onInventoryClick(true)
        return () => onInventoryClick(false)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // The purse, so the gold buttons never offer more than is carried.
    const loadPurse = () => {
        apiFetch<{ player: { gold: number } }>('/api/player/me')
            .then(d => setPurse(Number(d.player?.gold ?? 0)))
            .catch(() => { /* the server still refuses too much */ })
    }
    useEffect(loadPurse, [])

    // The amount control lives here; a refusal from the pack lands here too.
    useEffect(() => {
        const on = (e: Event) => {
            const d = (e as CustomEvent).detail as { setting?: TradeOfferSetting; error?: string }
            if (d.setting) setOfferSetting(d.setting)
            if (d.error) setError(d.error)
        }
        window.addEventListener(TRADE_OFFER_EVENT, on)
        return () => window.removeEventListener(TRADE_OFFER_EVENT, on)
    }, [])

    useEffect(() => {
        const handleUpdate = (e: any) => {
            const next: TradeItem[] = e.detail.offers
            const nextGold: TradeGold[] = e.detail.gold
            // What the other side put down, before and after: a change is said aloud.
            const theirsNow = JSON.stringify([
                next.filter(o => o.player_id === otherPlayer.id).map(o => [o.item_id, o.quantity]).sort(),
                nextGold.find(g => g.player_id === otherPlayer.id)?.gold_amount || 0,
            ])
            if (lastTheirsRef.current && theirsNow !== lastTheirsRef.current) {
                setTheirChange(true)
                const before = new Map(offers.filter(o => o.player_id === otherPlayer.id).map(o => [o.item_id, o.quantity]))
                const changed = new Set(next.filter(o => o.player_id === otherPlayer.id && before.get(o.item_id) !== o.quantity).map(o => o.item_id))
                setChangedIds(changed)
                window.setTimeout(() => setChangedIds(new Set()), 2500)
            }
            lastTheirsRef.current = theirsNow
            setOffers(next)
            setGold(nextGold)
            if (typeof e.detail.offerVersion === 'number') setOfferVersion(e.detail.offerVersion)
            setMyAccepted(false)
            setTheirAccepted(false)
            setError(null)
        }
        const handleAcceptance = (e: any) => {
            const p1Accepted = e.detail.player1Accepted
            const p2Accepted = e.detail.player2Accepted
            setMyAccepted(isPlayer1Ref.current ? p1Accepted : p2Accepted)
            setTheirAccepted(isPlayer1Ref.current ? p2Accepted : p1Accepted)
        }
        const handleComplete = () => setCompleted(true)
        const handleCancelled = (e: any) => setCancelled(e.detail.reason)

        window.addEventListener('trade_offer_updated', handleUpdate)
        window.addEventListener('trade_acceptance_updated', handleAcceptance)
        window.addEventListener('trade_completed', handleComplete)
        window.addEventListener('trade_cancelled', handleCancelled)
        return () => {
            window.removeEventListener('trade_offer_updated', handleUpdate)
            window.removeEventListener('trade_acceptance_updated', handleAcceptance)
            window.removeEventListener('trade_completed', handleComplete)
            window.removeEventListener('trade_cancelled', handleCancelled)
        }
    }, [offers, otherPlayer.id])

    // The first offer seen is the baseline, not a change.
    useEffect(() => {
        lastTheirsRef.current = JSON.stringify([
            initialOffers.filter(o => o.player_id === otherPlayer.id).map(o => [o.item_id, o.quantity]).sort(),
            initialGold.find(g => g.player_id === otherPlayer.id)?.gold_amount || 0,
        ])
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const offerGold = async (amount: number) => {
        const value = Math.max(0, Math.floor(amount))
        setGoldBusy(true)
        try {
            await apiFetch('/api/trades/offer/gold', { method: 'POST', body: JSON.stringify({ tradeId, goldAmount: value }) })
            setGoldDraft('')
            setError(null)
            loadPurse()
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not offer that gold.')
        } finally {
            setGoldBusy(false)
        }
    }
    const typedGold = Math.floor(Number(goldDraft))
    const goldReady = goldDraft.trim() !== '' && Number.isFinite(typedGold) && typedGold >= 0

    const handleRemoveItem = async (itemId: number) => {
        try {
            await apiFetch('/api/trades/offer/item/remove', { method: 'POST', body: JSON.stringify({ tradeId, itemId }) })
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not take that back.')
        }
    }

    const handleAccept = async () => {
        try {
            await apiFetch('/api/trades/accept', { method: 'POST', body: JSON.stringify({ tradeId, offerVersion }) })
            setMyAccepted(true)
            setTheirChange(false)
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not accept.')
        }
    }

    const handleCancel = async () => {
        try {
            await apiFetch('/api/trades/cancel', { method: 'POST', body: JSON.stringify({ tradeId }) })
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not cancel.')
        }
    }

    const tiles = (items: TradeItem[], mine: boolean) => items.map(item => (
        <div
            key={item.item_id}
            className={`trade-tile${mine ? ' mine' : ''}${changedIds.has(item.item_id) ? ' changed' : ''}`}
            {...hoverProps({ name: item.name }, mine ? 'Click to take it back' : undefined)}
            onClick={mine ? () => handleRemoveItem(item.item_id) : undefined}
        >
            <img src={getItemIcon(item.name)} alt={item.name} draggable={false}
                onError={e => { e.currentTarget.style.visibility = 'hidden' }} />
            {item.quantity > 1 && <span className="trade-tile-count">{item.quantity.toLocaleString()}</span>}
            {mine && <span className="trade-tile-remove" aria-hidden>✕</span>}
        </div>
    ))

    const goldTile = (amount: number) => amount > 0 && (
        <div className="trade-tile trade-tile-gold" title={`${amount.toLocaleString()} gold`}>
            <img src={getItemIcon('Gold')} alt="Gold" draggable={false} onError={e => { e.currentTarget.style.visibility = 'hidden' }} />
            <span className="trade-tile-count">{amount.toLocaleString()}</span>
        </div>
    )

    if (completed) {
        return (
            <div className="trade-overlay">
                <div className="trade-window trade-window-done">
                    <p className="trade-done-title gold-text">The trade is made</p>
                    <div className="trade-done-lines">
                        <p><span className="muted-text">You received</span> {describe(theirOffers, theirGoldOffer)}.</p>
                        <p><span className="muted-text">You gave</span> {describe(myOffers, myGoldOffer)}.</p>
                    </div>
                    <button className="btn btn-gold" onClick={onClose}>Close</button>
                </div>
            </div>
        )
    }

    if (cancelled) {
        return (
            <div className="trade-overlay">
                <div className="trade-window trade-window-done">
                    <p className="trade-done-title trade-done-off">The trade is off</p>
                    <p className="muted-text trade-done-lines">{cancelled}</p>
                    <button className="btn" onClick={onClose}>Close</button>
                </div>
            </div>
        )
    }

    // Folded on a phone: a bar at the foot, the pack above it to tap.
    if (folded && isMobile) {
        return (
            <div className="trade-overlay trade-overlay-folded">
                <button type="button" className="trade-folded-bar" onClick={() => setFolded(false)}>
                    <span className="trade-folded-title">Trading with {otherPlayer.username}{theirChange ? <span className="trade-folded-dot"> · their offer changed</span> : null}</span>
                    <span className="trade-folded-sub">Tap items in your pack. You give {tally(myOffers, myGoldOffer)}. Tap here to go back.</span>
                </button>
                {error && <p className="trade-folded-error">{error}</p>}
            </div>
        )
    }

    return (
        <div className="trade-overlay">
            <div className="trade-window">
                <div className="trade-header">
                    <h3 className="gold-text">Trading with {otherPlayer.username}</h3>
                    <button className="trade-close" onClick={handleCancel} title="Call the trade off" aria-label="Call the trade off">✕</button>
                </div>

                {theirChange && !myAccepted && (
                    <p className="trade-change-note">{otherPlayer.username} changed their offer. Look again before you accept.</p>
                )}
                <ErrorLine message={error} className="trade-error" />

                <div className="trade-body">
                    {/* Your table */}
                    <section className="trade-side">
                        <div className="trade-side-head">
                            <span className="trade-side-title">Your offer</span>
                            <span className={`trade-ready ${myAccepted ? 'yes' : ''}`}>{myAccepted ? '✓ Ready' : 'Still choosing'}</span>
                        </div>
                        <div className="trade-table">
                            {myOffers.length === 0 && myGoldOffer === 0
                                ? <p className="trade-table-empty">Tap items in your pack to put them here.</p>
                                : <div className="trade-grid">{tiles(myOffers, true)}{goldTile(myGoldOffer)}</div>}
                        </div>
                        {isMobile && (
                            <button type="button" className="btn btn-gold trade-add-from-pack" onClick={foldToPack}>Add from your pack</button>
                        )}
                        <div className="trade-offer-amount">
                            <span>Each tap puts in</span>
                            <input type="number" min={1} className="trade-num" value={offerSetting.all ? '' : offerSetting.amount}
                                placeholder={offerSetting.all ? 'all' : undefined} disabled={offerSetting.all}
                                onChange={e => setTradeOfferSetting({ amount: parseInt(e.target.value) || 1 })} />
                            <button type="button" className={`trade-chip ${offerSetting.all ? 'on' : ''}`}
                                onClick={() => setTradeOfferSetting({ all: !offerSetting.all })} title="One tap puts in the whole stack">
                                Whole stack
                            </button>
                        </div>
                        {/* Gold: a button that says when it is on the table (it used to
                            send only when the box lost focus, with nothing to show it). */}
                        <div className="trade-gold">
                            <div className="trade-gold-line">
                                <span className="gold-text">Gold</span>
                                <span className="muted-text">{myGoldOffer > 0 ? `Offering ${myGoldOffer.toLocaleString()}` : 'None offered'}</span>
                                {purse !== null && <span className="muted-text trade-purse">Purse {purse.toLocaleString()}</span>}
                            </div>
                            <div className="trade-gold-controls">
                                {GOLD_STEPS.map(step => (
                                    <button key={step} type="button" className="trade-chip" disabled={goldBusy || (purse !== null && myGoldOffer + step > purse)}
                                        onClick={() => offerGold(myGoldOffer + step)}>+{step.toLocaleString()}</button>
                                ))}
                                <button type="button" className="trade-chip" disabled={goldBusy || purse === null || purse === myGoldOffer}
                                    onClick={() => purse !== null && offerGold(purse)}>All</button>
                                <input type="number" min={0} className="trade-num trade-gold-box" placeholder="Amount" value={goldDraft}
                                    onChange={e => setGoldDraft(e.target.value)}
                                    onKeyDown={e => { if (e.key === 'Enter' && goldReady) void offerGold(typedGold) }} />
                                <button type="button" className="btn btn-gold trade-gold-set" disabled={goldBusy || !goldReady} onClick={() => offerGold(typedGold)}>
                                    Offer
                                </button>
                                {myGoldOffer > 0 && (
                                    <button type="button" className="trade-chip" disabled={goldBusy} onClick={() => offerGold(0)}>Take back</button>
                                )}
                            </div>
                        </div>
                    </section>

                    {/* Their table */}
                    <section className="trade-side">
                        <div className="trade-side-head">
                            <span className="trade-side-title">{otherPlayer.username}'s offer</span>
                            <span className={`trade-ready ${theirAccepted ? 'yes' : ''}`}>{theirAccepted ? '✓ Ready' : 'Still choosing'}</span>
                        </div>
                        <div className="trade-table">
                            {theirOffers.length === 0 && theirGoldOffer === 0
                                ? <p className="trade-table-empty">Nothing yet.</p>
                                : <div className="trade-grid">{tiles(theirOffers, false)}{goldTile(theirGoldOffer)}</div>}
                        </div>
                    </section>
                </div>

                <div className="trade-footer">
                    <p className="trade-summary">
                        You give <strong>{tally(myOffers, myGoldOffer)}</strong>. You get <strong>{tally(theirOffers, theirGoldOffer)}</strong>.
                    </p>
                    <div className="trade-actions">
                        <button className="btn" onClick={handleCancel}>Call it off</button>
                        <button className="btn btn-gold" onClick={handleAccept} disabled={myAccepted}>
                            {myAccepted ? `Waiting for ${otherPlayer.username}…` : 'Accept'}
                        </button>
                    </div>
                </div>
            </div>
            {tooltipEl}
        </div>
    )
}
