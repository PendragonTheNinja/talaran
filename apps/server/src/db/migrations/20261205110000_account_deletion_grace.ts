import type { Knex } from 'knex';

// Thirty days to change one's mind (Nathan, 2026-12-05). Asking to delete an
// account now locks it at once and sets delete_after; the personal data goes
// when that passes (services/accountDeletion.ts, the deletion sweep), and
// players.deleted_at marks that it has. Until then staff may restore it, for a
// player who writes in from the account's own email address.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('players', 'delete_after'))) {
        await knex.schema.alterTable('players', (t) => {
            t.timestamp('delete_after', { useTz: true }).nullable();
        });
    }
    // The sweep asks for accounts whose time is up and not yet removed.
    await knex.raw('CREATE INDEX IF NOT EXISTS players_delete_after_pending ON players (delete_after) WHERE delete_after IS NOT NULL AND deleted_at IS NULL');
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw('DROP INDEX IF EXISTS players_delete_after_pending');
    if (await knex.schema.hasColumn('players', 'delete_after')) {
        await knex.schema.alterTable('players', (t) => { t.dropColumn('delete_after'); });
    }
}
