import { Router, Response } from 'express';
import db from '../db';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { canChopHere, calculateTimer } from '../services/woodcutting';
import { locationOf } from '../lib/whereabouts';
import { buffTimerBonus } from '../services/buffs';
import { levelFromXp } from '../services/xp';
import { logger } from '../lib/logger';
import { botCheckGate, issueBotCheck } from '../services/botCheck';
import { endFightIfAny } from '../services/combatFights';
import { clearStrandedVoyageWithin } from '../services/voyages';
import { pushToPlayer } from '../lib/realtime';
import { lastCompletion } from '../lib/lastCompletion';
import { inputMsFrom, noteBehaviour } from '../services/behaviour';
import { raiseAlert } from '../services/staffAlerts';
import { offerTip } from '../services/tips';

const router = Router();

// The last finished-action card, for a page that slept through its push
// (lib/lastCompletion.ts). Null when there is none from the last few minutes.
router.get('/last-result', requireAuth, (req: AuthRequest, res: Response) => {
    const c = lastCompletion(req.player!.playerId);
    res.json(c ? { at: c.at, payload: c.payload } : { at: null, payload: null });
});

/**
 * GET /api/actions/presentation - what the scene says, and what stops it.
 *
 * Read once per session and cached by the client. Static content, no player in
 * it, so it is cached in process too: thirty-odd rows that change when someone
 * ships a migration, not when someone swings an axe.
 */
let presentationCache: { rows: any[]; at: number } | null = null;
const PRESENTATION_TTL_MS = 5 * 60 * 1000;

