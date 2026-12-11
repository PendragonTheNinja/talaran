import { Router, Response } from 'express';
import { petsShownFor } from '../services/pets';
import { showcaseFor } from '../services/showcase';
import db from '../db';
import { hasPermission } from '../lib/staffPermissions';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { levelFromXp, skillProgress } from '../services/xp';
import { Request } from 'express';
import { logger } from '../lib/logger';
import { onlinePlayers } from '../lib/realtime';
import { combatStanding } from '../services/combat';
import { unlocksAt } from '../services/unlocks';
import { getTalarState } from '../services/talar';
import { changeName, formerName, nameChangeState } from '../services/nameChange';
import { requireTrusted, trustOf } from '../lib/trust';
import { failureStatus } from '../lib/serviceResult';
import { announceArrival } from '../services/arrivals';
import { pairedAccountFor } from '../lib/accountPair';

const router = Router();

router.get('/stats', async (req: Request, res: Response) => {
  try {
    // Guests are excluded: the home page counter is a claim about how many
    // people play this game, and a throwaway session is not one of them.
    const totalPlayers = await db('players')
      .where({ is_guest: false })
      .count('id as count')
      .first();
    const onlineCount = onlinePlayers().size;
    res.json({
      totalPlayers: parseInt(totalPlayers?.count as string) || 0,
      onlinePlayers: onlineCount,
    });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// Get current player data including skills
router.get('/me', requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;

  try {
    const player = await db('players')
      .where({ id: playerId })
      .select('id', 'username', 'email', 'current_location_id', 'has_seen_welcome', 'is_admin', 'is_mod', 'gold',
        'is_guest', 'guest_expires_at', 'hp_missing', 'email_verified_at')
      .first();

    if (!player) {
      res.status(404).json({ error: 'Player not found' });
      return;
    }

    // pg returns bigint as a string. The client does arithmetic and formatting
    // on this, so normalise once here rather than at every call site.
    player.gold = Number(player.gold ?? 0);
    // What the forum lets this player moderate (pin, lock, delete or edit others' posts).
    player.can_moderate_forum = await hasPermission(playerId, 'can_moderate_forum');
    // A real account the trust gate still holds back for want of a confirmed
    // email: the game shows the banner that asks for it (lib/trust.ts).
    player.needs_email_verification = !player.is_guest && !trustOf(player).trusted;
    delete player.email_verified_at;
    // The owner's account switch (lib/accountPair.ts): only the two accounts
    // of OWNER_ACCOUNT_PAIR ever carry this, so no other page draws the button.
    const pairedId = pairedAccountFor(playerId);
    if (pairedId) {
      const other = await db('players').select('id', 'username').where({ id: pairedId }).first();
      if (other) player.switch_to = { id: other.id, username: other.username };
    }

    // Get all skills with player XP
    const skills = await db('skills')
      .leftJoin('player_skills', function () {
        this.on('skills.id', '=', 'player_skills.skill_id')
          .andOn('player_skills.player_id', '=', db.raw('?', [playerId]));
      })
      .select(
        'skills.id',
        'skills.name',
        'skills.type',
        'player_skills.xp'
      )
      .where('skills.is_implemented', true)
      .orderBy('skills.display_order');

    const skillsWithLevels = skills.map((skill: any) => {
      const xp = parseInt(skill.xp) || 0;
      return {
        id: skill.id,
        name: skill.name,
        type: skill.type,
        xp,
        // Level, progress and the XP into this level all come from one place:
        // the curve lives in services/xp.ts and the client should never carry
        // a second copy of it to divide two numbers.
        ...skillProgress(xp),
      };
    });

    const totalLevel = skillsWithLevels.reduce((sum: number, s: any) => sum + s.level, 0);
    const totalXp = skillsWithLevels.reduce((sum: number, s: any) => sum + parseInt(s.xp) || 0, 0);

    // Combat level and HP come from the server (lib/combatMath.ts), never
    // worked out in the client.
    const { combatLevel, hp } = combatStanding(
      new Map(skillsWithLevels.map((s: any) => [s.name, s.level])),
      Number(player.hp_missing ?? 0),
    );
    delete player.hp_missing;

    // The reservoir, for the bar beside health (services/talar.ts).
    const talar = await getTalarState(playerId);

    // Get current action if any
    const currentAction = await db('player_actions')
      .where({ player_id: playerId })
      .first();

    res.json({
      player,
      skills: skillsWithLevels,
      totalLevel,
      totalXp,
      combatLevel,
      hp,
      talar,
      currentAction: currentAction || null,
    });

  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// These were registered INSIDE the /me handler until 2026-11-27 (its closing
// brace sat at the end of the file): they did not exist until someone loaded
// /me, and every /me call registered them all again.
  router.post('/welcome-seen', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    try {
      // Only the first time it flips: the newcomer's line in world chat (services/arrivals.ts).
      const first = await db('players').where({ id: playerId, has_seen_welcome: false }).update({ has_seen_welcome: true });
      if (first === 1) void announceArrival(playerId);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: 'Server error' });
    }
  });

  // What a level of a skill opens, for the level-up popup (services/unlocks.ts).
  // Public knowledge: the Manual's training paths show the same ladder.
  router.get('/unlocks/:skill/:level', requireAuth, async (req: AuthRequest, res: Response) => {
    const skill = String(req.params.skill ?? '').slice(0, 60);
    const level = Math.floor(Number(req.params.level));
    if (!skill || !Number.isFinite(level) || level < 1 || level > 120) {
      res.status(400).json({ error: 'Bad request.' });
      return;
    }
    try {
      res.json({ unlocks: await unlocksAt(skill, level) });
    } catch (err) {
      logger.error(`Unlocks error (${skill} ${level}): ${err}`);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // Changing one's own name (services/nameChange.ts): one free, more from the store.
  router.get('/name-change', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      res.json(await nameChangeState(req.player!.playerId));
    } catch (err) {
      logger.error(`name-change state error: ${err}`);
      res.status(500).json({ error: 'Server error' });
    }
  });

  router.post('/name-change', requireAuth, requireTrusted, async (req: AuthRequest, res: Response) => {
    const result = await changeName(req.player!.playerId, req.body?.name);
    if (!result.ok) {
      res.status(failureStatus(result.error)).json({ error: result.error });
      return;
    }
    res.json({ success: true, name: result.name });
  });

  router.get('/:id/profile', requireAuth, async (req: AuthRequest, res: Response) => {
    const targetId = parseInt(req.params.id as string);
    const isSelf = targetId === req.player!.playerId;
    try {
      // last_login and total_seconds_played are yours alone. Nothing renders them
      // for another player, but the endpoint returned them anyway, so anyone
      // reading the response could see when a given person was last online —
      // a presence signal, and a different thing from "how good are they at mining".
      const player = await db('players')
        .where({ 'players.id': targetId })
        .select(
          'players.id',
          'players.username',
          'players.guild_tag',
          'players.guild_role',
          'players.forum_post_count',
          'players.created_at',
          // Worn title and badge. Public by nature: the whole point of earning
          // one is that other people see it.
          'players.worn_title',
          'players.worn_badge',
          // Their picture: public, like the forum shows it.
          'players.avatar_url',
          // Supporter cosmetics and pets (services/cosmetics.ts, services/pets.ts): public, like the avatar.
          'players.avatar_frame',
          'players.profile_backdrop',
          // failed_bot_checks is self-only. It is a joke, and a joke about
          // yourself lands differently from one somebody else can point at.
          ...(isSelf ? ['players.last_login', 'players.total_seconds_played', 'players.failed_bot_checks'] : []),
        )
        .first();

      if (!player) {
        res.status(404).json({ error: 'Player not found.' });
        return;
      }

      // The fallback glyph for whatever badge they wear.
      const badge = player.worn_badge
        ? await db('feats').where({ badge_key: player.worn_badge }).first()
        : null;
      player.badge_glyph = badge?.badge ?? null;
      // A name changed lately: the old one shows for a month (services/nameChange.ts).
      player.formerly = await formerName(targetId);
      player.pets = await petsShownFor(targetId);
      // Up to six badges and six pets they chose to show (services/showcase.ts).
      player.showcase = await showcaseFor(targetId);

      const skills = await db('player_skills')
        .where({ player_id: targetId })
        .join('skills', 'player_skills.skill_id', 'skills.id')
        .where('skills.is_implemented', true)
        .select('skills.name', 'skills.type', 'skills.description', 'player_skills.xp');

      const equipment = await db('player_equipment')
        .where({ player_id: targetId })
        .leftJoin('items as head', 'player_equipment.head_item_id', 'head.id')
        .leftJoin('items as neck', 'player_equipment.neck_item_id', 'neck.id')
        .leftJoin('items as back', 'player_equipment.back_item_id', 'back.id')
        .leftJoin('items as chest', 'player_equipment.chest_item_id', 'chest.id')
        .leftJoin('items as mainhand', 'player_equipment.mainhand_item_id', 'mainhand.id')
        .leftJoin('items as offhand', 'player_equipment.offhand_item_id', 'offhand.id')
        .leftJoin('items as legs', 'player_equipment.legs_item_id', 'legs.id')
        .leftJoin('items as hands', 'player_equipment.hands_item_id', 'hands.id')
        .leftJoin('items as feet', 'player_equipment.feet_item_id', 'feet.id')
        .leftJoin('items as finger', 'player_equipment.finger_item_id', 'finger.id')
        .leftJoin('items as mount', 'player_equipment.mount_item_id', 'mount.id')
        .leftJoin('items as trophy', 'player_equipment.trophy_item_id', 'trophy.id')
        .select(
          'head.name as head', 'neck.name as neck', 'back.name as back',
          'chest.name as chest', 'mainhand.name as mainhand', 'offhand.name as offhand',
          'legs.name as legs', 'hands.name as hands', 'feet.name as feet',
          'finger.name as finger', 'mount.name as mount', 'trophy.name as trophy',
        )
        .first();

      // Same shape as a player's own skills, so another player's profile can
      // show the same tooltip rather than a thinner one.
      const skillsWithLevels = skills.map(s => {
        const xp = parseInt(s.xp);
        return {
          name: s.name,
          type: s.type,
          description: s.description,
          xp,
          ...skillProgress(xp),
        };
      });

      const totalLevel = skillsWithLevels.reduce((sum, s) => sum + s.level, 0);
      const totalXp = skillsWithLevels.reduce((sum, s) => sum + s.xp, 0);
      // Combat level is public, like any level; HP is not shown on a profile.
      const { combatLevel } = combatStanding(new Map(skillsWithLevels.map(s => [s.name, s.level])), 0);

      // Kills are public, like a level. Deaths are yours alone, for the same
      // reason failed bot checks are.
      const stats = await db('player_stats').where({ player_id: targetId })
        .first('total_creatures_killed', 'total_combat_deaths');
      const combat = {
        creaturesKilled: Number(stats?.total_creatures_killed ?? 0),
        ...(isSelf ? { deaths: Number(stats?.total_combat_deaths ?? 0) } : {}),
      };

      // A Trade button on the profile when you both stand in the same port
      // (Nathan, 2026-11-27): the Players Here button is squeezed out of a
      // phone's narrow column. Says only what Players Here already shows.
      let canTrade = false;
      if (!isSelf) {
        const both = await db('players').whereIn('id', [targetId, req.player!.playerId]).select('id', 'current_location_id');
        const here = both.find((p: { id: number }) => p.id === req.player!.playerId)?.current_location_id;
        const there = both.find((p: { id: number }) => p.id === targetId)?.current_location_id;
        const { isTradingPlace } = await import('../services/islands');
        canTrade = !!here && here === there && (await isTradingPlace(here));
      }

      res.json({ player, skills: skillsWithLevels, equipment, totalLevel, totalXp, combatLevel, combat, canTrade });
    } catch (err) {
      logger.error(`Profile error: ${err}`);
      res.status(500).json({ error: 'Server error' });
    }
  });

export default router;