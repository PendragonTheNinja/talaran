import { hireIdOf, resolveHireBuild } from './hires';
import { Server } from 'socket.io';
import db from '../db';
import { logger } from '../lib/logger';
import { processWoodcuttingAction, calculateTimer } from './woodcutting';
import { processForagingAction, calculateForageTimer, bestToolTier, gloveSpeedAt } from './foraging';
import {
  processFishingCast, processNetHaul, processCutBait,
  rodTimer, netTimer, cutBaitTimer, equippedToolTier, getBaitPouch, waterTierAt, waterFor,
} from './fishing';
import { addItemToInventory, recordItemFirstByName, takeItemsWithin } from './inventory';
import { incrementStats } from './stats';
import { resolveEstablish, resolveUpgrade, resolveBuildPlot, resolveTill, resolveSow, resolveHarvest, resolveHarvestStep, resolveTillStep, resolveSowStep, resolveManure, resolveTend, resolveUproot } from './farming';
import { resolveEstablishShop, resolveUpgradeShop } from './shops';
import {
  resolveBuildPen, resolveDemolishPen, resolveFeed, resolveFeedAll, resolveMuck, resolveMuckAll, resolveCollect, resolveGatherStep, resolveSlaughter, resolveSlaughterAll, resolveTame,
} from './husbandry';
import { levelFromXp, xpToNextLevel, xpForLevel } from './xp';
import { buffTimerBonus, buffedSeconds } from './buffs';
import { processMiningRock, processMiningVein, checkVeinAnnouncements, veinNode } from './mining';
import { smeltIngots, collectKiln, SMELT_RECIPES } from './smithing';
import { processingTimerFor } from './recipes';
import { resolveVigil } from './spells';
import { resolveFillCycle, FILL_CYCLE_SECONDS } from './talar';
import { resolveBuildCycle, BUILD_SECONDS as GUILD_BUILD_SECONDS } from './guildHall';
import { resolveBoatBuildCycle } from './boats';
import { arriveBySea, SEA_XP_RATE, type SeaLeg } from './voyages';
import { wearSailingPieceWithin } from './sailorSet';
import { sawPlanks, SAW_RECIPES } from './carpentry';
import { canMineHere, canMineVein, getActiveVeins } from '../services/mining';
import { isBotCheckDue, issueBotCheck } from './botCheck';
import { noteTick, noteTickSkipped } from './serverHealth';
import { shouldCancelForAbsence } from '../lib/presence';
import { rememberCompletion } from '../lib/lastCompletion';
import { recordLoot } from './lootLog';
import { noteFinds, type Find } from './chronicle';
import { FOOT_XP_RATE, MOUNT_XP_RATE, TRAVEL_SKILL, computeTravelTime } from './travel'
import { rollTravelEvents } from './travelEvents'
import { awardXp } from './xp';
import { takeEventXp } from './worldEvents';
import { takeGuildXp } from './guildCompanions';
import { takeJewelryNotes, jewelryAid } from './jewelry';
import { wearToolsAfter, takeToolWear, handBreakMessage, whereToBuyAgain } from './toolWear';
import { rollPets } from './pets';
import { realtimeServer, pushToPlayer, announcePlayersHere } from '../lib/realtime';

const TICK_INTERVAL = 2000;
let lastTrapSweep = 0;

/**
 * Emit action_complete AND fold the result into the loot log.
 *
 * Every completion in this file goes through here. That is the whole point: the
 * loot log is not something each skill opts into, because every per-branch
 * opt-in in this file has eventually been missed by a later skill (the action
 * limiter and the scene-text chain both shipped broken for exactly that reason).
 * A skill that emits a completion is logged, including skills not written yet.
 *
 * The emit goes first so the client is never waiting on a log write, and
 * recordLoot swallows its own failures so a logging problem can never cost a
 * player the drop they already earned.
 */
/**
 * Which action types can turn up coins, and under which flavour set.
 *
 * Kept here rather than in each service because the roll happens once, at the
 * single point every action result passes through. Six services each rolling
 * their own would be six chances to get the rate wrong and six places to fix it.
 *
 * Anything absent never finds coins. Passive work is absent on purpose: see the
 * note in services/goldFinds.ts.
 */
const GOLD_FIND_ACTIONS: Record<string, string> = {
  mining_rock: 'mining',
  mining_vein: 'mining',
  woodcutting: 'woodcutting',
  foraging: 'foraging',
  fishing_rod: 'fishing',
  fishing_net: 'fishing',
  fishing_cut_bait: 'cut_bait',
  // Farming only where a person is actually doing something. Growth happens on
  // its own and must never pay coin for elapsed time.
  farm_till: 'farming',
  farm_harvest: 'farming',
  farm_harvest_all: 'farming',
  farm_till_all: 'farming',
  hunting: 'hunting',
  // Priced per kill from its Melee XP only (the result's goldBasisXp), with a
  // larger find (services/goldFinds.ts PAYOUT_SCALE).
  combat: 'combat',
};

// The skill a result paid, for the older results that do not name it.
// emitActionComplete writes it onto the result, so the client never infers.
const SKILL_BY_ACTION: Record<string, string> = {
  woodcutting: 'Woodcutting',
  mining_rock: 'Mining',
  mining_vein: 'Mining',
  smelting: 'Smithing',
  kiln_collect: 'Smithing',
  sawing: 'Carpentry',
  guild_build: 'Carpentry',
  vessel_build: 'Carpentry',
};

async function emitActionComplete(io: Server | null, action: any, payload: any): Promise<void> {
  const result = payload?.result;

  // Every result goes out naming the skill it paid. The older resolvers
  // (woodcutting, mining, smelting, sawing) never did, so the client guessed
  // from the action it thought was running and fell back to Woodcutting; after
  // a reload during a bot check it thought nothing was running, and a Granite
  // swing read "+7 Woodcutting experience" while paying Mining (2026-10-16).
  if (result && !result.skillName && SKILL_BY_ACTION[action.action_type]) {
    result.skillName = SKILL_BY_ACTION[action.action_type];
  }

  // A world event's bonus, shown beside the normal XP rather than folded into
  // it (services/worldEvents.ts). Services report their XP before awardXp
  // raises it, so the level-up check that was made from it is redone here with
  // the bonus counted.
  // What a worn piece of jewelry did during this action (services/jewelry.ts).
  const jewelry = takeJewelryNotes(action.player_id);
  if (result && jewelry.length) result.jewelry = jewelry;

  const eventXp = takeEventXp(action.player_id, result?.skillName);
  // Working beside a guildmate (services/guildCompanions.ts), shown the same way.
  const guildXp = takeGuildXp(action.player_id, result?.skillName);
  if (result && guildXp > 0) result.guildXp = guildXp;
  if (result && eventXp > 0) result.eventXp = eventXp;
  if (result && eventXp + guildXp > 0) {
    const info = payload.xpInfo;
    if (info && typeof info.totalXp === 'number' && !info.leveledUp) {
      const before = Math.max(0, info.totalXp - (result.xpAwarded || 0) - eventXp - guildXp);
      info.leveledUp = levelFromXp(before) < levelFromXp(info.totalXp);
    }
  }

  // Coins are rolled BEFORE the emit, so the find rides along with the action
  // that produced it rather than arriving as a second, unexplained message.
  if (result && result.xpAwarded > 0) {
    const flavourKey = GOLD_FIND_ACTIONS[action.action_type];
    if (flavourKey) {
      const { rollGoldFinds, GOLD_DROP_NAME } = await import('./goldFinds');
      // A result may say what each unit of its work should price a find from
      // (one entry per field of a harvest). Otherwise the action is one unit,
      // priced from all the XP it paid.
      const basis: number[] = Array.isArray(result.goldBasisXp) && result.goldBasisXp.length
        ? result.goldBasisXp
        : [result.xpAwarded];
      const find = await rollGoldFinds(action.player_id, flavourKey, basis);
      if (find) {
        // The flavour replaces the main line above the timer for this one
        // action. The player knows what they were doing; once in forty actions
        // the world can say something else.
        result.message = find.message;
        result.drops = [...(result.drops || []), { name: GOLD_DROP_NAME, quantity: find.amount, notable: true }];
      }
    }
  }

  // Server-side bookkeeping, not something the client needs to see.
  if (result) delete result.goldBasisXp;

  // Tools that wore out on this action (services/toolWear.ts). A bench tool
  // leaves a line on the card. A hand tool that broke stops the action, as a
  // weapon breaking ends a fight: the result still goes out, with no next lap.
  const wear = takeToolWear(action.id);
  if (result && wear?.notes.length) result.toolNotes = wear.notes;
  const handBroke = !!wear?.handBroken.length;
  if (handBroke) {
    await db('player_actions').where({ id: action.id }).delete();
    payload.nextCompletes = null;
    payload.timerSeconds = 0;
  }

  // Stamped and kept, so a page that slept through this push can still show
  // the card (lib/lastCompletion.ts, the client's timer watchdog).
  payload.completedAt = Date.now();
  rememberCompletion(action.player_id, payload.completedAt, payload);
  pushToPlayer(action.player_id, 'action_complete', payload);

  if (handBroke) {
    const shelf = await whereToBuyAgain(action.player_id, wear!.handBroken).catch(() => '');
    pushToPlayer(action.player_id, 'action_failed', { error: [handBreakMessage(wear!.handBroken), shelf].filter(Boolean).join(' '), info: true });
    pushToPlayer(action.player_id, 'equipment_changed');
  }

  // World firsts, on SECONDARY DROPS only.
  //
  // result.itemName is what the player set out to get: a log, an ore, a fish.
  // Announcing the first of those would fill the channel on a fresh server and
  // mean nothing, because anyone can walk to the tree. result.drops is the
  // other kind, the things that turn up, and those are worth telling people
  // about. The distinction lives here because this is the only place that has
  // both and knows which is which.
  // The Chronicle (services/chronicle.ts) hears of the same things: anything
  // the action marked notable, the main find included (a rare forage), and
  // every world first.
  const finds: Find[] = [];
  if (result?.notable && result.itemName) finds.push({ name: result.itemName, quantity: result.quantity ?? 1 });
  if (result?.drops?.length) {
    const { announceWorldFirstDrop } = await import('./records');
    for (const drop of result.drops) {
      if (!drop?.name) continue;
      const { firstInWorld } = await recordItemFirstByName(action.player_id, drop.name, action.action_type);
      if (firstInWorld) await announceWorldFirstDrop(action.player_id, drop.name);
      if (drop.notable || firstInWorld) finds.push({ name: drop.name, quantity: drop.quantity ?? 1, firstInWorld });
    }
  }
  if (finds.length) await noteFinds(action.player_id, action.location_id ?? null, action.action_type, finds);

  // Feats, only on a level up.
  //
  // This is the one choke point every action passes through, so it is the right
  // place, but running the evaluator on every completed action would mean
  // hundreds of pointless passes an hour. A feat can only be crossed when a
  // number moves meaningfully, and a level is the cheapest reliable signal that
  // one did. Stat-counter feats therefore land at the next level up or when the
  // player opens the panel, whichever comes first, which is soon enough for
  // something nobody is watching a clock for.
  if (payload?.xpInfo?.leveledUp) {
    const { evaluateFeats } = await import('./feats');
    const fresh = await evaluateFeats(action.player_id);
    for (const feat of fresh) {
      pushToPlayer(action.player_id, 'feat_earned', feat);
    }

    // First in Talaran to this rung. Claimed by unique index inside, so a tie
    // resolves to exactly one winner rather than two announcements.
    if (result?.skillName && payload.xpInfo.level) {
      const { claimSkillMilestone } = await import('./records');
      await claimSkillMilestone(action.player_id, result.skillName, payload.xpInfo.level);
    }
  }

  if (!result) return;

  // Pets (services/pets.ts): one roll for each skill this action paid.
  const paid: string[] = Array.isArray(result.xpAwards) && result.xpAwards.length
    ? result.xpAwards.filter((a: any) => a?.skill && a.xp > 0).map((a: any) => a.skill)
    : (result.skillName && (result.xpAwarded ?? 0) > 0 ? [result.skillName] : []);
  if (paid.length) await rollPets(action.player_id, paid);

  await recordLoot(action.player_id, action.action_type, action.location_id ?? null, {
    drops: result.drops,
    xpAwards: result.xpAwards,
    skillName: result.skillName,
    xpAwarded: result.xpAwarded,
    itemName: result.itemName,
    quantity: result.quantity,
    // A result may name its own source (opening things: services/containers.ts).
    label: typeof result.lootLabel === 'string' ? result.lootLabel : undefined,
  });
}

