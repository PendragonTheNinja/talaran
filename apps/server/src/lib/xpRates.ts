// The XP band (docs/xp-rebalance.md; matches the balance calculator): the
// active rate at a level is 1.10 x 2000 x 1.33^((L-1)/12) XP an hour. Pure,
// so the XP writer (services/xp.ts, the impossible-rate check) and the skills
// that pay by time (farming, husbandry, talar) share one copy.

const XP_REF_BASE = 2000;
const XP_GROWTH = Math.pow(1.33, 1 / 12);
const UNLOCK_DIP = 1.10;

/** XP an hour of active work pays at this level. */
export function activeXpPerHour(level: number): number {
    return UNLOCK_DIP * XP_REF_BASE * Math.pow(XP_GROWTH, Math.max(0, level - 1));
}

export function activeXpForSeconds(level: number, seconds: number): number {
    return Math.max(1, Math.round((activeXpPerHour(level) * seconds) / 3600));
}
