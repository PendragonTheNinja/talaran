import { Response, NextFunction } from 'express';
import type { Knex } from 'knex';
import db from '../db';
import { logger } from '../lib/logger';
import { AuthRequest } from '../middleware/auth';
import { pushToPlayer } from '../lib/realtime';
import { inputMsFrom, noteBehaviour } from './behaviour';
import { sumPicture } from '../lib/botCheckImage';

/**
 * The wait between bot checks grows with time played (Nathan, 2026-11-30):
 * 30 minutes at first, one minute more for every 66 hours 40 minutes played,
 * and a full hour at 2,000 hours. Long on purpose: each extra minute is meant
 * to be earned and noticed. Time played is every connected minute
 * (services/playtime.ts); the idle logout ends an idle connection at 30.
 */
export const BOT_CHECK_BASE_MINUTES = 30;
export const BOT_CHECK_MAX_MINUTES = 60;
export const BOT_CHECK_FULL_HOURS = 2000;

const EXTRA_MINUTES = BOT_CHECK_MAX_MINUTES - BOT_CHECK_BASE_MINUTES;
const FULL_SECONDS = BOT_CHECK_FULL_HOURS * 3600;

/** The minutes between bot checks earned by this much time played. */
export function botCheckMinutesFor(secondsPlayed: unknown): number {
    const seconds = Math.max(0, Math.floor(Number(secondsPlayed) || 0));
    const extra = Math.floor((seconds * EXTRA_MINUTES) / FULL_SECONDS);
    return Math.min(BOT_CHECK_MAX_MINUTES, BOT_CHECK_BASE_MINUTES + extra);
}

/** The time played, in seconds, at which this many minutes is earned. */
export function secondsPlayedForBotCheckMinutes(minutes: number): number {
    const extra = Math.min(EXTRA_MINUTES, Math.max(0, minutes - BOT_CHECK_BASE_MINUTES));
    return Math.ceil((extra * FULL_SECONDS) / EXTRA_MINUTES);
}

/**
 * This player's wait between bot checks, in ms, from their players row. Staff
 * may pin an account at the base wait while they look into it
 * (players.bot_check_pinned; docs/anti-cheat-plan.md).
 */
export function botCheckIntervalMs(player: { total_seconds_played?: unknown; bot_check_pinned?: unknown }): number {
    if (player.bot_check_pinned === true) return BOT_CHECK_BASE_MINUTES * 60 * 1000;
    return botCheckMinutesFor(player.total_seconds_played) * 60 * 1000;
}

/** What Settings shows: the wait now, and when the next minute comes. */
export function botCheckProgress(secondsPlayed: unknown, pinned = false) {
    const seconds = Math.max(0, Math.floor(Number(secondsPlayed) || 0));
    const minutes = pinned ? BOT_CHECK_BASE_MINUTES : botCheckMinutesFor(seconds);
    const next = !pinned && minutes < BOT_CHECK_MAX_MINUTES ? secondsPlayedForBotCheckMinutes(minutes + 1) : null;
    return {
        minutes,
        maxMinutes: BOT_CHECK_MAX_MINUTES,
        secondsPlayed: seconds,
        nextAtSeconds: next,
    };
}

/**
 * The waits a fighter may choose between bot checks (Settings > Combat,
 * player_settings.combat_bot_check_minutes). A check freezes a fight between
 * kills, so a shorter wait stops an unattended fight sooner: a player can take
 * on a creature that would wear them down in twenty minutes, knowing the fight
 * halts at five. The last choice, 30, the default, means the player's full
 * earned wait, however long that has grown; the others are a fixed safety stop.
 */
export const COMBAT_BOT_CHECK_MINUTES = [5, 10, 15, 20, 25, 30] as const;
export const DEFAULT_COMBAT_BOT_CHECK_MINUTES = 30;

// A check is "pending" whenever an unanswered question is stored on the player.
// players.bot_check_answer is the single source of truth: non-null = outstanding.
export function hasPendingBotCheck(player: any): boolean {
    return player.bot_check_answer !== null && player.bot_check_answer !== undefined;
}

