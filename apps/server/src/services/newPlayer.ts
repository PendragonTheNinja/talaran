import type { Knex } from 'knex';
import { noteDeed } from './chronicle';

/**
 * What every new character starts with, registered or guest: nothing (Nathan,
 * 2026-11-30). Quank hands over the first hatchet, pickaxe, fishing rod, and the
 * Novice's Pony when his talk is done (migration 20261201170000).
 */
export const STARTER_ITEMS: string[] = [];

/**
 * Give a just-inserted player everything a new character has: every skill at
 * zero XP, a stats row, and the starter items (none today). Runs inside the caller's
 * transaction, so a failure part way leaves no account at all rather than one
 * without skills.
 *
 * Registration and guest creation each carried their own copy of this, and
 * registration ran its copy outside any transaction (audit L-4). One copy, so
 * a change to the starting kit reaches every new character.
 */
export async function setUpNewPlayerWithin(trx: Knex.Transaction, playerId: number, opts: { noteArrival?: boolean } = {}): Promise<void> {
    const allSkills = await trx('skills').select('id');
    if (allSkills.length) {
        await trx('player_skills').insert(
            allSkills.map((skill: { id: number }) => ({ player_id: playerId, skill_id: skill.id, xp: 0 })),
        );
    }
    await trx('player_stats').insert({ player_id: playerId });
    // The Chronicle (services/chronicle.ts): one more stranger ashore. Counted,
    // never named; guests included. Written after this account commits.
    // A real arrival goes in the Chronicle; the 1.0 wipe re-starts every kept
    // account at once and passes noteArrival: false (scripts/wipe1_0.ts).
    if (opts.noteArrival !== false) noteDeed(trx, { kind: 'newcomers', playerId });

    for (const name of STARTER_ITEMS) {
        const item = await trx('items').where({ name }).first();
        if (item) await trx('player_inventory').insert({ player_id: playerId, item_id: item.id, quantity: 1 });
    }
}
