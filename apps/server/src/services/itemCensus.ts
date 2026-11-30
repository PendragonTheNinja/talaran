import db from '../db';
import { logger } from '../lib/logger';
import { raiseAlert } from './staffAlerts';
import { logStaffAction } from './staffLog';
import { notifyInventoryChanged } from './inventory';

/**
 * The item census (Nathan, 2026-11-30): once a day, how many of every item
 * exist anywhere a thing can be (packs, worn slots, storage, shop shelves, the
 * ground, guild storehouses, and materials laid for builds), kept by day in
 * item_census. reconcileGold proves gold adds up; nothing did that for items,
 * so a dupe would have shown only when a price fell. Now a day's jump far past
 * an item's own usual rise is raised to staff (services/staffAlerts.ts).
 *
 * Staff can also look up who holds an item (holdersOf) and take items back
 * with a record (removeItems), for cleaning up after a dupe.
 */

const WORN_COLUMNS = [
    'head_item_id', 'neck_item_id', 'back_item_id', 'chest_item_id', 'mainhand_item_id', 'offhand_item_id',
    'legs_item_id', 'hands_item_id', 'feet_item_id', 'finger_item_id', 'mount_item_id', 'trophy_item_id',
];

/** Every place an item can be, as (item_id, quantity) rows. */
const EVERYWHERE = `
    SELECT item_id, quantity FROM player_inventory
    UNION ALL SELECT item_id, quantity FROM property_storage
    UNION ALL SELECT item_id, quantity FROM shop_listings
    UNION ALL SELECT item_id, quantity FROM ground_items
    UNION ALL SELECT item_id, quantity FROM guild_storage
    UNION ALL SELECT item_id, quantity FROM guild_hall_stock
    UNION ALL SELECT item_id, quantity FROM property_hire_stock
    UNION ALL SELECT item_id, quantity FROM vessel_build_stock
    UNION ALL SELECT w.item_id, 1 FROM player_equipment e
        CROSS JOIN LATERAL unnest(ARRAY[${WORN_COLUMNS.map(c => `e.${c}`).join(', ')}]) AS w(item_id)
        WHERE w.item_id IS NOT NULL`;

/** An alert needs at least this many more, worth at least this much gold, and this many times the usual daily rise. */
export const CENSUS_ALERT = { minUnits: 20, minValue: 1000, timesUsual: 3, historyDays: 3 } as const;

/** Count today, once. Safe to call often: a day already counted is left alone. */
export async function takeCensus(): Promise<boolean> {
    const today = new Date().toISOString().slice(0, 10);
    const done = await db('item_census').where({ day: today }).first('item_id');
    if (done) return false;
    await db.raw(`
        INSERT INTO item_census (day, item_id, total)
        SELECT ?::date, item_id, sum(quantity) FROM (${EVERYWHERE}) everywhere GROUP BY item_id
        ON CONFLICT (day, item_id) DO NOTHING`, [today]);
    logger.info(`Item census taken for ${today}`);
    await checkJumps(today);
    return true;
}

/** Today's rise against each item's usual daily rise over the week before. */
async function checkJumps(today: string): Promise<void> {
    const rows: { item_id: number; name: string; value: number; today: string; yesterday: string; usual: string | null; days: string }[] = (await db.raw(`
        WITH t AS (SELECT item_id, total FROM item_census WHERE day = ?::date),
             y AS (SELECT item_id, total FROM item_census WHERE day = ?::date - 1),
             hist AS (
                 SELECT c.item_id, avg(GREATEST(0, c.total - coalesce(p.total, 0))) AS usual, count(*) AS days
                   FROM item_census c LEFT JOIN item_census p ON p.item_id = c.item_id AND p.day = c.day - 1
                  WHERE c.day BETWEEN ?::date - 8 AND ?::date - 1
                  GROUP BY c.item_id)
        SELECT t.item_id, i.name, coalesce(i.value, 0) AS value, t.total AS today, coalesce(y.total, 0) AS yesterday, hist.usual, coalesce(hist.days, 0) AS days
          FROM t JOIN items i ON i.id = t.item_id
          LEFT JOIN y ON y.item_id = t.item_id
          LEFT JOIN hist ON hist.item_id = t.item_id
         WHERE y.item_id IS NOT NULL`, [today, today, today, today])).rows;
    for (const r of rows) {
        const rise = Number(r.today) - Number(r.yesterday);
        const usual = Number(r.usual ?? 0);
        if (Number(r.days) < CENSUS_ALERT.historyDays) continue;
        if (rise < CENSUS_ALERT.minUnits || rise * Number(r.value) < CENSUS_ALERT.minValue) continue;
        if (rise < CENSUS_ALERT.timesUsual * Math.max(1, usual)) continue;
        raiseAlert('census', `${r.item_id}:${today}`,
            `${r.name}: ${rise.toLocaleString()} more in the world than yesterday (${Number(r.yesterday).toLocaleString()} to ${Number(r.today).toLocaleString()}), against about ${Math.round(usual).toLocaleString()} a day the week before.`,
            { detail: { itemId: r.item_id, rise, usual, today: Number(r.today) } });
    }
}

