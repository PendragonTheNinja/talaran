import db from '../db';
import { logger } from '../lib/logger';
import { raiseAlert } from './staffAlerts';
import { canonicalEmailSql } from './accountLinks';

/**
 * Mule and real-money trading watch (Nathan, 2026-11-30). Every way value
 * moves between two players (a trade, a deal at a player's shop, a drop the
 * other picks up) reports what it moved, net, after it commits. A large
 * one-way move is raised to staff when the receiver is a new account (the
 * shape of a sale for real money: gold handed to a fresh account) or when the
 * two accounts are linked by a device, an inbox, or an IP address (the shape
 * of a second account feeding the first). Staff judge; nothing is stopped.
 */

/** A move worth less than this, in gold and items at value, is never raised. */
export const ONE_WAY_MIN_VALUE = 2000;
/** "New" means made this many days before the move. */
export const YOUNG_ACCOUNT_DAYS = 3;

/**
 * `net` is what the giver handed over beyond what came back. Never awaited by
 * game paths; never throws.
 */
export function noteFlow(giverId: number, receiverId: number, net: number, how: string): void {
    if (!(net >= ONE_WAY_MIN_VALUE) || giverId === receiverId) return;
    check(giverId, receiverId, Math.round(net), how).catch(err => logger.warn(`mule watch failed: ${err}`));
}

async function check(giverId: number, receiverId: number, net: number, how: string): Promise<void> {
    const players = await db('players').whereIn('id', [giverId, receiverId]).select('id', 'username', 'created_at');
    const giver = players.find((p: any) => p.id === giverId);
    const receiver = players.find((p: any) => p.id === receiverId);
    if (!giver || !receiver) return;
    const day = new Date().toISOString().slice(0, 10);
    const ageDays = (Date.now() - new Date(receiver.created_at).getTime()) / 86400_000;
    const words = `${net.toLocaleString()} gold of value`;

    if (ageDays < YOUNG_ACCOUNT_DAYS) {
        raiseAlert('young_wealth', `${giverId}:${receiverId}:${day}`,
            `${giver.username} gave ${receiver.username}, an account ${ageDays < 1 ? 'less than a day' : `${Math.floor(ageDays)} days`} old, ${words} one way (${how}).`,
            { playerId: receiverId, detail: { giverId, receiverId, net, how } });
    }

    const linked = (await db.raw(`
        SELECT 1 FROM player_connections a JOIN player_connections b ON b.player_id = ? AND (
                   (a.device_id <> '' AND b.device_id = a.device_id) OR (a.ip IS NOT NULL AND a.ip <> 'unknown' AND b.ip = a.ip))
         WHERE a.player_id = ?
        UNION ALL
        SELECT 1 FROM players a JOIN players b ON b.id = ? AND a.email IS NOT NULL AND b.email IS NOT NULL
               AND ${canonicalEmailSql('a.email')} = ${canonicalEmailSql('b.email')}
         WHERE a.id = ?
        LIMIT 1`, [receiverId, giverId, receiverId, giverId])).rows.length > 0;
    if (!linked) return;
    const home = await db('known_household_members as a').join('known_household_members as b', 'b.household_id', 'a.household_id')
        .where({ 'a.player_id': giverId, 'b.player_id': receiverId }).first('a.household_id');
    if (home) return;
    raiseAlert('one_way', `${giverId}:${receiverId}:${day}`,
        `${giver.username} gave ${receiver.username} ${words} one way (${how}), and the two accounts share a device, inbox, or IP address.`,
        { playerId: giverId, detail: { giverId, receiverId, net, how } });
}

/** A completed trade: what each side put in, at value, and the net. */
export async function noteTrade(tradeId: number): Promise<void> {
    try {
        const trade = await db('trades').where({ id: tradeId }).first('player1_id', 'player2_id');
        if (!trade) return;
        const items: { player_id: number; v: string }[] = await db('trade_offers as o').join('items as i', 'i.id', 'o.item_id')
            .where('o.trade_id', tradeId).groupBy('o.player_id').select('o.player_id', db.raw('sum(o.quantity * coalesce(i.value, 0)) as v'));
        const gold: { player_id: number; v: string }[] = await db('trade_gold').where({ trade_id: tradeId })
            .groupBy('player_id').select('player_id', db.raw('sum(gold_amount) as v'));
        const put = (id: number) =>
            Number(items.find(r => Number(r.player_id) === id)?.v ?? 0) + Number(gold.find(r => Number(r.player_id) === id)?.v ?? 0);
        const a = put(trade.player1_id);
        const b = put(trade.player2_id);
        if (a > b) noteFlow(trade.player1_id, trade.player2_id, a - b, 'a trade');
        else if (b > a) noteFlow(trade.player2_id, trade.player1_id, b - a, 'a trade');
    } catch (err) {
        logger.warn(`mule watch on trade ${tradeId} failed: ${err}`);
    }
}

/** A deal at a player's shop: goods one way at value, gold the other. */
export async function noteShopDeal(goodsFrom: number, goodsTo: number, itemId: number, quantity: number, gold: number): Promise<void> {
    try {
        const item = await db('items').where({ id: itemId }).first('value');
        const goods = quantity * Number(item?.value ?? 0);
        if (goods > gold) noteFlow(goodsFrom, goodsTo, goods - gold, 'a shop deal far under value');
        else if (gold > goods) noteFlow(goodsTo, goodsFrom, gold - goods, 'a shop deal far over value');
    } catch (err) {
        logger.warn(`mule watch on a shop deal failed: ${err}`);
    }
}

/** A drop picked up by someone else. */
export async function noteDropTaken(droppedBy: number, pickedBy: number, itemId: number, quantity: number): Promise<void> {
    try {
        const item = await db('items').where({ id: itemId }).first('value');
        noteFlow(droppedBy, pickedBy, quantity * Number(item?.value ?? 0), 'a drop picked up');
    } catch (err) {
        logger.warn(`mule watch on a pickup failed: ${err}`);
    }
}
