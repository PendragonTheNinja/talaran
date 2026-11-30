import type { Knex } from 'knex';

// The countdown bar (docs/wipe-1.0-plan.md, "Telling players"; Nathan,
// 2026-11-30): a notice at the top of the game counting down to a moment staff
// set from the admin panel, for the wipe and for any restart after it
// (services/countdown.ts). One live at a time. announced_minutes holds which
// chat lines (30, 10, 1 minute) have gone out, so a restart never repeats one.
// Kept through the wipe (scripts/wipe1_0.ts KEEP).

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('countdowns'))) {
        await knex.schema.createTable('countdowns', t => {
            t.increments('id').primary();
            t.string('message', 120).notNullable();
            t.timestamp('ends_at', { useTz: true }).notNullable();
            t.integer('show_minutes').notNullable().defaultTo(60);
            t.specificType('announced_minutes', 'integer[]').notNullable().defaultTo('{}');
            t.integer('created_by').nullable().references('id').inTable('players').onDelete('SET NULL');
            t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.timestamp('cancelled_at', { useTz: true }).nullable();
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('countdowns');
}
