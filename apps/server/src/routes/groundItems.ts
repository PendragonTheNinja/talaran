import { Router, Response } from 'express';
import db from '../db';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { requireTrusted } from '../lib/trust';
import { logger } from '../lib/logger';
import { announceGroundChange, GROUND_ITEM_PRIVATE_SECONDS, GROUND_ITEM_LIFETIME_MINUTES } from '../services/groundItems';
import { failureStatus } from '../lib/serviceResult';
import { addItemToInventoryWithin, notifyInventoryChanged } from '../services/inventory';
import { ensureEquipmentRow, restoreDeathLoadoutWithin } from '../services/equipment';
import { pushToPlayer } from '../lib/realtime';
import { settleBeforeGearChange } from '../services/combatFights';
import { noteDropTaken } from '../services/muleWatch';
import { isItemLocked, LOCKED_REFUSAL } from '../services/itemLocks';

const router = Router();

// Get ground items at current location
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    try {
        const player = await db('players').where({ id: playerId }).first();
        const locationId = player.current_location_id;
        const now = new Date();

        // Past its lifetime it is gone, even in the seconds before the sweep
        // deletes the row.
        const expiredBefore = new Date(now.getTime() - GROUND_ITEM_LIFETIME_MINUTES * 60_000);
        const items = await db('ground_items')
            .where({ location_id: locationId })
            .where('ground_items.dropped_at', '>', expiredBefore)
            .where(function () {
                this.where('visible_to_all_at', '<=', now)
                    .orWhere('dropped_by_player_id', playerId)
            })
            .join('items', 'ground_items.item_id', 'items.id')
            .select(
                'ground_items.id',
                'ground_items.quantity',
                'ground_items.dropped_by_player_id',
                'ground_items.dropped_at',
                'ground_items.visible_to_all_at',
                'items.name',
                'items.type',
                'items.subtype',
            );

        res.json({ items });
    } catch (err) {
        logger.error(`Ground items error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Drop an item
router.post('/drop', requireAuth, requireTrusted, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    const { itemId, quantity } = req.body;

    try {
        // A locked item stays in the pack (services/itemLocks.ts).
        if (await isItemLocked(playerId, Number(itemId))) {
            res.status(400).json({ error: LOCKED_REFUSAL });
            return;
        }

        const player = await db('players').where({ id: playerId }).first();
        const locationId = player.current_location_id;

        const now = new Date();
        const visibleAt = new Date(now.getTime() + GROUND_ITEM_PRIVATE_SECONDS * 1000);

        // One transaction, with the inventory row locked for the whole of it.
        //
        // Pickup was fixed by making the delete the gate, but the drop kept the
        // read-then-write shape: it read the stack, then deleted or
        // decremented, then inserted the ground row. Two drops landing together
        // (double-tap, two tabs) both read the same quantity and both pass the
        // check. Dropping a full stack of five twice put ten on the ground and
        // left nothing in the bag, because the second delete matched no rows
        // and nobody looked at the count. A partial drop went the other way and
        // decremented the stack below zero.
        //
        // forUpdate() makes the second request wait for the first to commit, so
        // it reads the quantity that is actually left.
        const dropped = await db.transaction(async (trx) => {
            const invItem = await trx('player_inventory')
                .where({ player_id: playerId, item_id: itemId })
                .forUpdate()
                .first();

            if (!invItem) return { error: 'You do not have that item.' as string };

            const dropQty = Math.min(quantity || 1, invItem.quantity);
            if (dropQty <= 0) return { error: 'Invalid quantity.' as string };

            if (invItem.quantity <= dropQty) {
                await trx('player_inventory')
                    .where({ player_id: playerId, item_id: itemId })
                    .delete();
            } else {
                await trx('player_inventory')
                    .where({ player_id: playerId, item_id: itemId })
                    .decrement('quantity', dropQty);
            }

            const [groundItem] = await trx('ground_items').insert({
                item_id: itemId,
                quantity: dropQty,
                location_id: locationId,
                dropped_by_player_id: playerId,
                dropped_at: now,
                visible_to_all_at: visibleAt,
            }).returning('*');

            return { groundItem, dropQty };
        });

        if ('error' in dropped) {
            res.status(failureStatus(dropped.error)).json({ error: dropped.error });
            return;
        }

        const { groundItem, dropQty } = dropped;
        const item = await db('items').where({ id: itemId }).first();
        logger.info(`Player ${playerId} dropped ${dropQty}x ${item.name} at location ${locationId}`);

        // Nobody else is told yet: the drop is private for its first seconds.
        // The ground-item sweep (services/groundItems.ts) announces it to the
        // location once it turns public, from the database, so a restart in
        // between loses nothing.

        res.json({ success: true });
    } catch (err) {
        logger.error(`Drop item error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Pick up an item
router.post('/pickup', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    const { groundItemId } = req.body;

    try {
        const player = await db('players').where({ id: playerId }).first();
        const now = new Date();

        const groundItem = await db('ground_items').where({ id: groundItemId }).first();

        if (!groundItem) {
            res.status(404).json({ error: 'Item not found.' });
            return;
        }

        if (groundItem.location_id !== player.current_location_id) {
            res.status(400).json({ error: 'That item is not at your location.' });
            return;
        }

        // Check visibility window
        if (groundItem.dropped_by_player_id !== playerId &&
            new Date(groundItem.visible_to_all_at) > now) {
            res.status(403).json({ error: 'That item is not yet visible to you.' });
            return;
        }

        // The claim and the add are one unit of work. The add used to read the
        // stack and then increment or insert, outside any transaction: a death
        // emptying the pack in between (services/groundItems.ts
        // dropEverythingWithin) left the increment matching nothing, and the
        // picked-up stack was gone from the ground and never reached the pack.
        // addItemToInventoryWithin is one atomic upsert (CLAUDE.md §4 rule 13).
        // The player's own stack, still private to them: if it came off them
        // when they died, what they wore goes back on, as with Take back.
        const ownPrivate = groundItem.dropped_by_player_id === playerId && new Date(groundItem.visible_to_all_at) > now;
        // Taking back a death pile can put gear on; a fight is settled first (audit B4).
        await settleBeforeGearChange(playerId);
        const claimed = await db.transaction(async (trx) => {
            // Equipment before the pack, the equip button's order, so the two
            // never deadlock (restoreDeathLoadoutWithin).
            if (ownPrivate) {
                await ensureEquipmentRow(playerId, trx);
                await trx('player_equipment').where({ player_id: playerId }).forUpdate().first();
            }
            const n = await trx('ground_items')
                .where({ id: groundItemId })
                .where('dropped_at', '>', new Date(Date.now() - GROUND_ITEM_LIFETIME_MINUTES * 60_000))
                .delete();
            if (n === 0) return null;
            await addItemToInventoryWithin(trx, playerId, groundItem.item_id, groundItem.quantity);
            // Someone else's drop: who gave what to whom, for staff (docs/anti-cheat-plan.md, wealth flow).
            if (groundItem.dropped_by_player_id && groundItem.dropped_by_player_id !== playerId) {
                await trx('ground_pickups').insert({
                    item_id: groundItem.item_id, quantity: groundItem.quantity,
                    dropped_by: groundItem.dropped_by_player_id, picked_by: playerId, dropped_at: groundItem.dropped_at,
                });
            }
            return ownPrivate
                ? await restoreDeathLoadoutWithin(trx, playerId, groundItem.location_id, [groundItem])
                : [];
        });
        if (!claimed) {
            res.status(404).json({ error: 'It is already gone.' });
            return;
        }
        notifyInventoryChanged(playerId);
        if (claimed.length) pushToPlayer(playerId, 'equipment_changed');
        // Someone else's drop: value moved one way, for staff (services/muleWatch.ts).
        if (groundItem.dropped_by_player_id && groundItem.dropped_by_player_id !== playerId) {
            void noteDropTaken(groundItem.dropped_by_player_id, playerId, groundItem.item_id, groundItem.quantity);
        }

        // The claim above already deleted the row; this is where the old
        // read-then-delete used to happen.

        const item = await db('items').where({ id: groundItem.item_id }).first();

        // Everyone at the location refreshes their ground list.
        announceGroundChange(groundItem.location_id);

        logger.info(`Player ${playerId} picked up ${groundItem.quantity}x ${item.name}`);
        res.json({ success: true, itemName: item.name, quantity: groundItem.quantity, reequipped: claimed });
    } catch (err) {
        logger.error(`Pickup error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Take back everything you dropped here, while it is still yours alone.
//
// For a death pile (services/groundItems.ts dropEverythingWithin): one request
// instead of one per stack, which ran players into the request limit (Nathan,
// 2026-10-12). Only stacks this player dropped, at this location, that are
// still inside their private window: once a stack is public it is picked up
// one at a time, by anyone, the dropper included. The private window is the
// whole point of this route, so the server enforces it, not just the button.
//
// The DELETE is the claim: it returns exactly the rows this request removed,
// so two take-backs, or a take-back racing a single pickup, never hand the same
// stack out twice (race:check "ground", take back while picking up).
router.post('/take-back', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    try {
        // Taking back a death pile can put gear on; a fight is settled first (audit B4).
        await settleBeforeGearChange(playerId);
        const { taken, reequipped } = await db.transaction(async (trx) => {
            const player = await trx('players').where({ id: playerId }).select('current_location_id').first();
            if (!player?.current_location_id) return { taken: [], reequipped: [] };
            // Equipment before the pack, the equip button's order, so a take-back
            // and an equip sent together never deadlock (race:check "ground").
            await ensureEquipmentRow(playerId, trx);
            await trx('player_equipment').where({ player_id: playerId }).forUpdate().first();
            const now = new Date();
            const rows: { item_id: number; quantity: number; dropped_at: Date }[] = await trx('ground_items')
                .where({ location_id: player.current_location_id, dropped_by_player_id: playerId })
                .where('visible_to_all_at', '>', now)
                .where('dropped_at', '>', new Date(now.getTime() - GROUND_ITEM_LIFETIME_MINUTES * 60_000))
                .delete()
                .returning(['item_id', 'quantity', 'dropped_at']);
            // Item-id order, so two of these never lock pack rows in opposite orders.
            rows.sort((x, y) => x.item_id - y.item_id);
            for (const r of rows) await addItemToInventoryWithin(trx, playerId, r.item_id, r.quantity);
            // What they wore when they died goes back on (Nathan, 2026-10-17).
            const back = await restoreDeathLoadoutWithin(trx, playerId, player.current_location_id, rows);
            return { taken: rows, reequipped: back };
        });
        if (!taken.length) {
            res.status(400).json({ error: 'There is nothing here that is still yours alone to take back.' });
            return;
        }
        notifyInventoryChanged(playerId);
        if (reequipped.length) pushToPlayer(playerId, 'equipment_changed');
        const player = await db('players').where({ id: playerId }).select('current_location_id').first();
        if (player?.current_location_id) announceGroundChange(player.current_location_id);
        const count = taken.reduce((n, r) => n + Number(r.quantity), 0);
        logger.info(`Player ${playerId} took back ${taken.length} stacks (${count} items)`);
        res.json({ success: true, stacks: taken.length, items: count, reequipped });
    } catch (err) {
        logger.error(`Take back error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;