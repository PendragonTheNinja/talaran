import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// A new character starts with nothing (Nathan, 2026-11-30). Quank hands over the
// first tools when his talk is done: a hatchet, a pickaxe, a fishing rod, and the
// Novice's Pony, beside the coin he already gave. STARTER_ITEMS in
// services/newPlayer.ts is empty from this change.
//
// Georemy handed a rod on accepting his lesson, the only way a new player had
// one; this took it away, and 20261201180000 gives it back (Nathan: he still
// gives one).
// Quank's lines that said the teachers give tools say they teach instead.

const QUANK_QUEST = 'A Word From Quank';
const GEOREMY_QUEST = 'The Luxmere Investigation';

const QUANK_REWARD_NEW = [
    { itemName: 'Ambren Hatchet', qty: 1 },
    { itemName: 'Ambren Pickaxe', qty: 1 },
    { itemName: 'Ambren Fishing Rod', qty: 1 },
    { itemName: "Novice's Pony", qty: 1 },
];
const QUANK_REWARD_OLD = [{ itemName: "Novice's Pony", qty: 1 }];
const GEOREMY_START_OLD = [{ itemName: 'Ambren Fishing Rod', qty: 1 }];

// [npc, stage, old line, new line]
const LINES: [string, string, string, string][] = [
    ['Quank', 'long_2',
        'Go to them and they will GIVE you the tools. Free. Nobody buys their way into a trade here. I think that is rather lovely and nobody agrees with me.',
        'Go to them and they will TEACH you. Free. Nobody buys their way into a trade here. I think that is rather lovely and nobody agrees with me.'],
    ['Quank', 'short_2',
        'Every place have teacher. Teacher name start with Geo. Teacher give tool free. Go find teacher.',
        'Every place have teacher. Teacher name start with Geo. Teacher teach free. Go find teacher.'],
    ['Quank', 'ready',
        'Take these. The pony is old and she is honest, and she is quicker between towns than your own two feet, which are, if I may, not much. And a little coin, so you begin with something rattling.',
        'Take these. A hatchet for the trees, a pickaxe for the rock, a rod for the water. Old, all three, and they still bite. And the pony. She is old and she is honest, and she is quicker between towns than your own two feet, which are, if I may, not much. And a little coin, so you begin with something rattling.'],
    ['Quank', 'ready',
        'Now. Put the pony on properly, she does no good stood in a bag. Then go somewhere that is not here. Anywhere. The road out is on your map.',
        'Now. Put the pony on properly, she does no good stood in a bag, and the tools too. Then go somewhere that is not here. Anywhere. The road out is on your map.'],
    ['Georemy', 'offer',
        'Three, so I know it was not luck. Take the rod. I carry a spare, and no patience for a man who borrows one twice.',
        'Three, so I know it was not luck. Bring your own rod. I have no patience for a man who borrows one.'],
];

async function itemsExist(knex: Knex, names: string[]) {
    for (const name of names) {
        if (!(await knex('items').where({ name }).first())) throw new Error(`quank_starter_kit: item "${name}" not found`);
    }
}

async function questByName(knex: Knex, name: string) {
    const quest = await knex('quests').where({ name }).first();
    if (!quest) throw new Error(`quank_starter_kit: quest "${name}" not found`);
    return quest;
}

/** Swap one dialogue line for another; already swapped is fine, neither present is loud. */
async function swapLine(knex: Knex, npcName: string, stage: string, from: string, to: string) {
    const npc = await knex('npcs').where({ name: npcName }).first();
    if (!npc) throw new Error(`quank_starter_kit: NPC "${npcName}" not found`);
    const row = await knex('npc_dialogues').where({ npc_id: npc.id, stage_key: stage }).first();
    if (!row) throw new Error(`quank_starter_kit: ${npcName} has no "${stage}" stage`);
    const lines: string[] = row.text_lines;
    if (lines.includes(to)) return;
    const at = lines.indexOf(from);
    if (at < 0) throw new Error(`quank_starter_kit: ${npcName} "${stage}" no longer has the line starting "${from.slice(0, 40)}"`);
    const next = [...lines];
    next[at] = to;
    await knex('npc_dialogues').where({ id: row.id }).update({ text_lines: next });
}

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    await itemsExist(knex, QUANK_REWARD_NEW.map(i => i.itemName));

    const quank = await questByName(knex, QUANK_QUEST);
    await knex('quests').where({ id: quank.id }).update({ reward_items: JSON.stringify(QUANK_REWARD_NEW) });

    const georemy = await questByName(knex, GEOREMY_QUEST);
    await knex('quests').where({ id: georemy.id }).update({ start_items: null });

    for (const [npc, stage, from, to] of LINES) await swapLine(knex, npc, stage, from, to);
}

export async function down(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;

    const quank = await questByName(knex, QUANK_QUEST);
    await knex('quests').where({ id: quank.id }).update({ reward_items: JSON.stringify(QUANK_REWARD_OLD) });

    const georemy = await questByName(knex, GEOREMY_QUEST);
    await knex('quests').where({ id: georemy.id }).update({ start_items: JSON.stringify(GEOREMY_START_OLD) });

    for (const [npc, stage, from, to] of LINES) await swapLine(knex, npc, stage, to, from);
}
