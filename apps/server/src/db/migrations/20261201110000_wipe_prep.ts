import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Ready for the 1.0 wipe (docs/wipe-1.0-plan.md; Nathan, 2026-11-30).
//
// 1. Alpha Pioneer: a feat of its own kind, 'granted', that the evaluator
//    never measures (services/feats.ts measure() returns 0 for it), so only the
//    wipe gives it: to every account that did at least an hour of actions in
//    the alpha. Hidden, so nobody sees it as something to earn.
// 2. A third way a name change was paid, 'free_alpha': the wipe re-marks the
//    alpha's free changes so they stop counting and everyone has theirs again
//    (services/nameChange.ts counts only 'free'), while the history staff see
//    is kept.

const PIONEER = {
    slug: 'alpha-pioneer',
    name: 'Alpha Pioneer',
    description: 'Did an hour of honest work in Talaran before 1.0, in the days of its alpha.',
    title: 'the Pioneer',
    badge: '⚑',
    badge_key: 'alpha-pioneer',
    criterion_kind: 'granted',
    criterion_target: null,
    criterion_value: 1,
    category: 'Alpha',
    is_hidden: true,
    display_order: 950,
    is_active: true,
};

async function nameChangeCheck(knex: Knex, values: string[]): Promise<void> {
    const found = await knex.raw(`
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'player_name_changes'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%paid_with%'`);
    for (const row of found.rows) await knex.raw(`ALTER TABLE player_name_changes DROP CONSTRAINT "${row.conname}"`);
    await knex.raw(`ALTER TABLE player_name_changes ADD CONSTRAINT player_name_changes_paid_with_check
        CHECK (paid_with IN (${values.map(v => `'${v}'`).join(', ')}))`);
}

export async function up(knex: Knex): Promise<void> {
    if (await knex.schema.hasTable('player_name_changes')) {
        await nameChangeCheck(knex, ['free', 'token', 'free_alpha']);
    }
    // Feats are content: a fresh database gets this one from content:import.
    if (!(await hasContent(knex))) return;
    const had = await knex('feats').where({ slug: PIONEER.slug }).first('id');
    if (had) await knex('feats').where({ id: had.id }).update(PIONEER);
    else await knex('feats').insert(PIONEER);
}

export async function down(knex: Knex): Promise<void> {
    if (await knex.schema.hasTable('player_name_changes')) {
        await knex('player_name_changes').where({ paid_with: 'free_alpha' }).update({ paid_with: 'free' });
        await nameChangeCheck(knex, ['free', 'token']);
    }
    await knex('players').where({ worn_badge: PIONEER.badge_key }).update({ worn_badge: null });
    await knex('players').where({ worn_title: PIONEER.title }).update({ worn_title: null });
    const feat = await knex('feats').where({ slug: PIONEER.slug }).first('id');
    if (feat) {
        await knex('player_feats').where({ feat_id: feat.id }).delete();
        await knex('feats').where({ id: feat.id }).delete();
    }
}
