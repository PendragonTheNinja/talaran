import db from '../db';
import { logger } from '../lib/logger';
import { pushToRoom } from '../lib/realtime';

/**
 * One place for everything staff should see now (Nathan, 2026-11-30): a slur
 * the filter stopped, a banned owner back on a new account, an XP rate no
 * person can reach, an item whose numbers jumped overnight, a script calling
 * the decoy route, a new player report, value poured into a day-old account.
 *
 * Each alert has a dedupe key, so the same thing is raised once however often
 * it is seen. Staff online hear it at once over the socket (room `staff`,
 * joined in index.ts); everyone sees the list in Admin > Staff > Alerts and
 * marks each handled. Nothing here acts on a player.
 */

export type AlertKind =
    | 'slur' | 'ban_evasion' | 'impossible_xp' | 'census' | 'honeypot' | 'report' | 'one_way' | 'young_wealth' | 'email' | 'backup' | 'client_error' | 'account_deleted';

export const ALERT_LABEL: Record<AlertKind, string> = {
    slur: 'Slur stopped',
    ban_evasion: 'Ban evasion',
    impossible_xp: 'Impossible XP',
    census: 'Item numbers jumped',
    honeypot: 'Decoy route called',
    report: 'Player report',
    one_way: 'One-way trading',
    young_wealth: 'New account given wealth',
    email: 'Email not sent',
    backup: 'Backups stopped',
    client_error: 'A page crashed',
    account_deleted: 'Account deleted',
};

/** Raise an alert, once per key. Never awaited by game paths; never throws. */
export function raiseAlert(kind: AlertKind, dedupeKey: string, text: string, opts: { playerId?: number | null; detail?: Record<string, unknown> } = {}): void {
    db('staff_alerts')
        .insert({
            kind,
            player_id: opts.playerId ?? null,
            text: text.slice(0, 1000),
            detail: opts.detail ? JSON.stringify(opts.detail) : null,
            dedupe_key: `${kind}:${dedupeKey}`.slice(0, 120),
        })
        .onConflict('dedupe_key').ignore()
        .returning(['id', 'kind', 'player_id', 'text', 'created_at'])
        .then((rows: any[]) => {
            if (rows.length) pushToRoom('staff', 'staff_alert', { ...rows[0], label: ALERT_LABEL[kind] });
        })
        .catch((err: unknown) => logger.warn(`staff alert failed (${kind}): ${err}`));
}

export async function openAlerts(opts: { includeHandled?: boolean; limit?: number } = {}) {
    const q = db('staff_alerts as a').leftJoin('players as p', 'p.id', 'a.player_id').leftJoin('players as h', 'h.id', 'a.handled_by')
        .orderBy('a.id', 'desc').limit(Math.min(opts.limit ?? 200, 500))
        .select('a.id', 'a.kind', 'a.player_id', 'p.username', 'a.text', 'a.detail', 'a.created_at', 'a.handled_at', 'h.username as handled_by');
    if (!opts.includeHandled) q.whereNull('a.handled_at');
    return (await q).map((r: any) => ({ ...r, label: ALERT_LABEL[r.kind as AlertKind] ?? r.kind }));
}

export async function handleAlert(alertId: number, staffId: number): Promise<boolean> {
    const n = await db('staff_alerts').where({ id: alertId }).whereNull('handled_at').update({ handled_at: db.fn.now(), handled_by: staffId });
    return n > 0;
}

export async function openAlertCount(): Promise<number> {
    const r = await db('staff_alerts').whereNull('handled_at').count<{ n: string }[]>('* as n');
    return Number(r[0].n);
}
