import type { Knex } from 'knex';

/**
 * What the scene says while Till All and Sow All work the fields one after
 * another (Nathan, 2026-12-03). Keyed like Harvest All's row: action_type
 * 'farming', kind from the action (farm_till_all -> till_all). Without them
 * the work still runs, under the farming default and a plain Stop.
 */

const ROWS = [
    {
        action_type: 'farming',
        kind: 'till_all',
        scene_text: 'You work down the fields one by one, turning the soil over ready for seed.',
        cancel_label: 'Stop Tilling',
    },
    {
        action_type: 'farming',
        kind: 'sow_all',
        scene_text: 'You walk the furrows field after field, pressing seed into the earth.',
        cancel_label: 'Stop Sowing',
    },
];

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('action_presentation'))) {
        throw new Error('till_sow_all_presentation: action_presentation does not exist. Run 20260919014211 first.');
    }
    for (const row of ROWS) {
        const existing = await knex('action_presentation').where({ action_type: row.action_type, kind: row.kind }).first();
        if (existing) {
            await knex('action_presentation').where({ id: existing.id })
                .update({ scene_text: row.scene_text, cancel_label: row.cancel_label, updated_at: knex.fn.now() });
        } else {
            await knex('action_presentation').insert(row);
        }
    }
}

export async function down(knex: Knex): Promise<void> {
    for (const row of ROWS) {
        await knex('action_presentation').where({ action_type: row.action_type, kind: row.kind }).delete();
    }
}
