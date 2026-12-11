import { Router, Request, Response } from 'express';
import db from '../db';
import { Player } from '../types';
import { logger } from '../lib/logger';
import crypto from 'crypto';
import { sendEmail, passwordResetEmail } from '../lib/email';
import { requireAuth, requireAuthToClaim, AuthRequest } from '../middleware/auth';
import { createGuest, GuestCapacityError, GUEST_SESSION_MINUTES } from '../services/guest';
import { issueSession, endSessions } from '../lib/sessions';
import { deletionDay } from '../services/accountDeletion';
import {
  passwordProblem, hashPassword, passwordMatches, cleanEmail, cleanUsername, EMAIL_PROBLEM, isUniqueViolation,
} from '../lib/credentials';
import { setUpNewPlayerWithin } from '../services/newPlayer';
import { namesRefusal } from '../services/wordFilter';
import { noteDeed } from '../services/chronicle';
import { sendVerification, sendVerificationLater, verifyEmail } from '../services/emailVerification';
import { recordConnection, seenFromRequest, checkBanEvasion } from '../services/connections';
import { staffOnlyMode } from '../services/serverFlags';
import { deviceRefusalWithin, inboxTaken, isThrowawayEmail, recordRegistrationWithin, THROWAWAY_EMAIL } from '../services/accountLinks';
import { announceArrival } from '../services/arrivals';
import { pairedAccountFor } from '../lib/accountPair';
import { logStaffAction } from '../services/staffLog';

/** A refusal from inside an account's transaction: thrown so it rolls back (CLAUDE.md §4.3). */
class DoorRefusal extends Error {}

const router = Router();

const RULES_REFUSAL = 'Please tick the box to agree to the rules.';

/** Staff-only mode (services/serverFlags.ts) answers every way in for non-staff. */
function closedToPlayers(res: Response): boolean {
  const closed = staffOnlyMode();
  if (!closed.on) return false;
  res.status(503).json({ error: closed.message, reason: 'staff_only' });
  return true;
}

