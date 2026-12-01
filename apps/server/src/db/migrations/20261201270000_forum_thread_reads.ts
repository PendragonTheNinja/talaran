import type { Knex } from 'knex';

// Unread threads on the forum (Nathan, 2026-12-01): the thread list marks a
// thread with something new since the player last opened it.
//
//   forum_thread_reads: when a player last opened a thread, one row each,
//     stamped by GET /api/forum/threads/:id. Every thread, followed or not
//     (forum_thread_follows only counts replies to threads a player follows).
//   players.forum_read_floor: everything before it counts as read. Set to now
//     for every account here, so no one opens the forum on deploy day to find
//     every old thread marked new; a new account gets its creation time; "Mark
//     all read" moves it to now and clears the player's rows.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('forum_thread_reads'))) {
        await knex.schema.createTable('forum_thread_reads', (t) => {
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.integer('thread_id').notNullable().references('id').inTable('forum_threads').onDelete('CASCADE');
            t.timestamp('read_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.primary(['player_id', 'thread_id']);
            t.index(['thread_id']);
        });
    }
    if (!(await knex.schema.hasColumn('players', 'forum_read_floor'))) {
        await knex.schema.alterTable('players', (t) => {
            t.timestamp('forum_read_floor', { useTz: true }).notNullable().defaultTo(knex.fn.now());
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('forum_thread_reads');
    if (await knex.schema.hasColumn('players', 'forum_read_floor')) {
        await knex.schema.alterTable('players', (t) => {
            t.dropColumn('forum_read_floor');
        });
    }
}
