import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Each invader speaks for a tear it leads (Nathan, 2026-12-01): its own warning
// line and opening line, so a tear no longer says the same thing every time its
// realm comes through. The first creature staff pick leads the tear
// (services/invasions.ts sendTear); a creature with no line of its own, and a
// tear sent by whole realms, falls back to the realm's. A warning hints at what
// is coming without naming it; the opening says what came through.
// {location} is filled in when the tear is sent.

const LINES: [string, string, string][] = [
    ['myrmex',
        'Something is digging under {location}. The ground ticks and clicks like a pot coming to the boil, and the air smells of hot brass.',
        'A tear has opened over {location}, and ants the size of sheepdogs are pouring out of it, brass-shelled, their jaws working.'],
    ['pwca',
        'A little light has been bobbing about the fields outside {location}, the kind you follow when you are lost. Do not follow it.',
        'A tear has opened over {location}. A lantern on a stick came through first, and the Pwca after it, a goat one moment and a gray horse the next.'],
    ['spartos',
        'The soil around {location} was turned over in the night, in straight furrows nobody plowed. Something has been sown there.',
        'A tear has opened over {location}, and men in bronze are standing up out of the furrows with their spears already in hand.'],
    ['gwyllgi',
        'No dog in {location} will go out tonight. They stand at the doors and growl at the hedges.',
        'A tear has opened over {location}. Two red eyes came out of it, then a great black mastiff around them, then more.'],
    ['stymphalian_bird',
        'Bronze feathers are falling on {location}, one at a time, edge first. One went clean through a cart\'s canvas.',
        'A tear has opened over {location} onto a marsh under a hard sun, and the birds are coming through it, shaking knives from their wings.'],
    ['afanc',
        'Every tree by the water at {location} has been gnawed halfway through overnight, and the water has risen a hand\'s width.',
        'A tear has opened over {location}, and the Afanc are dragging themselves out of it: beavers the size of boats, with crocodile mouths.'],
    ['khalkotauros',
        'The grass around {location} is scorched in hoof prints, cloven, and the prints are still smoking.',
        'A tear has opened over {location}. Bulls of bronze are coming through it at a trot, bellowing fire, their hides ringing like bells.'],
    ['cwn_annwn',
        'Hounds are giving tongue somewhere past {location}, a long way off. Listen. They are getting quieter, and that means nearer.',
        'A tear has opened over {location}, and the white hounds with red ears are through it, running low and silent.'],
    ['teumessian_fox',
        'A red fox has been seen at {location}, and seen again, and again. Nobody has seen it move.',
        'A tear has opened over {location}. Foxes are slipping through it, each one a step further off than it was a moment ago.'],
    ['gwiber',
        'Something long and winged has been circling {location} since morning, too high to make out. The swallows have all gone.',
        'A tear has opened over {location}, and serpents with wings are dropping out of it, green-black and quick as a whip.'],
    ['crommyonian_sow',
        'The ground at {location} is shaking in a slow, heavy rhythm, like something very large walking a long way off.',
        'A tear has opened over {location}. Through it came a sow the size of a hay cart, and she did not come alone.'],
    ['huntsman_of_annwn',
        'A horn was heard over {location} at noon, very faint. The old folk there are telling everyone to stay indoors.',
        'A tear has opened over {location}. Riders in gray are coming out of it at a walk, horns at their belts, choosing what to chase.'],
];

export async function up(knex: Knex): Promise<void> {
    for (const col of ['tear_warning_line', 'tear_open_line']) {
        if (!(await knex.schema.hasColumn('creatures', col))) {
            await knex.schema.alterTable('creatures', (t) => { t.text(col).nullable(); });
        }
    }
    if (!(await hasContent(knex))) return;
    for (const [key, warning, open] of LINES) {
        const n = await knex('creatures').where({ key }).update({ tear_warning_line: warning, tear_open_line: open });
        if (n !== 1) throw new Error(`invader_tear_lines: creature ${key} not found`);
    }
}

export async function down(knex: Knex): Promise<void> {
    for (const col of ['tear_warning_line', 'tear_open_line']) {
        if (await knex.schema.hasColumn('creatures', col)) {
            await knex.schema.alterTable('creatures', (t) => { t.dropColumn(col); });
        }
    }
}
