import type { Knex } from 'knex';

// Islet names by ballot (Nathan, 2026-11-30; forum, "Alternate Island Naming
// System Proposition"): up to three players who land on an unnamed islet each
// put a name to the Harbor Council; staff screen each; when three stand
// approved, a Town Crier poll puts them to every player, and the one with the
// most votes goes on the charts for good (services/isletNames.ts).
//
//   islet_name_proposals.status: pending (before staff), approved (on the
//     ballot), rejected, chosen (won the vote), lost.
//   One name a player an islet while it stands (pending or approved); the old
//     one-name-waits-per-islet index goes, since three may wait.
//   crier_polls.islet_location_id: the islet a poll is the ballot for. One
//     ballot an islet, ever, since its name is for good.

export async function up(knex: Knex): Promise<void> {
    await knex.raw('DROP INDEX IF EXISTS islet_name_proposals_one_pending');
    await knex.raw('ALTER TABLE islet_name_proposals DROP CONSTRAINT IF EXISTS islet_name_proposals_status_check');
    await knex.raw(`ALTER TABLE islet_name_proposals ADD CONSTRAINT islet_name_proposals_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'chosen', 'lost'))`);
    // A name approved under the old rules went straight on the charts: it is chosen, not a ballot entry.
    await knex('islet_name_proposals').where({ status: 'approved' }).update({ status: 'chosen' });
    await knex.raw(`CREATE UNIQUE INDEX IF NOT EXISTS islet_name_proposals_one_each ON islet_name_proposals (location_id, player_id) WHERE status IN ('pending', 'approved')`);
    if (!(await knex.schema.hasColumn('crier_polls', 'islet_location_id'))) {
        await knex.schema.alterTable('crier_polls', (t) => {
            t.integer('islet_location_id').nullable().references('id').inTable('locations').onDelete('SET NULL');
        });
        await knex.raw('CREATE UNIQUE INDEX crier_polls_one_islet_ballot ON crier_polls (islet_location_id) WHERE islet_location_id IS NOT NULL');
    }
}

export async function down(knex: Knex): Promise<void> {
    if (await knex.schema.hasColumn('crier_polls', 'islet_location_id')) {
        await knex.raw('DROP INDEX IF EXISTS crier_polls_one_islet_ballot');
        await knex.schema.alterTable('crier_polls', (t) => {
            t.dropColumn('islet_location_id');
        });
    }
    await knex.raw('DROP INDEX IF EXISTS islet_name_proposals_one_each');
    // Names that won or lost a ballot read as chosen and turned down under the old rules.
    await knex('islet_name_proposals').where({ status: 'chosen' }).update({ status: 'approved' });
    await knex('islet_name_proposals').where({ status: 'lost' }).update({ status: 'rejected' });
    await knex.raw('ALTER TABLE islet_name_proposals DROP CONSTRAINT IF EXISTS islet_name_proposals_status_check');
    await knex.raw(`ALTER TABLE islet_name_proposals ADD CONSTRAINT islet_name_proposals_status_check CHECK (status IN ('pending', 'approved', 'rejected'))`);
    // The old rule let one name wait an islet: keep the earliest waiting, turn the rest down.
    await knex.raw(`UPDATE islet_name_proposals p SET status = 'rejected', reason = 'Set aside when ballots were undone.'
        WHERE status = 'pending' AND EXISTS (SELECT 1 FROM islet_name_proposals q WHERE q.location_id = p.location_id AND q.status = 'pending' AND q.id < p.id)`);
    await knex.raw(`CREATE UNIQUE INDEX IF NOT EXISTS islet_name_proposals_one_pending ON islet_name_proposals (location_id) WHERE status = 'pending'`);
}
