import type { Knex } from 'knex';

// Account deletion (Nathan, 2026-12-05; Google Play's account deletion policy).
// A player may delete their own account from Settings > Account. The character's
// game records stay; everything that names or traces the person goes, and the
// account can never be signed into again (services/accountDeletion.ts). This
// column says when, and marks the row as a deleted account for anything that
// needs to tell.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('players', 'deleted_at'))) {
        await knex.schema.alterTable('players', (t) => {
            t.timestamp('deleted_at', { useTz: true }).nullable();
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    if (await knex.schema.hasColumn('players', 'deleted_at')) {
        await knex.schema.alterTable('players', (t) => { t.dropColumn('deleted_at'); });
    }
}
