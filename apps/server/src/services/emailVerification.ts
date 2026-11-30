import crypto from 'crypto';
import db from '../db';
import { logger } from '../lib/logger';
import { emailConfigured, sendEmail, verifyEmailEmail } from '../lib/email';
import { pushToPlayer } from '../lib/realtime';

/**
 * Email verification (Nathan, 2026-11-30; docs/anti-cheat-plan.md). An account
 * proves its inbox before it may trade, sell, post, or buy (lib/trust.ts), so
 * every extra account costs an extra inbox.
 *
 * A link is sent on registering, on claiming a guest, and on changing the
 * address; the player may ask again from the banner in the game, at most once
 * a minute. Only the hash of the token is stored, as with password resets.
 */

/** How long a verification link works. */
export const VERIFY_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The least time between two links sent to one account. */
export const VERIFY_RESEND_COOLDOWN_MS = 60 * 1000;

export function hashVerifyToken(raw: string): string {
    return crypto.createHash('sha256').update(raw).digest('hex');
}

export type SendVerificationResult = 'sent' | 'not_needed' | 'too_soon' | 'send_failed';

/**
 * Make a fresh link and mail it. The cooldown is one conditional statement, so
 * two requests at once send one mail. `force` skips the cooldown, for the
 * moments the address itself is new (registering, claiming, changing it): the
 * old link must die then, whenever the last one went.
 */
export async function sendVerification(playerId: number, opts: { force?: boolean } = {}): Promise<SendVerificationResult> {
    const raw = crypto.randomBytes(32).toString('hex');
    const query = db('players')
        .where({ id: playerId, is_guest: false })
        .whereNull('email_verified_at')
        .whereNotNull('email');
    if (!opts.force) {
        query.where(function () {
            this.whereNull('verify_sent_at')
                .orWhere('verify_sent_at', '<', new Date(Date.now() - VERIFY_RESEND_COOLDOWN_MS));
        });
    }
    const [row] = await query
        .update({
            verify_token: hashVerifyToken(raw),
            verify_token_expires: new Date(Date.now() + VERIFY_TOKEN_TTL_MS),
            verify_sent_at: db.fn.now(),
        })
        .returning(['username', 'email']);

    if (!row) {
        const p = await db('players').where({ id: playerId }).first('is_guest', 'email', 'email_verified_at');
        return !p || p.is_guest || !p.email || p.email_verified_at ? 'not_needed' : 'too_soon';
    }

    const base = process.env.CLIENT_URL || 'https://talaran.net';
    const { subject, html, text } = verifyEmailEmail(row.username, `${base}/verify-email?token=${raw}`);
    const sent = await sendEmail({ to: row.email, subject, html, text });
    if (!sent) {
        logger.error(`[verify] email failed to send for player ${playerId}`);
        return 'send_failed';
    }
    return 'sent';
}

/** Send without waiting, for routes whose answer must not hang on the mail. */
export function sendVerificationLater(playerId: number): void {
    // No mail provider (a development machine, CI): verification is off there
    // anyway (lib/trust.ts), so there is nothing to send.
    if (!emailConfigured()) return;
    sendVerification(playerId, { force: true })
        .catch(err => logger.error(`[verify] send error for player ${playerId}: ${err}`));
}

/**
 * Spend a link: one statement, so a link opened twice verifies once and the
 * second is told it is already used. Returns the player, or null for a link
 * that is wrong, used, or expired.
 */
export async function verifyEmail(rawToken: string): Promise<{ id: number; username: string } | null> {
    const [row] = await db('players')
        .where({ verify_token: hashVerifyToken(rawToken) })
        .where('verify_token_expires', '>', new Date())
        .update({ email_verified_at: db.fn.now(), verify_token: null, verify_token_expires: null })
        .returning(['id', 'username']);
    if (!row) return null;
    logger.info(`[verify] player ${row.id} verified their email`);
    // Every open tab drops its banner (App.tsx).
    pushToPlayer(row.id, 'email_verified', {});
    return { id: row.id, username: row.username };
}
