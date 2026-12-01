import db from '../db'
import { logger } from '../lib/logger'
import { removeItemFromInventoryWithin, notifyInventoryChanged } from './inventory'
import { SERVER_ERROR } from '../lib/serviceResult'
import { roundTimerBonus } from './rounds'

// ── Buffs ─────────────────────────────────────────────────────────
//
// One active buff per player. Small effect, long duration: something you top up
// between sessions rather than juggle during one.
//
// Every consumer goes through the four helpers at the bottom. They all fall back
// to no effect when nothing is active, so a caller that forgets to check still
// behaves correctly rather than throwing.

export const EFFECTS = {
    /**
     * PERCENT off an action timer, rounded up, so it is never less than a
     * second.
     *
     * Was a flat second, which sounded even and was not: a second off a 20s
     * chop is five percent, and off a 300s craft it is a third of one. The
     * short actions got a real buff and the long ones got nothing.
     *
     * Rounding up is what keeps it honest at the small end. One percent of 20
     * seconds is a fifth of a second, which would round away to nothing, so it
     * becomes a full second instead. At 101 seconds it is two.
     */
    TIMER: 'timer',
    /**
     * PERCENT INCREASE to a drop chance, not percentage points.
     *
     * Points would warp rare drops out of shape: +1.5 points turns a 1-in-650
     * wild hive into 1 in 60. A multiplier is worth the same proportionally
     * whether the drop is common or the rarest thing in the game.
     */
    RARE: 'rare',
    /** Percent chance an action yields twice. */
    DOUBLE: 'double',
    /** Percent off travel time. Larger than the others: travel is fully active. */
    TRAVEL: 'travel',
} as const

export interface ActiveBuff {
    sourceItem: string
    effectType: string
    skill: string | null
    magnitude: number
    expiresAt: Date
    secondsLeft: number
}

/**
 * The player's live buff, or null.
 *
 * Expired rows are deleted on read rather than swept by a job. A buff is only
 * ever consulted when the player acts, so the row that matters is always the
 * one being looked at, and a cron to tidy the rest would be work for nobody.
 */
export async function activeBuff(playerId: number): Promise<ActiveBuff | null> {
    const row = await db('player_buffs').where({ player_id: playerId }).first()
    if (!row) return null

    const expires = new Date(row.expires_at)
    if (expires.getTime() <= Date.now()) {
        await db('player_buffs').where({ id: row.id }).delete()
        return null
    }

    return {
        sourceItem: row.source_item,
        effectType: row.effect_type,
        skill: row.skill,
        magnitude: Number(row.magnitude),
        expiresAt: expires,
        secondsLeft: Math.round((expires.getTime() - Date.now()) / 1000),
    }
}

/**
 * The live provision's second effects, read from its own item row
 * (migration 20261201250000): whether it spares its skill's tools, and its
 * bonus. Null with no provision running.
 */
export async function provisionExtras(playerId: number): Promise<{
    sourceItem: string; skill: string | null; sparesTools: boolean; bonus: string | null; bonusMagnitude: number;
} | null> {
    const buff = await activeBuff(playerId)
    if (!buff) return null
    const item = await db('items').where({ name: buff.sourceItem }).first('buff_spares_tools', 'buff_bonus', 'buff_bonus_magnitude')
    if (!item) return null
    return {
        sourceItem: buff.sourceItem, skill: buff.skill,
        sparesTools: !!item.buff_spares_tools, bonus: item.buff_bonus ?? null, bonusMagnitude: Number(item.buff_bonus_magnitude ?? 0),
    }
}

/** The provision running that keeps this skill's tools from wear, or null. */
export async function provisionSparingTools(playerId: number, skill: string | null | undefined): Promise<string | null> {
    if (!skill) return null
    const x = await provisionExtras(playerId)
    return x?.sparesTools && x.skill && x.skill.toLowerCase() === skill.toLowerCase() ? x.sourceItem : null
}

/** The running provision's bonus of this kind ('arrow_recovery', 'seed_return', 'coin_luck'), or null. */
export async function provisionBonus(playerId: number, key: string): Promise<{ sourceItem: string; magnitude: number } | null> {
    const x = await provisionExtras(playerId)
    return x && x.bonus === key && x.bonusMagnitude > 0 ? { sourceItem: x.sourceItem, magnitude: x.bonusMagnitude } : null
}

/** Does the live buff apply to this skill? A null skill on the buff means all. */
function appliesTo(buff: ActiveBuff | null, effect: string, skill?: string): boolean {
    if (!buff || buff.effectType !== effect) return false
    if (!buff.skill) return true
    if (!skill) return false
    return buff.skill.toLowerCase() === skill.toLowerCase()
}

/**
 * Eat a buff dish.
 *
 * Replaces whatever was running, deliberately: one at a time is what makes
 * choosing a trade to favour cost anything. The old buff is not refunded or
 * banked, and the player is told what they displaced.
 */
