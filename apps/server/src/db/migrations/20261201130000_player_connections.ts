import type { Knex } from 'knex';

// The connection log (docs/anti-cheat-plan.md step 2; Nathan, 2026-11-30): who
// connected from which device, address, and browser, so staff can find
// accounts that are one person (services/connections.ts). One row per player,
// device, and address, counted up on every login, registration, guest start,
// claim, and game connection.
//
// device_id is a random token the browser keeps ('' when none was sent). The
// raw address is cleared after IP_RETENTION_DAYS (the prefix stays); the
// unique index covers only rows that still hold one, so a cleared row never
// blocks a new one.
//
// Kept through the 1.0 wipe (scripts/wipe1_0.ts KEEP): it is evidence, not
// progress.

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('player_connections'))) {
        await knex.schema.createTable('player_connections', (t) => {
            t.bigIncrements('id').primary();
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.string('device_id', 64).notNullable().defaultTo('');
            t.string('ip', 45).nullable();
            t.string('ip_prefix', 50).nullable();
            t.string('country', 2).nullable();
            t.string('user_agent', 300).nullable();
            t.boolean('registered_here').notNullable().defaultTo(false);
            t.integer('times').notNullable().defaultTo(1);
            t.timestamp('first_seen', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.timestamp('last_seen', { useTz: true }).notNullable().defaultTo(knex.fn.now());
        });
    }
    await knex.raw(`CREATE UNIQUE INDEX IF NOT EXISTS player_connections_one_row
        ON player_connections (player_id, device_id, ip) WHERE ip IS NOT NULL`);
    await knex.raw(`CREATE INDEX IF NOT EXISTS player_connections_device ON player_connections (device_id) WHERE device_id <> ''`);
    await knex.raw('CREATE INDEX IF NOT EXISTS player_connections_ip ON player_connections (ip) WHERE ip IS NOT NULL');
    await knex.raw('CREATE INDEX IF NOT EXISTS player_connections_prefix ON player_connections (ip_prefix)');
    await knex.raw('CREATE INDEX IF NOT EXISTS player_connections_player ON player_connections (player_id, last_seen DESC)');
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('player_connections');
}
