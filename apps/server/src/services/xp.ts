import type { Knex } from 'knex';
import db from '../db';
import { logger } from '../lib/logger';
import { pushToPlayerAfterCommit } from '../lib/realtime';
import { incrementStats } from './stats';
import { applyEventBonus } from './worldEvents';
import { guildCompanionBonus, noteGuildXp } from './guildCompanions';
import { afterCommit } from '../lib/afterCommit';
import { noteDeed, LEVEL_MILESTONES, TOTAL_LEVEL_STEP } from './chronicle';
import { activeXpPerHour } from '../lib/xpRates';
import { raiseAlert } from './staffAlerts';
import { offerTip } from './tips';
import { CARPENTRY_REQ as TALLY_CARPENTRY } from './tally';

// XP curve — one formula, no branches. Derivation + rate ladder: docs/xp-rebalance.md
//
// xpPerLevel(i) = round(XP_SCALE * (i + LEVEL_SHIFT)^3 * RATE_GROWTH^(i-1))
//   - the (i+30)^3 term carries pacing: early levels quick but not instant
//   - RATE_GROWTH mirrors the content ladder (earn rates x1.33 per 12 levels),
//     so time-per-level always rises, dipping ~13-18% at each tier unlock
//
// Validated milestones (optimal play, full content ladder, stepwise sim):
//   Level 2  → ~1.1 hr      Level 25  → ~83 hr
//   Level 50 → ~407 hr      Level 100 → ~2,907 hr  (~1 yr @ 8 h/day)
//   xpForLevel(50) = 1,816,585    xpForLevel(100) = 35,538,537
//
// Raw XP is always stored. Level is calculated dynamically.
// Adjusting this formula never requires a database migration.

const XP_SCALE = 0.081;                     // calibrates the journey to ~2,920 optimal hours
const LEVEL_SHIFT = 30;                     // pacing shape: keeps early levels from being instant
const RATE_GROWTH = Math.pow(1.33, 1 / 12); // ladder growth: content earn rate x1.33 per 12 levels

export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  let total = 0;
  for (let i = 1; i < level; i++) {
    total += Math.round(XP_SCALE * Math.pow(i + LEVEL_SHIFT, 3) * Math.pow(RATE_GROWTH, i - 1));
  }
  return total;
}

export function levelFromXp(xp: number): number {
  let level = 1;
  while (xpForLevel(level + 1) <= xp) {
    level++;
  }
  return level;
}

/**
 * A player's level in a skill, by name. 1 when the skill or their row is
 * missing (rows ARE missing for skills added after a player registered).
 */
export async function playerSkillLevel(
  playerId: number,
  skillName: string,
  x: Knex | Knex.Transaction = db,
): Promise<number> {
  const row = await x('player_skills as ps')
    .join('skills as s', 's.id', 'ps.skill_id')
    .where({ 'ps.player_id': playerId, 's.name': skillName })
    .first('ps.xp');
  return row ? levelFromXp(Number(row.xp)) : 1;
}

export function xpToNextLevel(xp: number): number {
  const currentLevel = levelFromXp(xp);
  return xpForLevel(currentLevel + 1) - xp;
}

export function xpProgressInLevel(xp: number): number {
  const currentLevel = levelFromXp(xp);
  const xpAtCurrentLevel = xpForLevel(currentLevel);
  const xpAtNextLevel = xpForLevel(currentLevel + 1);
  return Math.floor(((xp - xpAtCurrentLevel) / (xpAtNextLevel - xpAtCurrentLevel)) * 100);
}

/**
 * skill_id → name, cached in process.
 *
 * The skills table is thirteen static rows, and half the call sites below pass
 * an id because they already looked the row up. The live feat panel needs the
 * NAME, since that is what a skill feat stores as its criterion. Querying per
 * award would put a round trip on the hot path to re-read something that never
 * changes, so it is read once and kept.
 */
const skillNames = new Map<number, string>();

async function skillNameById(id: number, x: Knex | Knex.Transaction): Promise<string | null> {
    const cached = skillNames.get(id);
    if (cached) return cached;
    const row = await x('skills').where({ id }).first();
    if (!row) return null;
    skillNames.set(id, row.name);
    return row.name;
}

