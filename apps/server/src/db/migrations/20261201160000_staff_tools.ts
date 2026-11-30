import type { Knex } from 'knex';

// Staff tools for 1.0 (docs/anti-cheat-plan.md, "Staff tools"; Nathan,
// 2026-11-30):
//
//   staff_actions      every thing staff do, who to, and what (services/staffLog.ts)
//   staff_notes        staff's private notes on a player (services/staffNotes.ts)
//   staff_alerts       one place for everything staff should see now (services/staffAlerts.ts)
//   player_reports     players reporting players (services/reports.ts)
//   xp_hourly          XP per player, skill, and hour, for impossible rates (services/xp.ts)
//   item_census        how many of each item exist, by day (services/itemCensus.ts)
//   server_flags       switches kept across restarts: staff-only mode (services/serverFlags.ts)
//   players.trade_hold_at / trade_hold_reason   a hold on trading (services/tradeHold.ts)
//
// Every table with a player in it is KEEP in the 1.0 wipe (scripts/wipe1_0.ts):
// staff records are not progress.

async function addColumn(knex: Knex, table: string, column: string, build: (t: Knex.AlterTableBuilder) => void) {
    if (!(await knex.schema.hasColumn(table, column))) await knex.schema.alterTable(table, build);
}

export async function up(knex: Knex): Promise<void> {
    await addColumn(knex, 'players', 'trade_hold_at', t => { t.timestamp('trade_hold_at', { useTz: true }).nullable(); });
    await addColumn(knex, 'players', 'trade_hold_reason', t => { t.string('trade_hold_reason', 300).nullable(); });

    if (!(await knex.schema.hasTable('staff_actions'))) {
        await knex.schema.createTable('staff_actions', t => {
            t.bigIncrements('id').primary();
            t.integer('staff_id').nullable().references('id').inTable('players').onDelete('SET NULL');
            t.integer('target_id').nullable().references('id').inTable('players').onDelete('SET NULL');
            t.string('action', 40).notNullable();
            t.jsonb('detail').nullable();
            t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
        });
        await knex.raw('CREATE INDEX staff_actions_target ON staff_actions (target_id, created_at DESC)');
        await knex.raw('CREATE INDEX staff_actions_time ON staff_actions (created_at DESC)');
    }

    if (!(await knex.schema.hasTable('staff_notes'))) {
        await knex.schema.createTable('staff_notes', t => {
            t.increments('id').primary();
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.integer('staff_id').nullable().references('id').inTable('players').onDelete('SET NULL');
            t.text('note').notNullable();
            t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.timestamp('deleted_at', { useTz: true }).nullable();
        });
        await knex.raw('CREATE INDEX staff_notes_player ON staff_notes (player_id, created_at DESC)');
    }

    if (!(await knex.schema.hasTable('staff_alerts'))) {
        await knex.schema.createTable('staff_alerts', t => {
            t.bigIncrements('id').primary();
            t.string('kind', 30).notNullable();
            t.integer('player_id').nullable().references('id').inTable('players').onDelete('SET NULL');
            t.text('text').notNullable();
            t.jsonb('detail').nullable();
            // One alert per thing: a repeat of the same key is not raised again.
            t.string('dedupe_key', 120).notNullable().unique();
            t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.timestamp('handled_at', { useTz: true }).nullable();
            t.integer('handled_by').nullable().references('id').inTable('players').onDelete('SET NULL');
        });
        await knex.raw('CREATE INDEX staff_alerts_open ON staff_alerts (created_at DESC) WHERE handled_at IS NULL');
    }

    if (!(await knex.schema.hasTable('player_reports'))) {
        await knex.schema.createTable('player_reports', t => {
            t.increments('id').primary();
            t.integer('reporter_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.integer('target_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.string('reason', 30).notNullable();
            t.text('note').nullable();
            // The reported player's last public lines, taken by the server.
            t.jsonb('chat').nullable();
            t.string('status', 10).notNullable().defaultTo('open');
            t.text('outcome').nullable();
            t.integer('handled_by').nullable().references('id').inTable('players').onDelete('SET NULL');
            t.timestamp('handled_at', { useTz: true }).nullable();
            t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
        });
        // One open report a reporter about one player at a time.
        await knex.raw(`CREATE UNIQUE INDEX player_reports_one_open ON player_reports (reporter_id, target_id) WHERE status = 'open'`);
        await knex.raw('CREATE INDEX player_reports_target ON player_reports (target_id, created_at DESC)');
    }

    if (!(await knex.schema.hasTable('xp_hourly'))) {
        await knex.schema.createTable('xp_hourly', t => {
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.integer('skill_id').notNullable().references('id').inTable('skills').onDelete('CASCADE');
            t.timestamp('hour', { useTz: true }).notNullable();
            t.bigInteger('xp').notNullable().defaultTo(0);
            t.primary(['player_id', 'skill_id', 'hour']);
        });
        await knex.raw('CREATE INDEX xp_hourly_hour ON xp_hourly (hour)');
    }

    if (!(await knex.schema.hasTable('item_census'))) {
        await knex.schema.createTable('item_census', t => {
            t.date('day').notNullable();
            t.integer('item_id').notNullable().references('id').inTable('items').onDelete('CASCADE');
            t.bigInteger('total').notNullable();
            t.primary(['day', 'item_id']);
        });
    }

    if (!(await knex.schema.hasTable('server_flags'))) {
        await knex.schema.createTable('server_flags', t => {
            t.string('key', 40).primary();
            t.jsonb('value').notNullable();
            t.integer('updated_by').nullable().references('id').inTable('players').onDelete('SET NULL');
            t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    for (const table of ['server_flags', 'item_census', 'xp_hourly', 'player_reports', 'staff_alerts', 'staff_notes', 'staff_actions']) {
        await knex.schema.dropTableIfExists(table);
    }
    for (const column of ['trade_hold_reason', 'trade_hold_at']) {
        if (await knex.schema.hasColumn('players', column)) await knex.schema.alterTable('players', t => { t.dropColumn(column); });
    }
}
