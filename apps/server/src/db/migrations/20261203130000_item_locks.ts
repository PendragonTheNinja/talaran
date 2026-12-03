import type { Knex } from 'knex';

// Items a player has locked in their pack (services/itemLocks.ts; Nathan,
// 2026-12-03): a locked item cannot be dropped or sold to a merchant, and
// "Store all shown" passes it by. One row a player and item; the lock is on
// the kind of item, so it holds through the stack running out and coming back.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('player_item_locks'))) {
        await knex.schema.createTable('player_item_locks', (t) => {
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.integer('item_id').notNullable().references('id').inTable('items').onDelete('CASCADE');
            t.timestamp('locked_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.primary(['player_id', 'item_id']);
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('player_item_locks');
}
