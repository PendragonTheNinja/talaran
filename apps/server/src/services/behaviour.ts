import type { Request } from 'express';
import db from '../db';
import { logger } from '../lib/logger';
import { gameOnScreen } from '../lib/pageVisibility';

/**
 * The behaviour log (docs/anti-cheat-plan.md step 6; Nathan, 2026-11-30):
 * moments that say whether a person is at the keys, each with whether the
 * page was on screen and how long since the page last had a real click or key.
 *
 *   action_start  any action or journey started (botCheckGate)
 *   eat           food eaten, with health before it, in a fight or not
 *   bot_check     a bot-check answer, with how long it took
 *
 * The page sends the input age as X-Talaran-Input on every request (client
 * lib/inputTelemetry.ts): a script calling the API directly sends none, or a
 * number no person produces. Kept EVIDENCE_DAYS.behaviour_events days
 * (services/connections.ts). Written after the fact and never awaited: a lost
 * row costs a signal, never a player's action.
 */

export type BehaviourKind = 'action_start' | 'eat' | 'bot_check';

export const INPUT_HEADER = 'x-talaran-input';

/** The page's input age in ms: -1 for none since it loaded, null for not sent. */
export function inputMsFrom(req: Request): number | null {
    const raw = req.headers[INPUT_HEADER];
    const v = Array.isArray(raw) ? raw[0] : raw;
    if (v === undefined || v === '') return null;
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return null;
    return Math.max(-1, Math.min(n, 2_000_000_000));
}

export function noteBehaviour(
    playerId: number,
    kind: BehaviourKind,
    opts: { inputMs?: number | null; detail?: Record<string, unknown> } = {},
): void {
    db('behaviour_events')
        .insert({
            player_id: playerId,
            kind,
            page_visible: gameOnScreen(playerId),
            input_ms: opts.inputMs ?? null,
            detail: opts.detail ? JSON.stringify(opts.detail) : null,
        })
        .catch((err: unknown) => logger.warn(`behaviour log failed for player ${playerId} (${kind}): ${err}`));
}