// Register
router.post('/register', async (req: Request, res: Response) => {
  const { username, password } = req.body;
  if (closedToPlayers(res)) return;

  if (!username || !req.body.email || !password) {
    res.status(400).json({ error: 'Username, email, and password are required' });
    return;
  }
  // The rules (RulesPage.tsx on the client): the box must be ticked, and the
  // time is kept on the player row.
  if (req.body.agreeRules !== true) {
    res.status(400).json({ error: RULES_REFUSAL });
    return;
  }

  // One rule for every chosen name (lib/credentials.ts): type, length, the
  // characters allowed, and the reserved guest suffix (audit L-4).
  const name = cleanUsername(username);
  if (!name.ok) {
    res.status(400).json({ error: name.error });
    return;
  }
  // The language filter (services/wordFilter.ts): no swear or slur in a name.
  const badName = await namesRefusal(name.value);
  if (badName) {
    res.status(400).json({ error: badName });
    return;
  }

  const email = cleanEmail(req.body.email);
  if (!email) {
    res.status(400).json({ error: EMAIL_PROBLEM });
    return;
  }

  const weak = passwordProblem(password);
  if (weak) {
    res.status(400).json({ error: weak });
    return;
  }
  if (isThrowawayEmail(email)) {
    res.status(400).json({ error: THROWAWAY_EMAIL });
    return;
  }
  const seen = seenFromRequest(req);


  try {
    // Case-insensitive on both. Registration was comparing exactly, so
    // "Pendragon" and "pendragon" could both exist — which makes impersonation
    // trivial and makes any case-insensitive lookup elsewhere (whispers, for one)
    // pick between them arbitrarily.
    const existing = await db('players')
      .whereRaw('LOWER(username) = LOWER(?)', [name.value])
      .orWhereRaw('LOWER(email) = LOWER(?)', [email])
      .first();

    // The same inbox spelled another way (services/accountLinks.ts).
    if (existing || await inboxTaken(db, email)) {
      res.status(409).json({ error: 'Username or email already taken' });
      return;
    }

    const password_hash = await hashPassword(password);

    // The account and everything a new character starts with, as one unit
    // (audit L-4): a failure part way used to leave an account with no skills.
    const player = await db.transaction(async (trx) => {
      // One account per person: the device's cap, counted under a lock on the device.
      const full = await deviceRefusalWithin(trx, seen.device);
      if (full) throw new DoorRefusal(full);
      const startingLocation = await trx('locations').where({ name: 'Talador' }).first();
      const [created] = await trx('players')
        .insert({
          username: name.value,
          email,
          password_hash,
          current_location_id: startingLocation?.id || null,
          rules_agreed_at: trx.fn.now(),
        })
        .returning(['id', 'username', 'email']);
      await setUpNewPlayerWithin(trx, created.id);
      await recordRegistrationWithin(trx, created.id, seen, 'register');
      return created;
    });

    const token = await issueSession(player.id)
    // A new account on a banned owner's device or address (services/connections.ts).
    checkBanEvasion(player.id, seen).catch((err) => logger.warn(`ban evasion check failed: ${err}`));
    // The link that proves the inbox; the answer does not wait on the mail.
    sendVerificationLater(player.id);

    logger.info(`New player registered: ${player.username}`);
    res.status(201).json({ token, player });
  } catch (err) {
    if (err instanceof DoorRefusal) {
      res.status(403).json({ error: err.message, reason: 'device_full' });
      return;
    }
    // Two sign-ups racing for one name or address: the check above passed
    // for both, and the unique index turned the second away.
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: 'Username or email already taken' });
      return;
    }
    logger.error(`Registration error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// Login
router.post('/login', async (req: Request, res: Response) => {
  const { username, password } = req.body;

  if (!username || !password) {
    res.status(400).json({ error: 'Username and password are required' });
    return;
  }

  try {
    // Matching registration: someone who signed up as "Pendragon" should be able
    // to log in as "pendragon".
    const player = await db('players')
      .whereRaw('LOWER(username) = LOWER(?)', [username])
      .first() as Player | undefined;

    if (!player) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }

    // Password FIRST, then the ban (audit M9).
    //
    // The ban checks used to come first, so anyone who knew a username could
    // learn whether that account was banned, until when, and the moderator's
    // reason, without knowing the password. A ban and its reason are the
    // account holder's business: they are told only once they have proven it
    // is theirs, and everyone else gets the same answer as a wrong password.
    // A guest has no password, so a guest's name gets the same answer as a
    // wrong password rather than a 500.
    const valid = await passwordMatches(password, player.password_hash);

    if (!valid) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }
    // Noted before the ban checks: a banned account's owner trying to get back
    // in shows the device and address they are on now (services/connections.ts).
    recordConnection(player.id, seenFromRequest(req), 'login');

    // Staff-only mode: staff in, everyone else told why (after the password,
    // so the message is no clue to who is staff).
    if (!player.is_admin && !(player as any).is_mod && closedToPlayers(res)) return;

    // Waiting to be deleted (services/accountDeletion.ts): told only once the
    // password is proven, like a ban, and how to change their mind.
    const pending = (player as Player & { delete_after?: Date | null }).delete_after;
    if (pending) {
      res.status(403).json({ error: `This account is set to be deleted on ${deletionDay(new Date(pending))}. To keep it, write to support@talaran.net from the email address on the account before then.` });
      return;
    }

    if (player.is_banned) {
      res.status(403).json({ error: 'This account has been permanently banned.' });
      return;
    }

    if (player.banned_until && new Date(player.banned_until) > new Date()) {
      const until = new Date(player.banned_until).toLocaleDateString()
      res.status(403).json({ error: `Your account is banned until ${until}. Reason: ${player.ban_reason || 'No reason given.'}` });
      return;
    }

    await db('players')
      .where({ id: player.id })
      .update({ last_login: new Date() });

    const token = await issueSession(player.id)
    // Unconfirmed with no live link (the 1.0 wipe asks every account again):
    // one goes out now, so nobody has to find a button first.
    const p = player as Player & { email_verified_at?: Date | null; verify_token?: string | null; verify_token_expires?: Date | null };
    if (!p.email_verified_at && (!p.verify_token || !p.verify_token_expires || new Date(p.verify_token_expires) < new Date())) {
      sendVerification(player.id).catch((err) => logger.error(`[verify] login send failed for player ${player.id}: ${err}`));
    }

    logger.info(`Player logged in: ${username}`);
    res.json({ token, player: { id: player.id, username: player.username, email: player.email } });
  } catch (err) {
    logger.error(`Login error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// --- The owner's account switch (lib/accountPair.ts) -----------------------
//
// From one account of OWNER_ACCOUNT_PAIR to the other, and from nowhere else.
// Nothing is read from the body: who is asking is the session, and where it
// goes is the other half of the pair. The account switched to passes every
// check a login makes (staff-only mode, deletion, bans), is noted in the
// connection log as a login, and the switch is written to the staff log.
router.post('/switch', requireAuth, async (req: AuthRequest, res: Response) => {
  const fromId = req.player!.playerId;
  const toId = pairedAccountFor(fromId);
  if (!toId) {
    res.status(403).json({ error: 'Not available.' });
    return;
  }
  try {
    const target = await db('players')
      .select('id', 'username', 'email', 'is_admin', 'is_mod', 'is_guest', 'is_banned', 'banned_until', 'delete_after', 'deleted_at')
      .where({ id: toId })
      .first();
    if (!target || target.is_guest || target.deleted_at || target.delete_after) {
      res.status(403).json({ error: 'That account cannot be switched to.' });
      return;
    }
    if (target.is_banned || (target.banned_until && new Date(target.banned_until) > new Date())) {
      res.status(403).json({ error: 'That account is banned.' });
      return;
    }
    if (!target.is_admin && !target.is_mod && closedToPlayers(res)) return;

    recordConnection(target.id, seenFromRequest(req), 'login');
    await db('players').where({ id: target.id }).update({ last_login: new Date() });
    const token = await issueSession(target.id);
    await logStaffAction(fromId, target.id, 'account_switch', { from: fromId, to: target.id });

    logger.info(`Account switch: ${fromId} -> ${target.username} (${target.id})`);
    res.json({ token, player: { id: target.id, username: target.username, email: target.email } });
  } catch (err) {
    logger.error(`Account switch error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// --- Password reset -------------------------------------------------------
// Tokens are stored HASHED (a DB leak must not yield usable reset links),
// are single-use, and expire in 1 hour. /forgot-password never reveals whether
// an email is registered.

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;      // 1 hour
const RESET_COOLDOWN_MS = 60 * 1000;            // min gap between requests per email
const resetCooldown = new Map<string, number>();

function hashResetToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

router.post('/forgot-password', async (req: Request, res: Response) => {
  const { email } = req.body;
  // Same response in every case — no account-existence enumeration.
  const generic = { message: 'If an account exists for that email, a reset link is on its way.' };
  try {
    if (!email || typeof email !== 'string') {
      res.json(generic);
      return;
    }
    const normalized = email.trim().toLowerCase();

    const last = resetCooldown.get(normalized);
    if (last && Date.now() - last < RESET_COOLDOWN_MS) {
      res.json(generic);
      return;
    }
    resetCooldown.set(normalized, Date.now());
    // Forget addresses whose cooldown has passed, or the map grows with every
    // address ever asked about (audit 2026-11-09).
    if (resetCooldown.size > 1000) {
      for (const [k, at] of resetCooldown) if (Date.now() - at >= RESET_COOLDOWN_MS) resetCooldown.delete(k);
    }

    const player = await db('players').whereRaw('LOWER(email) = ?', [normalized]).first();
    if (player) {
      const rawToken = crypto.randomBytes(32).toString('hex');
      await db('players').where({ id: player.id }).update({
        reset_token: hashResetToken(rawToken),
        reset_token_expires: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      });
      const base = process.env.CLIENT_URL || 'https://talaran.net';
      const link = `${base}/reset-password?token=${rawToken}`;
      const { subject, html, text } = passwordResetEmail(player.username, link);
      // Not awaited: waiting for the mail only when the account exists made the
      // answer slower for real addresses, and the time gave away which ones are
      // registered although the words are the same (audit 2026-11-09).
      sendEmail({ to: player.email, subject, html, text })
        .then((sent) => { if (!sent) logger.error(`[auth] reset email failed to send for player ${player.id}`); })
        .catch((err) => logger.error(`[auth] reset email error for player ${player.id}: ${err}`));
    }
    res.json(generic);
  } catch (err) {
    logger.error(`Forgot-password error: ${err}`);
    res.json(generic);
  }
});

router.post('/reset-password', async (req: Request, res: Response) => {
  const { token, password } = req.body;
  try {
    if (!token || typeof token !== 'string' || !password || typeof password !== 'string') {
      res.status(400).json({ error: 'Invalid request.' });
      return;
    }
    const weak = passwordProblem(password);
    if (weak) {
      res.status(400).json({ error: weak });
      return;
    }
    const player = await db('players')
      .where({ reset_token: hashResetToken(token) })
      .andWhere('reset_token_expires', '>', new Date())
      .first();
    if (!player) {
      res.status(400).json({ error: 'This reset link is invalid or has expired. Please request a new one.' });
      return;
    }
    const password_hash = await hashPassword(password);
    await db('players').where({ id: player.id }).update({
      password_hash,
      reset_token: null,
      reset_token_expires: null,
    });
    // A reset is what the owner does when someone else has the account. Every
    // session issued before it ends now, sockets included, or the person who
    // took it stays logged in with the token they already hold (audit H1).
    await endSessions(player.id, db, { disconnect: true });
    logger.info(`[auth] password reset completed for player ${player.id}`);
    res.json({ success: true, message: 'Your password has been reset. You can now log in.' });
  } catch (err) {
    logger.error(`Reset-password error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Email verification (services/emailVerification.ts) ───────────────────

// The link from the email. No login needed: the token is the proof, and the
// page that sends it may be opened on another device.
router.post('/verify-email', async (req: Request, res: Response) => {
  const { token } = req.body ?? {};
  if (!token || typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
    res.status(400).json({ error: 'This link is not right. Ask for a new one from the game.' });
    return;
  }
  try {
    const player = await verifyEmail(token);
    if (!player) {
      res.status(400).json({ error: 'This link has been used or has run out. Ask for a new one from the game.' });
      return;
    }
    res.json({ success: true, username: player.username });
  } catch (err) {
    logger.error(`Verify-email error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// Another link, from the banner in the game. At most one a minute.
router.post('/verify-email/resend', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const result = await sendVerification(req.player!.playerId);
    if (result === 'sent') res.json({ success: true, message: 'A new link is on its way. Check your inbox.' });
    else if (result === 'not_needed') res.json({ success: true, message: 'Your email is already confirmed.' });
    else if (result === 'too_soon') res.status(429).json({ error: 'A link was sent less than a minute ago. Check your inbox, or try again shortly.' });
    else res.status(502).json({ error: 'The email could not be sent. Try again in a few minutes.' });
  } catch (err) {
    logger.error(`Verify-email resend error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Guest sessions ────────────────────────────────────────────────────────

// Create a throwaway character and drop straight into the game. No email, no
// password, no username to pick. This is the whole answer to "I am not
// signing up to find out whether your game is any good".
router.post('/guest', async (req: Request, res: Response) => {
  if (closedToPlayers(res)) return;
  try {
    const guest = await createGuest();
    if (!guest) {
      res.status(503).json({ error: 'Could not start a guest session. Please try again.' });
      return;
    }

    // A day; the guest deadline column is the real limit.
    const token = await issueSession(guest.id, { isGuest: true });
    recordConnection(guest.id, seenFromRequest(req), 'guest');

    res.status(201).json({
      token,
      player: {
        id: guest.id,
        username: guest.username,
        email: null,
        is_guest: true,
        guest_expires_at: guest.guest_expires_at,
      },
      guest: {
        isGuest: true,
        expiresAt: guest.guest_expires_at,
        sessionMinutes: GUEST_SESSION_MINUTES,
      },
    });
  } catch (err) {
    if (err instanceof GuestCapacityError) {
      res.status(503).json({
        error: 'Too many people are trying the game right now. Please try again shortly, or register an account.',
        reason: 'guest_capacity',
      });
      return;
    }
    logger.error(`Guest creation error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// Turn a guest into a real account, keeping every bit of progress. Because a
// guest is already a row in `players`, this is an UPDATE: no rows move, no
// foreign keys change, nothing has to be copied across.
// requireAuthToClaim, not requireAuth: an expired guest must get through here,
// and only here. Behind requireAuth every claim by an expired guest was refused
// with "claim your character to keep playing".
router.post('/upgrade', requireAuthToClaim, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  const { username, password } = req.body;

  if (!username || !req.body.email || !password) {
    res.status(400).json({ error: 'Username, email, and password are required' });
    return;
  }
  // The rules (RulesPage.tsx on the client): the box must be ticked, and the
  // time is kept on the player row.
  if (req.body.agreeRules !== true) {
    res.status(400).json({ error: RULES_REFUSAL });
    return;
  }
  // One rule for every chosen name (lib/credentials.ts): type, length, the
  // characters allowed, and the reserved guest suffix (audit L-4).
  const name = cleanUsername(username);
  if (!name.ok) {
    res.status(400).json({ error: name.error });
    return;
  }
  // The language filter (services/wordFilter.ts): no swear or slur in a name.
  const badName = await namesRefusal(name.value);
  if (badName) {
    res.status(400).json({ error: badName });
    return;
  }
  const email = cleanEmail(req.body.email);
  if (!email) {
    res.status(400).json({ error: EMAIL_PROBLEM });
    return;
  }
  const weak = passwordProblem(password);
  if (weak) {
    res.status(400).json({ error: weak });
    return;
  }

  try {
    const player = await db('players').where({ id: playerId }).first();
    if (!player) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    if (!player.is_guest) {
      res.status(400).json({ error: 'This account is already a full account.' });
      return;
    }

    // Deliberately no expiry check. A lapsed guest inside the retention window
    // should still be able to claim their character — that player came back,
    // which is the entire outcome this feature exists to produce.
    const clash = await db('players')
      .whereNot({ id: playerId })
      .andWhere(function () {
        this.whereRaw('LOWER(username) = LOWER(?)', [name.value])
          .orWhereRaw('LOWER(email) = LOWER(?)', [email]);
      })
      .first();

    if (clash || await inboxTaken(db, email, playerId)) {
      res.status(409).json({ error: 'Username or email already taken' });
      return;
    }
    if (isThrowawayEmail(email)) {
      res.status(400).json({ error: THROWAWAY_EMAIL });
      return;
    }
    const seen = seenFromRequest(req);

    const password_hash = await hashPassword(password);

    await db.transaction(async (trx) => {
      // A claim makes a real account: the device's cap applies (services/accountLinks.ts).
      const full = await deviceRefusalWithin(trx, seen.device, playerId);
      if (full) throw new DoorRefusal(full);
      await recordRegistrationWithin(trx, playerId, seen, 'claim');
      await trx('players').where({ id: playerId }).update({
        username: name.value,
        email,
        password_hash,
        is_guest: false,
        guest_expires_at: null,
        rules_agreed_at: trx.fn.now(),
        // Left unverified on purpose. Once ENFORCE_EMAIL_VERIFICATION is on,
        // an upgraded account is in exactly the same position as any other new
        // registration, which is the point of having one predicate.
        email_verified_at: null,
      });
      // End every earlier session, the guest token included, so only the token
      // handed back below works from here on. This also drops the cached
      // session row, which still says "expired guest": without that, the new
      // token was refused as an expired guest for up to thirty seconds and the
      // claim panel reopened straight after a successful claim.
      await endSessions(playerId, trx);
      // The Chronicle (services/chronicle.ts): a trial character kept.
      noteDeed(trx, { kind: 'guest_claimed', playerId });
    });

    const [{ started }] = await db('players')
      .where({ was_guest: true })
      .count<{ started: string }[]>('id as started');
    const [{ converted }] = await db('players')
      .where({ was_guest: true, is_guest: false })
      .count<{ converted: string }[]>('id as converted');

    logger.info(
      `[guest] converted ${player.username} -> ${name.value} (player ${playerId}); `
      + `${converted}/${started} guests claimed to date`,
    );

    const token = await issueSession(playerId);
    checkBanEvasion(playerId, seen).catch((err) => logger.warn(`ban evasion check failed: ${err}`));
    sendVerificationLater(playerId);
    // A guest is announced only once kept (services/arrivals.ts).
    void announceArrival(playerId);

    res.json({ token, player: { id: playerId, username: name.value, email, is_guest: false } });
  } catch (err) {
    if (err instanceof DoorRefusal) {
      res.status(403).json({ error: err.message, reason: 'device_full' });
      return;
    }
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: 'Username or email already taken' });
      return;
    }
    logger.error(`Guest upgrade error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

export default router;