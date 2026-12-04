import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Kindle lights any skill but combat's (Nathan, 2026-12-04; forum, Bubbleman):
// whatever work the place offers, from skillLocations in services/worldEvents.ts.
// Its rule is code (kindleSkillsHere in services/spells.ts); its words are the row's.
// 20261204110000 had just worded it for gathering alone.

const BEFORE = 'Light the ground where you stand. For a while, gathering there teaches more: whoever comes to chop, mine, fish, forage, or hunt at that spot learns more from each try. Only the gathering the place offers can be kindled, and you learn something from every try made by someone else.';
const AFTER = 'Light the ground where you stand and name the work. For a while, that work teaches more there: whoever comes to do it learns more from each try, at any trade the place offers but fighting. You learn something from every try made by someone else.';

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    const changed = await knex('spells').where({ key: 'kindle' }).update({ description: AFTER, updated_at: knex.fn.now() });
    if (changed !== 1) throw new Error(`kindle_any_skill: expected the kindle spell row, found ${changed}`);
}

export async function down(knex: Knex): Promise<void> {
    await knex('spells').where({ key: 'kindle' }).update({ description: BEFORE, updated_at: knex.fn.now() });
}
