import type { Knex } from 'knex';

// While you were away (services/away.ts; Nathan, 2026-12-03): what a player's
// work brought in while they had no page open, and why it stopped, shown once
// they come back. One summary row a player and one row a thing gained; both
// written by single upserts from the push hook, so nothing needs a lock.
// Emptied by the 1.0 wipe (scripts/wipe1_0.ts): it is progress, not settings.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('player_away'))) {
        await knex.schema.createTable('player_away', (t) => {
            t.integer('player_id').primary().references('id').inTable('players').onDelete('CASCADE');
            t.timestamp('first_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.timestamp('last_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.integer('actions').notNullable().defaultTo(0);
            /** What stopped the work, in the words the game used at the time. */
            t.text('stop_reason').nullable();
            t.timestamp('stopped_at', { useTz: true }).nullable();
            /** Stamped when the player comes back; the next absence starts a fresh tally. */
            t.timestamp('seen_at', { useTz: true }).nullable();
        });
    }
    if (!(await knex.schema.hasTable('player_away_gains'))) {
        await knex.schema.createTable('player_away_gains', (t) => {
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.string('kind', 8).notNullable();       // 'item' | 'xp' | 'gold'
            t.string('name', 80).notNullable();      // item or skill name; 'Gold' for gold
            t.bigInteger('amount').notNullable().defaultTo(0);
            t.primary(['player_id', 'kind', 'name']);
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('player_away_gains');
    await knex.schema.dropTableIfExists('player_away');
}
