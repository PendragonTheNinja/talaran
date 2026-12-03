import db from '../db';
import { isOnline, pushToPlayer } from '../lib/realtime';
import { isIgnoring, IGNORED_REFUSAL } from './ignores';

// Friends (migration 20261203160000; Nathan, 2026-12-03): two-way, by request.
// A player asks; the other accepts or declines. Until then it is a request,
// shown to both (in and out). A friend's list shows who is online and where.
//
// A request to someone who has already asked you is an acceptance. Ignoring a
// player ends any friendship or request with them (services/ignores.ts), and
// someone who ignores you cannot be asked. The pair's row is the gate: its
// primary key keeps a pair to one row, and accepting is one conditional update.

export const FRIENDS_MAX = 200;

export interface FriendRow {
    id: number
    username: string
    /** 'friend', or a request: 'incoming' (they asked you) or 'outgoing' (you asked them). */
    kind: 'friend' | 'incoming' | 'outgoing'
    online: boolean
    /** Where an online friend stands; never sent for a request. */
    place: string | null
    island: string | null
    since: string
}

function pair(a: number, b: number) {
    return a < b ? { low_id: a, high_id: b } : { low_id: b, high_id: a };
}

async function friendCount(playerId: number): Promise<number> {
    const r = await db('player_friendships')
        .where((q) => q.where('low_id', playerId).orWhere('high_id', playerId))
        .count<{ n: string }[]>('* as n');
    return Number(r[0].n);
}

export async function listFriends(playerId: number): Promise<FriendRow[]> {
    const rows = await db('player_friendships as f')
        .join('players as p', function () {
            this.on(db.raw('p.id = CASE WHEN f.low_id = ? THEN f.high_id ELSE f.low_id END', [playerId]));
        })
        .leftJoin('locations as l', 'l.id', 'p.current_location_id')
        .where((q) => q.where('f.low_id', playerId).orWhere('f.high_id', playerId))
        .select('p.id', 'p.username', 'f.status', 'f.requested_by', 'f.created_at', 'f.accepted_at',
            'l.name as place', 'l.region as island');
    const out: FriendRow[] = rows.map((r: any) => {
        const kind: FriendRow['kind'] = r.status === 'accepted' ? 'friend'
            : Number(r.requested_by) === playerId ? 'outgoing' : 'incoming';
        const online = kind === 'friend' && isOnline(Number(r.id));
        return {
            id: Number(r.id),
            username: r.username,
            kind,
            online,
            place: online ? r.place ?? null : null,
            island: online ? r.island ?? null : null,
            since: new Date(r.accepted_at ?? r.created_at).toISOString(),
        };
    });
    // Requests to answer first, then friends online, then the rest, by name.
    const rank = (f: FriendRow) => f.kind === 'incoming' ? 0 : f.kind === 'friend' ? (f.online ? 1 : 2) : 3;
    return out.sort((a, b) => rank(a) - rank(b) || a.username.localeCompare(b.username));
}

type Result = { ok: true; message: string; player?: { id: number; username: string } } | { ok: false; error: string };

/** Ask someone, or accept their request if they asked first. */
export async function requestFriend(playerId: number, target: { id?: number; username?: string }): Promise<Result> {
    const q = db('players').select('id', 'username', 'is_guest');
    const other = target.id ? await q.where({ id: target.id }).first()
        : target.username ? await q.whereRaw('LOWER(username) = LOWER(?)', [target.username.trim()]).first()
        : null;
    if (!other) return { ok: false, error: 'No player by that name.' };
    const otherId = Number(other.id);
    if (otherId === playerId) return { ok: false, error: 'You cannot befriend yourself.' };
    if (other.is_guest) return { ok: false, error: 'That player is trying the game as a guest. Ask again once they have an account.' };
    if (await isIgnoring(playerId, otherId)) return { ok: false, error: 'You are ignoring that player. Stop ignoring them first.' };
    if (await isIgnoring(otherId, playerId)) return { ok: false, error: IGNORED_REFUSAL.friend };

    const key = pair(playerId, otherId);
    const existing = await db('player_friendships').where(key).first();
    if (existing?.status === 'accepted') return { ok: false, error: `You and ${other.username} are already friends.` };
    if (existing && Number(existing.requested_by) === playerId) return { ok: false, error: `You have already asked ${other.username}.` };
    if (existing) return acceptFriend(playerId, otherId);

    if (await friendCount(playerId) >= FRIENDS_MAX) return { ok: false, error: `You can have at most ${FRIENDS_MAX} friends and requests.` };
    if (await friendCount(otherId) >= FRIENDS_MAX) return { ok: false, error: `${other.username} has no room for another friend.` };

    const inserted = await db('player_friendships')
        .insert({ ...key, requested_by: playerId, status: 'pending' })
        .onConflict(['low_id', 'high_id']).ignore()
        .returning('low_id');
    // Lost a race with their own request: theirs stands, so this is an acceptance.
    if (!inserted.length) return acceptFriend(playerId, otherId);

    const me = await db('players').where({ id: playerId }).first('username');
    pushToPlayer(otherId, 'friends_changed', { request: { id: playerId, username: me?.username ?? 'Someone' } });
    pushToPlayer(playerId, 'friends_changed', {});
    return { ok: true, message: `You asked ${other.username} to be your friend.`, player: { id: otherId, username: other.username } };
}

/** Accept a request `otherId` made. The conditional update is the gate. */
export async function acceptFriend(playerId: number, otherId: number): Promise<Result> {
    const n = await db('player_friendships')
        .where(pair(playerId, otherId))
        .where({ status: 'pending', requested_by: otherId })
        .update({ status: 'accepted', accepted_at: db.fn.now() });
    if (!n) return { ok: false, error: 'There is no request from that player.' };
    const names = await db('players').whereIn('id', [playerId, otherId]).select('id', 'username');
    const nameOf = (id: number) => names.find((r: any) => Number(r.id) === id)?.username ?? 'Someone';
    pushToPlayer(otherId, 'friends_changed', { accepted: { id: playerId, username: nameOf(playerId) } });
    pushToPlayer(playerId, 'friends_changed', {});
    return { ok: true, message: `You and ${nameOf(otherId)} are friends now.`, player: { id: otherId, username: nameOf(otherId) } };
}

/** Decline, cancel, or remove: whatever stands between the two goes. */
export async function endFriendship(playerId: number, otherId: number, trx: any = db): Promise<boolean> {
    const n = await trx('player_friendships').where(pair(playerId, otherId)).del();
    if (n) {
        pushToPlayer(playerId, 'friends_changed', {});
        pushToPlayer(otherId, 'friends_changed', {});
    }
    return n > 0;
}

/** How this player stands with another, for a profile's button. */
export async function friendStatus(playerId: number, otherId: number): Promise<'none' | 'friend' | 'incoming' | 'outgoing'> {
    if (playerId === otherId) return 'none';
    const row = await db('player_friendships').where(pair(playerId, otherId)).first();
    if (!row) return 'none';
    if (row.status === 'accepted') return 'friend';
    return Number(row.requested_by) === playerId ? 'outgoing' : 'incoming';
}