router.get('/presentation', requireAuth, async (_req: AuthRequest, res: Response) => {
    try {
        if (!presentationCache || Date.now() - presentationCache.at > PRESENTATION_TTL_MS) {
            const rows = await db('action_presentation')
                .select('action_type', 'kind', 'scene_text', 'cancel_label');
            presentationCache = { rows, at: Date.now() };
        }
        res.json({ presentation: presentationCache.rows });
    } catch (err) {
        logger.error(`Action presentation error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Start a woodcutting action
router.post('/woodcutting/start', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  const { nodeId } = req.body;

  if (!nodeId) {
    res.status(400).json({ error: 'nodeId is required' });
    return;
  }

  try {
    // Check if player already has an active action
    const existing = await db('player_actions').where({ player_id: playerId }).first();
    if (existing) {
      res.status(409).json({ error: 'You are already performing an action' });
      return;
    }

    // Validate player can chop here
    const { allowed, reason, toolTier } = await canChopHere(playerId, nodeId);
    if (!allowed) {
      res.status(403).json({ error: reason });
      return;
    }

    const node = await db('resource_nodes').where({ id: nodeId }).first();
    const woodcuttingSkill = await db('skills').where({ name: 'Woodcutting' }).first();
    const playerSkill = await db('player_skills')
      .where({ player_id: playerId, skill_id: woodcuttingSkill.id })
      .first();

    const playerLevel = levelFromXp(playerSkill?.xp || 0);
    const timerSeconds = calculateTimer(
      node.base_timer,
      node.min_timer,
      playerLevel,
      node.required_level,
      toolTier!,
      node.required_tool_tier,
      await buffTimerBonus(playerId, 'Woodcutting'),
    );

    const now = new Date();
    const completesAt = new Date(now.getTime() + timerSeconds * 1000);

    await db('player_actions').insert({
      player_id: playerId,
      action_type: 'woodcutting',
      resource_node_id: nodeId,
      // Where the player stands: the node's own place, or an islet whose
      // stand is this node (services/isletFinds.ts).
      location_id: (await locationOf(playerId)) ?? node.location_id,
      started_at: now,
      completes_at: completesAt,
      last_timer_seconds: timerSeconds,
      auto_restart: true,
      last_bot_check: now,
      bot_check_pending: false,
    });

    logger.info(`Player ${playerId} started woodcutting node ${nodeId}`);
    res.json({
      message: 'Woodcutting started',
      timerSeconds,
      completesAt,
    });

  } catch (err) {
    logger.error(`Start woodcutting error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// Stop current action
router.post('/stop', requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;

  try {
    // Stopping a fight is fleeing it: settled to now first.
    await endFightIfAny(playerId);
    // Stopping the first leg out of port ends the voyage too: the player never
    // left, and a voyage kept would refuse the next Put to Sea.
    await db.transaction(async (trx) => {
      await trx('players').where({ id: playerId }).forNoKeyUpdate().first('id');
      await trx('player_actions').where({ player_id: playerId }).delete();
      await clearStrandedVoyageWithin(trx, playerId);
    });
    res.json({ message: 'Action stopped' });
  } catch (err) {
    logger.error(`Stop action error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// Respond to bot check (unified — handles both active and idle players)
const handleBotCheckAnswer = async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  const { answer } = req.body;
  try {
    const player = await db('players').where({ id: playerId }).first();

    // bot_check_answer non-null = a check is outstanding
    if (!player || player.bot_check_answer === null) {
      // No outstanding check (double-submit or already cleared) — treat as a no-op pass, never a 404.
      res.json({ success: true });
      return;
    }

    // How long the answer took and whether a person's input came before it
    // (services/behaviour.ts): a script answers in no time, every time.
    const correct = parseInt(answer) === player.bot_check_answer;
    noteBehaviour(playerId, 'bot_check', {
      inputMs: inputMsFrom(req),
      detail: {
        correct,
        ms: player.bot_check_issued_at ? Date.now() - new Date(player.bot_check_issued_at).getTime() : null,
      },
    });

    if (!correct) {
      // Counted, never punished. The question stays open and they may try
      // again as many times as it takes; the tally is a joke, not a gate.
      await db('players').where({ id: playerId }).increment('failed_bot_checks', 1);
      res.status(400).json({ error: 'Incorrect answer. Try again.' });
      return;
    }

    const now = new Date();
    // Passed: clear the question and advance the 30-minute clock. Conditional
    // on the question still being this one, so two devices answering at once
    // pass it once (CLAUDE.md §4 rule 5); the loser is told it passed anyway,
    // which it has.
    await db('players').where({ id: playerId, bot_check_answer: player.bot_check_answer }).update({
      bot_check_answer: null,
      last_bot_check: now,
    });
    // Every device the player is on showed the question (bot_check_required
    // goes to all of them); answered on one, it must close on the others too,
    // or each asks again (forum, 2026-11-04).
    pushToPlayer(playerId, 'bot_check_passed', {});
    void offerTip(playerId, 'bot_check');

    // If an action was frozen waiting on this check, un-freeze it and let the
    // next game tick finish it exactly where it left off. The freeze always
    // happens at completion (completes_at has already elapsed), so the tick will
    // award a one-shot craft, or complete the current gather cycle and queue the
    // next — emitting action_complete either way, which the client already
    // handles. Previously this restarted the timer from last_timer_seconds,
    // which for a long one-shot craft (e.g. building a tanning rack) is the whole
    // build duration, resetting the player to the very start of the timer.
    const frozen = await db('player_actions')
      .where({ player_id: playerId, bot_check_pending: true })
      .first();

    if (frozen) {
      // Due now at the latest: a frozen action was always due when it froze.
      // LEAST also releases any action frozen before the tick stopped leaving
      // its claim's five-minute lease on it.
      await db('player_actions').where({ id: frozen.id }).update({
        bot_check_pending: false,
        completes_at: db.raw('LEAST(completes_at, ?::timestamptz)', [new Date()]),
      });
      res.json({ success: true, resumed: true });
      return;
    }

    res.json({ success: true });
  } catch (err) {
    logger.error(`Bot check error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
};

router.post('/bot-check', requireAuth, handleBotCheckAnswer);
// Back-compat alias so sessions open since before the deploy don't 404 on the removed idle route.
router.post('/bot-check/idle', requireAuth, handleBotCheckAnswer);

// A fresh picture for a waiting bot check (Nathan, 2026-11-30): some draws are
// hard to read, and a player should never be stuck on one. Only while a check
// waits, and at most one every BOT_CHECK_REDRAW_MS a player.
const BOT_CHECK_REDRAW_MS = 5_000;
const lastRedraw = new Map<number, number>();
router.post('/bot-check/new', requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  try {
    const player = await db('players').where({ id: playerId }).first('bot_check_answer');
    if (!player || player.bot_check_answer === null) {
      res.json({ success: true, none: true });
      return;
    }
    if (Date.now() - (lastRedraw.get(playerId) ?? 0) < BOT_CHECK_REDRAW_MS) {
      res.status(400).json({ error: 'Give it a moment, then ask again.' });
      return;
    }
    lastRedraw.set(playerId, Date.now());
    const { image } = await issueBotCheck(playerId);
    res.json({ success: true, image });
  } catch (err) {
    logger.error(`Bot check redraw error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// A decoy (docs/anti-cheat-plan.md; Nathan, 2026-11-30). The game never calls
// this. It is named in the page's code (client lib/api.ts, on window.talaran)
// where only someone reading the code to script against it would find it, so
// anything that calls it has been doing exactly that. It changes nothing; it
// tells staff (services/staffAlerts.ts) and answers like a route that has
// simply gone away.
router.post('/finish-now', requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  const day = new Date().toISOString().slice(0, 10);
  const who = await db('players').where({ id: playerId }).first('username').catch(() => null);
  raiseAlert('honeypot', `${playerId}:${day}`,
    `${who?.username ?? `#${playerId}`} called the decoy route the game never uses: they are reading the game's code to script it.`,
    { playerId });
  noteBehaviour(playerId, 'action_start', { inputMs: inputMsFrom(req), detail: { route: 'decoy:/api/actions/finish-now' } });
  res.status(410).json({ error: 'This is no longer available.' });
});

// Force a bot check on demand. Use case: a player about to step away wants to
// pass a check now so their full 30-minute window starts fresh (handleBotCheckAnswer
// advances last_bot_check on a correct answer).
router.post('/bot-check/force', requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  try {
    await issueBotCheck(playerId);
    res.json({ success: true });
  } catch (err) {
    logger.error(`Force bot check error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

export default router;