export async function applyBuffFromItem(
    playerId: number,
    itemName: string,
): Promise<{ ok: boolean; error?: string; replaced?: string; secondsLeft?: number }> {
    try {
        const item = await db('items').where({ name: itemName }).first()
        if (!item) return { ok: false, error: 'Unknown item.' }
        if (!item.buff_effect || !item.buff_seconds) {
            return { ok: false, error: `A ${itemName.toLowerCase()} does nothing but fill you up.` }
        }

        const previous = await activeBuff(playerId)

        await db.transaction(async trx => {
            const taken = await removeItemFromInventoryWithin(trx, playerId, item.id, 1)
            if (!taken) throw new Error('NONE')

            const expiresAt = new Date(Date.now() + item.buff_seconds * 1000)
            await trx('player_buffs')
                .insert({
                    player_id: playerId,
                    source_item: item.name,
                    effect_type: item.buff_effect,
                    skill: item.buff_skill ?? null,
                    magnitude: item.buff_magnitude ?? 0,
                    expires_at: expiresAt,
                })
                .onConflict('player_id')
                .merge(['source_item', 'effect_type', 'skill', 'magnitude', 'expires_at', 'created_at'])
        })

        notifyInventoryChanged(playerId)
        return {
            ok: true,
            // Reported even when it is the same dish. Eating a second Miner's
            // Pasty restarts the four hours, it does not add to them, and a
            // player topping one up needs to know that rather than assume the
            // timer stacked.
            replaced: previous ? previous.sourceItem : undefined,
            secondsLeft: item.buff_seconds,
        }
    } catch (err: any) {
        if (String(err?.message) === 'NONE') {
            return { ok: false, error: `You have no ${itemName.toLowerCase()}.` }
        }
        logger.error(`applyBuffFromItem error: ${err}`)
        return { ok: false, error: SERVER_ERROR }
    }
}

// ── What the rest of the game asks ────────────────────────────────

/** Percent off an action timer. See EFFECTS.TIMER. */
export async function buffTimerBonus(playerId: number, skill?: string): Promise<number> {
    const buff = await activeBuff(playerId)
    const own = appliesTo(buff, EFFECTS.TIMER, skill) ? buff!.magnitude : 0
    // A round at the tavern runs beside a provision, never instead of one
    // (services/rounds.ts), and speeds every skill.
    return own + await roundTimerBonus(playerId)
}

/**
 * Seconds to take off a timer, given the buff percentage.
 *
 * One place, so the recipe bench and the resource nodes cannot drift apart.
 * Rounded UP, never below one second when a buff is running at all.
 */
/**
 * An action's seconds with the player's provision taken off, for the skill the
 * action pays. Fishing, farming and husbandry never asked, so the Fisherman's
 * Stew, the Ploughman's Lunch and the Drover's Pottage did nothing at all, and
 * the all-skill tisanes skipped those skills (audit 2026-11-09). Never below a
 * second, and always at least a second off while a matching buff is on.
 */
export async function buffedSeconds(playerId: number, skill: string, seconds: number): Promise<number> {
    const pct = await buffTimerBonus(playerId, skill)
    if (pct <= 0) return seconds
    return Math.max(1, seconds - timerCut(seconds, pct))
}

/**
 * Whether this action's main yield comes twice: the provision's name when a
 * double-yield buff for this skill (or for every skill) fires, else null. The
 * caller adds the second one and says so on the card. The buff used to reach
 * only the rare bonus drops (rollSecondaryDrops), never the log, the ore, the
 * forage find or the hunt itself, so the Poacher's Supper did nothing and the
 * Lavender Tisane never doubled anything a player was watching for (audit
 * 2026-11-09). Bonus drops still double as before.
 */
export async function doubleYield(playerId: number, skill: string): Promise<string | null> {
    const buff = await activeBuff(playerId)
    if (!appliesTo(buff, EFFECTS.DOUBLE, skill)) return null
    return Math.random() * 100 < buff!.magnitude ? buff!.sourceItem : null
}

/** The line a provision puts on the result card when it doubled a yield. */
export function doubledLine(source: string, what: string): string {
    return `Your ${source} doubled it: a second ${what}.`
}

/** The skill a farm, pen or shop action pays: building is Carpentry (CLAUDE.md §2 Property). */
export function skillForWork(actionType: string, otherwise: string): string {
    return /(_establish|_upgrade|_build_plot|_build_pen|_demolish_pen)$/.test(actionType) ? 'Carpentry' : otherwise
}

export function timerCut(seconds: number, percent: number): number {
    if (percent <= 0 || seconds <= 0) return 0
    return Math.max(1, Math.ceil(seconds * percent / 100))
}

/** Percent increase to a drop chance. See EFFECTS.RARE. */
export async function buffRareBonus(playerId: number, skill?: string): Promise<number> {
    const buff = await activeBuff(playerId)
    return appliesTo(buff, EFFECTS.RARE, skill) ? buff!.magnitude : 0
}

/** Percent chance this action yields twice. */
export async function buffDoubleChance(playerId: number, skill?: string): Promise<number> {
    const buff = await activeBuff(playerId)
    return appliesTo(buff, EFFECTS.DOUBLE, skill) ? buff!.magnitude : 0
}

/** Percent off travel time. */
export async function buffTravelBonus(playerId: number): Promise<number> {
    const buff = await activeBuff(playerId)
    return appliesTo(buff, EFFECTS.TRAVEL) ? buff!.magnitude : 0
}
