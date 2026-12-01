import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// The level 1 fishing rod wanted Linen Thread, and linen sat behind Foraging 7
// (flax seeds on the Creekbank), Farming 7 (planting and retting), Farming 9
// (scutching), and Crafting 5 (spinning) (forum, 2026-11-30). Nathan: flax is
// a level 1 seed and a level 1 retting. Every step of the chain now opens at
// level 1, and a new player finds flax seeds on the Sunlit Meadow too.
//
// XP follows the rate ladder (docs/xp-rebalance.md §3): an action's rate is
// R(u) = 2000 x 1.33^((u - 1) / 12) at its unlock level u, so moving one from
// level u to 1 scales its XP by 1.33^(-(u - 1) / 12). Read from each row as it
// stands, so a live value a later migration set is scaled, not replaced; a row
// already at level 1 is left alone, which makes a second run do nothing.

const RECIPES = ['Ret Flax', 'Scutch Flax', 'Spin Linen Thread'];
// Their levels before this migration, for down().
const OLD_RECIPE_LEVEL: Record<string, number> = { 'Ret Flax': 7, 'Scutch Flax': 9, 'Spin Linen Thread': 5 };
const OLD_FLAX_LEVEL = 7;
const CREEK = 'Creekbank';
const MEADOW = 'Sunlit Meadow';
const SEEDS = 'Flax Seeds';

const toLevelOne = (level: number) => Math.pow(1.33, -(level - 1) / 12);

type Drop = { itemName: string; weight: number; xp?: number; min?: number; max?: number; [k: string]: unknown };
const table = (raw: unknown): Drop[] => (typeof raw === 'string' ? JSON.parse(raw) : (raw as Drop[]) ?? []);

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;

    for (const name of RECIPES) {
        const r = await knex('recipes').where({ name }).first('id', 'required_level', 'xp');
        if (!r) throw new Error(`flax_from_level_one: recipe "${name}" not found`);
        const level = Number(r.required_level);
        if (level <= 1) continue;
        await knex('recipes').where({ id: r.id }).update({ required_level: 1, xp: Math.max(1, Math.round(Number(r.xp) * toLevelOne(level))) });
    }

    const flax = await knex('crops').where({ name: 'Flax' }).first('id', 'plant_level', 'xp_per_seed');
    if (!flax) throw new Error('flax_from_level_one: crop "Flax" not found');
    const plantLevel = Number(flax.plant_level);
    if (plantLevel > 1) {
        await knex('crops').where({ id: flax.id }).update({ plant_level: 1, xp_per_seed: Math.max(1, Math.round(Number(flax.xp_per_seed) * toLevelOne(plantLevel))) });
    }

    // Flax seeds on the Sunlit Meadow, at the share they have on the Creekbank.
    const creek = await knex('foraging_habitats').where({ name: CREEK }).first('drop_table', 'required_level');
    const meadow = await knex('foraging_habitats').where({ name: MEADOW }).first('id', 'drop_table');
    if (!creek || !meadow) throw new Error(`flax_from_level_one: habitat "${!creek ? CREEK : MEADOW}" not found`);
    const creekTable = table(creek.drop_table);
    const seeds = creekTable.find(d => d.itemName === SEEDS);
    if (!seeds) throw new Error(`flax_from_level_one: ${CREEK} has no ${SEEDS}`);
    const meadowTable = table(meadow.drop_table);
    if (!meadowTable.some(d => d.itemName === SEEDS)) {
        const creekTotal = creekTable.reduce((n, d) => n + Number(d.weight), 0);
        const share = Number(seeds.weight) / creekTotal;
        const meadowTotal = meadowTable.reduce((n, d) => n + Number(d.weight), 0);
        const weight = Math.max(1, Math.round(share * meadowTotal / (1 - share)));
        const xp = seeds.xp != null ? Math.max(1, Math.round(Number(seeds.xp) * toLevelOne(Number(creek.required_level) || 7))) : undefined;
        meadowTable.push({ ...seeds, weight, ...(xp != null ? { xp } : {}) });
        await knex('foraging_habitats').where({ id: meadow.id }).update({ drop_table: JSON.stringify(meadowTable) });
    }
}

export async function down(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    for (const name of RECIPES) {
        const r = await knex('recipes').where({ name }).first('id', 'required_level', 'xp');
        if (!r || Number(r.required_level) !== 1) continue;
        const level = OLD_RECIPE_LEVEL[name];
        await knex('recipes').where({ id: r.id }).update({ required_level: level, xp: Math.round(Number(r.xp) / toLevelOne(level)) });
    }
    const flax = await knex('crops').where({ name: 'Flax' }).first('id', 'plant_level', 'xp_per_seed');
    if (flax && Number(flax.plant_level) === 1) {
        await knex('crops').where({ id: flax.id }).update({ plant_level: OLD_FLAX_LEVEL, xp_per_seed: Math.round(Number(flax.xp_per_seed) / toLevelOne(OLD_FLAX_LEVEL)) });
    }
    const meadow = await knex('foraging_habitats').where({ name: MEADOW }).first('id', 'drop_table');
    if (meadow) {
        const t = table(meadow.drop_table).filter(d => d.itemName !== SEEDS);
        await knex('foraging_habitats').where({ id: meadow.id }).update({ drop_table: JSON.stringify(t) });
    }
}
