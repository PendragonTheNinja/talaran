import type { Knex } from 'knex';

// What a server line is about, so a player may hide a kind of them (Settings >
// Chat). First: 'museum', the "first to give" lines, which a player asked to
// turn off (forum, 2026-11-29). Null for every other line.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('chat_messages', 'topic'))) {
        await knex.schema.alterTable('chat_messages', (t) => {
            t.string('topic', 32).nullable();
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    if (await knex.schema.hasColumn('chat_messages', 'topic')) {
        await knex.schema.alterTable('chat_messages', (t) => {
            t.dropColumn('topic');
        });
    }
}
