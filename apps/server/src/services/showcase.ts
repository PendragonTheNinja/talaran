import db from '../db';
import { logger } from '../lib/logger';
import { SERVER_ERROR } from '../lib/serviceResult';
import { allPets, ownedPetKeys } from './pets';

// The profile showcase (Nathan, 2026-11-30): beside the one badge and one pet
// worn by the name, a profile shows up to SHOWCASE_MAX badges and as many pets,
// chosen and ordered by the player. Only what they own may be chosen, and what
// is shown is filtered again on read, so a supporter badge or pet taken back
// leaves the showcase without anything having to clean it up.

export const SHOWCASE_MAX = 6;

type Kind = 'badges' | 'pets';

/** The badge keys a player holds: every earned feat with a badge, supporter steps included. */
async function ownedBadgeKeys(playerId: number): Promise<string[]> {
    return (await db('player_feats as pf').join('feats as f', 'f.id', 'pf.feat_id')
        .where('pf.player_id', playerId).whereNotNull('f.badge_key').pluck('f.badge_key')).map(String);
}

/**
 * Choose the showcase's badges or pets: up to SHOWCASE_MAX keys, in order,
 * each one owned. An empty list clears it.
 */
export async function setShowcase(playerId: number, kind: unknown, keys: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
        if (kind !== 'badges' && kind !== 'pets') return { ok: false, error: 'Choose badges or pets.' };
        if (!Array.isArray(keys)) return { ok: false, error: 'Choose what to show.' };
        const chosen = [...new Set(keys.map(k => String(k)))];
        if (chosen.length > SHOWCASE_MAX) return { ok: false, error: `Up to ${SHOWCASE_MAX} at a time.` };
        const owned = new Set(kind === 'badges' ? await ownedBadgeKeys(playerId) : await ownedPetKeys(playerId));
        if (chosen.some(k => !owned.has(k))) {
            return { ok: false, error: kind === 'badges' ? 'You have not earned that badge.' : 'You have not found that pet.' };
        }
        await db('players').where({ id: playerId }).update({ [kind === 'badges' ? 'showcase_badges' : 'showcase_pets']: chosen });
        return { ok: true };
    } catch (err) {
        logger.error(`[showcase] set ${String(kind)} for player ${playerId} failed: ${err}`);
        return { ok: false, error: SERVER_ERROR };
    }
}

/** What a profile shows: the chosen badges and pets still owned, in the chosen order. */
export async function showcaseFor(playerId: number) {
    const [me, badges, pets, petRows] = await Promise.all([
        db('players').where({ id: playerId }).first('showcase_badges', 'showcase_pets'),
        ownedBadgeKeys(playerId),
        ownedPetKeys(playerId),
        allPets(),
    ]);
    const haveBadge = new Set(badges);
    const havePet = new Set(pets);
    const badgeKeys = ((me?.showcase_badges ?? []) as string[]).filter(k => haveBadge.has(k));
    const glyphs = badgeKeys.length
        ? new Map((await db('feats').whereIn('badge_key', badgeKeys).select('badge_key', 'badge')).map((r: any) => [r.badge_key, r.badge]))
        : new Map();
    const petByKey = new Map(petRows.map(p => [p.key, p]));
    return {
        badges: badgeKeys.map(k => ({ key: k, glyph: glyphs.get(k) ?? null })),
        pets: ((me?.showcase_pets ?? []) as string[]).filter(k => havePet.has(k) && petByKey.has(k))
            .map(k => ({ key: k, name: petByKey.get(k)!.name, emoji: petByKey.get(k)!.emoji })),
    };
}

/** What a player may choose from, and what they have chosen, for the settings picker. */
export async function showcaseChoices(playerId: number) {
    const [me, badgeKeys, petKeys, petRows] = await Promise.all([
        db('players').where({ id: playerId }).first('showcase_badges', 'showcase_pets'),
        ownedBadgeKeys(playerId),
        ownedPetKeys(playerId),
        allPets(),
    ]);
    const glyphs = badgeKeys.length
        ? new Map((await db('feats').whereIn('badge_key', badgeKeys).select('badge_key', 'badge')).map((r: any) => [r.badge_key, r.badge]))
        : new Map();
    const have = new Set(petKeys);
    return {
        max: SHOWCASE_MAX,
        badges: badgeKeys.map(k => ({ key: k, glyph: glyphs.get(k) ?? null })),
        pets: petRows.filter(p => have.has(p.key)).map(p => ({ key: p.key, name: p.name, emoji: p.emoji })),
        chosenBadges: ((me?.showcase_badges ?? []) as string[]).filter(k => badgeKeys.includes(k)),
        chosenPets: ((me?.showcase_pets ?? []) as string[]).filter(k => have.has(k)),
    };
}