// ---------------------------------------------------------------------------
// The one way XP is awarded
// ---------------------------------------------------------------------------
//
// Everything above is pure math. This is the only function in the codebase that
// writes to player_skills, and every skill goes through it.
//
// It exists because `.where(...).increment('xp', n)` on a row that does not
// exist updates nothing, reports no error, and returns 0. The action still
// completes, the item still lands in the inventory, the result card still
// renders, and the XP goes nowhere. Registration seeds a row for every skill
// that exists AT SIGNUP, so any skill added later is missing a row for every
// older account: Hunting, Agility and Equitation never got a backfill, and
// Carpentry only got one because someone noticed.
//
// Sixteen call sites did the bare increment and eight more carried their own
// copy of the upsert, which is eight chances to write the fifth copy slightly
// wrong. One upsert, one place to fix.
//
// `onConflict().merge()` makes this a single statement, so two actions
// finishing in the same tick cannot read-then-write over each other, and it
// works identically inside a transaction. `returning` hands back the new total
// from that same statement, which is what makes the live push below free.
export interface AwardXpOptions {
    /**
     * How many things this award paid for: a Harvest All over 20 plots is 20.
     * A world event takes that many units from its pool, and when fewer are
     * left, only that share of the award is raised. Default 1.
     */
    units?: number
    /**
     * False for XP that is not earned by an action: a juvenile's growing-up
     * XP is paid when the pen is next looked at, for weeks of time passing,
     * and time passing is never what an event rewards.
     */
    eventBonus?: boolean
    /**
     * False for XP given rather than worked for this hour: a quest's reward,
     * or staff granting it. It still lands; it is left out of xp_hourly, so it
     * never reads as an impossible rate.
     */
    countsForRate?: boolean
    /**
     * Staff granting XP (routes/admin.ts grant-xp): no event or guild bonus,
     * not in xp_hourly, and not in lifetime XP earned, which is a measure of
     * work done (the wipe's Alpha Pioneer line reads it).
     */
    staffGrant?: boolean
}

/**
 * An hour's XP in one skill above this many times the best a skill pays at
 * the player's level is raised to staff (services/staffAlerts.ts). The best
 * rates run about 1.8 times the band (finished goods), and a world event or a
 * harvest of many fields can lift an hour further, so three is a line real
 * play does not cross.
 */
export const IMPOSSIBLE_XP_FACTOR = 3;

export async function awardXp(
    playerId: number,
    skill: string | number,
    amount: number,
    x: Knex | Knex.Transaction = db,
    opts: AwardXpOptions = {},
): Promise<void> {
    if (!Number.isFinite(amount) || amount <= 0) return;
    let xp = Math.round(amount);

    let skillId: number;
    let skillName: string | null;
    if (typeof skill === 'number') {
        skillId = skill;
        skillName = await skillNameById(skill, x);
    } else {
        const row = await x('skills').where({ name: skill }).first();
        if (!row) {
            // The action has already happened and the payout is already in the
            // player's hands, so throwing here would lose the whole result to
            // roll back one number. Loud in the log, silent to the player.
            logger.error(`awardXp: no skill named "${skill}" — ${xp} XP not awarded to player ${playerId}`);
            return;
        }
        skillId = row.id;
        skillName = row.name;
        skillNames.set(row.id, row.name);
    }

    // A live world event for this skill where the player stands raises it
    // (services/worldEvents.ts). Here, in the one XP writer, so every skill is
    // covered and none can forget to ask.
    const bonuses = opts.eventBonus !== false && !opts.staffGrant;
    if (skillName && bonuses) xp = await applyEventBonus(playerId, skillName, xp, x, opts.units ?? 1);

    // Working beside a guildmate (services/guildCompanions.ts): 1%, exact on
    // average. Not for time passing, which no one does beside anyone.
    if (skillName && bonuses) {
        const extra = await guildCompanionBonus(playerId, xp, x);
        if (extra > 0) {
            xp += extra;
            const name = skillName;
            afterCommit(x, () => noteGuildXp(playerId, name, extra));
        }
    }

    const [row] = await x('player_skills')
        .insert({ player_id: playerId, skill_id: skillId, xp })
        .onConflict(['player_id', 'skill_id'])
        .merge({ xp: x.raw('player_skills.xp + excluded.xp') })
        .returning('xp');

    const total = Number(row?.xp ?? xp);

    // Lifetime XP earned, counted HERE for the same reason the award itself is.
    //
    // It was a key each service had to remember to pass to incrementStats, and
    // several never did: travel, quest rewards, exploration discoveries, the
    // kiln, trapping, and every woodcutting chop after a node's first. So the
    // counter drifted below the sum of the player's skills, and "The Million"
    // sat still while the Skills page climbed past it. Anything that awards XP
    // comes through this function, so anything that awards XP now counts.
    if (!opts.staffGrant) await incrementStats(playerId, { total_xp_earned: xp }, x);

    // This hour's XP in this skill (xp_hourly), and the impossible-rate check
    // (docs/anti-cheat-plan.md). Kept EVIDENCE_DAYS.xp_hourly days.
    if (opts.countsForRate !== false && !opts.staffGrant) {
        const [hour] = await x('xp_hourly')
            .insert({ player_id: playerId, skill_id: skillId, hour: x.raw(`date_trunc('hour', now())`), xp })
            .onConflict(['player_id', 'skill_id', 'hour'])
            .merge({ xp: x.raw('xp_hourly.xp + excluded.xp') })
            .returning(['xp', 'hour']);
        const level = levelFromXp(total);
        const ceiling = activeXpPerHour(level) * IMPOSSIBLE_XP_FACTOR;
        if (Number(hour?.xp) > ceiling) {
            const hourXp = Number(hour.xp);
            const at = new Date(hour.hour).toISOString().slice(0, 13);
            const name = skillName ?? `skill ${skillId}`;
            afterCommit(x, () => raiseAlert('impossible_xp', `${playerId}:${skillId}:${at}`,
                `${hourXp.toLocaleString()} ${name} XP in one hour, at level ${level}: over ${IMPOSSIBLE_XP_FACTOR} times the most the skill pays (${Math.round(activeXpPerHour(level)).toLocaleString()} an hour).`,
                { playerId, detail: { skill: name, hourXp, level, hour: at } }));
        }
    }

    if (!skillName) return;

    // The level BEFORE this award, derived rather than re-read: the award is
    // the only thing that changed the total.
    const leveledUp = levelFromXp(total - xp) < levelFromXp(total);
    // The Chronicle (services/chronicle.ts): milestone levels, mastery and total
    // level marks. Here, in the one XP writer, so a level from a fight, a quest
    // or a pen is noted as surely as one from the tick. After commit, never in
    // the award's transaction.
    if (leveledUp) {
        const before = levelFromXp(total - xp);
        const after = levelFromXp(total);
        const name = skillName;
        afterCommit(x, () => noteLevelDeeds(playerId, name, before, after));
        afterCommit(x, () => levelTips(playerId, name, before, after));
    }
    // The first Talar of one's own: where spells are learned (services/tips.ts).
    if (skillName === 'Talar') afterCommit(x, () => offerTip(playerId, 'first_talar'));
    pushToPlayerAfterCommit(x, playerId, 'skill_xp_changed', {
        skillName,
        xp: total,
        level: levelFromXp(total),
        // What the next level still wants, for the session tracker (client lib/sessionXp.ts).
        toNext: xpToNextLevel(total),
        delta: xp,
        leveledUp,
    });
}

