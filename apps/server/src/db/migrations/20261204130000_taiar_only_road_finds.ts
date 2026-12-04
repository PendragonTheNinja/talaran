import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// The Tarnished Coin and the Chipped Arrowhead are Taiar's road finds, never
// Antura's (Nathan, 2026-12-04). 20261121150000 left their island empty, which
// reads as every island (loadRoadFinds in services/travelEvents.ts); Antura has
// finds of its own on its roads (the Bent Horseshoe and the rest).

const TAIAR = 'Taiar Island';
const KEYS = ['tarnished_coin', 'chipped_arrowhead'];

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    const island = await knex('locations').where({ region: TAIAR }).first('id');
    if (!island) throw new Error(`taiar_only_road_finds: no place on ${TAIAR}`);
    const changed = await knex('road_finds').whereIn('key', KEYS).update({ region: TAIAR, updated_at: knex.fn.now() });
    if (changed !== KEYS.length) throw new Error(`taiar_only_road_finds: expected ${KEYS.length} finds (${KEYS.join(', ')}), found ${changed}`);
}

export async function down(knex: Knex): Promise<void> {
    await knex('road_finds').whereIn('key', KEYS).update({ region: null, updated_at: knex.fn.now() });
}
