import db from '../db';
import { pushToPlayer } from '../lib/realtime';
import { logger } from '../lib/logger';

// Slow clocks that finish on their own (migration 20261203180000; Nathan,
// 2026-12-03): a field ripe, ale ready to draw off, hides tanned, the kiln
// done, a pen whose animals stopped for want of feed or mucking. None of them
// is an action, so nothing in the tick reaches the player when they finish.
// A sweep, driven by the database like the Crier's (a restart loses nothing),
// finds each moment that has passed, claims it in ready_reminders_sent (the
// primary key is the gate, so it is told once whatever runs twice), and pushes
// `ready_reminder` to the owner. services/pushNotify.ts turns that into a phone
// notice for the kinds the player switched on; the page itself ignores it.
//
// Only moments from the last LOOKBACK_HOURS are told, so the first sweep after
// a deploy does not wake everyone for every field ripe since last week.

export const SWEEP_MS = 60_000;
const LOOKBACK_HOURS = 6;

export type ReminderKind = 'crops' | 'ale' | 'tanning' | 'kiln' | 'pens';

interface Due { kind: ReminderKind; ref_id: number; due_at: Date; player_id: number; place: string | null }

async function dueNow(): Promise<Due[]> {
    const since = db.raw(`now() - interval '${LOOKBACK_HOURS} hours'`);
    const crops = db('farm_plots as f')
        .join('player_properties as pp', 'pp.id', 'f.property_id')
        .leftJoin('locations as l', 'l.id', 'pp.location_id')
        .where('f.state', 'growing').whereNotNull('f.crop_id')
        .where('f.ready_at', '<=', db.fn.now()).where('f.ready_at', '>', since)
        .select(db.raw("'crops' as kind"), 'f.id as ref_id', 'f.ready_at as due_at', 'pp.player_id', 'l.name as place');
    const jobs = (table: string, kind: ReminderKind) => db(`${table} as j`)
        .leftJoin('locations as l', 'l.id', 'j.location_id')
        .where('j.is_collected', false)
        .where('j.ready_at', '<=', db.fn.now()).where('j.ready_at', '>', since)
        .select(db.raw(`'${kind}' as kind`), 'j.id as ref_id', 'j.ready_at as due_at', 'j.player_id', 'l.name as place');
    // When a pen stops (services/husbandry.ts penRunningUntil): unfed, or
    // due a mucking, a Larder Ward holding the muck off until it ends. Hives
    // never stop; an empty pen has nothing to stop.
    const stopsAt = "least(coalesce(p.fed_until, to_timestamp(0)), CASE WHEN p.muck_due_at IS NULL THEN 'infinity'::timestamptz ELSE greatest(p.muck_due_at, p.warded_until) END)";
    const pens = db('player_pens as p')
        .join('player_properties as pp', 'pp.id', 'p.property_id')
        .leftJoin('locations as l', 'l.id', 'pp.location_id')
        .whereNotNull('p.species_id').whereNot('p.pen_type', 'apiary')
        .whereRaw(`${stopsAt} <= now()`).whereRaw(`${stopsAt} > now() - interval '${LOOKBACK_HOURS} hours'`)
        .select(db.raw("'pens' as kind"), 'p.id as ref_id', db.raw(`${stopsAt} as due_at`), 'pp.player_id', 'l.name as place');
    const rows = await db.unionAll([crops, jobs('brew_jobs', 'ale'), jobs('tanning_jobs', 'tanning'), jobs('kiln_jobs', 'kiln'), pens], true);
    return rows.map((r: any) => ({ ...r, ref_id: Number(r.ref_id), player_id: Number(r.player_id) }));
}

function plural(n: number, one: string, many: string) { return n === 1 ? one : many.replace('#', String(n)) }

/** One line for a kind's moments at one place. */
export function reminderText(kind: ReminderKind, count: number, place: string | null): string {
    const at = place ? ` at ${place}` : '';
    const inn = place ? ` in ${place}` : '';
    switch (kind) {
        case 'crops': return `${plural(count, 'A field is', '# fields are')} ready to harvest${at}.`;
        case 'ale': return `Your ale is ready to draw off${inn}.`;
        case 'tanning': return `Your hides are tanned and waiting${inn}.`;
        case 'kiln': return `The kiln has burned down${inn}. Your charc is waiting.`;
        case 'pens': return `${plural(count, 'A pen', '# pens')}${at} ${count === 1 ? 'needs' : 'need'} feeding or mucking out. The animals have stopped growing.`;
    }
}

export async function sweepReadyReminders(): Promise<number> {
    const due = await dueNow();
    if (!due.length) return 0;
    // Claim every moment in one statement; only the ones this sweep claimed are told.
    const claimed: { kind: ReminderKind; ref_id: number }[] = await db('ready_reminders_sent')
        .insert(due.map(d => ({ kind: d.kind, ref_id: d.ref_id, due_at: d.due_at, player_id: d.player_id })))
        .onConflict(['kind', 'ref_id', 'due_at']).ignore()
        .returning(['kind', 'ref_id']);
    const fresh = new Set(claimed.map(c => `${c.kind}:${c.ref_id}`));
    // One notice per player, kind, and place, however many fields ripened at once.
    const groups = new Map<string, { player: number; kind: ReminderKind; place: string | null; count: number }>();
    for (const d of due) {
        if (!fresh.has(`${d.kind}:${d.ref_id}`)) continue;
        const key = `${d.player_id}|${d.kind}|${d.place ?? ''}`;
        const g = groups.get(key);
        if (g) g.count++; else groups.set(key, { player: d.player_id, kind: d.kind, place: d.place, count: 1 });
    }
    for (const g of groups.values()) {
        pushToPlayer(g.player, 'ready_reminder', { kind: g.kind, text: reminderText(g.kind, g.count, g.place) });
    }
    return groups.size;
}

async function prune(): Promise<void> {
    await db('ready_reminders_sent').where('sent_at', '<', db.raw("now() - interval '7 days'")).del();
}

export function startReadyReminders(): void {
    let running = false;
    setInterval(() => {
        if (running) return;
        running = true;
        sweepReadyReminders()
            .then(() => Math.random() < 0.01 ? prune() : undefined)
            .catch(err => logger.warn(`ready reminders sweep: ${err}`))
            .finally(() => { running = false; });
    }, SWEEP_MS);
    logger.info('Ready reminders sweep started');
}
