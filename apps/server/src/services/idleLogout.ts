import db from '../db';
import { logger } from '../lib/logger';
import { onlinePlayers, pushToPlayer, realtimeServer } from '../lib/realtime';
import { serverStartedAt } from '../lib/presence';

/**
 * The idle logout (Nathan, 2026-11-30): a player who has touched nothing for
 * IDLE_LOGOUT_MS, with no work running, is taken out of the world. Their page
 * shows "Welcome back" and one click puts them back; nothing is lost and no
 * password is asked for. The point is that "online", Players Here, and time
 * played mean a person, not an open tab.
 *
 * Input is the client's to report (lib/socket.ts sends `activity` on a click,
 * a key, or a scroll, at most every 20 seconds); joining counts as input too.
 * It is kept in memory, not the database: after a restart everyone counts from
 * the moment the process started, which forgives them, as presence does.
 *
 * Work running is NOT idle: an action not frozen on a bot check. The bot check
 * already polices a running action (services/botCheck.ts), and its interval can
 * outgrow thirty minutes, so counting a running action as idle would sign out
 * a player whose work is legitimately going on between checks. An action frozen
 * on an unanswered check is idle, as is no action at all.
 */
export const IDLE_LOGOUT_MS = 30 * 60_000;

/**
 * How recent input must be for a connected minute to count as played when no
 * work is running (services/playtime.ts). Time played drives the bot check's
 * interval and the Crier's polls, so a tab left open must not earn it.
 */
export const ACTIVE_WINDOW_MS = 5 * 60_000;

const SWEEP_MS = 60_000;

const lastInput = new Map<number, number>();

/** The player clicked, typed, scrolled, or joined, just now. */
export function noteInput(playerId: number): void {
    lastInput.set(playerId, Date.now());
}

/** When this player last gave input, or when this process started. */
export function lastInputAt(playerId: number): number {
    return Math.max(lastInput.get(playerId) ?? 0, serverStartedAt);
}

/**
 * Of these players, those with work running: an action that is not frozen on
 * a bot check, held by a player with no check waiting.
 */
export async function workingPlayers(ids: readonly number[]): Promise<Set<number>> {
    if (ids.length === 0) return new Set();
    const rows: { player_id: number }[] = await db('player_actions as a')
        .join('players as p', 'p.id', 'a.player_id')
        .whereIn('a.player_id', ids as number[])
        .where('a.bot_check_pending', false)
        .whereNull('p.bot_check_answer')
        .select('a.player_id');
    return new Set(rows.map(r => Number(r.player_id)));
}

/** Connected players who count as here this minute: recent input, or work running. */
export async function activePlayers(ids: readonly number[]): Promise<number[]> {
    const now = Date.now();
    const quiet = ids.filter(id => now - lastInputAt(id) >= ACTIVE_WINDOW_MS);
    const working = await workingPlayers(quiet);
    return ids.filter(id => now - lastInputAt(id) < ACTIVE_WINDOW_MS || working.has(id));
}

/**
 * Take the player out of the world: tell every tab, then close every socket.
 * The notice goes first on the same connection, so it always arrives before
 * the close. A server-side close is never retried by socket.io on its own, and
 * the page keeps it closed until the player says they are back.
 */
function signOutIdle(playerId: number): void {
    pushToPlayer(playerId, 'idle_logout', { minutes: IDLE_LOGOUT_MS / 60_000 });
    realtimeServer()?.in(`player_${playerId}`).disconnectSockets();
    lastInput.delete(playerId);
    logger.info(`Idle logout for player ${playerId}`);
}

export function startIdleLogout(): void {
    setInterval(async () => {
        const now = Date.now();
        const idle = Array.from(onlinePlayers()).filter(id => now - lastInputAt(id) >= IDLE_LOGOUT_MS);
        if (idle.length === 0) return;
        try {
            const working = await workingPlayers(idle);
            for (const id of idle) if (!working.has(id)) signOutIdle(id);
        } catch (err) {
            logger.error(`Idle logout sweep error: ${err}`);
        }
    }, SWEEP_MS);
    logger.info('Idle logout started');
}
