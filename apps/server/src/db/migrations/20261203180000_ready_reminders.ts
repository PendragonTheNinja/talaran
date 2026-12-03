import type { Knex } from 'knex';

// Slow clocks that finish while nobody is watching (services/readyReminders.ts;
// Nathan, 2026-12-03): a field ripe, ale ready to draw off, hides tanned, the
// kiln done, a pen stopped for want of feed or mucking. A sweep finds them and
// sends one phone notice for each; a row here marks a moment already told, so
// it is told once. Emptied by the 1.0 wipe (scripts/wipe1_0.ts).

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('ready_reminders_sent'))) {
        await knex.schema.createTable('ready_reminders_sent', (t) => {
            t.string('kind', 12).notNullable();        // crops | ale | tanning | kiln | pens
            t.integer('ref_id').notNullable();          // the plot, job, or pen
            t.timestamp('due_at', { useTz: true }).notNullable();
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.timestamp('sent_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            t.primary(['kind', 'ref_id', 'due_at']);
            t.index(['sent_at']);
        });
    }
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTableIfExists('ready_reminders_sent');
}
