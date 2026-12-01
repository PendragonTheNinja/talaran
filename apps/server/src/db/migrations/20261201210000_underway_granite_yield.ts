import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// More than one rock a swing, set per node (Nathan, 2026-11-30): Underway's
// granite swings run 30 seconds against Origrund's 20, so each gave less
// granite an hour than the first island's. Each swing now rolls once:
// third_rock_pct gives three, the next second_rock_pct gives two, the rest one
// (services/mining.ts rocksForSwing). Underway: 10% three, 40% two, so at least
// two half the time and about 1.6 a swing on average.
//
// The node was renamed to plain "Granite" by 20261126140000; it is found by its
// own drop table, the one Underway granite has.

const UNDERWAY_KEY = 'mining:rock:granite@antura';

export async function up(knex: Knex): Promise<void> {
    for (const column of ['second_rock_pct', 'third_rock_pct']) {
        if (!(await knex.schema.hasColumn('resource_nodes', column))) {
            await knex.schema.alterTable('resource_nodes', (t) => {
                t.integer(column).notNullable().defaultTo(0);
            });
        }
    }
    if (!(await hasContent(knex))) return;
    const n = await knex('resource_nodes').where({ drop_source_key: UNDERWAY_KEY }).update({ second_rock_pct: 40, third_rock_pct: 10 });
    if (!n) throw new Error(`underway_granite_yield: no node with drop table ${UNDERWAY_KEY}`);
}

export async function down(knex: Knex): Promise<void> {
    for (const column of ['third_rock_pct', 'second_rock_pct']) {
        if (await knex.schema.hasColumn('resource_nodes', column)) {
            await knex.schema.alterTable('resource_nodes', (t) => {
                t.dropColumn(column);
            });
        }
    }
}
