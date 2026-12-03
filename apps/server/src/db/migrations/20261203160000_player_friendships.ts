import type { Knex } from 'knex';

// Friends (services/friends.ts; Nathan, 2026-12-03): two-way, by request. One
// row a pair, the lower id first so a pair can never be stored twice; pending
// until the one who was asked accepts. Declining, cancelling, and removing a
// friend all delete the row. Kept through the 1.0 wipe (scripts/wipe1_0.ts).

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('player_friendships'))) {
        await knex.schema.createTable('player_friendships', (t) => {
            t.integer('low_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.integer('high_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.integer('requested_by').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.string('status', 10).notNullable().defaultTo('pending');
            t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.timestamp('accepted_at', { useTz: true }).nullable();
            t.primary(['low_id', 'high_id']);
            t.index(['high_id']);
        });
        await knex.raw(`ALTER TABLE player_friendships
            ADD CONSTRAINT player_friendships_ordered CHECK (low_id < high_id),
            ADD CONSTRAINT player_friendships_requester CHECK (requested_by = low_id OR requested_by = high_id),
            ADD CONSTRAINT player_friendships_status CHECK (status IN ('pending', 'accepted'))`);
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('player_friendships');
}
