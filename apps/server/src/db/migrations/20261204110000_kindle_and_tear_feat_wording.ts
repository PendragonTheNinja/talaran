import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Two descriptions that told players the wrong thing (forum and Nathan,
// 2026-12-04).
//
// Kindle: "the work done here goes further" read as more of everything for any
// work, and the spell is refused at a place with no gathering. It raises the XP
// of the gathering a place offers (KINDLE_SKILLS in services/spells.ts); the
// numbers line under it is code (spellTermsWords).
//
// Held the Line: "Stand at a tear until it closes" read as any tear that
// closes. It counts only tears that were HELD, the whole horde brought down,
// where the player made at least the tear's minimum kills (tears_held in
// services/feats.ts).

const KINDLE_OLD = 'Light the ground where you stand, so the work done here goes further for everyone who comes to do it, for a while. You are rewarded for each of them.';
const KINDLE_NEW = 'Light the ground where you stand. For a while, gathering there teaches more: whoever comes to chop, mine, fish, forage, or hunt at that spot learns more from each try. Only the gathering the place offers can be kindled, and you learn something from every try made by someone else.';

const FEAT_OLD = 'Stand at a tear until it closes, and bring down your share of what came through.';
const FEAT_NEW = 'Be one of those who drive a whole horde back: bring down your share before the last of what came through a tear falls.';

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    const spell = await knex('spells').where({ key: 'kindle' }).update({ description: KINDLE_NEW, updated_at: knex.fn.now() });
    if (spell !== 1) throw new Error(`kindle_and_tear_feat_wording: expected the kindle spell row, found ${spell}`);
    const feat = await knex('feats').where({ slug: 'held-the-line' }).update({ description: FEAT_NEW });
    if (feat !== 1) throw new Error(`kindle_and_tear_feat_wording: expected the held-the-line feat, found ${feat}`);
}

export async function down(knex: Knex): Promise<void> {
    await knex('spells').where({ key: 'kindle' }).update({ description: KINDLE_OLD, updated_at: knex.fn.now() });
    await knex('feats').where({ slug: 'held-the-line' }).update({ description: FEAT_OLD });
}