/**
 * The same completion, for a result that lands outside the tick: a kill that
 * falls while a fight is being settled for an eat or a flee
 * (services/combatFights.ts). One path, so the loot log, coins, world firsts
 * and feats cannot differ by which request happened to settle the swing.
 */
/** A journey's base time and whether it was ridden, as fixed when it began. */
async function journeyOf(action: any): Promise<{ baseTime: number; hasMountEquipped: boolean; sea: SeaLeg | null; cross: 'ferry' | 'boat' | null }> {
  const raw = action.action_data;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const d = JSON.parse(raw);
      const sea: SeaLeg | null = d.sea === 'out' || d.sea === 'on' || d.sea === 'home' ? d.sea : null;
      // A crossing between islands (routes/travel.ts): the ferry, or a boat of the player's own.
      const cross = d.cross === 'ferry' || d.cross === 'boat' ? d.cross : null;
      return { baseTime: Number(d.base) || 120, hasMountEquipped: d.mounted === true, sea, cross };
    } catch { /* fall through to the old shape */ }
  }
  const equipment = await db('player_equipment').where({ player_id: action.player_id }).first();
  return {
    baseTime: raw ? parseInt(raw) || 120 : 120,
    hasMountEquipped: equipment?.mount_item_id !== null && equipment?.mount_item_id !== undefined,
    sea: null,
    cross: null,
  };
}

/**
 * A journey of several roads (routes/travel.ts /route; Nathan, 2026-12-03):
 * on arriving, start the next road at once, as an ordinary journey with its
 * own speed, XP and finds. The bot check's clock carries over from the road
 * just walked, so a long route is checked as one long piece of work. It ends
 * here, with a line on the card, if a ridden route has lost its mount (on foot
 * it would be longer than Wayfaring allows) or the road is gone.
 */
async function continueRoute(action: any): Promise<{ next: { destination: string; final: string; travelTime: number; completesAt: Date; roadsLeft: number } | null; note: string | null }> {
  const none = { next: null, note: null };
  let d: any = null;
  try { d = JSON.parse(String(action.action_data ?? '')); } catch { return none; }
  const route = d?.route;
  if (!route || !Array.isArray(route.rest) || route.rest.length === 0) return none;
  const playerId = action.player_id;
  const here = Number(action.location_id);
  const nextId = Number(route.rest[0]);
  const hereName = (await db('locations').where({ id: here }).first('name'))?.name ?? 'here';

  const player = await db('players').where({ id: playerId }).first('current_location_id');
  if (Number(player?.current_location_id) !== here) return none;

  if (route.ridden) {
    const eq = await db('player_equipment').where({ player_id: playerId }).first('mount_item_id');
    if (eq?.mount_item_id === null || eq?.mount_item_id === undefined) {
      return { next: null, note: `You are on foot now, so the journey ends here at ${hereName}.` };
    }
  }

  const road = await db('location_connections')
    .where((q: any) => q.where({ from_location_id: here, to_location_id: nextId })
      .orWhere({ from_location_id: nextId, to_location_id: here, is_bidirectional: true }))
    .whereRaw("coalesce(travel_type, '') NOT IN ('ferry', 'sea')")
    .first('base_travel_time');
  if (!road) return { next: null, note: `The road on from ${hereName} is gone, so the journey ends here.` };

  const base = Number(road.base_travel_time) || 30;
  const { travelTime, mounted } = await computeTravelTime(playerId, base);
  const now = new Date();
  const completesAt = new Date(now.getTime() + travelTime * 1000);
  const rest = route.rest.slice(1);
  try {
    await db('player_actions').insert({
      player_id: playerId,
      action_type: 'traveling',
      resource_node_id: null,
      location_id: nextId,
      started_at: now,
      completes_at: completesAt,
      last_timer_seconds: travelTime,
      auto_restart: false,
      last_bot_check: action.last_bot_check ?? now,
      bot_check_pending: false,
      action_data: JSON.stringify({ base, mounted, ...(rest.length ? { route: { rest, to: route.to, ridden: !!route.ridden } } : {}) }),
    });
  } catch (err: any) {
    // The player started something else in the moment between: that wins.
    if (err?.code === '23505') return none;
    throw err;
  }
  // Set off again: gone from "Players here" where they stood.
  announcePlayersHere(here);
  const names = new Map<number, string>((await db('locations').whereIn('id', [nextId, Number(route.to)]).select('id', 'name'))
    .map((l: any) => [Number(l.id), l.name]));
  return {
    next: {
      destination: names.get(nextId) ?? 'the next place',
      final: names.get(Number(route.to)) ?? 'your destination',
      travelTime,
      completesAt,
      roadsLeft: rest.length + 1,
    },
    note: null,
  };
}

export async function emitCompletion(action: any, payload: any): Promise<void> {
  await emitActionComplete(realtimeServer(), action, payload);
}

// Expired guests are swept hourly. Nothing about this is urgent — the session
// deadline is what locks a guest out; this is only the later cleanup, a week
// after the fact.
let lastGuestSweep = 0;
const GUEST_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * How long a claimed action is held before another tick may take it again.
 *
 * Claiming pushes completes_at this far out; every normal outcome replaces it
 * at once (a repeat writes the next completion time, a finish deletes the row).
 * It only ever runs out if the process dies mid-resolve, and then the action is
 * retried once, five minutes later, instead of never or every two seconds.
 */
const CLAIM_LEASE = '5 minutes';

/** At most this many actions per tick; the rest wait for the next one. */
const CLAIM_BATCH = 200;

/**
 * True while a tick is running. setInterval does not wait for an async callback
 * to finish, so a tick that ran long (a burst of completions, feat evaluation on
 * level-ups, the guest sweep, a slow query) used to overlap the next one, and
 * both worked the same due actions. A tick that finds the previous one still
 * running now skips its turn.
 */
let ticking = false;

/**
 * Take ownership of every due action, atomically, before resolving any of them
 * (audit H2).
 *
 * The tick used to SELECT due actions and resolve them in a loop, and nothing
 * marked an action as taken. Overlapping ticks, a second process, or a throw
 * after the payout but before the row moved on all resolved the same action
 * twice or more: double items, double XP. The per-row re-read in
 * processCompletedAction closed the case where the row changed underneath, but
 * two ticks could both pass that before either wrote.
 *
 * FOR UPDATE SKIP LOCKED means two concurrent claims never take the same row:
 * whichever gets there second simply does not see it. Setting completes_at to
 * now + CLAIM_LEASE in the same statement is the lease: the rows returned are
 * this tick's alone until they are rescheduled or deleted.
 */
