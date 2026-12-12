import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Daily Step reaches any island (Nathan, 2026-12-12): anywhere the player has
// walked to before, over land roads and the crossings between islands, never
// an islet (stepTargets in services/spells.ts). A fall holds it back an hour
// (holdDailyStepWithin in services/groundItems.ts), so it is no quick way back
// to a death pile on another island. The description said "on this island".

const OLD = 'Step out of one place and into another you have walked to before on this island. Once a day. The longer the road you skip, the more it takes out of you.';
const NEW = 'Step out of one place and into another you have walked to before, on any island. Once a day. The longer the way you skip, the more it takes out of you, and a fall leaves you too shaken to step for an hour.';

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    const n = await knex('spells').where({ key: 'daily_step' }).update({ description: NEW, updated_at: knex.fn.now() });
    if (n !== 1) throw new Error(`daily_step_any_island: expected the daily_step spell row, found ${n}`);
}

export async function down(knex: Knex): Promise<void> {
    await knex('spells').where({ key: 'daily_step' }).update({ description: OLD, updated_at: knex.fn.now() });
}
