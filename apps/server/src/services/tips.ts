import db from '../db'
import { logger } from '../lib/logger'
import { pushToPlayer } from '../lib/realtime'

/**
 * One-time tips (The_Bubbleman, forum 2026-12-09; Nathan): the first time a
 * player meets something the Manual explains, a short card says it. The words
 * are rows in `tips`; `player_tips` holds each tip a player has been given,
 * and its unique pair is the gate, so a tip is offered once ever, however
 * often its moment comes round. The card is shown until put away, on any
 * device (GET /api/tips), and `player_settings.show_tips` turns them off.
 *
 * offerTip is called after commit, never inside a transaction, and never
 * awaited where it could slow the work: it costs one insert the first time and
 * nothing after (the `known` set), so a hot path may call it freely.
 */

export type TipKey =
    | 'sure_uses' | 'first_talar' | 'tally_boards' | 'first_fall' | 'bot_check' | 'tier_two'
    | 'locked_chest' | 'homestead' | 'first_pen' | 'manual' | 'tear' | 'broken_bench_tool'

/** Tips the page itself may ask for (POST /api/tips/offer): moments only the page sees. */
export const PAGE_TIPS: readonly TipKey[] = ['manual']

// Player and tip pairs already offered (or found turned off) in this process.
const known = new Set<string>()
const KNOWN_MAX = 200_000

export interface Tip { key: string; title: string; body: string }

/** A tip's `{name}`s filled from what its moment knew. */
function fill(body: string, vars: Record<string, unknown>): string {
    return body.replace(/\{(\w+)\}/g, (whole, name) => (vars[name] == null ? whole : String(vars[name])))
}

export async function tipsOn(playerId: number): Promise<boolean> {
    const row = await db('player_settings').where({ player_id: playerId }).first('show_tips')
    return row?.show_tips !== false
}

/** Already offered in this process: lets a hot path skip its own query. */
export function tipOffered(playerId: number, key: TipKey): boolean {
    return known.has(`${playerId}:${key}`)
}

/** Offer a tip once ever: recorded, and pushed to the player's pages. */
export async function offerTip(playerId: number, key: TipKey, vars: Record<string, unknown> = {}): Promise<void> {
    const id = `${playerId}:${key}`
    if (known.has(id)) return
    if (known.size > KNOWN_MAX) known.clear()
    known.add(id)
    try {
        if (!(await tipsOn(playerId))) return
        const tip = await db('tips').where({ key, is_active: true }).first('key', 'title', 'body')
        if (!tip) return
        const inserted = await db('player_tips')
            .insert({ player_id: playerId, tip_key: key, vars: JSON.stringify(vars) })
            .onConflict(['player_id', 'tip_key']).ignore()
            .returning('tip_key')
        if (!inserted.length) return
        pushToPlayer(playerId, 'tip', { key, title: tip.title, body: fill(tip.body, vars) })
    } catch (err) {
        known.delete(id)
        logger.warn(`[tips] offer ${key} to ${playerId} failed: ${err}`)
    }
}

/** Tips given and not yet put away, oldest first. */
export async function pendingTips(playerId: number): Promise<Tip[]> {
    if (!(await tipsOn(playerId))) return []
    const rows = await db('player_tips as p').join('tips as t', 't.key', 'p.tip_key')
        .where({ 'p.player_id': playerId, 't.is_active': true }).whereNull('p.seen_at')
        .orderBy('p.offered_at', 'asc')
        .select('t.key', 't.title', 't.body', 'p.vars')
    return rows.map((r: any) => ({
        key: r.key, title: r.title,
        body: fill(r.body, typeof r.vars === 'string' ? JSON.parse(r.vars) : (r.vars ?? {})),
    }))
}

/** Put one away, on every device. */
export async function dismissTip(playerId: number, key: string): Promise<void> {
    await db('player_tips').where({ player_id: playerId, tip_key: key }).whereNull('seen_at').update({ seen_at: db.fn.now() })
}

/** Tips on or off; off also puts away every tip waiting. */
export async function setTipsOn(playerId: number, on: boolean): Promise<void> {
    await db('player_settings').insert({ player_id: playerId, show_tips: on })
        .onConflict(['player_id']).merge(['show_tips'])
    if (!on) await db('player_tips').where({ player_id: playerId }).whereNull('seen_at').update({ seen_at: db.fn.now() })
    for (const id of [...known]) if (id.startsWith(`${playerId}:`)) known.delete(id)
}
