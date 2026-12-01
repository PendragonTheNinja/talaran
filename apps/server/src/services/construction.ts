import db from '../db';
import { listWords } from '../lib/listWords';

// The tool requirement for Carpentry construction, in ONE place.
//
// This exists because it was got wrong three times in three skills. Farming and
// shops both checked the mallet as EQUIPPED and the saw as merely CARRIED, so a
// saw sitting in the pack satisfied a requirement that was meant to occupy a
// hand. Husbandry got it right independently, which meant two behaviours for
// one rule and no obvious way to tell which was correct.
//
// Anything raised with Carpentry imports from here. Do not write a local copy.
//
// The slot map is the load-bearing part: a mallet is mainhand and a saw is
// offhand, so both fit at once, and checking the wrong column silently fails
// for one of them.

export const BUILD_MALLET = { subtype: 'mallet', itemName: 'Lanai Mallet' };
export const BUILD_SAW = { subtype: 'saw', itemName: 'Ambren Saw' };

/** Which equipment column each build tool must occupy. */
export const TOOL_SLOT_COLUMN: Record<string, string> = {
    mallet: 'mainhand_item_id',
    saw: 'offhand_item_id',
};

type Ex = any;   // knex instance or transaction

/** The equipped item of a given subtype, or null. Slot-aware. */
export async function equippedBuildTool(playerId: number, subtype: string, x: Ex = db) {
    const column = TOOL_SLOT_COLUMN[subtype];
    if (!column) return null;
    const equipment = await x('player_equipment').where({ player_id: playerId }).first();
    const id = equipment?.[column];
    if (!id) return null;
    return x('items').where({ id, subtype }).first();
}

/** Every build tool not in its hand, as words ("a Lanai Mallet in your main hand"). */
export async function missingBuildTools(playerId: number, x: Ex = db): Promise<string[]> {
    const out: string[] = [];
    if (!(await equippedBuildTool(playerId, BUILD_MALLET.subtype, x))) out.push(`a ${BUILD_MALLET.itemName} in your main hand`);
    if (!(await equippedBuildTool(playerId, BUILD_SAW.subtype, x))) out.push(`an ${BUILD_SAW.itemName} in your off hand`);
    return out;
}

/** What a material check came up short of, as words ("12 more Lanai Planks (you have 8 of 20)"). */
export function materialShortfall(missing: { itemName: string; need: number; have: number }[]): string[] {
    return missing.map(m => `${m.need - m.have} more ${m.itemName} (you have ${m.have} of ${m.need})`);
}

/**
 * Everything a build still lacks, said once (forum, 2026-11-27: a player was
 * told of the mallet, then the saw, then the planks, one refusal at a time).
 * Null when nothing is missing.
 */
export function buildShortfall(parts: string[]): string | null {
    return parts.length ? `To build this you still need ${listWords(parts)}.` : null;
}

/**
 * The first unmet build-tool requirement, or null when properly kitted. The
 * message names every tool missing, not only the first.
 *
 * `itemName` is kept alongside `message` because some panels show only the item
 * and others show the sentence.
 */
export async function missingBuildTool(
    playerId: number,
    x: Ex = db,
): Promise<{ itemName: string; message: string } | null> {
    const mallet = await equippedBuildTool(playerId, BUILD_MALLET.subtype, x);
    const saw = await equippedBuildTool(playerId, BUILD_SAW.subtype, x);
    if (mallet && saw) return null;
    const words = await missingBuildTools(playerId, x);
    return {
        itemName: !mallet ? BUILD_MALLET.itemName : BUILD_SAW.itemName,
        message: `You need ${listWords(words)} to build.`,
    };
}