// Due = no outstanding check AND it's been >= the interval since the last pass.
// A fight passes the player's chosen combat interval; everything else the
// player's earned one.
export function isBotCheckDue(player: any, now: Date = new Date(), intervalMs: number = botCheckIntervalMs(player)): boolean {
    if (hasPendingBotCheck(player)) return false;
    const last = player.last_bot_check
        ? new Date(player.last_bot_check)
        : new Date(player.last_login || player.created_at);
    return now.getTime() - last.getTime() >= intervalMs;
}

/**
 * The player's wait between bot checks while fighting, in ms: their chosen
 * safety stop, or their full earned wait if they chose the last option.
 */
export async function combatBotCheckIntervalMs(
    x: Knex | Knex.Transaction,
    player: { id: number; total_seconds_played?: unknown; bot_check_pinned?: unknown },
): Promise<number> {
    const row = await x('player_settings').where({ player_id: player.id }).select('combat_bot_check_minutes').first();
    const minutes = Number(row?.combat_bot_check_minutes);
    const chosen = (COMBAT_BOT_CHECK_MINUTES as readonly number[]).includes(minutes) ? minutes : DEFAULT_COMBAT_BOT_CHECK_MINUTES;
    const earned = botCheckIntervalMs(player);
    return chosen >= DEFAULT_COMBAT_BOT_CHECK_MINUTES ? earned : Math.min(chosen * 60 * 1000, earned);
}

// Generate a fresh question, store the expected answer on the player, and emit it.
// Does NOT touch last_bot_check — that only advances when the player passes.
/** Each addend runs 1 to this. Both together top out at twice it. */
export const BOT_CHECK_MAX_ADDEND = 20;

/**
 * Ask a new question. It goes out as a picture (lib/botCheckImage.ts), never
 * as numbers: two numbers in JSON were answerable by any script (audit M13).
 */
export async function issueBotCheck(playerId: number): Promise<{ image: string }> {
    const a = Math.floor(Math.random() * BOT_CHECK_MAX_ADDEND) + 1;
    const b = Math.floor(Math.random() * BOT_CHECK_MAX_ADDEND) + 1;
    const image = await sumPicture(a, b);
    // When it was asked, for how long the answer takes (services/behaviour.ts).
    await db('players').where({ id: playerId }).update({ bot_check_answer: a + b, bot_check_issued_at: db.fn.now() });
    pushToPlayer(playerId, 'bot_check_required', { image });
    logger.info(`Bot check issued for player ${playerId}`);
    // Returned as well as emitted. The socket is one delivery route and it can
    // fail: a dropped connection, a sleeping tab, a blocked origin. When the
    // only copy of the question goes over a channel that is down, the player is
    // locked out of every action with no way to ask for it again.
    return { image };
}

// Middleware gating any "start an action / travel" route.
// Outstanding check OR newly due -> issue/re-issue a question and block the action.
// Fails open: a DB hiccup should never lock a player out of playing.
export async function botCheckGate(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const playerId = req.player!.playerId;
        const player = await db('players').where({ id: playerId }).first();
        if (!player) {
            next();
            return;
        }
        if (hasPendingBotCheck(player) || isBotCheckDue(player)) {
            const { image } = await issueBotCheck(playerId);
            // The question travels with the refusal. Any blocked action now
            // re-presents the check, so being stuck is self-correcting: the
            // player clicks something, the prompt appears, they answer it.
            res.status(423).json({ error: 'Bot check required.', botCheck: true, image });
            return;
        }
        // Every action or journey started, for staff (services/behaviour.ts).
        noteBehaviour(playerId, 'action_start', { inputMs: inputMsFrom(req), detail: { route: `${req.baseUrl}${req.path}`.slice(0, 80) } });
        next();
    } catch (err) {
        logger.error(`Bot check gate error: ${err}`);
        next();
    }
}