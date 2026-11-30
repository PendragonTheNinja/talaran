import { monitorEventLoopDelay } from 'perf_hooks';
import db from '../db';
import { errorTimes } from '../lib/logger';
import { onlinePlayers, realtimeServer } from '../lib/realtime';
import { staffOnlyMode } from './serverFlags';
import { openAlertCount } from './staffAlerts';
import { lastBackup } from './backupWatch';

/**
 * The admin Health tab (Nathan, 2026-11-30): is the server keeping up? Players
 * and sockets connected, how long the game tick takes and how often it had to
 * skip, actions overdue, the event loop's delay, database connections in use,
 * errors logged, memory, and uptime. Read on request; nothing is stored.
 */

const LOOP_RESOLUTION_MS = 20;
const loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
loop.enable();

const tickMs: number[] = [];
let ticksSkipped = 0;
let lastTickAt = 0;

/** The tick (services/gameTick.ts) reports each run's length here. */
export function noteTick(ms: number): void {
    lastTickAt = Date.now();
    tickMs.push(ms);
    if (tickMs.length > 300) tickMs.shift();
}

/** Seconds since the tick last finished, or null before its first run. */
export function tickAgeSeconds(): number | null {
    return lastTickAt ? (Date.now() - lastTickAt) / 1000 : null;
}

/**
 * For /health, which an outside uptime monitor reads (docs/launch-ops.md):
 * ok only when the database answers within two seconds and the game tick has
 * run in the last 30 (after the first minute up). A server that answers HTTP
 * but cannot reach its database, or whose tick has stopped, is down to players.
 */
export async function liveness(): Promise<{ ok: boolean; problem?: string }> {
    try {
        await Promise.race([
            db.raw('select 1'),
            new Promise((_, reject) => setTimeout(() => reject(new Error('no answer in 2 seconds')), 2000)),
        ]);
    } catch (err) {
        return { ok: false, problem: `database: ${(err as Error).message}` };
    }
    const age = tickAgeSeconds();
    if (Date.now() - startedAt > 60_000 && (age === null || age > 30)) {
        return { ok: false, problem: `game tick: last ran ${age === null ? 'never' : `${Math.round(age)} s ago`}` };
    }
    return { ok: true };
}

/** A tick that found the last still running. */
export function noteTickSkipped(): void {
    ticksSkipped++;
}

const startedAt = Date.now();

export async function healthReport() {
    const now = Date.now();
    const sorted = [...tickMs].sort((a, b) => a - b);
    const pct = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);
    const pool: any = (db as any).client?.pool;
    const [overdue] = await db('player_actions')
        .where('completes_at', '<', db.raw(`now() - interval '10 seconds'`))
        .where('bot_check_pending', false)
        .count<{ n: string }[]>('* as n');
    const mem = process.memoryUsage();
    const ms = (v: number) => Math.round(v / 1e6);
    return {
        at: new Date(now).toISOString(),
        uptimeMinutes: Math.round((now - startedAt) / 60_000),
        players: { online: onlinePlayers().size, sockets: realtimeServer()?.engine?.clientsCount ?? null },
        staffOnly: staffOnlyMode().on,
        tick: {
            lastRunSecondsAgo: lastTickAt ? Math.round((now - lastTickAt) / 1000) : null,
            medianMs: pct(0.5), p95Ms: pct(0.95), maxMs: sorted.length ? sorted[sorted.length - 1] : null,
            skipped: ticksSkipped, overdueActions: Number(overdue.n),
        },
        // The histogram counts its own sampling interval; take it off, so 0 means no lag.
        eventLoopMs: {
            mean: Math.max(0, ms(loop.mean) - LOOP_RESOLUTION_MS),
            p99: Math.max(0, ms(loop.percentile(99)) - LOOP_RESOLUTION_MS),
            max: Math.max(0, ms(loop.max) - LOOP_RESOLUTION_MS),
        },
        database: pool ? { used: pool.numUsed(), free: pool.numFree(), waiting: pool.numPendingAcquires(), max: pool.max } : null,
        errors: {
            lastMinute: errorTimes.filter(t => now - t < 60_000).length,
            lastHour: errorTimes.filter(t => now - t < 3_600_000).length,
        },
        memoryMb: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
        openAlerts: await openAlertCount(),
        lastBackup: (() => { const b = lastBackup(); return b.at ? b.at.toISOString() : b.problem; })(),
        node: process.version,
    };
}
