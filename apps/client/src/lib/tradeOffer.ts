/**
 * How much one tap on a pack item puts into a trade, and the tap itself
 * (Nathan, 2026-12-03). The trade window holds the Offer control and shows any
 * refusal; the pack only asks this module to offer what was tapped, so the two
 * never keep separate copies of the amount, and nothing fails silently.
 */
import { apiFetch } from './api'

export const TRADE_OFFER_EVENT = 'talaran-trade-offer'

/** Asks the phone's shell to show the Items tab (MobileShell.tsx), so a trader can tap the pack. */
export const PACK_OPEN_EVENT = 'talaran:pack-open'

export interface TradeOfferSetting { amount: number; all: boolean }

let setting: TradeOfferSetting = { amount: 1, all: false }

export function tradeOfferSetting(): TradeOfferSetting {
    return setting
}

export function setTradeOfferSetting(next: Partial<TradeOfferSetting>): void {
    setting = { ...setting, ...next, amount: Math.max(1, Math.floor(next.amount ?? setting.amount) || 1) }
    window.dispatchEvent(new CustomEvent(TRADE_OFFER_EVENT, { detail: { setting } }))
}

/**
 * Put a pack stack into the trade at the window's amount (the whole stack with
 * "All"). A refusal is announced on the same event for the window to show.
 */
export async function offerToTrade(tradeId: number, item: { item_id: number; name: string; quantity: number }, exact?: number): Promise<void> {
    // `exact`: a count chosen in the item's own menu ("Add to Trade").
    const quantity = exact ?? (setting.all ? item.quantity : Math.min(setting.amount, item.quantity))
    try {
        await apiFetch('/api/trades/offer/item', { method: 'POST', body: JSON.stringify({ tradeId, itemId: item.item_id, quantity }) })
    } catch (err) {
        const error = err instanceof Error ? err.message : `Could not add the ${item.name}.`
        window.dispatchEvent(new CustomEvent(TRADE_OFFER_EVENT, { detail: { error } }))
    }
}