/**
 * One-time tips a level-up may bring (services/tips.ts): the first second tier
 * of any skill with tiers of work (not combat's, not Wayfaring), and the
 * Carpentry level that builds tally boards.
 */
async function levelTips(playerId: number, skill: string, before: number, after: number): Promise<void> {
    if (skill === 'Carpentry' && before < TALLY_CARPENTRY && after >= TALLY_CARPENTRY) void offerTip(playerId, 'tally_boards');
    if (before < 13 && after >= 13 && skill !== 'Wayfaring') {
        const row = await db('skills').where({ name: skill }).first('type');
        if (row && row.type !== 'combat') void offerTip(playerId, 'tier_two', { skill });
    }
}

/**
 * The Chronicle's level deeds for one level-up (docs/chronicle-spec.md §5).
 * A jump across several levels is told once, at the highest mark it crossed.
 * Runs after commit on the plain connection; never throws.
 */
async function noteLevelDeeds(playerId: number, skillName: string, before: number, after: number): Promise<void> {
    try {
        if (before < 100 && after >= 100) {
            noteDeed(db, { kind: 'level_max', playerId, subject: skillName, data: { skill: skillName, level: 100 } });
        } else {
            const crossed = LEVEL_MILESTONES.filter(m => before < m && after >= m);
            if (crossed.length) {
                const level = crossed[crossed.length - 1];
                noteDeed(db, { kind: 'level_milestone', playerId, subject: skillName, data: { skill: skillName, level } });
            }
        }
        // Total level: the same count the Feats tab uses (counted skills only).
        const rows = await db('player_skills as ps')
            .join('skills as s', 's.id', 'ps.skill_id')
            .where('ps.player_id', playerId)
            .where('s.is_active', true)
            .where('s.is_implemented', true)
            .select('ps.xp as xp');
        const totalAfter = rows.reduce((n: number, r: any) => n + levelFromXp(Number(r.xp) || 0), 0);
        const totalBefore = totalAfter - (after - before);
        const markAfter = Math.floor(totalAfter / TOTAL_LEVEL_STEP);
        if (markAfter > Math.floor(totalBefore / TOTAL_LEVEL_STEP) && markAfter > 0) {
            noteDeed(db, { kind: 'total_level_mark', playerId, data: { total: markAfter * TOTAL_LEVEL_STEP } });
        }
    } catch (err) {
        logger.warn(`chronicle: level deeds for player ${playerId} failed: ${err}`);
    }
}

