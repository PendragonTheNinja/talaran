import db from '../db';
import { isOnline, onPlayerPush } from '../lib/realtime';
import { logger } from '../lib/logger';
import { GOLD_DROP_NAME } from './goldFinds';

// While you were away (migration 20261203170000; Nathan, 2026-12-03).
//
// A closed page leaves its action running for OFFLINE_GRACE_MS (lib/presence.ts).
// What that work brings in, and why it stops, used to be told to nobody: the
// result cards went to an empty room. This listens to every push to a player
// (lib/realtime.ts onPlayerPush, as phone notifications do) and, while the
// player has no socket, adds up the action results (items, XP, gold) and keeps
// the line that stopped the work. When they come back, the game shows it once
// (AwayNote.tsx) until they put it away.
//
// A tally belongs to one absence: the player's return stamps it seen, and the
// first gain of the next absence starts a fresh one.

interface Gain { kind: 'item' | 'xp' | 'gold'; name: string; amount: number }

function gainsOf(result: any): Gain[] {
    const out = new Map<string, Gain>();
    const add = (kind: Gain['kind'], name: string, amount: number) => {
        if (!name || !Number.isFinite(amount) || amount <= 0) return;
        const key = `${kind}:${name}`;
        const g = out.get(key);
        if (g) g.amount += amount; else out.set(key, { kind, name: name.slice(0, 80), amount });
    };
    const drops: any[] = Array.isArray(result?.drops) ? result.drops : [];
    for (const d of drops) {
        if (d?.name === GOLD_DROP_NAME) add('gold', GOLD_DROP_NAME, Number(d.quantity));
        else add('item', d?.name, Number(d?.quantity));
    }
    // The headline item, where a result reports it apart from its drops.
    if (result?.itemName && !drops.some(d => d?.name === result.itemName)) add('item', result.itemName, Number(result.quantity) || 1);
    const xps: any[] = Array.isArray(result?.xpAwards) && result.xpAwards.length
        ? result.xpAwards
        : result?.skillName ? [{ skill: result.skillName, xp: result.xpAwarded }] : [];
    for (const a of xps) add('xp', a?.skill, Number(a?.xp));
    if (Number(result?.eventXp) > 0 && result?.skillName) add('xp', result.skillName, Number(result.eventXp));
    return [...out.values()];
}

/** Open (or reopen) this absence's tally: a seen one is cleared first. */
async function openTally(playerId: number): Promise<void> {
    const stale = await db('player_away').where({ player_id: playerId }).whereNotNull('seen_at').del();
    if (stale) await db('player_away_gains').where({ player_id: playerId }).del();
    await db('player_away').insert({ player_id: playerId }).onConflict('player_id').ignore();
}

async function noteGains(playerId: number, result: any): Promise<void> {
    const gains = gainsOf(result);
    await openTally(playerId);
    await db('player_away').where({ player_id: playerId })
        .update({ actions: db.raw('actions + 1'), last_at: db.fn.now() });
    for (const g of gains) {
        await db('player_away_gains').insert({ player_id: playerId, kind: g.kind, name: g.name, amount: g.amount })
            .onConflict(['player_id', 'kind', 'name'])
            .merge({ amount: db.raw('player_away_gains.amount + excluded.amount') });
    }
}

async function noteStop(playerId: number, reason: string): Promise<void> {
    await openTally(playerId);
    await db('player_away').where({ player_id: playerId })
        .update({ stop_reason: reason.slice(0, 300), stopped_at: db.fn.now(), last_at: db.fn.now() });
}

/** Listen from boot (index.ts). */
export function startAwayTally(): void {
    onPlayerPush((playerId, event, payload: any) => {
        if (isOnline(playerId)) return;
        let job: Promise<void> | null = null;
        if (event === 'action_complete' && payload?.result) job = noteGains(playerId, payload.result);
        else if (event === 'action_failed') job = noteStop(playerId, String(payload?.error || 'Your work stopped.'));
        else if (event === 'action_limit_reached') job = noteStop(playerId, String(payload?.message || 'You did as many as you asked.'));
        else if (event === 'bot_check_required') job = noteStop(playerId, 'A bot check is waiting for you. Your work paused until you answer it.');
        job?.catch(err => logger.warn(`away tally (${event}) for ${playerId}: ${err}`));
    });
}

/** The player came back: what is waiting is shown to them, and the next absence starts afresh. */
export async function noteReturn(playerId: number): Promise<void> {
    await db('player_away').where({ player_id: playerId }).whereNull('seen_at').update({ seen_at: db.fn.now() });
}

export interface AwayNote {
    from: string
    to: string
    actions: number
    stopReason: string | null
    stoppedAt: string | null
    gains: Gain[]
}

/** What is waiting for this player, or null. */
export async function awayNote(playerId: number): Promise<AwayNote | null> {
    const row = await db('player_away').where({ player_id: playerId }).first();
    if (!row) return null;
    const gains = await db('player_away_gains').where({ player_id: playerId }).select('kind', 'name', 'amount');
    if (!gains.length && !row.stop_reason) return null;
    const order = { gold: 0, item: 1, xp: 2 } as Record<string, number>;
    return {
        from: new Date(row.first_at).toISOString(),
        to: new Date(row.stopped_at ?? row.last_at).toISOString(),
        actions: Number(row.actions),
        stopReason: row.stop_reason ?? null,
        stoppedAt: row.stopped_at ? new Date(row.stopped_at).toISOString() : null,
        gains: gains.map((g: any) => ({ kind: g.kind, name: g.name, amount: Number(g.amount) }))
            .sort((a, b) => (order[a.kind] - order[b.kind]) || b.amount - a.amount),
    };
}

export async function dismissAway(playerId: number): Promise<void> {
    await db('player_away_gains').where({ player_id: playerId }).del();
    await db('player_away').where({ player_id: playerId }).del();
}
