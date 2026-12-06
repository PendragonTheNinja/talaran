import db from '../db';
import { logger } from '../lib/logger';
import { SERVER_ERROR } from '../lib/serviceResult';
import { listWords } from '../lib/listWords';
import { addItemToInventoryWithin, takeItemsWithin } from './inventory';
import { debitGoldWithin } from './gold';

// ── Geoffrey's locks (docs/islets-plan.md §6e; Nathan, 2026-11-17) ───────────
//
// Geoffrey opens the lock on a locked chest for a fee (chest_locks) and hands
// back its unlocked twin, which the player opens themselves as a nest or a
// mussel is opened (services/containers.ts). No XP for the lock.
//
// The player chooses how many of each kind (Nathan, 2026-12-01): chestOffer
// lists what they carry, at his fee, and unlockChests opens exactly the counts
// sent, every one checked here against what they hold and can pay. One
// transaction: the player row locked, the chests taken, the twins given, the
// gold debited with its ledger row (CLAUDE.md §4); a refusal throws.

class LockAbort extends Error {}

export interface ChestKind { lockedItem: string; unlockedItem: string; fee: number; held: number }

/** The locked chests this player carries that Geoffrey opens, cheapest first, and their purse. */
export async function chestOffer(playerId: number): Promise<{ gold: number; chests: ChestKind[] }> {
    const rows = await db('chest_locks as l')
        .join('items as i', 'i.name', 'l.locked_item')
        .join('player_inventory as inv', function () {
            this.on('inv.item_id', '=', 'i.id').andOn('inv.player_id', '=', db.raw('?', [playerId]));
        })
        .where('l.is_active', true)
        .where('inv.quantity', '>', 0)
        .orderBy('l.fee')
        .select('l.locked_item', 'l.unlocked_item', 'l.fee', 'inv.quantity');
    const player = await db('players').where({ id: playerId }).first('gold');
    return {
        gold: Number(player?.gold ?? 0),
        chests: rows.map((r: any) => ({ lockedItem: r.locked_item, unlockedItem: r.unlocked_item, fee: Number(r.fee), held: Number(r.quantity) })),
    };
}

export async function unlockChests(playerId: number, counts: unknown): Promise<{ ok: true; message: string } | { ok: false; error: string; status: number }> {
    // How many of each kind, from the client: whole numbers, nothing negative.
    const wanted = new Map<string, number>();
    if (counts && typeof counts === 'object' && !Array.isArray(counts)) {
        for (const [name, raw] of Object.entries(counts as Record<string, unknown>)) {
            const n = Math.floor(Number(raw));
            if (!Number.isFinite(n) || n < 0) return { ok: false, error: 'Choose how many of each.', status: 400 };
            if (n > 0) wanted.set(name, n);
        }
    }
    if (!wanted.size) return { ok: false, error: 'Choose how many chests he should open.', status: 400 };
    try {
        const locks = await db('chest_locks').where({ is_active: true }).orderBy('fee').select('locked_item', 'unlocked_item', 'fee');
        for (const name of wanted.keys()) {
            if (!locks.some((l: any) => l.locked_item === name)) return { ok: false, error: `Geoffrey does not open a ${name}.`, status: 400 };
        }
        const message = await db.transaction(async (trx) => {
            const player = await trx('players').where({ id: playerId }).forNoKeyUpdate().first('gold');
            const purse = Number(player?.gold ?? 0);
            const done: string[] = [];
            let spent = 0;
            let total = 0;
            for (const lock of locks) {
                const n = wanted.get(lock.locked_item) ?? 0;
                if (n < 1) continue;
                const twin = await trx('items').where({ name: lock.unlocked_item }).first('id', 'name');
                if (!twin) throw new Error(`chest_locks: no item ${lock.unlocked_item}`);
                spent += n * Number(lock.fee);
                if (spent > purse) throw new LockAbort('"Coin first, friend. I do not work locks on credit."');
                const took = await takeItemsWithin(trx, playerId, [{ name: lock.locked_item, quantity: n }]);
                if (!took.ok) throw new LockAbort(`You do not have ${n} ${lock.locked_item}${n > 1 ? 's' : ''}.`);
                await addItemToInventoryWithin(trx, playerId, twin.id, n);
                done.push(n > 1 ? `${n} ${twin.name}s` : `a ${twin.name}`);
                total += n;
            }
            const debit = await debitGoldWithin(trx, { playerId, amount: spent, reason: 'chest_unlock' });
            if (!debit.ok) throw new LockAbort('"Coin first, friend. I do not work locks on credit."');
            // What is inside is still to come: the twins are opened from the pack (services/containers.ts), where a
            // sea chest's sailor's piece is rolled. Players took his work for the opening (forum, 2026-12-06).
            return `Geoffrey works each lock open with a bent pick and a bad word, and hands back ${listWords(done)} for ${spent.toLocaleString('en-US')} gold. "Lock's off. What's inside is yours to find: open ${total === 1 ? 'it' : 'them'} from your pack."`;
        });
        return { ok: true, message };
    } catch (err) {
        if (err instanceof LockAbort) return { ok: false, error: err.message, status: 400 };
        logger.error(`unlockChests (player ${playerId}): ${err}`);
        return { ok: false, error: SERVER_ERROR, status: 500 };
    }
}
