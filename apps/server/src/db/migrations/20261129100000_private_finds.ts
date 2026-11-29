import type { Knex } from 'knex';

// Private finds (Nathan, 2026-11-29): a player may keep their name out of the
// server channel's announcements of what they found (world firsts, museum
// firsts, pets) and off the records' item firsts. Shown there as "Someone".
// Keeping out of Wenna's Chronicle is the existing chronicle_opt_out, now with
// a switch in Settings > Profile.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('player_settings', 'private_finds'))) {
        await knex.schema.alterTable('player_settings', t => { t.boolean('private_finds').notNullable().defaultTo(false); });
    }
}

export async function down(knex: Knex): Promise<void> {
    if (await knex.schema.hasColumn('player_settings', 'private_finds')) {
        await knex.schema.alterTable('player_settings', t => { t.dropColumn('private_finds'); });
    }
}
