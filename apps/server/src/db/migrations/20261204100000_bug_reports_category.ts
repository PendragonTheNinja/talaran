import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Bug Reports, a forum category of its own beside Feedback (Nathan,
// 2026-12-04). Feedback is general thoughts on the game, good or bad, and ideas;
// a bug wants steps, not votes, so Bug Reports has voting off. A category may
// carry a template that a new thread's box starts with (post_template; client
// ForumPanel.tsx), and Bug Reports does. Staff move misfiled threads with
// POST /api/forum/threads/:id/move.

const BUG_REPORTS = 'Bug Reports';

const BUG_DESCRIPTION =
    'Something broken? Say what happened, what you expected, and how to make it happen again. ' +
    'If someone has already reported it, reply there with where it happened to you.';

// Bold prompts read as headings, and keep the post's drop cap off (ForumPanel opensWithLetter).
const BUG_TEMPLATE = [
    '**What happened:**',
    '',
    '',
    '**What you expected:**',
    '',
    '',
    '**How to make it happen again:**',
    '1. ',
    '2. ',
    '3. ',
    '',
    '**Phone or computer, and which browser:**',
    '',
].join('\n');

const FEEDBACK_OLD = 'Share your thoughts on the game. Upvote ideas you love, downvote ones you disagree with.';
const FEEDBACK_NEW =
    'Your thoughts on the game, good or bad, and ideas to make it better. ' +
    'Upvote ideas you love, downvote ones you disagree with. Found a bug? Bug Reports is the place.';

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasColumn('forum_categories', 'post_template'))) {
        await knex.schema.alterTable('forum_categories', (t) => {
            t.text('post_template').nullable();
        });
    }

    // A fresh database gets its categories from content:import.
    if (!(await hasContent(knex))) return;

    const feedback = await knex('forum_categories').where({ name: 'Feedback' }).first();
    if (!feedback) throw new Error('bug_reports_category: no Feedback category to place Bug Reports beside');

    await knex('forum_categories').where({ id: feedback.id }).update({ description: FEEDBACK_NEW, updated_at: knex.fn.now() });

    const existing = await knex('forum_categories').where({ name: BUG_REPORTS }).first();
    if (existing) {
        await knex('forum_categories').where({ id: existing.id }).update({
            description: BUG_DESCRIPTION,
            post_template: BUG_TEMPLATE,
            has_voting: false,
            updated_at: knex.fn.now(),
        });
        return;
    }

    // Right after Feedback: everything below it moves down one place.
    const at = Number(feedback.sort_order) + 1;
    await knex('forum_categories').where('sort_order', '>=', at).increment('sort_order', 1);
    await knex('forum_categories').insert({
        name: BUG_REPORTS,
        description: BUG_DESCRIPTION,
        sort_order: at,
        staff_only: false,
        admin_post_only: false,
        auto_lock_days: false,
        lock_after_days: null,
        has_voting: false,
        post_template: BUG_TEMPLATE,
    });
}

export async function down(knex: Knex): Promise<void> {
    const bugs = await knex('forum_categories').where({ name: BUG_REPORTS }).first();
    const feedback = await knex('forum_categories').where({ name: 'Feedback' }).first();
    if (bugs) {
        // Its threads go back to Feedback rather than vanish with the category (threads cascade).
        const [{ n }] = await knex('forum_threads').where({ category_id: bugs.id }).count('* as n');
        if (Number(n) > 0 && !feedback) throw new Error('bug_reports_category down: no Feedback to move its threads to');
        if (feedback) await knex('forum_threads').where({ category_id: bugs.id }).update({ category_id: feedback.id });
        await knex('forum_categories').where({ id: bugs.id }).del();
        await knex('forum_categories').where('sort_order', '>', bugs.sort_order).decrement('sort_order', 1);
    }
    if (feedback) await knex('forum_categories').where({ id: feedback.id }).update({ description: FEEDBACK_OLD });
    if (await knex.schema.hasColumn('forum_categories', 'post_template')) {
        await knex.schema.alterTable('forum_categories', (t) => { t.dropColumn('post_template'); });
    }
}
