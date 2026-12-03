import db from '../db';

// The ignore list (migration 20261203150000; Nathan, 2026-12-03).
//
// Ignoring someone hides their lines in your public chat (the chat box filters
// by sender id; the archive is filtered here) and stops them reaching you
// directly: whispers, private messages, trade requests, and friend requests
// are refused with a neutral line (IGNORED_REFUSAL) that says it did not go
// through and not why. Staff cannot be ignored, so a word
// from a moderator always arrives. The list is the player's own setting, so it
// is read without a lock: a race can only let through one line the player was
// about to block.

export const IGNORE_MAX = 200;

/** What a sender is told when the other player has ignored them: that it did not go through, never why. */
export const IGNORED_REFUSAL = {
    whisper: 'Your whisper did not reach them.',
    message: 'Your message could not be delivered.',
    trade: 'That player cannot trade with you.',
    friend: 'That player cannot be asked.',
} as const;

/** Whether `ownerId` has ignored `otherId`. */
export async function isIgnoring(ownerId: number, otherId: number, trx: any = db): Promise<boolean> {
    if (!ownerId || !otherId) return false;
    return !!(await trx('player_ignores').where({ player_id: ownerId, ignored_id: otherId }).first('player_id'));
}

/** The ids `playerId` has ignored. */
export async function ignoredIds(playerId: number, trx: any = db): Promise<number[]> {
    const rows = await trx('player_ignores').where({ player_id: playerId }).select('ignored_id');
    return rows.map((r: any) => Number(r.ignored_id));
}

/** The list for Settings > Chat: each player's id and current name, newest first. */
export async function listIgnores(playerId: number): Promise<{ id: number; username: string; since: string }[]> {
    const rows = await db('player_ignores as i').join('players as p', 'p.id', 'i.ignored_id')
        .where('i.player_id', playerId).orderBy('i.created_at', 'desc')
        .select('p.id', 'p.username', 'i.created_at');
    return rows.map((r: any) => ({ id: Number(r.id), username: r.username, since: new Date(r.created_at).toISOString() }));
}

export async function addIgnore(playerId: number, target: { id?: number; username?: string }): Promise<{ ok: boolean; error?: string; player?: { id: number; username: string } }> {
    const q = db('players').select('id', 'username', 'is_admin', 'is_mod');
    const other = target.id ? await q.where({ id: target.id }).first()
        : target.username ? await q.whereRaw('LOWER(username) = LOWER(?)', [target.username.trim()]).first()
        : null;
    if (!other) return { ok: false, error: 'No player by that name.' };
    if (Number(other.id) === playerId) return { ok: false, error: 'You cannot ignore yourself.' };
    if (other.is_admin || other.is_mod) return { ok: false, error: 'Staff cannot be ignored. If one has wronged you, report it.' };

    const count = await db('player_ignores').where({ player_id: playerId }).count<{ n: string }[]>('* as n');
    if (Number(count[0].n) >= IGNORE_MAX) return { ok: false, error: `You can ignore at most ${IGNORE_MAX} players.` };

    await db('player_ignores').insert({ player_id: playerId, ignored_id: other.id }).onConflict(['player_id', 'ignored_id']).ignore();
    // Ignoring someone ends any friendship or request between you (services/friends.ts).
    const { endFriendship } = await import('./friends');
    await endFriendship(playerId, Number(other.id));
    return { ok: true, player: { id: Number(other.id), username: other.username } };
}

export async function removeIgnore(playerId: number, otherId: number): Promise<void> {
    await db('player_ignores').where({ player_id: playerId, ignored_id: otherId }).del();
}
