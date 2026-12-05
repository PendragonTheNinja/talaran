import { logger } from './logger';
import { raiseAlert } from '../services/staffAlerts';

// Transactional email via Resend (https://resend.com). Kept deliberately small
// and dependency-free (uses fetch), so swapping providers later means editing
// only this file. Requires:
//   RESEND_API_KEY  — API key with Sending access (starts 're_')
//   RESEND_FROM     — verified sender, e.g. 'Talaran <noreply@send.talaran.net>'
// If the key is absent, sends are skipped (logged), never thrown — a missing
// email config must not take down auth routes.

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM = process.env.RESEND_FROM || 'Talaran <noreply@send.talaran.net>';

export function emailConfigured(): boolean {
    return !!RESEND_API_KEY;
}

export async function sendEmail(params: {
    to: string;
    subject: string;
    html: string;
    text?: string;
}): Promise<boolean> {
    if (!RESEND_API_KEY) {
        logger.error('[email] RESEND_API_KEY not set — email not sent');
        return false;
    }
    try {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${RESEND_API_KEY}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                from: RESEND_FROM,
                to: params.to,
                subject: params.subject,
                html: params.html,
                ...(params.text ? { text: params.text } : {}),
            }),
        });
        if (!res.ok) {
            const body = await res.text().catch(() => '');
            logger.error(`[email] Resend send failed (${res.status}): ${body}`);
            emailFailed(`Resend refused it (${res.status}): ${body.slice(0, 200)}`);
            return false;
        }
        return true;
    } catch (err) {
        logger.error(`[email] Resend send error: ${err}`);
        emailFailed(`it could not reach Resend (${String(err).slice(0, 200)})`);
        return false;
    }
}

/**
 * Staff hear when mail fails (Nathan, 2026-11-30): a sending limit reached or
 * the provider down means confirmation links and password resets stop, and
 * players only see nothing arrive. Once an hour at most; the log has each one.
 */
function emailFailed(why: string): void {
    const hour = new Date().toISOString().slice(0, 13);
    raiseAlert('email', hour, `An email could not be sent: ${why}. Confirmation links and password resets may not be arriving; a 429 means the sending limit is reached.`);
}

// --- Templates ------------------------------------------------------------

export function passwordResetEmail(username: string, resetLink: string): { subject: string; html: string; text: string } {
    const subject = 'Reset your Talaran password';
    const text =
        `Hello ${username},\n\n` +
        `Someone (hopefully you) asked to reset your Talaran password. ` +
        `Open the link below to choose a new one. It expires in 1 hour.\n\n` +
        `${resetLink}\n\n` +
        `If you didn't request this, you can safely ignore this email — your password won't change.\n\n` +
        `— Talaran`;
    const html = `
    <div style="font-family: Georgia, 'Times New Roman', serif; max-width: 520px; margin: 0 auto; color: #2a2118;">
      <h1 style="color: #8a6a28; font-size: 24px;">Talaran</h1>
      <p>Hello ${escapeHtml(username)},</p>
      <p>Someone (hopefully you) asked to reset your Talaran password. Choose a new one using the button below — this link expires in <strong>1 hour</strong>.</p>
      <p style="margin: 28px 0;">
        <a href="${resetLink}" style="background: #8a6a28; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: bold;">Reset my password</a>
      </p>
      <p style="font-size: 13px; color: #6f5d40;">If the button doesn't work, paste this link into your browser:<br>
        <a href="${resetLink}" style="color: #8a6a28;">${resetLink}</a>
      </p>
      <p style="font-size: 13px; color: #6f5d40;">If you didn't request this, you can safely ignore this email — your password won't change.</p>
      <p style="font-size: 13px; color: #6f5d40;">— Talaran</p>
    </div>`;
    return { subject, html, text };
}

/**
 * Sent to the OLD address when an account's email changes (audit M12). Once
 * the address changes, password resets go to the new one, so if this was not
 * the owner the old mailbox is the only place they will hear about it.
 *
 * The new address is masked. If the change was genuine because the old
 * mailbox is lost or shared, the full new address should not land in it.
 */
