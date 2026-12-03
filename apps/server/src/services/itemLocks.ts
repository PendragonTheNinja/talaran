import db from '../db';

// Items a player has locked (migration 20261203130000; Nathan, 2026-12-03).
// A lock guards against a slip: a locked item cannot be dropped or sold to a
// merchant, and a bulk store ("Store all shown") passes it by. It never stops
// an item being stored one at a time, traded, or used. The lock is the
// player's own setting, so reading it outside the move's transaction is fine:
// the worst a race can do is let through the move the player asked for.

export const LOCKED_REFUSAL = 'That is locked. Remove the lock from its menu first.';

export async function lockedItemIds(playerId: number, trx: any = db): Promise<Set<number>> {
    const rows = await trx('player_item_locks').where({ player_id: playerId }).select('item_id');
    return new Set(rows.map((r: any) => Number(r.item_id)));
}

export async function isItemLocked(playerId: number, itemId: number): Promise<boolean> {
    return !!(await db('player_item_locks').where({ player_id: playerId, item_id: itemId }).first('item_id'));
}

/** Lock or unlock one item for one player. Idempotent either way. */
export async function setItemLock(playerId: number, itemId: number, locked: boolean): Promise<{ ok: boolean; error?: string }> {
    const item = await db('items').where({ id: itemId }).first('id');
    if (!item) return { ok: false, error: 'Unknown item.' };
    if (locked) {
        await db('player_item_locks').insert({ player_id: playerId, item_id: itemId }).onConflict(['player_id', 'item_id']).ignore();
    } else {
        await db('player_item_locks').where({ player_id: playerId, item_id: itemId }).del();
    }
    return { ok: true };
}
