import type { Knex } from 'knex';

// The rest of the anti-cheat (docs/anti-cheat-plan.md steps 3 to 10; Nathan,
// 2026-11-30). Staff judge; nothing here acts on a player by itself except the
// cap on accounts made from one device.
//
//   known_households / _members  accounts staff know share a home (step 3)
//   player_sessions              each game connection's start and end, for
//                                "playing at once" (step 5)
//   ground_pickups               who picked up whose drop (step 5)
//   behaviour_events             action starts, eats in fights, bot-check
//                                answers, with page visibility and input (step 6)
//   input_hourly                 the page's click and key timing, summed by
//                                the hour (step 7)
//   players.bot_check_issued_at  when the waiting question was asked (step 6)
//   players.bot_check_pinned     staff hold an account at the base wait (step 8)
//   player_connections.asn       the network, if Cloudflare sends it (step 10)
//   mod_permissions.can_investigate  who may read all of this
//
// Every table but ground_pickups is kept through the 1.0 wipe (evidence, not
// progress); retention is in services/connections.ts.

async function addColumn(knex: Knex, table: string, column: string, build: (t: Knex.AlterTableBuilder) => void) {
    if (!(await knex.schema.hasColumn(table, column))) await knex.schema.alterTable(table, build);
}

export async function up(knex: Knex): Promise<void> {
    await addColumn(knex, 'mod_permissions', 'can_investigate', t => { t.boolean('can_investigate').notNullable().defaultTo(false); });
    await addColumn(knex, 'players', 'bot_check_issued_at', t => { t.timestamp('bot_check_issued_at', { useTz: true }).nullable(); });
    await addColumn(knex, 'players', 'bot_check_pinned', t => { t.boolean('bot_check_pinned').notNullable().defaultTo(false); });
    await addColumn(knex, 'player_connections', 'asn', t => { t.string('asn', 20).nullable(); });

    if (!(await knex.schema.hasTable('known_households'))) {
        await knex.schema.createTable('known_households', t => {
            t.increments('id').primary();
            t.text('note').notNullable().defaultTo('');
            // How many accounts the household's devices may hold (services/accountLinks.ts).
            t.integer('max_accounts').notNullable().defaultTo(4);
            t.integer('created_by').nullable().references('id').inTable('players').onDelete('SET NULL');
            t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
        });
    }
    if (!(await knex.schema.hasTable('known_household_members'))) {
        await knex.schema.createTable('known_household_members', t => {
            t.integer('household_id').notNullable().references('id').inTable('known_households').onDelete('CASCADE');
            t.integer('player_id').notNullable().unique().references('id').inTable('players').onDelete('CASCADE');
            t.primary(['household_id', 'player_id']);
        });
    }

    if (!(await knex.schema.hasTable('player_sessions'))) {
        await knex.schema.createTable('player_sessions', t => {
            t.bigIncrements('id').primary();
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.string('device_id', 64).notNullable().defaultTo('');
            t.string('ip', 45).nullable();
            t.timestamp('started_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.timestamp('ended_at', { useTz: true }).nullable();
        });
        await knex.raw('CREATE INDEX player_sessions_player ON player_sessions (player_id, started_at DESC)');
        await knex.raw(`CREATE INDEX player_sessions_device ON player_sessions (device_id, started_at) WHERE device_id <> ''`);
        await knex.raw('CREATE INDEX player_sessions_ip ON player_sessions (ip, started_at) WHERE ip IS NOT NULL');
        await knex.raw('CREATE INDEX player_sessions_open ON player_sessions (id) WHERE ended_at IS NULL');
    }

    if (!(await knex.schema.hasTable('ground_pickups'))) {
        await knex.schema.createTable('ground_pickups', t => {
            t.bigIncrements('id').primary();
            t.integer('item_id').notNullable().references('id').inTable('items').onDelete('CASCADE');
            t.integer('quantity').notNullable();
            t.integer('dropped_by').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.integer('picked_by').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.timestamp('dropped_at', { useTz: true }).nullable();
            t.timestamp('picked_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
        });
        await knex.raw('CREATE INDEX ground_pickups_pair ON ground_pickups (dropped_by, picked_by)');
        await knex.raw('CREATE INDEX ground_pickups_picked ON ground_pickups (picked_by)');
    }

    if (!(await knex.schema.hasTable('behaviour_events'))) {
        await knex.schema.createTable('behaviour_events', t => {
            t.bigIncrements('id').primary();
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.string('kind', 20).notNullable();
            t.timestamp('at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.boolean('page_visible').nullable();
            // Milliseconds since the page last had a real click or key, as the
            // page reported it (-1: none since it loaded; null: not sent).
            t.integer('input_ms').nullable();
            t.jsonb('detail').nullable();
        });
        await knex.raw('CREATE INDEX behaviour_events_player ON behaviour_events (player_id, kind, at DESC)');
        await knex.raw('CREATE INDEX behaviour_events_at ON behaviour_events (at)');
    }

    if (!(await knex.schema.hasTable('input_hourly'))) {
        await knex.schema.createTable('input_hourly', t => {
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.timestamp('hour', { useTz: true }).notNullable();
            t.integer('minutes').notNullable().defaultTo(0);
            t.integer('clicks').notNullable().defaultTo(0);
            t.integer('untrusted').notNullable().defaultTo(0);
            t.integer('mouse_clicks').notNullable().defaultTo(0);
            t.integer('still_clicks').notNullable().defaultTo(0);
            t.integer('same_spot').notNullable().defaultTo(0);
            t.integer('keys').notNullable().defaultTo(0);
            t.integer('iv_n').notNullable().defaultTo(0);
            t.bigInteger('iv_sum').notNullable().defaultTo(0);
            t.double('iv_sumsq').notNullable().defaultTo(0);
            t.integer('iv_min').nullable();
            t.primary(['player_id', 'hour']);
        });
        await knex.raw('CREATE INDEX input_hourly_hour ON input_hourly (hour)');
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('input_hourly');
    await knex.schema.dropTableIfExists('behaviour_events');
    await knex.schema.dropTableIfExists('ground_pickups');
    await knex.schema.dropTableIfExists('player_sessions');
    await knex.schema.dropTableIfExists('known_household_members');
    await knex.schema.dropTableIfExists('known_households');
    for (const [table, column] of [['player_connections', 'asn'], ['players', 'bot_check_pinned'], ['players', 'bot_check_issued_at'], ['mod_permissions', 'can_investigate']]) {
        if (await knex.schema.hasColumn(table, column)) await knex.schema.alterTable(table, t => { t.dropColumn(column); });
    }
}
