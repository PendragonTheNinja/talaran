import db from '../db'
import { levelFromXp } from './xp'

import { buffTravelBonus } from './buffs'

// ── The travel curve ────────────────────────────────────────────────────────
// Every mode approaches a floor asymptotically rather than subtracting a flat
// share of base per level:
//
//     fraction(level) = floor + (start - floor) * rate^level
//
// Nothing can cross its floor, so there is no clamp to collide with. The old
// model subtracted Agility/Equitation levels straight off base and then clamped
// at 10%, which meant a maxed runner hit the clamp with no mount at all and
// every mount tier above the third was invisible. Here the mount decides where
// you end up and Wayfaring decides how fast you get there, so both stay
// legible for the whole game.
//
// One skill, Wayfaring, drives both curves (Nathan, 2026-10-16). It replaced
// Agility (on foot) and Equitation (mounted), so a player no longer has to pick
// one way of travelling to train. Walking pays more XP per trip and finds
// things on the road; riding gets there sooner.
//
// Deliberately unbounded above level 100: skills level past the cap, and this
// keeps paying (ever less) instead of flattening to nothing.
//
// On foot  → start 1.00, floor FOOT_FLOOR, tuned so Wayfaring 100 lands on
//            FOOT_AT_100. Gear closes a share of whatever gap is left.
// Mounted  → start and floor are per-mount columns (travel_speed_modifier and
//            travel_floor); Wayfaring closes the gap between them.

export const FOOT_START = 1.0
export const FOOT_FLOOR = 0.10              // asymptote on foot; approached, never reached
export const FOOT_AT_100 = 0.30             // where Wayfaring 100 lands on foot
export const MOUNT_GAP_LEFT_AT_100 = 0.03   // Wayfaring 100 closes 97% of a mount's gap
export const DEFAULT_MOUNT_FLOOR = 0.40     // for a mount row with no travel_floor set
export const MIN_TRAVEL_SECONDS = 1         // a 5s hop must not round to nothing

export const FOOT_RATE = Math.pow((FOOT_AT_100 - FOOT_FLOOR) / (FOOT_START - FOOT_FLOOR), 1 / 100)
export const MOUNT_RATE = Math.pow(MOUNT_GAP_LEFT_AT_100, 1 / 100)

/** The skill every journey over land trains, walked or ridden. */
export const TRAVEL_SKILL = 'Wayfaring'

// XP per second of the road's base time. Walking pays more per trip.
export const FOOT_XP_RATE = 0.7
export const MOUNT_XP_RATE = 0.45

/** floor + (start - floor) * rate^level */
function approach(start: number, floor: number, rate: number, level: number): number {
    return floor + (start - floor) * Math.pow(rate, level)
}

async function skillLevel(playerId: number, skillName: string): Promise<number> {
    const skill = await db('skills').where({ name: skillName }).first()
    if (!skill) return 1
    const ps = await db('player_skills').where({ player_id: playerId, skill_id: skill.id }).first()
    return ps ? levelFromXp(parseInt(ps.xp)) : 1
}

/**
 * Computes the actual travel time for a trip, given the player's mount/gear/levels.
 * On foot  → Wayfaring level, then staff/boots close a share of the remaining gap.
 * Mounted  → the mount's start/floor pair, closed by Wayfaring level.
 * XP (awarded elsewhere) is always based on baseTime, never this reduced value.
 */
export async function computeTravelTime(playerId: number, baseTime: number): Promise<{
    travelTime: number
    mounted: boolean
}> {
    const equipment = await db('player_equipment').where({ player_id: playerId }).first()
    const mountId = equipment?.mount_item_id
    const mounted = mountId !== null && mountId !== undefined

    // A mount may declare a fixed travel time, which bypasses the curve entirely.
    // Only the Admin Horse uses this.
    if (mounted) {
        const override = await db('items')
            .where({ id: mountId })
            .select('travel_time_override')
            .first()
        if (override?.travel_time_override !== null && override?.travel_time_override !== undefined) {
            return { travelTime: override.travel_time_override, mounted: true }
        }
    }

    let fraction: number
    const level = await skillLevel(playerId, TRAVEL_SKILL)

    if (mounted) {
        const mount = await db('items').where({ id: mountId }).first()
        // pg hands back numeric columns as strings; coerce before any arithmetic.
        const floor = mount?.travel_floor !== null && mount?.travel_floor !== undefined
            ? Number(mount.travel_floor)
            : DEFAULT_MOUNT_FLOOR
        const start = mount?.travel_speed_modifier !== null && mount?.travel_speed_modifier !== undefined
            ? Number(mount.travel_speed_modifier)
            : 1.0
        fraction = approach(Math.max(start, floor), floor, MOUNT_RATE, level)
    } else {
        fraction = approach(FOOT_START, FOOT_FLOOR, FOOT_RATE, level)

        // On-foot gear (staff mainhand, boots feet) closes a share of the gap
        // that is still open. A flat cut off base would have pushed past the
        // floor at high Wayfaring; this keeps the staff worth carrying forever.
        const gearIds = [equipment?.mainhand_item_id, equipment?.feet_item_id].filter(Boolean)
        if (gearIds.length) {
            const gear = await db('items').whereIn('id', gearIds).select('agility_reduction')
            const gearPct = gear.reduce((sum, g) => sum + Number(g.agility_reduction || 0), 0)
            fraction = FOOT_FLOOR + (fraction - FOOT_FLOOR) * (1 - Math.min(gearPct, 1))
        }
    }

    // A travel provision closes a share of whatever gap is still open, the same
    // way on-foot gear does, rather than cutting off the base. A flat cut would
    // push a well-equipped rider past the floor and make the buff worth more the
    // better your mount, which is backwards.
    const travelBuff = await buffTravelBonus(playerId)
    if (travelBuff > 0) {
        const floor = mounted ? DEFAULT_MOUNT_FLOOR : FOOT_FLOOR
        fraction = floor + (fraction - floor) * (1 - Math.min(travelBuff / 100, 1))
    }

    return { travelTime: Math.max(MIN_TRAVEL_SECONDS, Math.round(baseTime * fraction)), mounted }
}

// ── Journeys of several roads (Nathan, 2026-12-03) ──────────────────────────
// A rider may set off for anywhere on the island at once. On foot, a player
// takes one road at a time at first, and one more at every tier rung of
// Wayfaring: 2 at 13, 3 at 25, and 9 at 100. Each road is still walked in full,
// paying its Wayfaring and rolling its finds; this saves the clicks, not the time.

/** The tier rungs (docs/xp-rebalance.md): each one passed adds a road on foot. */
export const ROUTE_RUNGS = [13, 25, 37, 50, 62, 75, 87, 100]

export function footRoadsFor(level: number): number {
    return 1 + ROUTE_RUNGS.filter(r => level >= r).length
}

/** How far this player may go in one journey: any distance mounted, else a count of roads. */
export async function routeAllowance(playerId: number): Promise<{ mounted: boolean; maxRoads: number | null; level: number; nextRung: number | null }> {
    const equipment = await db('player_equipment').where({ player_id: playerId }).first('mount_item_id')
    const mounted = equipment?.mount_item_id !== null && equipment?.mount_item_id !== undefined
    const level = await skillLevel(playerId, TRAVEL_SKILL)
    return {
        mounted,
        maxRoads: mounted ? null : footRoadsFor(level),
        level,
        nextRung: ROUTE_RUNGS.find(r => r > level) ?? null,
    }
}