/**
 * Raw XP to everything a skill row shows.
 *
 * routes/player.ts had two copies of this: the player's own skills computed
 * level, xpToNext and progress, while the profile route computed only level, so
 * another player's skills could not show the same tooltip. One function, both
 * callers, and adding a field means adding it once.
 */
export function skillProgress(xp: number): {
    level: number
    xpToNext: number
    progress: number
    xpIntoLevel: number
    xpLevelSpan: number
} {
    const level = levelFromXp(xp);
    const base = xpForLevel(level);
    return {
        level,
        xpToNext: xpToNextLevel(xp),
        progress: xpProgressInLevel(xp),
        xpIntoLevel: xp - base,
        xpLevelSpan: xpForLevel(level + 1) - base,
    };
}

/**
 * Which skills count toward a player's total level and total XP.
 *
 * The one rule, in one place. Three surfaces answered this differently: the
 * Skills tab filtered on `is_implemented`, while the Feats snapshot joined
 * player_skills to skills without the filter and the Highscores total query
 * never joined skills at all. Anything banked in an unshipped skill therefore
 * counted on two screens and not the third, which is why a player read 315 on
 * Feats and Highscores and 306 on Skills and reasonably asked which was real.
 *
 * Unshipped means unshipped: XP banked against a skill nobody can train yet is
 * not a level anyone has earned.
 */
export async function countedSkillIds(x: Knex | Knex.Transaction = db): Promise<Set<number>> {
    const rows = await x('skills')
        .where({ is_active: true, is_implemented: true })
        .select('id');
    return new Set(rows.map((r: any) => Number(r.id)));
}

/**
 * How much a task far below the player still teaches them.
 *
 * In full until the task's required level is TAPER_GRACE_LEVELS below the
 * player, then in proportion to the gap. A level 7 crop at Farming 57 teaches
 * (7 + 15) / 57 = 39% of its XP; at Farming 22 it teaches in full.
 *
 * Shared by the passive skills, because they share the problem it solves. Each
 * pays per unit processed — a seed, a young animal, a day's feed — and each has
 * capacity that grows faster than the XP band: plots multiply twenty-fold from
 * Farming 1 to 57, pens twelve-fold, while the band grows about four. Left
 * alone, a full farm of an early crop or a full paddock of an early animal
 * outruns the band late on. With the taper it cannot, and a player who has
 * outgrown what they are working is told so plainly — which is the signal for
 * the next crop or animal on the ladder, not a wall.
 *
 * Deliberately not a cap. Nothing is taken away, and more fields or pens are
 * always more XP; it is the ordinary MMO rule that easy work teaches less.
 */
export const TAPER_GRACE_LEVELS = 15;

export function levelTaper(requiredLevel: number, level: number): number {
    return Math.min(1, (Math.max(1, requiredLevel) + TAPER_GRACE_LEVELS) / Math.max(1, level));
}

export function xpTableSummary(): { level: number; totalXp: number }[] {
  const summary = [];
  for (const level of [1, 5, 10, 12, 25, 50, 75, 100, 110, 120]) {
    summary.push({ level, totalXp: xpForLevel(level) });
  }
  return summary;
}
/**
 * Staff setting or granting XP (routes/admin.ts grant-xp; Nathan, 2026-11-30):
 * 'add' adds `value` XP (negative takes it away, never below 0), 'setLevel'
 * puts the skill at the start of a level, up or down. Up goes through awardXp
 * as a staff grant (no bonuses, not counted as work); down is the one other
 * write to player_skills, here in the XP module, relative and under a lock.
 * Run inside the transaction that logs it.
 */
export async function staffSetXpWithin(
    trx: Knex.Transaction,
    playerId: number,
    skillId: number,
    mode: 'add' | 'setLevel',
    value: number,
): Promise<{ xp: number; level: number }> {
    await trx('player_skills').insert({ player_id: playerId, skill_id: skillId, xp: 0 }).onConflict(['player_id', 'skill_id']).ignore();
    const row = await trx('player_skills').where({ player_id: playerId, skill_id: skillId }).forUpdate().first('xp');
    const current = Number(row?.xp ?? 0);
    const target = mode === 'setLevel' ? xpForLevel(value) : Math.max(0, current + value);
    const delta = target - current;
    if (delta > 0) {
        await awardXp(playerId, skillId, delta, trx, { staffGrant: true });
    } else if (delta < 0) {
        await trx('player_skills').where({ player_id: playerId, skill_id: skillId })
            .update({ xp: trx.raw('greatest(0, xp + ?)', [delta]) });
        const skillName = await skillNameById(skillId, trx);
        pushToPlayerAfterCommit(trx, playerId, 'skill_xp_changed', {
            skillName, xp: target, level: levelFromXp(target), toNext: xpToNextLevel(target), delta, leveledUp: false,
        });
    }
    return { xp: target, level: levelFromXp(target) };
}
