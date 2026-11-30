import db from '../db';
import { logger } from '../lib/logger';

/**
 * The page's click and key timing, summed by the hour (docs/anti-cheat-plan.md
 * step 7; client lib/inputTelemetry.ts). Each page sends one summary a minute;
 * it is checked, clamped, and added to the player's row for this hour in
 * input_hourly. Only sums are kept (count, total, and sum of squares of the
 * gaps between clicks), which is enough for their mean and spread, at about
 * a row per player per hour played.
 */

interface MinuteSummary {
    clicks: number; untrusted: number; mouseClicks: number; stillClicks: number; sameSpot: number; keys: number;
    ivN: number; ivSum: number; ivSumSq: number; ivMin: number | null;
}

/** More than this in a minute is not a page being played; it is clamped, not trusted. */
const MAX_PER_MINUTE = 600;

function whole(v: unknown, max: number): number {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? Math.max(0, Math.min(n, max)) : 0;
}

export function cleanSummary(raw: unknown): MinuteSummary | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const clicks = whole(r.clicks, MAX_PER_MINUTE);
    const ivN = Math.min(whole(r.ivN, MAX_PER_MINUTE), clicks);
    const ivSum = whole(r.ivSum, ivN * 60_000);
    const sumSq = Number(r.ivSumSq);
    const ivMin = r.ivMin === null || r.ivMin === undefined ? null : whole(r.ivMin, 60_000);
    return {
        clicks,
        untrusted: whole(r.untrusted, MAX_PER_MINUTE),
        mouseClicks: Math.min(whole(r.mouseClicks, MAX_PER_MINUTE), clicks),
        stillClicks: Math.min(whole(r.stillClicks, MAX_PER_MINUTE), clicks),
        sameSpot: Math.min(whole(r.sameSpot, MAX_PER_MINUTE), clicks),
        keys: whole(r.keys, MAX_PER_MINUTE * 5),
        ivN,
        ivSum,
        ivSumSq: Number.isFinite(sumSq) ? Math.max(0, Math.min(sumSq, ivN * 3.6e9)) : 0,
        ivMin: ivN > 0 ? ivMin : null,
    };
}

/** Add one minute's summary to the hour. Never awaited by the socket; never throws. */
export function addMinute(playerId: number, raw: unknown): void {
    const m = cleanSummary(raw);
    if (!m) return;
    db.raw(`
        INSERT INTO input_hourly AS h (player_id, hour, minutes, clicks, untrusted, mouse_clicks, still_clicks, same_spot, keys, iv_n, iv_sum, iv_sumsq, iv_min)
        VALUES (?, date_trunc('hour', now()), 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (player_id, hour) DO UPDATE SET
            minutes = h.minutes + 1,
            clicks = h.clicks + EXCLUDED.clicks,
            untrusted = h.untrusted + EXCLUDED.untrusted,
            mouse_clicks = h.mouse_clicks + EXCLUDED.mouse_clicks,
            still_clicks = h.still_clicks + EXCLUDED.still_clicks,
            same_spot = h.same_spot + EXCLUDED.same_spot,
            keys = h.keys + EXCLUDED.keys,
            iv_n = h.iv_n + EXCLUDED.iv_n,
            iv_sum = h.iv_sum + EXCLUDED.iv_sum,
            iv_sumsq = h.iv_sumsq + EXCLUDED.iv_sumsq,
            iv_min = LEAST(h.iv_min, EXCLUDED.iv_min)`,
        [playerId, m.clicks, m.untrusted, m.mouseClicks, m.stillClicks, m.sameSpot, m.keys, m.ivN, m.ivSum, m.ivSumSq, m.ivMin],
    ).catch((err: unknown) => logger.warn(`input summary failed for player ${playerId}: ${err}`));
}
