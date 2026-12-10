import type { Knex } from 'knex';

// One-time tips (services/tips.ts; The_Bubbleman's forum post and Nathan,
// 2026-12-09): a short card the first time a player meets something the
// Manual explains but nobody reads first. The words are content (`tips`, one
// row a moment, `{name}` filled from what the moment knows); which tips a
// player has been given is `player_tips`, whose unique pair is the gate, so a
// tip is offered once ever. `player_settings.show_tips` turns them off.
// The 1.0 wipe CLEARS player_tips and turns show_tips back on (scripts/wipe1_0.ts;
// Nathan, 2026-12-10): every account meets the tips afresh.

const TIPS: { key: string; title: string; body: string }[] = [
    {
        key: 'sure_uses',
        title: 'Tools wear out',
        body: 'Your {item} has given all its sure uses. Every tool gets a set number of uses that cannot break it, and after that each use has a small chance to. It may last a good while yet, but it is worth having a spare, or the makings of one, put by.',
    },
    {
        key: 'first_talar',
        title: 'Light to spend',
        body: 'You hold Talar of your own now. Spells are learned by keeping a vigil: go to the Seam Chapel at the Talar Rift, open its Spells tab, and offer a charged gem. Wearsight can be learned from the start.',
    },
    {
        key: 'tally_boards',
        title: 'Tally boards',
        body: 'You can build a tally board now. A board shows how your waiting work on its island is coming along: fields, pens, the kiln, a fire left burning. Each island keeps its own boards, and more boards need more licenses.',
    },
    {
        key: 'first_fall',
        title: 'You fell',
        body: 'You wake in Talador, wherever the fight was. Everything you carried and wore lies where you fell (after a fall on an islet, at the port you sailed from). For {minutes} minutes it is yours alone: go back and choose Take back your things, and your gear goes back on. After that, anyone may pick it up. The Tether spell holds it for you longer.',
    },
    {
        key: 'bot_check',
        title: 'A check now and then',
        body: 'Every so often the game stops your work to ask a quick question, to be sure someone is there. Answer it and the work goes on where it left off. A wrong answer only means trying again. The wait between checks grows the longer you have played, from half an hour to a full hour.',
    },
    {
        key: 'tier_two',
        title: 'A new tier',
        body: 'Level 13 in {skill} opens the second tier of its work, and your level-up card names what is new. Where a tool does the work, one of the new tier, such as Serph, works it fastest; a tool of the tier below still does the job, only slower.',
    },
    {
        key: 'locked_chest',
        title: 'A locked chest',
        body: 'Some chests come locked. Geoffrey in Emberra will open the lock for a fee: ask him about chests. Once the lock is off, open the chest itself from your pack.',
    },
    {
        key: 'homestead',
        title: 'Your fields',
        body: 'A field\'s soil changes as you farm it. Most crops take from it when harvested, peas and broad beans give back, and turnips and berries leave it be. A field left empty rests up a step every 18 hours, and manure lifts it at once. Rich soil gives a quarter more at harvest; worn-out soil, a good deal less.',
    },
    {
        key: 'first_pen',
        title: 'Your pen',
        body: 'Animals grow and produce only while their pen is fed and mucked out. Let it run empty and they simply wait. Nothing in Talaran dies of neglect; you only lose the time.',
    },
    {
        key: 'manual',
        title: 'The Manual',
        body: 'Not sure what to do next? The Manual covers every skill: where it is done, what it needs, and what it pays. Every item has a page of its own too, saying where it comes from and what it is for.',
    },
    {
        key: 'tear',
        title: 'A tear has opened',
        body: 'Creatures from somewhere else are coming through a tear. Events shows where it opened. Every kill there takes one from the horde, and when the tear closes, the three with the most kills are paid in gold.',
    },
    {
        key: 'broken_bench_tool',
        title: 'A broken bench tool',
        body: 'Your {item} has broken in its place at your bench. The bench still works, at half speed, until you fit a new one there. Tap the broken tool on the bench to clear it away.',
    },
];

export async function up(knex: Knex): Promise<void> {
    if (!(await knex.schema.hasTable('tips'))) {
        await knex.schema.createTable('tips', (t) => {
            t.string('key', 40).primary();
            t.string('title', 80).notNullable();
            t.text('body').notNullable();
            t.boolean('is_active').notNullable().defaultTo(true);
        });
    }
    if (!(await knex.schema.hasTable('player_tips'))) {
        await knex.schema.createTable('player_tips', (t) => {
            t.integer('player_id').notNullable().references('id').inTable('players').onDelete('CASCADE');
            t.string('tip_key', 40).notNullable();
            /** What the moment knew, for the tip's `{name}`s. */
            t.jsonb('vars').notNullable().defaultTo('{}');
            t.timestamp('offered_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
            /** Put away by the player; null while it waits to be shown. */
            t.timestamp('seen_at', { useTz: true }).nullable();
            t.primary(['player_id', 'tip_key']);
        });
    }
    if (!(await knex.schema.hasColumn('player_settings', 'show_tips'))) {
        await knex.schema.alterTable('player_settings', (t) => {
            t.boolean('show_tips').notNullable().defaultTo(true);
        });
    }
    // The words are content, upserted by key (a fresh database has no content
    // tables to check, and these need none).
    for (const tip of TIPS) {
        await knex('tips').insert(tip).onConflict('key').merge(['title', 'body']);
    }
}

export async function down(knex: Knex): Promise<void> {
    if (await knex.schema.hasColumn('player_settings', 'show_tips')) {
        await knex.schema.alterTable('player_settings', (t) => t.dropColumn('show_tips'));
    }
    await knex.schema.dropTableIfExists('player_tips');
    await knex.schema.dropTableIfExists('tips');
}
