import type { Knex } from 'knex';

// Sharing a loot log to chat (Nathan, 2026-12-01). The Share button beside a
// source's "Clear this" posts one line to the channel the player has open,
// through the chat send route (routes/chat.ts), so every chat rule applies.
//
//   loot_shares: the source as it stood when shared, frozen (services/lootShares.ts),
//     so clearing or adding to the log afterwards never changes what others see.
//     Built on the server from the player's own log: the client names only the
//     source, so a shared haul cannot be made up.
//   chat_messages.loot_share_id: the line's card. Set null if the share is ever
//     removed; the line keeps its title as text.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('loot_shares'))) {
        await knex.schema.createTable('loot_shares', (t) => {
            t.increments('id').primary();
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.text('source').notNullable();
            t.jsonb('data').notNullable();
            t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.index(['player_id', 'source', 'created_at']);
        });
    }
    if (!(await knex.schema.hasColumn('chat_messages', 'loot_share_id'))) {
        await knex.schema.alterTable('chat_messages', (t) => {
            t.integer('loot_share_id').nullable().references('id').inTable('loot_shares').onDelete('SET NULL');
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    if (await knex.schema.hasColumn('chat_messages', 'loot_share_id')) {
        await knex.schema.alterTable('chat_messages', (t) => {
            t.dropColumn('loot_share_id');
        });
    }
    await knex.schema.dropTableIfExists('loot_shares');
}
