import type { Knex } from 'knex';

// Provisions no longer spare tools from wear (Nathan, 2026-12-01). Migration
// 20261201250000 gave every provision that names a skill items.buff_spares_tools,
// and while one ran that skill's tools took no wear at all. That is gone: the
// column is dropped, and nothing reads it (services/toolWear.ts, services/buffs.ts,
// lib/provisionSeconds.ts). The other second effects (items.buff_bonus: arrows,
// seeds, coin) stay.
//
// down() puts the column back as 20261201250000 set it.

export async function up(knex: Knex): Promise<void> {
    if (await knex.schema.hasColumn('items', 'buff_spares_tools')) {
        await knex.schema.alterTable('items', (t) => {
            t.dropColumn('buff_spares_tools');
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('items', 'buff_spares_tools'))) {
        await knex.schema.alterTable('items', (t) => {
            t.boolean('buff_spares_tools').notNullable().defaultTo(false);
        });
    }
    await knex('items').whereNotNull('buff_effect').whereNotNull('buff_skill').update({ buff_spares_tools: true });
}
