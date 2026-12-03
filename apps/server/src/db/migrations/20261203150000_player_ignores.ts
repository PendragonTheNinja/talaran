import type { Knex } from 'knex';

// Players a player has ignored (services/ignores.ts; Nathan, 2026-12-03).
// Their public chat is hidden from the ignorer, and they cannot whisper,
// message, trade with, or befriend them. One row a pair, one way: ignoring
// someone asks nothing of them. Kept through the 1.0 wipe (scripts/wipe1_0.ts),
// like settings: it is the player's own choice about people, not progress.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('player_ignores'))) {
        await knex.schema.createTable('player_ignores', (t) => {
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.integer('ignored_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.primary(['player_id', 'ignored_id']);
            t.index(['ignored_id']);
        });
        await knex.raw('ALTER TABLE player_ignores ADD CONSTRAINT player_ignores_not_self CHECK (player_id <> ignored_id)');
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('player_ignores');
}