export async function claimDueActions(): Promise<any[]> {
  // "Due" is measured on this process's clock, the one every completes_at is
  // written from (new Date() + timer), not the database's now(): two clocks
  // that disagree by a second or two finish every action early or late by that
  // much against the timer the player was shown.
  const now = new Date();
  const result = await db.raw(
    `UPDATE player_actions
        SET completes_at = ?::timestamptz + interval '${CLAIM_LEASE}'
      WHERE id IN (
            SELECT id FROM player_actions
             WHERE completes_at <= ?
               AND bot_check_pending = false
             ORDER BY completes_at
             LIMIT ?
             FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [now, now, CLAIM_BATCH],
  );
  return result.rows ?? [];
}

export function startGameTick(io: Server): void {
  logger.info('Game tick started');

  setInterval(async () => {
    if (ticking) { noteTickSkipped(); return; }
    ticking = true;
    const tickStarted = Date.now();
    try {
      await checkVeinAnnouncements();

      if (Date.now() - lastGuestSweep > GUEST_SWEEP_INTERVAL_MS) {
        lastGuestSweep = Date.now();
        const { sweepExpiredGuests } = await import('./guest');
        await sweepExpiredGuests();
      }

      // Trap sweep — trapping runs on minutes, not seconds, so throttle to every 30s
      if (Date.now() - lastTrapSweep > 30000) {
        lastTrapSweep = Date.now();
        const { processTrapTicks } = await import('./trapping');
        const trapEvents = await processTrapTicks(new Date());
        for (const e of trapEvents.sprung) {
          pushToPlayer(e.playerId, 'trap_sprung', { trapId: e.trapId, locationId: e.locationId });
        }
      }
      const completedActions = await claimDueActions();
      for (const action of completedActions) {
        await processCompletedAction(io, action);
      }
    } catch (err) {
      logger.error(`Game tick error: ${err}`);
    } finally {
      ticking = false;
      noteTick(Date.now() - tickStarted);   // the admin Health tab (services/serverHealth.ts)
    }
  }, TICK_INTERVAL);
}

async function processTravelAction(playerId: number, locationId: number): Promise<any> {
  try {
    const before = await db('players').where({ id: playerId }).first('current_location_id');
    await db('players').where({ id: playerId }).update({ current_location_id: locationId });
    // The first on the island to walk this road is told of (services/chronicle.ts).
    const { noteRoadWalked } = await import('./chronicle');
    await noteRoadWalked(playerId, before?.current_location_id, locationId);
    // Arrived: shown where they came to, and the road behind them updates too.
    announcePlayersHere(before?.current_location_id, locationId);
    const location = await db('locations').where({ id: locationId }).first();
    logger.info(`Player ${playerId} arrived at ${location.name}`);
    return { success: true, locationName: location.name };
  } catch (err) {
    logger.error(`Travel completion error: ${err}`);
    return { success: false };
  }
}

async function processHunt(playerId: number, animalId: number): Promise<any> {
  try {
    const { resolveHunt } = await import('./hunting');
    const { incrementStats } = await import('./stats');
    const outcome = await resolveHunt(playerId, animalId);

    // Hunting previously tracked no stats at all, unlike every other gather skill.
    const stats: Record<string, number> = {
      total_actions_completed: 1,
    };
    if (outcome.success) stats.total_animals_hunted = 1;
    await incrementStats(playerId, stats);

    return { success: true, hunt: outcome };
  } catch (err) {
    logger.error(`Hunt completion error: ${err}`);
    return { success: false };
  }
}

async function processCompletedAction(io: Server, action: any): Promise<void> {
  try {
    let result: any;

    const now = new Date();

    /**
     * The row was read a moment ago, in a batch. Confirm it is still the row.
     *
     * The tick selects every due action, then works through them one at a time,
     * and each one is dozens of awaits long. A player can do anything in that
     * window — and travelling DELETES their action row and inserts a new one
     * (routes/travel.ts). Processing the copy held in memory then resolved a
     * cook that no longer existed, at the destination the player had just
     * reached, which failed the station re-check and produced "Speak to Gemima
     * for the use of the hearth here" out of nowhere while they were doing
     * something else entirely. The message was right; the action should never
     * have been processed at all.
     *
     * Matching on completes_at as well as id catches the row being restarted
     * rather than deleted.
     */
    const live = await db('player_actions').where({ id: action.id }).first();
    if (!live
      || live.action_type !== action.action_type
      || live.action_data !== action.action_data
      || new Date(live.completes_at).getTime() !== new Date(action.completes_at).getTime()) {
      return;
    }

    // A fight is settled swing by swing, not resolved once (services/
    // combatFights.ts). It has its own absence rule (a disconnect flees unless
    // the player opted to fight on) and takes bot checks only between kills,
    // so it goes before the generic checks below.
    if (action.action_type === 'combat') {
      const { tickFight } = await import('./combatFights');
      await tickFight(io, action);
      return;
    }

    const player = await db('players').where({ id: action.player_id }).first();

    // Nobody home for too long: stop rather than resolve. A closed tab keeps the
    // current action running for OFFLINE_GRACE_MS (30 minutes, lib/presence.ts)
    // and no longer. Until this existed the only thing that eventually halted an
    // absent player was the 30 minute bot check, which made a captcha the de
    // facto AFK limiter. Travel is included deliberately: a cancelled journey simply
    // leaves the player where they set off from, which is harmless, and travel
    // grants XP and find-events like any other action.
    if (shouldCancelForAbsence(io, action.player_id, player?.last_seen)) {
      await db('player_actions').where({ id: action.id }).delete();
      logger.info(`Cancelled ${action.action_type} for absent player ${action.player_id}`);
      // Tell them, even though we think nobody is listening. A delete with no
      // emit is the one path in this file that can end an action with no timer,
      // no result card and no message, which is indistinguishable from a bug.
      // If presence is ever wrong, this turns a silent stall into a sentence
      // that says what happened.
      pushToPlayer(action.player_id, 'action_failed', {
        error: 'Your work stopped while you were away.',
        info: true,
      });
      return;
    }

    if (player && isBotCheckDue(player, now)) {
      await issueBotCheck(action.player_id);
      // Freeze this action so the tick stops reprocessing it until they answer,
      // and give back the claim's lease: the action was due, so it is due now.
      // Leaving the lease on it (completes_at five minutes out) froze the timer
      // for up to five minutes after a correct answer, and a refresh showed that
      // five minutes as the timer (players' "botcheck freezing my timer" and
      // "refreshing makes my timer 10x", 2026-10-15).
      await db('player_actions').where({ id: action.id }).update({ bot_check_pending: true, completes_at: now });
      return;
    }

    switch (action.action_type) {
      case 'woodcutting':
        result = await processWoodcuttingAction(action.player_id, action.resource_node_id);
        break;
      case 'traveling':
        result = await processTravelAction(action.player_id, action.location_id);
        break;
      case 'mining_rock':
        result = await processMiningRock(action.player_id, action.resource_node_id);
        break;
      case 'mining_vein':
        result = await processMiningVein(action.player_id, action.action_data);
        break;
      case 'smelting':
        result = await smeltIngots(action.player_id, action.location_id, action.action_data);
        break;
      case 'kiln_collect':
        result = await collectKiln(action.player_id, action.location_id);
        break;
      case 'sawing':
        result = await sawPlanks(action.player_id, action.location_id, action.action_data);
        break;
      case 'hunting':
        result = await processHunt(action.player_id, action.action_data);
        break;
      case 'foraging':
        result = await processForagingAction(action.player_id, action.action_data);
        break;
      case 'talar_fill':
        result = await resolveFillCycle(action.player_id);
        break;
      case 'guild_build':
        result = await resolveBuildCycle(action.player_id, action.action_data);
        break;
      case 'vessel_build':
        result = await resolveBoatBuildCycle(action.player_id, action.action_data);
        break;
      case 'spell_vigil':
        result = await resolveVigil(action.player_id, action.action_data);
        break;
      case 'fishing_rod':
        // action_data carries the chosen bait category (empty string = none).
        result = await processFishingCast(
          action.player_id, action.location_id, action.action_data || null,
        );
        break;
      case 'fishing_net':
        result = await processNetHaul(action.player_id, action.location_id);
        break;
      case 'fishing_cut_bait':
        result = await processCutBait(action.player_id, action.action_data);
        break;
      case 'farm_establish':
      case 'farm_upgrade':
      case 'farm_build_plot':
      case 'farm_till':
      case 'farm_sow':
      case 'farm_tend':
      case 'farm_manure':
      case 'farm_harvest':
      case 'farm_harvest_all':
      case 'farm_till_all':
      case 'farm_sow_all':
      case 'farm_uproot': {
        // One-shot farm work: clear the action, resolve it, report. Harvest
        // All, Till All, and Sow All are the exception: chains of single
        // jobs, one field per step, so the row is kept for the next field
        // (forum, 2026-11-11; Nathan, 2026-12-03).
        let farmNext: { seconds: number; actionData: string } | null = null;
        const farmChain = action.action_type === 'farm_harvest_all' || action.action_type === 'farm_till_all' || action.action_type === 'farm_sow_all';
        if (!farmChain) {
          await db('player_actions').where({ id: action.id }).delete();
        }

        let farmResult;
        // A carpenter hired by another player (services/hires.ts).
        const farmHire = hireIdOf(action.action_data);
        if (farmHire && (action.action_type === 'farm_establish' || action.action_type === 'farm_upgrade')) farmResult = await resolveHireBuild(action.player_id, farmHire);
        else if (action.action_type === 'farm_establish') farmResult = await resolveEstablish(action.player_id, action.action_data);
        else if (action.action_type === 'farm_upgrade') farmResult = await resolveUpgrade(action.player_id, action.action_data);
        else if (action.action_type === 'farm_build_plot') farmResult = await resolveBuildPlot(action.player_id);
        else if (action.action_type === 'farm_till') farmResult = await resolveTill(action.player_id, action.action_data);
        else if (action.action_type === 'farm_sow') farmResult = await resolveSow(action.player_id, action.action_data);
        else if (action.action_type === 'farm_tend') farmResult = await resolveTend(action.player_id);
        else if (action.action_type === 'farm_manure') farmResult = await resolveManure(action.player_id, action.action_data);
        // Named rather than falling through: the trailing else used to mean
        // "anything left is a harvest", so a new farm action would silently
        // resolve as one.
        else if (action.action_type === 'farm_uproot') farmResult = await resolveUproot(action.player_id, action.action_data);
        else if (farmChain) {
          const step = action.action_type === 'farm_till_all' ? await resolveTillStep(action.player_id, action.action_data)
            : action.action_type === 'farm_sow_all' ? await resolveSowStep(action.player_id, action.action_data)
            : await resolveHarvestStep(action.player_id, action.action_data);
          farmResult = step.result;
          farmNext = step.next;
          if (!farmNext) await db('player_actions').where({ id: action.id }).delete();
        }
        else farmResult = await resolveHarvest(action.player_id, action.action_data);

        if (!farmResult.success) {
          pushToPlayer(action.player_id, 'action_failed', { error: farmResult.error || 'The work came to nothing.' });
          return;
        }
        await wearToolsAfter(action, farmResult);

        // The chain goes on to its next field (after wear, before the timer, as
        // every repeating action does).
        let farmNextCompletes: Date | null = null;
        if (farmNext) {
          farmNextCompletes = new Date(Date.now() + farmNext.seconds * 1000);
          await db('player_actions').where({ id: action.id }).update({
            completes_at: farmNextCompletes,
            last_timer_seconds: farmNext.seconds,
            action_data: farmNext.actionData,
          });
        }

        const farmFirst = farmResult.itemName
          ? (await recordItemFirstByName(action.player_id, farmResult.itemName, action.action_type)).firstEver
          : false;

        const farmSkill = await db('skills').where({ name: farmResult.skillName || 'Farming' }).first();
        const farmPs = farmSkill
          ? await db('player_skills').where({ player_id: action.player_id, skill_id: farmSkill.id }).first()
          : null;
        const farmXpTotal = farmPs ? parseInt(farmPs.xp.toString()) : 0;
        const farmLevel = levelFromXp(farmXpTotal);
        const farmPrevLevel = levelFromXp(Math.max(0, farmXpTotal - (farmResult.xp || 0)));

        await emitActionComplete(io, action, {
          actionType: action.action_type,
          firstEver: farmFirst,
          ...(farmNext && farmNextCompletes ? { timerSeconds: farmNext.seconds, nextCompletes: farmNextCompletes } : {}),
          result: {
            itemName: farmResult.itemName,
            quantity: farmResult.quantity,
            xpAwarded: farmResult.xp,
            skillName: farmResult.skillName,
            message: farmResult.message,
            drops: [],
            goldBasisXp: farmResult.goldBasisXp,
          },
          xpInfo: {
            totalXp: farmXpTotal,
            level: farmLevel,
            xpToNext: xpToNextLevel(farmXpTotal),
            leveledUp: farmLevel > farmPrevLevel,
            xpAtLevel: xpForLevel(farmLevel),
          },
        });
        return;
      }
      case 'shop_establish':
      case 'shop_upgrade': {
        // One-shot Carpentry build, same shape as farm_establish: clear the
        // action first, resolve it, then report.
        await db('player_actions').where({ id: action.id }).delete();

        const shopHire = hireIdOf(action.action_data);
        const shopResult = shopHire
          ? await resolveHireBuild(action.player_id, shopHire)
          : action.action_type === 'shop_upgrade'
          ? await resolveUpgradeShop(action.player_id, action.action_data)
          : await resolveEstablishShop(action.player_id, action.action_data);
        if (!shopResult.success) {
          pushToPlayer(action.player_id, 'action_failed', { error: shopResult.error || 'The work came to nothing.' });
          return;
        }
        await wearToolsAfter(action, shopResult);

        const shopSkill = await db('skills').where({ name: 'Carpentry' }).first();
        const shopPs = shopSkill
          ? await db('player_skills').where({ player_id: action.player_id, skill_id: shopSkill.id }).first()
          : null;
        const shopXpTotal = shopPs ? parseInt(shopPs.xp.toString()) : 0;
        const shopLevel = levelFromXp(shopXpTotal);
        const shopPrevLevel = levelFromXp(Math.max(0, shopXpTotal - (shopResult.xp || 0)));

        await emitActionComplete(io, action, {
          actionType: action.action_type,
          firstEver: false,
          result: {
            itemName: null,
            quantity: 0,
            xpAwarded: shopResult.xp,
            skillName: 'Carpentry',
            message: shopResult.message,
            drops: [],
          },
          xpInfo: {
            totalXp: shopXpTotal,
            level: shopLevel,
            xpToNext: xpToNextLevel(shopXpTotal),
            leveledUp: shopLevel > shopPrevLevel,
            xpAtLevel: xpForLevel(shopLevel),
          },
        });
        return;
      }
      case 'cooking_build_hearth': {
        // One-shot, same shape as the husbandry block below. The service owns
        // its own transaction and takes the materials on completion, so an
        // abandoned build costs nothing.
        await db('player_actions').where({ id: action.id }).delete();
        const { resolveBuildHearth } = await import('./workstations');
        result = await resolveBuildHearth(action.player_id);
        break;
      }
      case 'husbandry_build_pen':
      case 'husbandry_demolish_pen':
      case 'husbandry_feed':
      case 'husbandry_feed_all':
      case 'husbandry_muck':
      case 'husbandry_muck_all':
      case 'husbandry_collect':
      case 'husbandry_collect_all':
      case 'husbandry_slaughter':
      case 'husbandry_slaughter_all':
      case 'husbandry_tame': {
        // One-shot husbandry work, same shape as the farm block: clear the
        // action, resolve it, report. The service owns its own transaction.
        // Gathering is the exception: a chain of whole-pen gathers, one pen a
        // step, so its row is kept for the next pen (forum, 2026-11-11).
        let husNext: { seconds: number; actionData: string } | null = null;
        if (action.action_type !== 'husbandry_collect_all') {
          await db('player_actions').where({ id: action.id }).delete();
        }

        let husResult;
        if (action.action_type === 'husbandry_build_pen') husResult = await resolveBuildPen(action.player_id, action.action_data);
        else if (action.action_type === 'husbandry_demolish_pen') husResult = await resolveDemolishPen(action.player_id, action.action_data);
        else if (action.action_type === 'husbandry_feed') husResult = await resolveFeed(action.player_id, action.action_data);
        else if (action.action_type === 'husbandry_feed_all') husResult = await resolveFeedAll(action.player_id);
        else if (action.action_type === 'husbandry_muck_all') husResult = await resolveMuckAll(action.player_id);
        else if (action.action_type === 'husbandry_muck') husResult = await resolveMuck(action.player_id, action.action_data);
        else if (action.action_type === 'husbandry_collect') husResult = await resolveCollect(action.player_id, action.action_data);
        else if (action.action_type === 'husbandry_collect_all') {
          const step = await resolveGatherStep(action.player_id, action.action_data);
          husResult = step.result;
          husNext = step.next;
          if (!husNext) await db('player_actions').where({ id: action.id }).delete();
        }
        else if (action.action_type === 'husbandry_slaughter') husResult = await resolveSlaughter(action.player_id, action.action_data);
        else if (action.action_type === 'husbandry_slaughter_all') husResult = await resolveSlaughterAll(action.player_id, action.action_data);
        else husResult = await resolveTame(action.player_id, action.action_data);

        if (!husResult.success) {
          pushToPlayer(action.player_id, 'action_failed', { error: husResult.error || 'The work came to nothing.' });
          return;
        }
        await wearToolsAfter(action, husResult);

        let husNextCompletes: Date | null = null;
        if (husNext) {
          husNextCompletes = new Date(Date.now() + husNext.seconds * 1000);
          await db('player_actions').where({ id: action.id }).update({
            completes_at: husNextCompletes,
            last_timer_seconds: husNext.seconds,
            action_data: husNext.actionData,
          });
        }

        // The service deliberately does NOT record the first, so this check is
        // the one that decides whether the sparkle fires.
        const husFirst = husResult.itemName
          ? (await recordItemFirstByName(action.player_id, husResult.itemName, action.action_type)).firstEver
          : false;

        const husSkill = await db('skills').where({ name: husResult.skillName || 'Husbandry' }).first();
        const husPs = husSkill
          ? await db('player_skills').where({ player_id: action.player_id, skill_id: husSkill.id }).first()
          : null;
        const husXpTotal = husPs ? parseInt(husPs.xp.toString()) : 0;
        const husLevel = levelFromXp(husXpTotal);
        const husPrevLevel = levelFromXp(Math.max(0, husXpTotal - (husResult.xp || 0)));

        await emitActionComplete(io, action, {
          actionType: action.action_type,
          firstEver: husFirst,
          ...(husNext && husNextCompletes ? { timerSeconds: husNext.seconds, nextCompletes: husNextCompletes } : {}),
          result: {
            itemName: husResult.itemName,
            quantity: husResult.quantity,
            xpAwarded: husResult.xp,
            skillName: husResult.skillName,
            message: husResult.message,
            // Slaughter yields meat AND hide/feathers; the card and the
            // fly-to-pack animation take the whole list, as hunting does.
            drops: husResult.drops ?? [],
          },
          xpInfo: {
            totalXp: husXpTotal,
            level: husLevel,
            xpToNext: xpToNextLevel(husXpTotal),
            leveledUp: husLevel > husPrevLevel,
            xpAtLevel: xpForLevel(husLevel),
          },
        });
        return;
      }
      // Opening things (services/containers.ts): one per lap, through the
      // stack. Re-checked every lap: the next one must still be in the pack.
      case 'container_open': {
        const { resolveOpen } = await import('./containers');
        const opened = await resolveOpen(action.player_id, action.action_data);
        if (!opened.success) {
          await db('player_actions').where({ id: action.id }).delete();
          pushToPlayer(action.player_id, 'action_failed', { error: opened.error || 'It will not open.' });
          return;
        }
        let openNextCompletes: Date | null = null;
        if ((opened.left ?? 0) > 0 && opened.timerSeconds) {
          openNextCompletes = new Date(Date.now() + opened.timerSeconds * 1000);
          await db('player_actions').where({ id: action.id }).update({
            completes_at: openNextCompletes,
            last_timer_seconds: opened.timerSeconds,
          });
        } else {
          await db('player_actions').where({ id: action.id }).delete();
        }
        const openSkill = await db('skills').where({ name: opened.skillName }).first();
        const openPs = openSkill
          ? await db('player_skills').where({ player_id: action.player_id, skill_id: openSkill.id }).first()
          : null;
        const openXpTotal = openPs ? parseInt(openPs.xp.toString()) : 0;
        const openLevel = levelFromXp(openXpTotal);
        await emitActionComplete(io, action, {
          actionType: action.action_type,
          ...(openNextCompletes ? { timerSeconds: opened.timerSeconds, nextCompletes: openNextCompletes } : {}),
          result: {
            itemName: null,
            xpAwarded: opened.xp,
            skillName: opened.skillName,
            // XP-only cards render through the message branch (§5 item 9).
            message: opened.left ? `${opened.message} ${opened.left} left to open.` : opened.message,
            drops: opened.drops ?? [],
            // One loot log source per kind of container, not the skill's.
            lootLabel: opened.lootLabel,
          },
          xpInfo: {
            totalXp: openXpTotal,
            level: openLevel,
            xpToNext: xpToNextLevel(openXpTotal),
            leveledUp: levelFromXp(Math.max(0, openXpTotal - (opened.xp || 0))) < openLevel,
            xpAtLevel: xpForLevel(openLevel),
          },
        });
        return;
      }
      case 'recipe': {
        const { resolveRecipe } = await import('./recipes');
        result = await resolveRecipe(action.player_id, parseInt(action.action_data));
        break;
      }
      default:
        logger.warn(`Unknown action type: ${action.action_type}`);
        await db('player_actions').where({ id: action.id }).delete();
        return;
    }

    // Tools used by this action wear (services/toolWear.ts), before the
    // branches below set the next timer: a bench tool that gives out slows the
    // very next lap, and a hand tool that breaks stops the action when the
    // result goes out (emitActionComplete).
    await wearToolsAfter(action, result);

    // One place to answer "has this player ever earned this before". Feeds the
    // pickup flourish now, and a future Exploration award and firsts feed later.
    let firstEver = false;
    const earnedName = (result as any)?.itemName;
    if (earnedName) {
      const first = await recordItemFirstByName(action.player_id, earnedName, action.action_type);
      firstEver = first.firstEver;
      // The first on the island to make something of a high tier (docs/chronicle-spec.md §5).
      if (first.firstInWorld && action.action_type === 'recipe') {
        const made = await db('items').where({ name: earnedName }).first('tier');
        const { noteDeed, FIRST_CRAFT_MIN_TIER } = await import('./chronicle');
        if (Number(made?.tier) >= FIRST_CRAFT_MIN_TIER) {
          noteDeed(db, { kind: 'first_craft_tier', playerId: action.player_id, subject: earnedName, data: { item: earnedName, tier: Number(made.tier) } });
        }
      }
    }

    // Handle travel
    if (action.action_type === 'traveling') {
      await db('player_actions').where({ id: action.id }).delete();

      // XP is based on the BASE travel time (stashed in action_data at start),
      // so getting faster never reduces XP per trip. Ridden or walked is fixed
      // at the start too, as the speed was (routes/travel.ts): what is worn on
      // arrival does not matter. A journey begun before that was recorded
      // holds a bare number and falls back to what is worn now.
      const { baseTime, hasMountEquipped, sea, cross } = await journeyOf(action);
      // Walked, ridden, or sailed, the journey trains Wayfaring; walking pays
      // more per trip, and a sea leg or a crossing in one's own boat pays a
      // horse's rate (services/voyages.ts). A ferry passenger is not sailing,
      // and is paid nothing (docs/sailing-spec.md §4).
      const skillName = TRAVEL_SKILL;
      const rate = cross === 'ferry' ? 0 : sea || cross === 'boat' ? SEA_XP_RATE : hasMountEquipped ? MOUNT_XP_RATE : FOOT_XP_RATE;
      const travelXp = Math.round(baseTime * rate);

      // The row is still read below for the arrival screen's level display.
      const travelSkill = await db('skills').where({ name: skillName }).first();
      if (travelXp > 0) await awardXp(action.player_id, skillName, travelXp);

      // Both travel counters were declared in April and never written to, so
      // every feat resting on them could not be earned. Filled in here, which
      // is the only place a journey actually finishes.
      //
      // baseTime is the honest yardstick: it is the untravelled time for the
      // road, so a rider and a walker cover the same distance on the same
      // route. Recording the shortened time would mean a good mount made the
      // world smaller.
      // Distance, plus which way you got there. The travel skills had no
      // counter of any kind before this, so neither could carry a feat.
      await incrementStats(action.player_id, {
        total_distance_traveled: baseTime,
        ...(cross ? {} : hasMountEquipped ? { total_journeys_mounted: 1 } : { total_journeys_on_foot: 1 }),
      });

      // Distinct arrivals, counted from the discovery table rather than a
      // running total, so walking the same road twice does not inflate it.
      if (action.location_id) {
        const key = `location:${action.location_id}`;
        const seen = await db('player_exploration')
          .where({ player_id: action.player_id, discovery_type: 'location', discovery_key: key })
          .first();
        if (!seen) {
          await db('player_exploration').insert({
            player_id: action.player_id,
            discovery_type: 'location',
            discovery_key: key,
          });
          await incrementStats(action.player_id, { total_locations_visited: 1 });
        }
      }

      // Build a result for the arrival screen (mirrors action_complete shape)
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: travelSkill?.id })
        .first();
      const destination = await db('locations').where({ id: action.location_id }).first();

      const totalXpNow = updatedSkill ? parseInt(updatedSkill.xp) : travelXp;
      const lvl = levelFromXp(totalXpNow);

      // ── Travel find-events ────────────────────────────────────────
      // Region of the destination drives the eligible event pool.
      // The destination's own island; no island, no finds.
      const destRegion = destination?.region || ''
      // Finds are for walkers: a rider covers the ground too fast to see them.
      // A Wayfinder's Amulet (docs/talar-spec.md §8) draws for every minute
      // of road walked, the unit the finds are rolled in, and raises the odds.
      const wayfinder = hasMountEquipped || sea || cross
        ? null
        : await jewelryAid(db, action.player_id, 'road', Math.max(1, Math.ceil(baseTime / 60)))
      // At sea there are no road finds: a landing searches the strandline
      // instead, and a homecoming ends the voyage (services/voyages.ts).
      const seaArrival = sea && action.location_id ? await arriveBySea(action.player_id, action.location_id, sea) : null;
      // A crossing finds nothing (§8): the islets are where things are found.
      // One in a boat of one's own wears a sailing piece, as every sea journey does.
      const crossingLines: string[] = [];
      if (cross === 'ferry') {
        crossingLines.push(`The ferry ties up at ${destination?.name ?? 'the quay'}, and you step ashore.`);
        // A passenger is not sailing (docs/sailing-spec.md §4): said, so the card's
        // missing experience reads as the rule and not a fault.
        crossingLines.push('A passenger learns nothing of the sea. A boat of your own would teach you Wayfaring.');
      }
      if (cross === 'boat') {
        crossingLines.push(`You bring your boat in under the harbor wall at ${destination?.name ?? 'the quay'}.`);
        const broke = await db.transaction(async (trx) => {
          await trx('players').where({ id: action.player_id }).forNoKeyUpdate().first('id');
          return wearSailingPieceWithin(trx, action.player_id);
        });
        if (broke) crossingLines.push(`Your ${broke} gives out at last, worn through by the sea.`);
      }
      const rolledEvents = seaArrival
        ? seaArrival.events.filter(e => e.itemName).map(e => ({ message: e.message, itemName: e.itemName as string, quantity: e.quantity }))
        : hasMountEquipped || cross
          ? []
          : await rollTravelEvents(baseTime, destRegion, lvl, wayfinder ? 1 + wayfinder.strength : 1)

      // Add any found items to inventory (mirrors the gathering inventory-add
      // pattern). A sea arrival's strandline is already in the pack.
      for (const ev of seaArrival ? [] : rolledEvents) {
        const foundItem = await db('items').where({ name: ev.itemName }).first()
        if (!foundItem) continue
        // One atomic upsert (rule 13; audit B9).
        await addItemToInventory(action.player_id, foundItem.id, ev.quantity)
      }

      // Write a persistent travel-log entry ONLY if something happened, then prune to 50
      if (rolledEvents.length > 0) {
        const fromLoc = await db('locations').where({ id: player?.current_location_id }).first()
        await db('travel_log').insert({
          player_id: action.player_id,
          from_location: fromLoc?.name || 'Unknown',
          to_location: destination?.name || 'Unknown',
          skill_name: skillName,
          events: JSON.stringify(rolledEvents),
        })

        // Keep only the newest 50 entries for this player
        const toDelete = await db('travel_log')
          .where({ player_id: action.player_id })
          .orderBy('created_at', 'desc')
          .offset(50)
          .select('id')
        if (toDelete.length > 0) {
          await db('travel_log').whereIn('id', toDelete.map(r => r.id)).delete()
        }
      }

      // Journeys in the loot log (forum, 2026-11-26: nothing from sailing showed
      // there). The log is written from emitActionComplete, which a journey
      // never reaches, so it is recorded here: Wayfaring, the strandline, a
      // Fathom Scale, and road finds on foot.
      await recordLoot(action.player_id, 'traveling', action.location_id ?? null, {
        drops: rolledEvents.map(e => ({ name: e.itemName, quantity: e.quantity })),
        skillName,
        xpAwarded: travelXp,
        label: sea ? `Sailing to ${destination?.name ?? 'sea'}`
          : cross ? `Crossing to ${destination?.name ?? 'port'}`
          : `${hasMountEquipped ? 'Riding' : 'Walking'} on ${destRegion || 'the road'}`,
      });

      // A journey of several roads goes straight on (continueRoute).
      const onward = sea || cross ? { next: null, note: null } : await continueRoute(action);
      if (onward.note) crossingLines.push(onward.note);

      pushToPlayer(action.player_id, 'travel_complete', {
        // The next road, when the journey goes on: the card stays and its timer runs.
        ...(onward.next ? { next: onward.next } : {}),
        result: {
          itemName: null,
          xpAwarded: travelXp,
          skillName,
          totalXp: totalXpNow,
          level: lvl,
          xpToNext: xpToNextLevel(totalXpNow),
          xpAtLevel: xpForLevel(lvl),
          destination: destination?.name || 'your destination',
          // A sea arrival's own words: the landing, then what the tideline gave.
          message: seaArrival && seaArrival.events.length ? seaArrival.events.map(e => e.message).join(' ')
            : crossingLines.length ? crossingLines.join(' ') : undefined,
          drops: rolledEvents.map(e => ({ name: e.itemName, quantity: e.quantity })),
          jewelry: wayfinder && rolledEvents.length ? [`Your ${wayfinder.name} kept your eyes on the verge.`] : [],
          events: rolledEvents,  // ← full event log for this walk (message + item)
        },
        // Wayfaring's level-up popup comes from awardXp's skill_xp_changed
        // push (client GameView onSkillXp), not from this card.
        xpInfo: travelSkill ? {
          skillName,
          leveledUp: false,
        } : undefined,
      });
      return;
    }

    // Handle hunting (bespoke: missed hunts still award XP + continue; arrows consume/recover)
    if (action.action_type === 'hunting') {
      const hunt = result.hunt;
      const animalId = action.action_data ? parseInt(action.action_data) : null;
      const animal = animalId ? await db('huntable_animals').where({ id: animalId }).first() : null;

      if (!animal || !hunt) {
        await db('player_actions').where({ id: action.id }).delete();
        return;
      }

      // The player is no longer where the animal lives: stop, no arrow spent.
      if (hunt.notHere) {
        await db('player_actions').where({ id: action.id }).delete();
        pushToPlayer(action.player_id, 'action_failed', {
          error: `Your hunt ended. There are no ${hunt.animalName} where you stand.`,
          info: true,
        });
        return;
      }

      // Bow was unequipped mid-loop: stop the hunt cleanly (no arrow was spent)
      if (hunt.noBow) {
        await db('player_actions').where({ id: action.id }).delete();
        pushToPlayer(action.player_id, 'action_failed', {
          error: 'Your hunt ended — you no longer have a bow equipped.',
        });
        return;
      }

      const huntingSkill = await db('skills').where({ name: 'Hunting' }).first();

      // ── Award XP (full on success, reduced on miss) ──
      await awardXp(action.player_id, 'Hunting', hunt.xp);

      // ── Consume one arrow; recover it on the roll ──
      //
      // Taken with takeItemsWithin (rule 13), locked and relative. This read
      // the stack with no lock and wrote the count back as an absolute number,
      // so arrows dropped, traded or stored in the same moment came back
      // (audit 2026-11-09, B1; the September audit's M4).
      // The arrow this shot used (services/hunting.ts bestArrow), and whether
      // any arrow of any kind is left for the next.
      let outOfArrows = false;
      if (hunt.arrowName) {
        if (!hunt.arrowRecovered) {
          const taken = await db.transaction((trx) =>
            takeItemsWithin(trx, action.player_id, [{ name: hunt.arrowName as string, quantity: 1 }]));
          if (!taken.ok) outOfArrows = true;
        }
        const { bestArrow } = await import('./hunting');
        if (!(await bestArrow(db, action.player_id))) outOfArrows = true;
      }

      // Quest progress — 'hunt' objectives count successful catches
      if (hunt.success) {
        const { updateQuestObjectiveProgress } = await import('../routes/quests');
        await updateQuestObjectiveProgress(action.player_id, 'hunt', animal.name, 1);
      }

      // ── Add drops (on success) ──
      const addedDrops: { name: string; quantity: number; notable: boolean }[] = [];
      for (const d of hunt.drops) {
        const item = await db('items').where({ name: d.itemName }).first();
        if (!item) continue;
        // One atomic upsert (rule 13; audit B9).
        await addItemToInventory(action.player_id, item.id, d.quantity);
        addedDrops.push({ name: d.itemName, quantity: d.quantity, notable: (d as any).notable });
      }

      // ── XP info for the result screen ──
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: huntingSkill?.id }).first();
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - hunt.xp;
      const currentLevel = levelFromXp(currentXp);
      const previousLevel = levelFromXp(previousXp);
      const leveledUp = currentLevel > previousLevel;
      const xpNeeded = xpToNextLevel(currentXp);
      const xpAtLevel = xpForLevel(currentLevel);

      // ── Auto-restart unless out of arrows or the animal was disabled ──
      if (!outOfArrows && animal.is_active) {
        const playerLevel = currentLevel;
        const { calculateHuntTimer, equippedBowTier } = await import('./hunting');
        const nextTimer = calculateHuntTimer(animal.base_timer, animal.min_timer, playerLevel, animal.required_level, await equippedBowTier(action.player_id));
        const nextCompletion = new Date(now.getTime() + nextTimer * 1000);

        await db('player_actions').where({ id: action.id }).update({
          completes_at: nextCompletion,
          last_timer_seconds: nextTimer,
        });

        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result: {
            itemName: null,
            huntSuccess: hunt.success,
            animalName: hunt.animalName,
            arrowRecovered: hunt.arrowRecovered,
            arrowName: hunt.arrowName,
            weakArrowLine: hunt.weakArrowLine,
            xpAwarded: hunt.xp,
            skillName: 'Hunting',
            drops: addedDrops,
          },
          nextCompletes: nextCompletion,
          timerSeconds: nextTimer,
          xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpNeeded, leveledUp, xpAtLevel },
        });
      } else {
        await db('player_actions').where({ id: action.id }).delete();
        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result: {
            itemName: null,
            huntSuccess: hunt.success,
            animalName: hunt.animalName,
            arrowRecovered: hunt.arrowRecovered,
            arrowName: hunt.arrowName,
            weakArrowLine: hunt.weakArrowLine,
            xpAwarded: hunt.xp,
            skillName: 'Hunting',
            drops: addedDrops,
            ended: outOfArrows ? 'materials' : 'unavailable',
          },
          xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpNeeded, leveledUp, xpAtLevel },
        });
      }
      return;
    }

    // Handle failed actions
    if (!result.success) {
      await db('player_actions').where({ id: action.id }).delete();
      pushToPlayer(action.player_id, 'action_failed', {
        error: result.error || 'Action failed',
      });
      return;
    }

    // Filling a gem at a rift (services/talar.ts): a cycle pours Talar and pays
    // XP; it carries on while a gem is open, and ends when the last is full or
    // the player has left the rift.
    if (action.action_type === 'talar_fill') {
      if (!result || !result.success) {
        await db('player_actions').where({ id: action.id }).delete();
        pushToPlayer(action.player_id, 'action_failed', {
          error: result?.error || 'Your filling ended.',
        });
        return;
      }

      const talarSkill = await db('skills').where({ name: 'Talar' }).first();
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: talarSkill?.id }).first();
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - (result.xpAwarded || 0);
      const currentLevel = levelFromXp(currentXp);
      const leveledUp = currentLevel > levelFromXp(previousXp);
      const xpInfo = { totalXp: currentXp, level: currentLevel, xpToNext: xpToNextLevel(currentXp), leveledUp, xpAtLevel: xpForLevel(currentLevel) };

      if (result.carryOn && result.stone) {
        // The next cycle is the tick's; the player's bar runs to the stone
        // being full (FillStone in services/talar.ts), so the row keeps that
        // time and the stone's whole length for a refresh to redraw.
        const nextCompletion = new Date(now.getTime() + (result.cycleSeconds ?? FILL_CYCLE_SECONDS) * 1000);
        const fullAt = new Date(now.getTime() + result.stone.secondsToFull * 1000);
        await db('player_actions').where({ id: action.id }).update({
          completes_at: nextCompletion,
          action_data: fullAt.toISOString(),
          last_timer_seconds: result.stone.secondsTotal,
        });
        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result,
          nextCompletes: fullAt,
          timerSeconds: result.stone.secondsToFull,
          xpInfo,
        });
      } else {
        await db('player_actions').where({ id: action.id }).delete();
        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result,
          xpInfo,
        });
      }
      return;
    }

    // Raising a guild hall (services/guildHall.ts): one piece set in per cycle,
    // Carpentry XP each time; it carries on while that material is wanted and
    // the player has more, and ends on any refusal with the reason.
    // A boat on a slip (services/boats.ts) runs the same way: 1 to 5 pieces a
    // turn, Carpentry each time, ending on any refusal with the reason.
    if (action.action_type === 'guild_build' || action.action_type === 'vessel_build') {
      if (!result || !result.success) {
        await db('player_actions').where({ id: action.id }).delete();
        pushToPlayer(action.player_id, 'action_failed', { error: result?.error || 'Your building stopped.', info: true });
        return;
      }
      const carpentry = await db('skills').where({ name: 'Carpentry' }).first();
      const row = await db('player_skills').where({ player_id: action.player_id, skill_id: carpentry?.id }).first();
      const currentXp = row ? parseInt(row.xp.toString()) : 0;
      const previousXp = currentXp - (result.xpAwarded || 0);
      const currentLevel = levelFromXp(currentXp);
      const xpInfo = { totalXp: currentXp, level: currentLevel, xpToNext: xpToNextLevel(currentXp), leveledUp: currentLevel > levelFromXp(previousXp), xpAtLevel: xpForLevel(currentLevel) };

      if (result.carryOn) {
        const nextCompletion = new Date(now.getTime() + GUILD_BUILD_SECONDS * 1000);
        await db('player_actions').where({ id: action.id }).update({ completes_at: nextCompletion, last_timer_seconds: GUILD_BUILD_SECONDS });
        await emitActionComplete(io, action, { firstEver, actionType: action.action_type, result, nextCompletes: nextCompletion, timerSeconds: GUILD_BUILD_SECONDS, xpInfo });
      } else {
        await db('player_actions').where({ id: action.id }).delete();
        await emitActionComplete(io, action, { firstEver, actionType: action.action_type, result: { ...result, ended: true }, xpInfo });
      }
      return;
    }

    // A vigil at a church (services/spells.ts): one sitting, then the spell is
    // learned or the reason it was not is told. Never repeats.
    if (action.action_type === 'spell_vigil') {
      await db('player_actions').where({ id: action.id }).delete();
      if (!result || !result.success) {
        pushToPlayer(action.player_id, 'action_failed', {
          error: result?.error || 'The vigil came to nothing.',
        });
        return;
      }
      const talarSkill = await db('skills').where({ name: 'Talar' }).first();
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: talarSkill?.id }).first();
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - (result.xpAwarded || 0);
      const currentLevel = levelFromXp(currentXp);
      const leveledUp = currentLevel > levelFromXp(previousXp);
      await emitActionComplete(io, action, {
        firstEver,
        actionType: action.action_type,
        result,
        xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpToNextLevel(currentXp), leveledUp, xpAtLevel: xpForLevel(currentLevel) },
      });
      return;
    }

    // Handle vein mining (no resource_node_id)
    if (action.action_type === 'foraging') {
      const forage = result;
      if (!forage || !forage.success) {
        await db('player_actions').where({ id: action.id }).delete();
        pushToPlayer(action.player_id, 'action_failed', {
          error: forage?.error || 'Your foraging ended.',
        });
        return;
      }

      const habitatId = action.action_data ? parseInt(action.action_data) : null;
      const habitat = habitatId ? await db('foraging_habitats').where({ id: habitatId }).first() : null;

      const foragingSkill = await db('skills').where({ name: 'Foraging' }).first();
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: foragingSkill?.id }).first();
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - (forage.xp || 0);
      const currentLevel = levelFromXp(currentXp);
      const previousLevel = levelFromXp(previousXp);
      const leveledUp = currentLevel > previousLevel;
      const xpNeeded = xpToNextLevel(currentXp);
      const xpAtLevel = xpForLevel(currentLevel);

      const resultPayload = {
        itemName: forage.itemName,
        quantity: forage.quantity,
        xpAwarded: forage.xp,
        skillName: 'Foraging',
        notable: forage.notable,
        firstDiscovery: forage.firstDiscovery,
        drops: [],
      };

      if (habitat && habitat.is_active) {
        const knifeTier = await bestToolTier(action.player_id, 'foraging_knife');
        const nextTimer = calculateForageTimer(
          habitat.base_timer, habitat.min_timer, currentLevel, habitat.required_level, knifeTier,
          await buffTimerBonus(action.player_id, 'Foraging'),
          await gloveSpeedAt(action.player_id, habitat),
        );
        const nextCompletion = new Date(now.getTime() + nextTimer * 1000);

        await db('player_actions').where({ id: action.id }).update({
          completes_at: nextCompletion,
          last_timer_seconds: nextTimer,
        });

        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result: resultPayload,
          nextCompletes: nextCompletion,
          timerSeconds: nextTimer,
          xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpNeeded, leveledUp, xpAtLevel },
        });
      } else {
        await db('player_actions').where({ id: action.id }).delete();
        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result: resultPayload,
          xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpNeeded, leveledUp, xpAtLevel },
        });
      }
      return;
    }

    // Fishing: rod casts, net hauls, and cutting bait.
    //
    // All three repeat, and all three re-validate on every cycle: a rod that got
    // unequipped, a knife put away, a species that ran out, a window that closed
    // while the player was away. Each exit branch either restarts the action or
    // deletes it. Nothing falls through still looping.
    if (
      action.action_type === 'fishing_rod'
      || action.action_type === 'fishing_net'
      || action.action_type === 'fishing_cut_bait'
    ) {
      const fish = result as any;
      if (!fish || !fish.success) {
        await db('player_actions').where({ id: action.id }).delete();
        pushToPlayer(action.player_id, 'action_failed', {
          error: fish?.error || 'Your fishing ended.',
        });
        return;
      }

      const fishingSkill = await db('skills').where({ name: 'Fishing' }).first();
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: fishingSkill?.id }).first();
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - (fish.xp || 0);
      const currentLevel = levelFromXp(currentXp);
      const previousLevel = levelFromXp(previousXp);
      const leveledUp = currentLevel > previousLevel;

      // Quest progress. A netted fish counts the same as a rodded one, so
      // Georemy's three Tiddle can be met either way.
      if (!fish.snapped && Array.isArray(fish.drops)) {
        const { updateQuestObjectiveProgress } = await import('../routes/quests');
        for (const drop of fish.drops) {
          await updateQuestObjectiveProgress(action.player_id, 'fish', drop.name, drop.quantity);
        }
      }

      // The result card's generic branch is gated on itemName, so a snap or a
      // cut (both XP-only) must carry a message or it renders nothing at all.
      const message = fish.snapped
        ? fish.message
        : fish.message
          ?? (fish.weightLb !== undefined
            ? `You land a ${fish.itemName}. It weighs ${fish.weightLb.toFixed(2)} lb.`
            : undefined);

      const resultPayload = {
        itemName: fish.itemName,
        quantity: fish.quantity,
        xpAwarded: fish.xp,
        skillName: 'Fishing',
        craftingXp: fish.craftingXp,
        xpAwards: fish.xpAwards,
        message,
        weightLb: fish.weightLb,
        newRecord: fish.newRecord,
        newHeaviest: fish.newHeaviest,
        newLightest: fish.newLightest,
        snapped: !!fish.snapped,
        salvage: !!fish.salvage,
        baitRemaining: fish.baitRemaining,
        baitCategory: fish.baitCategory,
        firstDiscovery: fish.firstDiscovery,
        drops: fish.drops ?? [],
      };

      // Can the action legitimately run again?
      let canRepeat = true;
      let nextTimer = action.last_timer_seconds || 30;

      if (action.action_type === 'fishing_cut_bait') {
        // Out of that fish? Stop cleanly rather than failing on the next cycle.
        // kind guard here too: an action queued before this was fixed would
        // otherwise keep cutting salvage on every restart.
        const speciesRow = await db('fish_species').where({ name: action.action_data, kind: 'fish' }).first();
        const item = speciesRow
          ? await db('items').where({ name: speciesRow.item_name }).first()
          : null;
        const inv = item
          ? await db('player_inventory')
            .where({ player_id: action.player_id, item_id: item.id }).first()
          : null;
        const knife = await equippedToolTier(action.player_id, 'butcher_knife');
        canRepeat = !!inv && inv.quantity > 0 && knife > 0;
        nextTimer = cutBaitTimer();
      } else if (action.action_type === 'fishing_net') {
        const tier = await equippedToolTier(action.player_id, 'fishing_net');
        canRepeat = tier > 0;
        nextTimer = netTimer(currentLevel, tier, await waterTierAt(action.location_id));
      } else {
        const tier = await equippedToolTier(action.player_id, 'fishing_rod');
        canRepeat = tier > 0;
        // Bait is re-checked every cast. When the pouch runs dry the action
        // carries on unbaited at the slower timer instead of stopping.
        const bait = action.action_data || '';
        const pouch = await getBaitPouch(action.player_id);
        const stillBaited = bait !== '' && (pouch[bait] || 0) > 0;
        const waterTier = await waterTierAt((await waterFor(action.player_id, action.location_id)).water);
        nextTimer = rodTimer(currentLevel, tier, stillBaited, waterTier);
      }

      if (canRepeat) {
        // A Fishing provision (or an all-skill one) on every cast after the first (audit 2026-11-09).
        nextTimer = await buffedSeconds(action.player_id, 'Fishing', nextTimer);
        const nextCompletion = new Date(now.getTime() + nextTimer * 1000);
        await db('player_actions').where({ id: action.id }).update({
          completes_at: nextCompletion,
          last_timer_seconds: nextTimer,
        });
        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result: resultPayload,
          nextCompletes: nextCompletion,
          timerSeconds: nextTimer,
          xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpToNextLevel(currentXp), leveledUp, xpAtLevel: xpForLevel(currentLevel) },
        });

        // No action limit here (audit L-12): action limits are a processing
        // feature (smelting, sawing, recipes; see
        // PROCESSING_ACTIONS in GameView.tsx). The net's start route never
        // stored one and the client never offered one, so the limiter block
        // that used to sit here could never run.
      } else {
        await db('player_actions').where({ id: action.id }).delete();
        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result: resultPayload,
          xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpToNextLevel(currentXp), leveledUp, xpAtLevel: xpForLevel(currentLevel) },
        });
      }
      return;
    }

    if (action.action_type === 'mining_vein') {
      const vein = await db('ore_veins').where({ id: action.action_data }).first();
      if (!vein || vein.is_depleted) {
        // Find the rock node at this location and auto-restart
        const rockNode = await db('resource_nodes')
          .where({ location_id: action.location_id, skill: 'mining' })
          .whereNull('ore_subtype')
          .first();

        if (rockNode) {
          const miningSkill = await db('skills').where({ name: 'Mining' }).first();
          const playerSkillRow = await db('player_skills')
            .where({ player_id: action.player_id, skill_id: miningSkill.id })
            .first();
          const playerLevel = levelFromXp(playerSkillRow?.xp ? parseInt(playerSkillRow.xp) : 0);

          const equipment = await db('player_equipment').where({ player_id: action.player_id }).first();
          const tool = equipment?.mainhand_item_id
            ? await db('items').where({ id: equipment.mainhand_item_id }).first()
            : null;

          // Re-read each lap rather than caching: a provision can be eaten or
          // run out mid-repeat, and the next timer should reflect that.
          const nextTimer = calculateTimer(
            rockNode.base_timer,
            rockNode.min_timer,
            playerLevel,
            rockNode.required_level,
            tool ? tool.tier : 1,
            rockNode.required_tool_tier,
            await buffTimerBonus(action.player_id, 'Mining'),
          );

          const nextCompletion = new Date(now.getTime() + nextTimer * 1000);

          await db('player_actions').where({ id: action.id }).update({
            action_type: 'mining_rock',
            resource_node_id: rockNode.id,
            action_data: null,
            completes_at: nextCompletion,
            last_timer_seconds: nextTimer,
          });

          pushToPlayer(action.player_id, 'vein_depleted', {
            oreName: vein ? (await db('items').where({ id: vein.ore_item_id }).first())?.name : 'Unknown',
          });

          pushToPlayer(action.player_id, 'action_switched', {
            newActionType: 'mining_rock',
            nodeName: rockNode.name,
            timerSeconds: nextTimer,
          });
        } else {
          await db('player_actions').where({ id: action.id }).delete();
          pushToPlayer(action.player_id, 'vein_depleted', {
            oreName: 'Unknown',
          });
        }
        return;
      }

      const miningSkill = await db('skills').where({ name: 'Mining' }).first();
      const playerSkillRow = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: miningSkill.id })
        .first();
      const playerLevel = levelFromXp(playerSkillRow?.xp ? parseInt(playerSkillRow.xp) : 0);
      const oreItem = await db('items').where({ id: vein.ore_item_id }).first()
      const oreNode = await veinNode(action.location_id, vein.ore_item_id);

      const baseTimer = oreNode?.base_timer || 28;
      const minTimer = oreNode?.min_timer || 25;
      const requiredLevel = oreNode?.required_level || 1;
      const requiredToolTier = oreNode?.required_tool_tier || 1;

      const equipment = await db('player_equipment').where({ player_id: action.player_id }).first();
      const playerTool = equipment?.mainhand_item_id
        ? await db('items').where({ id: equipment.mainhand_item_id, subtype: 'pickaxe' }).first()
        : null;

      if (!playerTool) {
        await db('player_actions').where({ id: action.id }).delete();
        pushToPlayer(action.player_id, 'action_failed', {
          error: 'You no longer have a pickaxe equipped. Mining stopped.',
        });
        return;
      }
      const playerToolTier = playerTool.tier || 1;

      const nextTimer = calculateTimer(
        baseTimer, minTimer, playerLevel, requiredLevel, playerToolTier, requiredToolTier,
        await buffTimerBonus(action.player_id, 'Mining'),
      );
      const nextCompletion = new Date(now.getTime() + nextTimer * 1000);

      await db('player_actions').where({ id: action.id }).update({
        completes_at: nextCompletion,
        last_timer_seconds: nextTimer,
      });
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: miningSkill.id })
        .first();
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - (result.xpAwarded || 0);
      const currentLevel = levelFromXp(currentXp);
      const previousLevel = levelFromXp(previousXp);
      const leveledUp = currentLevel > previousLevel;
      const xpNeeded = xpToNextLevel(currentXp);
      const xpAtLevel = xpForLevel(currentLevel)
      const updatedVein = await db('ore_veins').where({ id: action.action_data }).first();

      await emitActionComplete(io, action, {
          firstEver,
        actionType: action.action_type,
        result: {
          ...result,
          remainingQuantity: updatedVein?.remaining_quantity ?? 0,
        },
        nextCompletes: nextCompletion,
        timerSeconds: nextTimer,
        xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpNeeded, leveledUp, xpAtLevel },
      });
      return;
    }

    if (action.action_type === 'smelting') {
      // Check resources before restarting timer
      const recipe = SMELT_RECIPES[action.action_data];

      if (recipe) {
        for (const ingredient of recipe.ingredients) {
          const item = await db('items').where({ name: ingredient.name }).first();
          const inv = item ? await db('player_inventory')
            .where({ player_id: action.player_id, item_id: item.id })
            .first() : null;
          if (!inv || inv.quantity < ingredient.quantity) {
            await db('player_actions').where({ id: action.id }).delete();

            const smithingSkill2 = await db('skills').where({ name: 'Smithing' }).first();
            const lastSkill = await db('player_skills')
              .where({ player_id: action.player_id, skill_id: smithingSkill2.id })
              .first();
            const lastXp = lastSkill ? parseInt(lastSkill.xp.toString()) : 0;
            const lastLevel = levelFromXp(lastXp);
            const lastXpNeeded = xpToNextLevel(lastXp);
            const xpAtLevel = xpForLevel(lastLevel)

            await emitActionComplete(io, action, {
          firstEver,
              actionType: action.action_type,
              result,
              nextCompletes: null,
              timerSeconds: 0,
              xpInfo: { totalXp: lastXp, level: lastLevel, xpToNext: lastXpNeeded, xpAtLevel, leveledUp: false },
            });

            pushToPlayer(action.player_id, 'action_failed', {
              error: `Out of ${ingredient.name}. Smithing stopped.`,
              info: true,
            });
            return;
          }
        }
      }

      // The start route's own rule (processingTimerFor), so a repeat runs as
      // fast as the first lap.
      const timerSeconds = recipe
        ? await processingTimerFor(action.player_id, 'Smithing', recipe, !!action.using_blacksmith)
        : (action.using_blacksmith ? 90 : 45);
      const nextCompletion = new Date(now.getTime() + timerSeconds * 1000);

      await db('player_actions').where({ id: action.id }).update({
        completes_at: nextCompletion,
        last_timer_seconds: timerSeconds,
      });

      const smithingSkill = await db('skills').where({ name: 'Smithing' }).first();
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: smithingSkill.id })
        .first();
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - (result.xpAwarded || 0);
      const currentLevel = levelFromXp(currentXp);
      const previousLevel = levelFromXp(previousXp);
      const leveledUp = currentLevel > previousLevel;
      const xpNeeded = xpToNextLevel(currentXp);
      const xpAtLevel = xpForLevel(currentLevel)

      await emitActionComplete(io, action, {
          firstEver,
        actionType: action.action_type,
        result,
        nextCompletes: nextCompletion,
        timerSeconds,
        xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpNeeded, leveledUp, xpAtLevel },
      });

      // Check action limit
      if (action.action_limit && action.action_limit > 0) {
        const actionsCompleted = (action.actions_completed || 0) + 1;
        if (actionsCompleted >= action.action_limit) {
          await db('player_actions').where({ id: action.id }).delete();
          pushToPlayer(action.player_id, 'action_limit_reached', {
            message: `Action limit of ${action.action_limit} reached.`,
          });
          return;
        }
        await db('player_actions').where({ id: action.id }).update({
          actions_completed: actionsCompleted,
          last_timer_seconds: timerSeconds,
        });
      }
      return;
    }

    // Handle recipe crafts (generic recipes table; mirrors the sawing pattern)
    if (action.action_type === 'recipe') {
      const recipe = await db('recipes').where({ id: parseInt(action.action_data) }).first();
      const skillName = recipe?.skill || result.skillName || 'Crafting';

      // Moved away from the bench? Say so, rather than letting the station
      // check phrase it as a permission problem. Recipe actions record where
      // they were started, and nothing legitimately changes a player's
      // location mid-craft, so this is the honest sentence for the case.
      if (action.location_id && player.current_location_id !== action.location_id) {
        await db('player_actions').where({ id: action.id }).delete();
        pushToPlayer(action.player_id, 'action_failed', {
          error: `You left the bench, so the ${skillName.toLowerCase()} stopped.`,
          info: true,
        });
        return;
      }

      if (recipe) {
        // ONE check, the recipe service's own. This block used to carry a
        // second copy that read `input.itemName` directly. A wildcard input
        // ("2 any cooked fish") has no itemName, so `where({ name: undefined })`
        // threw "Undefined binding(s)" — AFTER the craft had already consumed
        // and paid out, and BEFORE completes_at was advanced. The row stayed
        // past-due, so the next tick crafted again, and the next, silently
        // draining a player's fish into 36 stews at one per second while the
        // client sat on a 0s timer. The action limit never applied either,
        // because that code is further down this same function.
        //
        // Liquids, wildcards and plain items all resolve correctly in
        // hasInputs. Do not reimplement it here.
        const { hasInputs } = await import('./recipes');
        const inputs = JSON.parse(recipe.inputs);
        const repeatCheck = await hasInputs(action.player_id, inputs);
        if (!repeatCheck.ok) {
          await db('player_actions').where({ id: action.id }).delete();
          const craftSkill = await db('skills').where({ name: skillName }).first();
          const lastSkill = craftSkill ? await db('player_skills')
            .where({ player_id: action.player_id, skill_id: craftSkill.id }).first() : null;
          const lastXp = lastSkill ? parseInt(lastSkill.xp.toString()) : 0;
          const lastLevel = levelFromXp(lastXp);
          await emitActionComplete(io, action, {
            firstEver,
            actionType: action.action_type,
            result,
            nextCompletes: null,
            timerSeconds: 0,
            xpInfo: { totalXp: lastXp, level: lastLevel, xpToNext: xpToNextLevel(lastXp), xpAtLevel: xpForLevel(lastLevel), leveledUp: false },
          });
          pushToPlayer(action.player_id, 'action_failed', {
            error: `${repeatCheck.error || 'Out of materials.'} ${skillName} stopped.`,
            info: true,
          });
          return;
        }
      }

      // Tools, same as inputs. The repeat loop re-checked ingredients but not
      // the bench, so unsocketing a hammer or walking away from the forge left
      // a craft running on tools the player no longer had.
      if (recipe) {
        const { checkStation } = await import('./workstations');
        const station = await checkStation(action.player_id, recipe);
        if (!station.ok) {
          await db('player_actions').where({ id: action.id }).delete();
          const craftSkill = await db('skills').where({ name: skillName }).first();
          const lastSkill = craftSkill ? await db('player_skills')
            .where({ player_id: action.player_id, skill_id: craftSkill.id }).first() : null;
          const lastXp = lastSkill ? parseInt(lastSkill.xp.toString()) : 0;
          const lastLevel = levelFromXp(lastXp);
          await emitActionComplete(io, action, {
            firstEver,
            actionType: action.action_type,
            result,
            nextCompletes: null,
            timerSeconds: 0,
            xpInfo: { totalXp: lastXp, level: lastLevel, xpToNext: xpToNextLevel(lastXp), xpAtLevel: xpForLevel(lastLevel), leveledUp: false },
          });
          pushToPlayer(action.player_id, 'action_failed', {
            error: `${station.error} ${skillName} stopped.`,
            info: true,
          });
          return;
        }
      }

      const { recipeTimerFor } = await import('./recipes');
      const timerSeconds = recipe ? await recipeTimerFor(action.player_id, recipe) : 30;
      const nextCompletion = new Date(now.getTime() + timerSeconds * 1000);

      await db('player_actions').where({ id: action.id }).update({
        completes_at: nextCompletion,
        last_timer_seconds: timerSeconds,
      });

      const recipeSkill = await db('skills').where({ name: skillName }).first();
      const updatedSkill = recipeSkill ? await db('player_skills')
        .where({ player_id: action.player_id, skill_id: recipeSkill.id }).first() : null;
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - (result.xpAwarded || 0);
      const currentLevel = levelFromXp(currentXp);
      const previousLevel = levelFromXp(previousXp);
      const leveledUp = currentLevel > previousLevel;

      await emitActionComplete(io, action, {
          firstEver,
        actionType: action.action_type,
        result,
        nextCompletes: nextCompletion,
        timerSeconds,
        xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpToNextLevel(currentXp), leveledUp, xpAtLevel: xpForLevel(currentLevel) },
      });

      if (action.action_limit && action.action_limit > 0) {
        const actionsCompleted = (action.actions_completed || 0) + 1;
        if (actionsCompleted >= action.action_limit) {
          await db('player_actions').where({ id: action.id }).delete();
          pushToPlayer(action.player_id, 'action_limit_reached', {
            message: `Action limit of ${action.action_limit} reached.`,
          });
          return;
        }
        await db('player_actions').where({ id: action.id }).update({
          actions_completed: actionsCompleted,
          last_timer_seconds: timerSeconds,
        });
      }
      return;
    }

    if (action.action_type === 'sawing') {
      const recipe = SAW_RECIPES[action.action_data];

      if (recipe) {
        for (const ingredient of recipe.ingredients) {
          const item = await db('items').where({ name: ingredient.name }).first();
          const inv = item ? await db('player_inventory')
            .where({ player_id: action.player_id, item_id: item.id })
            .first() : null;
          if (!inv || inv.quantity < ingredient.quantity) {
            await db('player_actions').where({ id: action.id }).delete();
            const carpSkill = await db('skills').where({ name: 'Carpentry' }).first();
            const lastSkill = await db('player_skills')
              .where({ player_id: action.player_id, skill_id: carpSkill.id }).first();
            const lastXp = lastSkill ? parseInt(lastSkill.xp.toString()) : 0;
            const lastLevel = levelFromXp(lastXp);
            await emitActionComplete(io, action, {
          firstEver,
              actionType: action.action_type,
              result,
              nextCompletes: null,
              timerSeconds: 0,
              xpInfo: { totalXp: lastXp, level: lastLevel, xpToNext: xpToNextLevel(lastXp), xpAtLevel: xpForLevel(lastLevel), leveledUp: false },
            });
            pushToPlayer(action.player_id, 'action_failed', {
              error: `Out of ${ingredient.name}. Carpentry stopped.`,
              info: true,
            });
            return;
          }
        }
      }

      const timerSeconds = recipe
        ? await processingTimerFor(action.player_id, 'Carpentry', recipe, !!action.using_blacksmith)
        : (action.using_blacksmith ? 70 : 35);
      const nextCompletion = new Date(now.getTime() + timerSeconds * 1000);

      await db('player_actions').where({ id: action.id }).update({
        completes_at: nextCompletion,
        last_timer_seconds: timerSeconds,
      });

      const carpentrySkill = await db('skills').where({ name: 'Carpentry' }).first();
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: carpentrySkill.id }).first();
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - (result.xpAwarded || 0);
      const currentLevel = levelFromXp(currentXp);
      const previousLevel = levelFromXp(previousXp);
      const leveledUp = currentLevel > previousLevel;

      await emitActionComplete(io, action, {
          firstEver,
        actionType: action.action_type,
        result,
        nextCompletes: nextCompletion,
        timerSeconds,
        xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpToNextLevel(currentXp), leveledUp, xpAtLevel: xpForLevel(currentLevel) },
      });

      if (action.action_limit && action.action_limit > 0) {
        const actionsCompleted = (action.actions_completed || 0) + 1;
        if (actionsCompleted >= action.action_limit) {
          await db('player_actions').where({ id: action.id }).delete();
          pushToPlayer(action.player_id, 'action_limit_reached', {
            message: `Action limit of ${action.action_limit} reached.`,
          });
          return;
        }
        await db('player_actions').where({ id: action.id }).update({
          actions_completed: actionsCompleted,
          last_timer_seconds: timerSeconds,
        });
      }
      return;
    }

    // Handle woodcutting and mining_rock (have resource_node_id)
    if (result.success && action.auto_restart) {
      const node = await db('resource_nodes').where({ id: action.resource_node_id }).first();
      if (!node) {
        await db('player_actions').where({ id: action.id }).delete();
        return;
      }

      const skillName = action.action_type === 'mining_rock' ? 'Mining' : 'Woodcutting';
      const relevantSkill = await db('skills').where({ name: skillName }).first();
      const playerSkillRow = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: relevantSkill.id })
        .first();
      const playerLevel = levelFromXp(playerSkillRow?.xp ? parseInt(playerSkillRow.xp) : 0);

      const equipment = await db('player_equipment').where({ player_id: action.player_id }).first();
      const tool = equipment?.mainhand_item_id
        ? await db('items').where({ id: equipment.mainhand_item_id }).first()
        : null;

      const nextTimer = calculateTimer(
        node.base_timer,
        node.min_timer,
        playerLevel,
        node.required_level,
        tool ? tool.tier : 1,
        node.required_tool_tier,
        // The skill this branch is actually running. It was hard-coded to
        // 'Woodcutting', so a Mining provision sped up only the first swing at
        // a rock and a Woodcutting one sped up every swing after (audit M1).
        await buffTimerBonus(action.player_id, skillName),
      );

      const nextCompletion = new Date(now.getTime() + nextTimer * 1000);
      await db('player_actions').where({ id: action.id }).update({
        completes_at: nextCompletion,
        last_timer_seconds: nextTimer,
      });
      const updatedSkill = await db('player_skills')
        .where({ player_id: action.player_id, skill_id: relevantSkill.id })
        .first();
      const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
      const previousXp = currentXp - (result.xpAwarded || 0);
      const currentLevel = levelFromXp(currentXp);
      const previousLevel = levelFromXp(previousXp);
      const leveledUp = currentLevel > previousLevel;
      const xpNeeded = xpToNextLevel(currentXp);
      const xpAtLevel = xpForLevel(currentLevel)

      await emitActionComplete(io, action, {
          firstEver,
        actionType: action.action_type,
        result,
        nextCompletes: nextCompletion,
        timerSeconds: nextTimer,
        xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpNeeded, leveledUp, xpAtLevel },
      });

    } else if (!action.auto_restart) {
      await db('player_actions').where({ id: action.id }).delete();

      if (action.action_type === 'kiln_collect' && result.success) {
        const smithingSkill = await db('skills').where({ name: 'Smithing' }).first();
        const updatedSkill = await db('player_skills')
          .where({ player_id: action.player_id, skill_id: smithingSkill.id })
          .first();
        const currentXp = updatedSkill ? parseInt(updatedSkill.xp.toString()) : 0;
        const previousXp = currentXp - (result.xpAwarded || 0);
        const currentLevel = levelFromXp(currentXp);
        const previousLevel = levelFromXp(previousXp);
        const leveledUp = currentLevel > previousLevel;
        const xpNeeded = xpToNextLevel(currentXp);
        const xpAtLevel = xpForLevel(currentLevel)

        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result,
          nextCompletes: null,
          timerSeconds: 0,
          xpInfo: { totalXp: currentXp, level: currentLevel, xpToNext: xpNeeded, leveledUp, xpAtLevel },
        });
      } else {
        await emitActionComplete(io, action, {
          firstEver,
          actionType: action.action_type,
          result,
          nextCompletes: null,
        });
      }
    }

  } catch (err) {
    logger.error(`Error processing action ${action.id}: ${err}`);

    // A throw anywhere above leaves this row with a completes_at in the past,
    // and the tick picks up every past-due row a second later. The payout has
    // usually already happened by then, so the bug does not merely fail — it
    // repeats, once per tick, until the player's materials are gone. That is
    // exactly what the Fish Stew wildcard crash did.
    //
    // So a failed action stops. The player is told, and loses at most the one
    // cycle in flight rather than an inventory.
    try {
      await db('player_actions').where({ id: action.id }).delete();
      pushToPlayer(action.player_id, 'action_failed', {
        error: 'Something went wrong with that action, so it has been stopped.',
        info: true,
      });
    } catch (cleanupErr) {
      logger.error(`Could not stop failed action ${action.id}: ${cleanupErr}`);
    }
  }
}