/** Census at start (if today's is missing) and then every hour (a new day is counted once). */
export function startItemCensus(): void {
    const run = () => { takeCensus().catch(err => logger.error(`Item census failed: ${err}`)); };
    setTimeout(run, 60_000);
    setInterval(run, 60 * 60_000);
}

/** The biggest risers between the last two days counted, by gold value. */
export async function censusRisers(limit = 40) {
    const days: { day: string }[] = await db('item_census').distinct('day').orderBy('day', 'desc').limit(2);
    if (days.length < 2) return { today: days[0]?.day ?? null, yesterday: null, items: [] };
    const [t, y] = days.map(d => new Date(d.day).toISOString().slice(0, 10));
    const items = (await db.raw(`
        SELECT i.id, i.name, coalesce(i.value, 0) AS value, a.total AS today, coalesce(b.total, 0) AS yesterday,
               a.total - coalesce(b.total, 0) AS rise
          FROM item_census a JOIN items i ON i.id = a.item_id
          LEFT JOIN item_census b ON b.item_id = a.item_id AND b.day = ?::date
         WHERE a.day = ?::date AND a.total <> coalesce(b.total, 0)
         ORDER BY (a.total - coalesce(b.total, 0)) * coalesce(i.value, 0) DESC
         LIMIT ?`, [y, t, limit])).rows;
    return { today: t, yesterday: y, items };
}

/** Everyone holding an item, and where. */
export async function holdersOf(itemId: number) {
    const rows = (await db.raw(`
        SELECT p.id AS player_id, p.username, h.place, sum(h.quantity) AS quantity FROM (
            SELECT player_id, 'pack' AS place, quantity FROM player_inventory WHERE item_id = :item
            UNION ALL SELECT pp.player_id, 'storage', ps.quantity FROM property_storage ps
                JOIN player_properties pp ON pp.id = ps.property_id WHERE ps.item_id = :item
            UNION ALL SELECT pp.player_id, 'shop shelf', sl.quantity FROM shop_listings sl
                JOIN player_shops s ON s.id = sl.shop_id JOIN player_properties pp ON pp.id = s.property_id WHERE sl.item_id = :item
            UNION ALL SELECT g.dropped_by_player_id, 'ground', g.quantity FROM ground_items g WHERE g.item_id = :item AND g.dropped_by_player_id IS NOT NULL
            UNION ALL SELECT e.player_id, 'worn', 1 FROM player_equipment e
                CROSS JOIN LATERAL unnest(ARRAY[${WORN_COLUMNS.map(c => `e.${c}`).join(', ')}]) AS w(item_id) WHERE w.item_id = :item
        ) h JOIN players p ON p.id = h.player_id
        GROUP BY p.id, p.username, h.place
        ORDER BY sum(h.quantity) DESC LIMIT 200`, { item: itemId })).rows;
    return rows.map((r: any) => ({ playerId: r.player_id, username: r.username, place: r.place, quantity: Number(r.quantity) }));
}

/**
 * Take items back from a player, with a record (Nathan, 2026-11-30): from
 * their pack first, then their storage, as far as they go, never below zero.
 * Locked and relative, one transaction with the staff log. Worn items and shop
 * shelves are left alone: staff unequip or delist by hand if it comes to that.
 */
export async function removeItems(staffId: number, playerId: number, itemId: number, wanted: number, reason: string): Promise<{ removed: number; fromPack: number; fromStorage: number }> {
    const result = await db.transaction(async trx => {
        let left = wanted;
        let fromPack = 0;
        let fromStorage = 0;
        const stack = await trx('player_inventory').where({ player_id: playerId, item_id: itemId }).forUpdate().first('id', 'quantity');
        if (stack && left > 0) {
            const take = Math.min(left, Number(stack.quantity));
            if (take === Number(stack.quantity)) await trx('player_inventory').where({ id: stack.id }).delete();
            else await trx('player_inventory').where({ id: stack.id }).decrement('quantity', take);
            fromPack = take;
            left -= take;
        }
        if (left > 0) {
            const stored = await trx('property_storage as ps').join('player_properties as pp', 'pp.id', 'ps.property_id')
                .where({ 'pp.player_id': playerId, 'ps.item_id': itemId }).orderBy('ps.id')
                .forUpdate('ps').select('ps.id', 'ps.quantity');
            for (const row of stored) {
                if (left <= 0) break;
                const take = Math.min(left, Number(row.quantity));
                if (take === Number(row.quantity)) await trx('property_storage').where({ id: row.id }).delete();
                else await trx('property_storage').where({ id: row.id }).decrement('quantity', take);
                fromStorage += take;
                left -= take;
            }
        }
        const removed = fromPack + fromStorage;
        if (removed > 0) {
            const item = await trx('items').where({ id: itemId }).first('name');
            await logStaffAction(staffId, playerId, 'remove_items', { item: item?.name ?? itemId, asked: wanted, removed, fromPack, fromStorage, reason }, trx);
        }
        return { removed, fromPack, fromStorage };
    });
    if (result.fromPack > 0) notifyInventoryChanged(playerId);
    return result;
}
