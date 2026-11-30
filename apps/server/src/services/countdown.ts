import db from '../db';
import { logger } from '../lib/logger';
import { pushToAll } from '../lib/realtime';
import { announceServer } from './records';

/**
 * The countdown bar (docs/wipe-1.0-plan.md; Nathan, 2026-11-30). Staff set a
 * message and a moment in the admin panel; for the last show_minutes before
 * it, every page shows "<message> in 42:10" at the top of the game
 * (CountdownBar.tsx), and chat carries a server line at 30, 10, and 1 minute.
 * Setting or clearing one pushes `countdown_changed` to everyone.
 *
 * One live at a time: setting a new one cancels the last. A sweep every 15
 * seconds, driven by the row (announced_minutes), sends the chat lines, so a
 * restart never repeats or skips one that was due while it was down.
 */

export const ANNOUNCE_AT_MINUTES = [30, 10, 1] as const;

export interface Countdown { id: number; message: string; endsAt: string; showMinutes: number }

export async function liveCountdown(): Promise<Countdown | null> {
    const row = await db('countdowns').whereNull('cancelled_at').where('ends_at', '>', db.fn.now())
        .orderBy('id', 'desc').first();
    return row ? { id: row.id, message: row.message, endsAt: new Date(row.ends_at).toISOString(), showMinutes: row.show_minutes } : null;
}

export async function setCountdown(staffId: number, message: string, endsAt: Date, showMinutes: number): Promise<Countdown> {
    await db.transaction(async trx => {
        await trx('countdowns').whereNull('cancelled_at').update({ cancelled_at: trx.fn.now() });
        // Lines whose moment has already passed are not sent late.
        const minutesLeft = (endsAt.getTime() - Date.now()) / 60_000;
        await trx('countdowns').insert({
            message, ends_at: endsAt, show_minutes: showMinutes, created_by: staffId,
            announced_minutes: ANNOUNCE_AT_MINUTES.filter(m => m >= minutesLeft),
        });
    });
    const live = (await liveCountdown())!;
    pushToAll('countdown_changed', { countdown: live });
    return live;
}

export async function clearCountdown(): Promise<void> {
    await db('countdowns').whereNull('cancelled_at').update({ cancelled_at: db.fn.now() });
    pushToAll('countdown_changed', { countdown: null });
}

async function sweep(): Promise<void> {
    const live = await db('countdowns').whereNull('cancelled_at').where('ends_at', '>', db.fn.now()).orderBy('id', 'desc').first();
    if (!live) return;
    const minutesLeft = (new Date(live.ends_at).getTime() - Date.now()) / 60_000;
    const done: number[] = (live.announced_minutes ?? []).map(Number);
    for (const m of ANNOUNCE_AT_MINUTES) {
        if (minutesLeft > m || done.includes(m)) continue;
        // Claim the line first, in one statement, so it goes out once.
        const claimed = await db('countdowns').where({ id: live.id })
            .whereRaw('NOT (? = ANY(announced_minutes))', [m])
            .update({ announced_minutes: db.raw('array_append(announced_minutes, ?)', [m]) });
        if (claimed) await announceServer(`${live.message} in ${m} minute${m === 1 ? '' : 's'}.`);
    }
}

export function startCountdownSweep(): void {
    setInterval(() => { sweep().catch(err => logger.error(`[countdown] sweep failed: ${err}`)); }, 15_000);
}
