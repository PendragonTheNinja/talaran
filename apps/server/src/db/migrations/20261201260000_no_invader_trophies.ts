import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Invaders drop no trophies (Nathan, 2026-12-01): the twelve trophy items made
// by 20261127130000_invasion_realms go, with their drops and their names on
// each island's Spoils of the Fight. Invasions never reached live, so nobody
// holds one there; deleting the item row takes any test copies, museum cases,
// and firsts with it (their foreign keys cascade). The invaders' goods, coin,
// and rare gear stay.
//
// down() puts them back as invasion_realms made them, at 1 in 150.

const ANTURA = 'Antura';
const TROPHY_ODDS = 150;

// [creature key, item, Antura's?, description], as in invasion_realms.
const TROPHIES: [string, string, boolean, string][] = [
    ['myrmex', 'Ant-gold Nugget', false, 'A lump of soft yellow gold, scored all over by small sharp jaws. The ant had been saving it.'],
    ['pwca', "Pwca's Lantern", false, 'A little tin lantern on a hazel stick, still warm. It lights itself when it is dark and nobody is holding it.'],
    ['spartos', "Sown Dragon's Tooth", false, 'A tooth as long as a hand, curved and yellow, with earth still in the root. Nobody sensible plants it.'],
    ['gwyllgi', "Gwyllgi's Eye", false, 'A round red stone that glows faintly in the dark. Hold it up to a lonely road at night and it shows you who is following.'],
    ['stymphalian_bird', 'Bronze Feather', false, 'A feather of thin bronze, sharp along both edges and heavy as a knife. It rings when you flick it.'],
    ['afanc', 'Afanc Skull', false, 'A broad flat skull with two great orange front teeth, worn to chisels. Weed still hangs from the eye holes.'],
    ['khalkotauros', 'Bronze Hoof', true, 'A cloven hoof of solid bronze, still too hot to hold for long. It leaves a black print on whatever it is set down on.'],
    ['cwn_annwn', 'Red Ear of Annwn', true, 'A hound\'s ear, white fur outside, bright red within, and always warm. Dogs will not come near it.'],
    ['teumessian_fox', 'Teumessian Brush', true, 'A fox\'s tail, deep russet with a white tip. Set it down and look away, and it is never quite where you left it.'],
    ['gwiber', 'Gwiber Fang', true, 'A long hooked fang, hollow, with a bead of something green still in the tip. Handle it by the root.'],
    ['crommyonian_sow', "Sow's Tusk", true, 'A tusk as long as a forearm and thick as a wrist, curved back on itself. Whatever it was, it was never a pig.'],
    ['huntsman_of_annwn', 'Horn of Annwn', true, 'A hunting horn of pale horn and silver. Blow it and, very far off, hounds answer.'],
];
const NAMES = TROPHIES.map(t => t[1]);

// An island's Spoils of the Fight, or null where that museum or exhibit is not
// built (nothing names a trophy there, so there is nothing to change).
async function spoils(knex: Knex, island: string | null): Promise<{ id: number; match: any[] } | null> {
    const museum = island
        ? await knex('museums').where({ island }).first('id')
        : await knex('museums').where({ key: 'taiar' }).first('id');
    if (!museum) return null;
    const exhibit = await knex('museum_exhibits').where({ museum_id: museum.id, name: 'Spoils of the Fight' }).first('id', 'match');
    if (!exhibit) return null;
    const match = typeof exhibit.match === 'string' ? JSON.parse(exhibit.match) : (exhibit.match ?? []);
    return { id: exhibit.id, match };
}

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    for (const island of [null, ANTURA]) {
        const ex = await spoils(knex, island);
        if (!ex) continue;
        await knex('museum_exhibits').where({ id: ex.id })
            .update({ match: JSON.stringify(ex.match.filter(m => !NAMES.includes(m?.name))) });
    }
    // Drops, cases, held copies, and firsts all cascade from the item row.
    await knex('items').whereIn('name', NAMES).delete();
}

export async function down(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    for (const [creatureKey, name, antura, description] of TROPHIES) {
        const creature = await knex('creatures').where({ key: creatureKey }).first('id');
        if (!creature) throw new Error(`no_invader_trophies: creature ${creatureKey} not found`);
        const row = {
            name, type: 'material', subtype: 'trophy', tier: antura ? 2 : 1,
            level_required: 1, description, is_active: true, island: antura ? ANTURA : null,
        };
        const had = await knex('items').where({ name }).first('id');
        if (had) await knex('items').where({ id: had.id }).update(row);
        else await knex('items').insert(row);
        const item = await knex('items').where({ name }).first('id');
        const sourceKey = `combat:${creatureKey}`;
        if (!(await knex('drop_table_entries').where({ source_key: sourceKey, item_id: item.id }).first('id'))) {
            await knex('drop_table_entries').insert({ source_key: sourceKey, item_id: item.id, chance_one_in: TROPHY_ODDS, chance_percent: null, min_qty: 1, max_qty: 1, is_active: true });
        }
    }
    for (const island of [null, ANTURA]) {
        const ex = await spoils(knex, island);
        if (!ex) continue;
        const names = TROPHIES.filter(t => t[2] === (island === ANTURA)).map(t => t[1]);
        for (const name of names) if (!ex.match.some(m => m?.name === name)) ex.match.push({ name });
        await knex('museum_exhibits').where({ id: ex.id }).update({ match: JSON.stringify(ex.match) });
    }
}
