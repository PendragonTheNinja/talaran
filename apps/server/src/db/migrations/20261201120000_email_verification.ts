import type { Knex } from 'knex';

// Email verification (Nathan, 2026-11-30; docs/anti-cheat-plan.md). Every
// account must prove its inbox before it may trade, sell, post, or buy
// (lib/trust.ts). The token is kept as a SHA-256 hash, as the password reset's
// is, so a read of the players table hands nobody a working link.
//
// Accounts verified when guests were built (20260817230000 backfilled every
// existing account) stay verified; every account made since starts NULL.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('players', 'verify_token'))) {
        await knex.schema.alterTable('players', (t) => {
            t.string('verify_token', 64).nullable();
            t.timestamp('verify_token_expires', { useTz: true }).nullable();
            t.timestamp('verify_sent_at', { useTz: true }).nullable();
        });
        await knex.raw('CREATE UNIQUE INDEX IF NOT EXISTS players_verify_token_unique ON players (verify_token) WHERE verify_token IS NOT NULL');
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw('DROP INDEX IF EXISTS players_verify_token_unique');
    if (await knex.schema.hasColumn('players', 'verify_token')) {
        await knex.schema.alterTable('players', (t) => {
            t.dropColumn('verify_token');
            t.dropColumn('verify_token_expires');
            t.dropColumn('verify_sent_at');
        });
    }
}
