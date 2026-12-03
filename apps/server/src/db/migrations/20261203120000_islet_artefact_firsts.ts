import type { Knex } from 'knex';

/**
 * Islet finds never reached the records (forum, 2026-12-03: a Figurehead's
 * Hand found that morning was nowhere in Records). The code now records every
 * item an islet, the tideline, or a vast sighting hands over
 * (recordFindAfterCommit in services/inventory.ts). This fills in what was
 * missed where the game kept who found what: artefacts, in
 * player_artefacts_found, at the time each was found. The world first goes to
 * the earliest finder, unannounced (it is old news). Young, flowers, nests,
 * and the like left no such trace, so they count from now.
 *
 * Marked with source 'islet-backfill' so `down` removes exactly these rows.
 */
const SOURCE = 'islet-backfill';

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('player_artefacts_found'))) return;
    await knex.raw(`
        INSERT INTO player_item_firsts (player_id, item_id, source, first_at)
        SELECT player_id, item_id, ?, found_at FROM player_artefacts_found
        ON CONFLICT (player_id, item_id) DO NOTHING
    `, [SOURCE]);
    await knex.raw(`
        INSERT INTO item_firsts (item_id, player_id, source, announced, first_at)
        SELECT DISTINCT ON (item_id) item_id, player_id, ?, true, found_at
        FROM player_artefacts_found
        ORDER BY item_id, found_at, player_id
        ON CONFLICT (item_id) DO NOTHING
    `, [SOURCE]);
}

export async function down(knex: Knex): Promise<void> {
    await knex('item_firsts').where({ source: SOURCE }).del();
    await knex('player_item_firsts').where({ source: SOURCE }).del();
}
