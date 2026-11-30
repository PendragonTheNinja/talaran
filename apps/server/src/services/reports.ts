import db from '../db';
import { logger } from '../lib/logger';
import { raiseAlert } from './staffAlerts';
import { logStaffAction } from './staffLog';

/**
 * Players reporting players (Nathan, 2026-11-30): a Report button on a
 * profile. The server, not the reporter, attaches the reported player's last
 * public chat lines, so what staff read is what was said. One open report per
 * reporter about one player (player_reports_one_open); REPORTS_PER_DAY a day.
 * A new report is raised to staff (services/staffAlerts.ts) and waits in
 * Admin > Staff > Reports until closed with an outcome.
 */

export const REPORT_REASONS = {
    bot: 'Botting or using macros',
    multi: 'Playing more than one account',
    rmt: 'Buying or selling for real money',
    abuse: 'Abusive in chat',
    scam: 'Scamming',
    other: 'Something else',
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;

export const REPORTS_PER_DAY = 10;
const NOTE_MAX = 1000;
const CHAT_LINES = 20;

type Result = { ok: true; message: string } | { ok: false; error: string; status: number };

export async function fileReport(reporterId: number, targetId: number, reason: string, note: string): Promise<Result> {
    if (!(reason in REPORT_REASONS)) return { ok: false, error: 'Choose a reason.', status: 400 };
    if (reporterId === targetId) return { ok: false, error: 'You cannot report yourself.', status: 400 };
    const target = await db('players').where({ id: targetId }).first('id', 'username');
    if (!target) return { ok: false, error: 'No such player.', status: 404 };
    const today = await db('player_reports').where({ reporter_id: reporterId })
        .where('created_at', '>', db.raw(`now() - interval '1 day'`)).count<{ n: string }[]>('* as n');
    if (Number(today[0].n) >= REPORTS_PER_DAY) {
        return { ok: false, error: `You have sent ${REPORTS_PER_DAY} reports today. Write to support@talaran.net if it cannot wait.`, status: 429 };
    }
    const chat = await db('chat_messages').where({ player_id: targetId })
        .whereNotIn('channel', ['whisper', 'guild'])
        .where('sent_at', '>', db.raw(`now() - interval '1 day'`))
        .orderBy('sent_at', 'desc').limit(CHAT_LINES)
        .select('channel', 'message', 'sent_at');
    try {
        const [row] = await db('player_reports').insert({
            reporter_id: reporterId, target_id: targetId, reason,
            note: note.trim().slice(0, NOTE_MAX) || null,
            chat: JSON.stringify(chat),
        }).returning('id');
        const reporter = await db('players').where({ id: reporterId }).first('username');
        raiseAlert('report', `report:${row.id ?? row}`,
            `${reporter?.username ?? 'Someone'} reported ${target.username}: ${REPORT_REASONS[reason as ReportReason]}.${note.trim() ? ` "${note.trim().slice(0, 200)}"` : ''}`,
            { playerId: targetId, detail: { reportId: row.id ?? row, reporterId, reason } });
    } catch (err: any) {
        if (err?.code === '23505') return { ok: false, error: `You have already reported ${target.username}, and staff have it.`, status: 409 };
        logger.error(`report failed: ${err}`);
        return { ok: false, error: 'That did not send. Try again shortly.', status: 500 };
    }
    return { ok: true, message: `Thank you. Staff will look into it. You will not hear back about ${target.username}, but it is read.` };
}

export async function reportsList(opts: { status?: 'open' | 'closed'; targetId?: number; limit?: number } = {}) {
    const q = db('player_reports as r')
        .join('players as rep', 'rep.id', 'r.reporter_id')
        .join('players as t', 't.id', 'r.target_id')
        .leftJoin('players as h', 'h.id', 'r.handled_by')
        .orderBy('r.id', 'desc').limit(Math.min(opts.limit ?? 100, 300))
        .select('r.id', 'r.reason', 'r.note', 'r.chat', 'r.status', 'r.outcome', 'r.created_at', 'r.handled_at',
            'r.reporter_id', 'rep.username as reporter', 'r.target_id', 't.username as target', 'h.username as handled_by');
    if (opts.status) q.where('r.status', opts.status);
    if (opts.targetId) q.where('r.target_id', opts.targetId);
    const rows = await q;
    // How many open reports each target has, from anyone: three people saying one thing is worth more.
    const counts = new Map<number, number>((await db('player_reports').where({ status: 'open' })
        .groupBy('target_id').select('target_id', db.raw('count(*) as n'))).map((r: any) => [Number(r.target_id), Number(r.n)]));
    return rows.map((r: any) => ({ ...r, reasonText: REPORT_REASONS[r.reason as ReportReason] ?? r.reason, openAgainst: counts.get(Number(r.target_id)) ?? 0 }));
}

export async function closeReport(staffId: number, reportId: number, outcome: string): Promise<boolean> {
    return db.transaction(async trx => {
        const [row] = await trx('player_reports').where({ id: reportId, status: 'open' })
            .update({ status: 'closed', outcome: outcome.trim().slice(0, 1000) || null, handled_by: staffId, handled_at: trx.fn.now() })
            .returning('target_id');
        if (!row) return false;
        await logStaffAction(staffId, Number(row.target_id), 'close_report', { reportId, outcome: outcome.trim().slice(0, 300) }, trx);
        return true;
    });
}
