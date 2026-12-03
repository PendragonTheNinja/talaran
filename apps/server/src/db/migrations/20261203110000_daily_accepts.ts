import type { Knex } from 'knex';

// A tutor's daily task taken on for the day (forum, 2026-12-02): answering
// "I'll be back with them." puts the task in the Quests menu until it is
// handed in or the day ends. One row a player, tutor, and game day; the
// hand-in itself is still gated on player_daily_tasks (services/dailies.ts).

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('player_daily_accepts'))) {
        await knex.schema.createTable('player_daily_accepts', (t) => {
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.string('npc_name').notNullable();
            t.string('day').notNullable();
            t.integer('task_id').notNullable();
            t.timestamp('accepted_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.primary(['player_id', 'npc_name', 'day']);
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('player_daily_accepts');
}
