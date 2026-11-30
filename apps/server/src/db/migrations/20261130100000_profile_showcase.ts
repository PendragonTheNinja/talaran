import type { Knex } from 'knex';

// The profile showcase (Nathan, 2026-11-30): up to six badges and six pets a
// player chooses to show on their profile, in their order. Keys only; what is
// shown is filtered by what the player still owns when the profile is read
// (services/showcase.ts), so a supporter badge or pet taken back drops out.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('players', 'showcase_badges'))) {
        await knex.schema.alterTable('players', t => {
            t.specificType('showcase_badges', 'text[]').notNullable().defaultTo('{}');
        });
    }
    if (!(await knex.schema.hasColumn('players', 'showcase_pets'))) {
        await knex.schema.alterTable('players', t => {
            t.specificType('showcase_pets', 'text[]').notNullable().defaultTo('{}');
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    for (const col of ['showcase_badges', 'showcase_pets']) {
        if (await knex.schema.hasColumn('players', col)) {
            await knex.schema.alterTable('players', t => { t.dropColumn(col); });
        }
    }
}
