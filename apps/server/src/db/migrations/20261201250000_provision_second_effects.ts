import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Provisions worth their making (Nathan, 2026-11-30; forum, "Provision Change
// Requests"). Two changes, no new foods:
//
// 1. A second effect on the existing provisions:
//    - items.buff_spares_tools: while it lasts, the tools of its skill do not
//      wear (services/toolWear.ts). Every provision that names a skill.
//    - items.buff_bonus / buff_bonus_magnitude: one more thing for a few:
//      'arrow_recovery' (Poacher's Supper: that share of the arrows a hunt would
//      have lost come back), 'seed_return' (Ploughman's Lunch: that many points
//      more chance a sown seed comes back), 'coin_luck' (Meadowsweet Draught:
//      that much more gold in every find; the 1%-of-XP gold rule raises the
//      amount, never how often).
// 2. The skill speed provisions from 1.5% to 5%: a provision should save more
//    time than it costs to make, and 1.5% for five hours saved minutes.
//    Poacher's Supper's double yield from 4.5% to 8%.
//
// Their words are worked out on the server (lib/provisionSeconds.ts), never here.

const SPEED = ["Drover's Pottage", "Fisherman's Stew", "Miner's Pasty", "Ploughman's Lunch", "Smith's Supper", "Woodsman's Bannock", "Wright's Loaf"];
const OLD_SPEED = 1.5;
const NEW_SPEED = 5;
const POACHER = "Poacher's Supper";
const BONUS: Record<string, { key: string; magnitude: number }> = {
    [POACHER]: { key: 'arrow_recovery', magnitude: 50 },
    ["Ploughman's Lunch"]: { key: 'seed_return', magnitude: 10 },
    ['Meadowsweet Draught']: { key: 'coin_luck', magnitude: 50 },
};

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('items', 'buff_spares_tools'))) {
        await knex.schema.alterTable('items', (t) => {
            t.boolean('buff_spares_tools').notNullable().defaultTo(false);
            t.string('buff_bonus', 32).nullable();
            t.decimal('buff_bonus_magnitude', 8, 2).nullable();
        });
    }
    if (!(await hasContent(knex))) return;

    for (const name of [...SPEED, POACHER, ...Object.keys(BONUS)]) {
        if (!(await knex('items').where({ name }).first('id'))) throw new Error(`provision_second_effects: item "${name}" not found`);
    }
    // Every provision that names a skill spares that skill's tools.
    await knex('items').whereNotNull('buff_effect').whereNotNull('buff_skill').update({ buff_spares_tools: true });
    await knex('items').whereIn('name', SPEED).update({ buff_magnitude: NEW_SPEED });
    await knex('items').where({ name: POACHER }).update({ buff_magnitude: 8 });
    for (const [name, b] of Object.entries(BONUS)) {
        await knex('items').where({ name }).update({ buff_bonus: b.key, buff_bonus_magnitude: b.magnitude });
    }
}

export async function down(knex: Knex): Promise<void> {
    if (await hasContent(knex)) {
        await knex('items').whereIn('name', SPEED).update({ buff_magnitude: OLD_SPEED });
        await knex('items').where({ name: POACHER }).update({ buff_magnitude: 4.5 });
    }
    if (await knex.schema.hasColumn('items', 'buff_spares_tools')) {
        await knex.schema.alterTable('items', (t) => {
            t.dropColumn('buff_spares_tools');
            t.dropColumn('buff_bonus');
            t.dropColumn('buff_bonus_magnitude');
        });
    }
}
