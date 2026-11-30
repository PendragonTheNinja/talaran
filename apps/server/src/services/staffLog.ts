import type { Knex } from 'knex';
import db from '../db';
import { logger } from '../lib/logger';

/**
 * Every thing staff do, kept in the database (Nathan, 2026-11-30): who did it,
 * to whom, what, and when. It used to go to the server log alone, which nobody
 * can search a month later and which says nothing if a moderator goes wrong.
 * Shown on a player's admin page (their own entries) and in Admin > Staff >
 * Staff Log (everything). Kept through the wipe.
 *
 * Pass the transaction when there is one, so the record commits or rolls back
 * with the act. Never throws: a lost record must not undo what staff did.
 */
export async function logStaffAction(
    staffId: number,
    targetId: number | null,
    action: string,
    detail: Record<string, unknown> = {},
    x: Knex | Knex.Transaction = db,
): Promise<void> {
    try {
        await x('staff_actions').insert({
            staff_id: staffId,
            target_id: targetId,
            action: action.slice(0, 40),
            detail: JSON.stringify(detail),
        });
    } catch (err) {
        logger.error(`staff log failed (${action} by ${staffId}): ${err}`);
    }
}

export interface StaffActionRow {
    id: number; action: string; detail: Record<string, unknown> | null; created_at: string;
    staff_id: number | null; staff_name: string | null; target_id: number | null; target_name: string | null;
}

/** The newest entries, all of them or one player's. */
export async function staffActions(opts: { targetId?: number; staffId?: number; limit?: number; before?: number } = {}): Promise<StaffActionRow[]> {
    const q = db('staff_actions as a')
        .leftJoin('players as s', 's.id', 'a.staff_id')
        .leftJoin('players as t', 't.id', 'a.target_id')
        .orderBy('a.id', 'desc')
        .limit(Math.min(opts.limit ?? 100, 500))
        .select('a.id', 'a.action', 'a.detail', 'a.created_at', 'a.staff_id', 's.username as staff_name', 'a.target_id', 't.username as target_name');
    if (opts.targetId) q.where('a.target_id', opts.targetId);
    if (opts.staffId) q.where('a.staff_id', opts.staffId);
    if (opts.before) q.where('a.id', '<', opts.before);
    return q;
}

const SECRET_KEYS = /password|token|secret/i;

function summarize(body: unknown): unknown {
    if (!body || typeof body !== 'object') return null;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
        if (SECRET_KEYS.test(k)) continue;
        out[k] = typeof v === 'string' ? v.slice(0, 300) : v;
    }
    const text = JSON.stringify(out);
    return text.length > 2000 ? { truncated: text.slice(0, 2000) } : out;
}

/**
 * Logs every successful change made through a staff router (Admin > Events,
 * Polls, Chronicle, Manual, Content, Quests, Islet Names, Watch, Countdown):
 * mounted in front of the router in index.ts, it waits for the answer and
 * records any request that is not a GET and did not fail. The target is the
 * body's targetId or playerId when there is one.
 */
export function logMutations(area: string) {
    return (req: any, res: any, next: () => void) => {
        if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') { next(); return; }
        res.on('finish', () => {
            const staffId: number | undefined = req.player?.playerId;
            if (!staffId || res.statusCode >= 400) return;
            const rawTarget = Number(req.body?.targetId ?? req.body?.playerId);
            void logStaffAction(staffId, Number.isInteger(rawTarget) && rawTarget > 0 ? rawTarget : null, area, {
                method: req.method,
                path: String(req.originalUrl ?? '').slice(0, 200),
                body: summarize(req.body),
            });
        });
        next();
    };
}
