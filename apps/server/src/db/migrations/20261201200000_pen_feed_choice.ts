import type { Knex } from 'knex';

// The feed a pen is set to (forum, 2026-11-28; Nathan, 2026-11-30): chosen in
// the pen's picker and kept, it is what Feed All and the Larder Ward give that
// pen first, before the cheapest other feed it eats. Null for "the cheapest".
// Cleared when the pen's species is released (services/husbandry.ts).

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('player_pens', 'feed_choice'))) {
        await knex.schema.alterTable('player_pens', (t) => {
            t.string('feed_choice', 100).nullable();
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    if (await knex.schema.hasColumn('player_pens', 'feed_choice')) {
        await knex.schema.alterTable('player_pens', (t) => {
            t.dropColumn('feed_choice');
        });
    }
}
