import db from '../db';

/**
 * The watch list (docs/anti-cheat-plan.md step 8; Nathan, 2026-11-30): what
 * the behaviour log and the input summaries say about each account over the
 * last WATCH_DAYS, and the flags that put an account in front of staff. A flag
 * is a reason to look, never a verdict; nothing here acts on a player.
 *
 * Every number is worked out in one query per kind across all players, so the
 * list and one player's page share the same code and the same thresholds.
 */

export const WATCH_DAYS = 7;

/** The lines a flag is drawn at, each with the least evidence before it counts. */
export const FLAG_RULES = {
    clickSpreadBelow: 0.15, clickSpreadMinGaps: 200,
    sameSpotAbove: 0.6, sameSpotMinClicks: 200,
    stillAbove: 0.8, stillMinClicks: 200,
    eatSpreadBelow: 4, eatMin: 15,
    eatNoInputMin: 3,
    botCheckMedianBelowMs: 1500, botCheckMin: 5,
    actionsNoPageMin: 5,
    activeHoursInADay: 20,
} as const;

export interface Flag { key: string; text: string }

export interface BehaviourSummary {
    playerId: number;
    input: { clicks: number; untrusted: number; mouseClicks: number; stillClicks: number; sameSpot: number; keys: number; gaps: number; gapMeanMs: number | null; gapSpread: number | null; gapMinMs: number | null };
    days: { day: string; minutes: number; hours: number; clicks: number }[];
    eats: { inFight: number; hpMeanPct: number | null; hpSpreadPct: number | null; hidden: number; noInput: number };
    botChecks: { answered: number; medianMs: number | null; fast: number; noInput: number; wrong: number };
    actions: { started: number; hidden: number; noPage: number };
    flags: Flag[];
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const orNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function blank(playerId: number): BehaviourSummary {
    return {
        playerId,
        input: { clicks: 0, untrusted: 0, mouseClicks: 0, stillClicks: 0, sameSpot: 0, keys: 0, gaps: 0, gapMeanMs: null, gapSpread: null, gapMinMs: null },
        days: [],
        eats: { inFight: 0, hpMeanPct: null, hpSpreadPct: null, hidden: 0, noInput: 0 },
        botChecks: { answered: 0, medianMs: null, fast: 0, noInput: 0, wrong: 0 },
        actions: { started: 0, hidden: 0, noPage: 0 },
        flags: [],
    };
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

function flagsFor(s: BehaviourSummary): Flag[] {
    const R = FLAG_RULES;
    const f: Flag[] = [];
    const i = s.input;
    if (i.untrusted > 0) f.push({ key: 'untrusted', text: `${i.untrusted} clicks or keys made by a script, not a hand` });
    if (i.gaps >= R.clickSpreadMinGaps && i.gapSpread !== null && i.gapSpread < R.clickSpreadBelow)
        f.push({ key: 'click_spread', text: `Click timing barely varies: ${pct(i.gapSpread)} spread over ${i.gaps} gaps (people are usually above 50%)` });
    if (i.clicks >= R.sameSpotMinClicks && i.sameSpot / i.clicks > R.sameSpotAbove)
        f.push({ key: 'same_spot', text: `${pct(i.sameSpot / i.clicks)} of clicks land on the same pixel as the one before` });
    if (i.mouseClicks >= R.stillMinClicks && i.stillClicks / i.mouseClicks > R.stillAbove)
        f.push({ key: 'still', text: `${pct(i.stillClicks / i.mouseClicks)} of mouse clicks come without the mouse moving` });
    const e = s.eats;
    if (e.inFight >= R.eatMin && e.hpSpreadPct !== null && e.hpSpreadPct < R.eatSpreadBelow)
        f.push({ key: 'eat_threshold', text: `Eats in fights at the same health every time: ${Math.round(e.hpMeanPct ?? 0)}% ± ${e.hpSpreadPct.toFixed(1)} over ${e.inFight} meals` });
    if (e.hidden > 0) f.push({ key: 'eat_hidden', text: `Ate ${e.hidden} times with the game off screen` });
    if (e.noInput >= R.eatNoInputMin) f.push({ key: 'eat_no_input', text: `${e.noInput} meals with no click or key in the 10 seconds before` });
    const b = s.botChecks;
    if (b.answered >= R.botCheckMin && b.medianMs !== null && b.medianMs < R.botCheckMedianBelowMs)
        f.push({ key: 'bot_check_fast', text: `Answers bot checks in ${(b.medianMs / 1000).toFixed(1)} s on the middle answer, over ${b.answered}` });
    if (b.noInput > 0) f.push({ key: 'bot_check_no_input', text: `${b.noInput} bot checks answered with no click or key from the page` });
    if (s.actions.noPage >= R.actionsNoPageMin) f.push({ key: 'no_page', text: `${s.actions.noPage} actions started by requests the game page did not send` });
    if (s.actions.hidden > 0 && s.actions.hidden >= s.actions.started / 2 && s.actions.started >= 20)
        f.push({ key: 'actions_hidden', text: `${s.actions.hidden} of ${s.actions.started} actions started with the game off screen` });
    const long = s.days.find(d => d.hours >= R.activeHoursInADay);
    if (long) f.push({ key: 'long_day', text: `Clicking or typing in ${long.hours} different hours of ${long.day}` });
    return f;
}

/**
 * Every account's summary over the last WATCH_DAYS, or one account's.
 * Accounts with nothing recorded are left out.
 */
export async function behaviourSummaries(onlyPlayer?: number): Promise<Map<number, BehaviourSummary>> {
    const since = db.raw(`now() - interval '${WATCH_DAYS} days'`);
    const only = (q: any, col = 'player_id') => { if (onlyPlayer) q.where(col, onlyPlayer); };
    const out = new Map<number, BehaviourSummary>();
    const get = (id: number) => { let s = out.get(id); if (!s) { s = blank(id); out.set(id, s); } return s; };

    const input = await db('input_hourly').where('hour', '>', since).modify(only).groupBy('player_id').select(
        'player_id',
        db.raw('sum(clicks) as clicks'), db.raw('sum(untrusted) as untrusted'), db.raw('sum(mouse_clicks) as mouse'),
        db.raw('sum(still_clicks) as still'), db.raw('sum(same_spot) as same'), db.raw('sum(keys) as keys'),
        db.raw('sum(iv_n) as n'), db.raw('sum(iv_sum) as s'), db.raw('sum(iv_sumsq) as ss'), db.raw('min(iv_min) as mn'));
    for (const r of input as any[]) {
        const s = get(Number(r.player_id));
        const n = num(r.n);
        const mean = n > 0 ? num(r.s) / n : null;
        const variance = n > 1 && mean !== null ? Math.max(0, num(r.ss) / n - mean * mean) : null;
        s.input = {
            clicks: num(r.clicks), untrusted: num(r.untrusted), mouseClicks: num(r.mouse), stillClicks: num(r.still),
            sameSpot: num(r.same), keys: num(r.keys), gaps: n,
            gapMeanMs: mean === null ? null : Math.round(mean),
            gapSpread: mean && variance !== null ? Math.sqrt(variance) / mean : null,
            gapMinMs: orNull(r.mn),
        };
    }

    const days = await db('input_hourly').where('hour', '>', since).modify(only)
        .groupByRaw(`player_id, date_trunc('day', hour)`).orderByRaw(`date_trunc('day', hour) desc`)
        .select('player_id', db.raw(`to_char(date_trunc('day', hour), 'YYYY-MM-DD') as day`),
            db.raw('sum(minutes) as minutes'), db.raw('count(*) filter (where minutes > 0) as hours'), db.raw('sum(clicks) as clicks'));
    for (const r of days as any[]) get(Number(r.player_id)).days.push({ day: r.day, minutes: num(r.minutes), hours: num(r.hours), clicks: num(r.clicks) });

    const eats = (await db.raw(`
        SELECT player_id, count(*) AS n, avg(pct) AS mean, stddev_samp(pct) AS spread,
               count(*) FILTER (WHERE page_visible = false) AS hidden,
               count(*) FILTER (WHERE input_ms IS NULL OR input_ms < 0 OR input_ms > 10000) AS no_input
          FROM (SELECT player_id, page_visible, input_ms,
                       100.0 * (detail->>'hpBefore')::float / nullif((detail->>'hpMax')::float, 0) AS pct
                  FROM behaviour_events
                 WHERE kind = 'eat' AND (detail->>'inFight')::boolean AND at > ${since.toString()}
                       ${onlyPlayer ? 'AND player_id = ?' : ''}) e
         GROUP BY player_id`, onlyPlayer ? [onlyPlayer] : [])).rows;
    for (const r of eats) get(Number(r.player_id)).eats = { inFight: num(r.n), hpMeanPct: orNull(r.mean), hpSpreadPct: orNull(r.spread), hidden: num(r.hidden), noInput: num(r.no_input) };

    const checks = (await db.raw(`
        SELECT player_id,
               count(*) FILTER (WHERE (detail->>'correct')::boolean) AS answered,
               count(*) FILTER (WHERE NOT (detail->>'correct')::boolean) AS wrong,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY (detail->>'ms')::float) FILTER (WHERE (detail->>'correct')::boolean) AS median,
               count(*) FILTER (WHERE (detail->>'correct')::boolean AND (detail->>'ms')::float < ${FLAG_RULES.botCheckMedianBelowMs}) AS fast,
               count(*) FILTER (WHERE input_ms IS NULL OR input_ms < 0) AS no_input
          FROM behaviour_events
         WHERE kind = 'bot_check' AND at > ${since.toString()} ${onlyPlayer ? 'AND player_id = ?' : ''}
         GROUP BY player_id`, onlyPlayer ? [onlyPlayer] : [])).rows;
    for (const r of checks) get(Number(r.player_id)).botChecks = { answered: num(r.answered), medianMs: orNull(r.median), fast: num(r.fast), noInput: num(r.no_input), wrong: num(r.wrong) };

    const actions = await db('behaviour_events').where('kind', 'action_start').where('at', '>', since).modify(only)
        .groupBy('player_id').select('player_id', db.raw('count(*) as n'),
            db.raw('count(*) filter (where page_visible = false) as hidden'),
            db.raw('count(*) filter (where input_ms is null) as no_page'));
    for (const r of actions as any[]) get(Number(r.player_id)).actions = { started: num(r.n), hidden: num(r.hidden), noPage: num(r.no_page) };

    for (const s of out.values()) s.flags = flagsFor(s);
    return out;
}

export interface WatchEntry { playerId: number; username: string; banned: boolean; pinned: boolean; flags: Flag[] }

/** Every account with at least one flag, most flags first. */
export async function watchList(): Promise<WatchEntry[]> {
    const all = [...(await behaviourSummaries()).values()].filter(s => s.flags.length > 0);
    if (all.length === 0) return [];
    const players = new Map((await db('players').whereIn('id', all.map(s => s.playerId))
        .select('id', 'username', 'is_banned', 'banned_until', 'bot_check_pinned')).map((p: any) => [p.id, p]));
    return all
        .map(s => {
            const p: any = players.get(s.playerId);
            return {
                playerId: s.playerId,
                username: p?.username ?? `#${s.playerId}`,
                banned: !!p?.is_banned || (!!p?.banned_until && new Date(p.banned_until) > new Date()),
                pinned: !!p?.bot_check_pinned,
                flags: s.flags,
            };
        })
        .sort((a, b) => b.flags.length - a.flags.length || a.username.localeCompare(b.username));
}