export function emailChangedEmail(username: string, newEmail: string): { subject: string; html: string; text: string } {
    const masked = maskEmail(newEmail);
    const subject = 'Your Talaran email address was changed';
    const text =
        `Hello ${username},\n\n` +
        `The email address on your Talaran account was just changed to ${masked}. ` +
        `Password resets will go there from now on.\n\n` +
        `If you made this change, there is nothing more to do.\n\n` +
        `If you did not, write to support@talaran.net from this address and we will help you get the account back.\n\n` +
        `Talaran`;
    const html = `
    <div style="font-family: Georgia, 'Times New Roman', serif; max-width: 520px; margin: 0 auto; color: #2a2118;">
      <h1 style="color: #8a6a28; font-size: 24px;">Talaran</h1>
      <p>Hello ${escapeHtml(username)},</p>
      <p>The email address on your Talaran account was just changed to <strong>${escapeHtml(masked)}</strong>. Password resets will go there from now on.</p>
      <p>If you made this change, there is nothing more to do.</p>
      <p>If you did not, write to <a href="mailto:support@talaran.net" style="color: #8a6a28;">support@talaran.net</a> from this address and we will help you get the account back.</p>
      <p style="font-size: 13px; color: #6f5d40;">Talaran</p>
    </div>`;
    return { subject, html, text };
}

/**
 * Sent when a player asks to delete their account (services/accountDeletion.ts).
 * It is the record of the request, and the address a change of mind comes from.
 */
export function accountDeletionEmail(username: string, deleteOn: string): { subject: string; html: string; text: string } {
    const subject = 'Your Talaran account will be deleted';
    const text =
        `Hello ${username},\n\n` +
        `You asked to delete your Talaran account. It is locked now, and on ${deleteOn} ` +
        `your email address, password, and everything else that says who you are will be removed for good.\n\n` +
        `Changed your mind? Write to support@talaran.net from this address before then and we will restore it as it was.\n\n` +
        `If you did not ask for this, write to us at once.\n\n` +
        `Talaran`;
    const html = `
    <div style="font-family: Georgia, 'Times New Roman', serif; max-width: 520px; margin: 0 auto; color: #2a2118;">
      <h1 style="color: #8a6a28; font-size: 24px;">Talaran</h1>
      <p>Hello ${escapeHtml(username)},</p>
      <p>You asked to delete your Talaran account. It is locked now, and on <strong>${escapeHtml(deleteOn)}</strong> your email address, password, and everything else that says who you are will be removed for good.</p>
      <p>Changed your mind? Write to <a href="mailto:support@talaran.net" style="color: #8a6a28;">support@talaran.net</a> from this address before then and we will restore it as it was.</p>
      <p>If you did not ask for this, write to us at once.</p>
      <p style="font-size: 13px; color: #6f5d40;">Talaran</p>
    </div>`;
    return { subject, html, text };
}

/**
 * The link that proves an inbox (services/emailVerification.ts). Plain words,
 * no em dashes: players read this.
 */
export function verifyEmailEmail(username: string, link: string): { subject: string; html: string; text: string } {
    const subject = 'Confirm your Talaran email address';
    const text =
        `Hello ${username},\n\n` +
        `Open the link below to confirm this is your email address. Until you do, trading, ` +
        `shops, and the forums stay closed to your account. The link works for 7 days.\n\n` +
        `${link}\n\n` +
        `If you did not make a Talaran account, you can ignore this email.\n\n` +
        `Talaran`;
    const html = `
    <div style="font-family: Georgia, 'Times New Roman', serif; max-width: 520px; margin: 0 auto; color: #2a2118;">
      <h1 style="color: #8a6a28; font-size: 24px;">Talaran</h1>
      <p>Hello ${escapeHtml(username)},</p>
      <p>Confirm this is your email address. Until you do, trading, shops, and the forums stay closed to your account. The link works for <strong>7 days</strong>.</p>
      <p style="margin: 28px 0;">
        <a href="${link}" style="background: #8a6a28; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: bold;">Confirm my email</a>
      </p>
      <p style="font-size: 13px; color: #6f5d40;">If the button does not work, paste this link into your browser:<br>
        <a href="${link}" style="color: #8a6a28;">${link}</a>
      </p>
      <p style="font-size: 13px; color: #6f5d40;">If you did not make a Talaran account, you can ignore this email.</p>
      <p style="font-size: 13px; color: #6f5d40;">Talaran</p>
    </div>`;
    return { subject, html, text };
}

/** "pendragon@example.com" becomes "p•••@example.com". */
export function maskEmail(email: string): string {
    const at = email.lastIndexOf('@');
    if (at < 1) return '•••';
    return `${email[0]}•••${email.slice(at)}`;
}

function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, c => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string
    ));
}
