import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// Georemy still hands a rod over when his lesson is taken up (Nathan,
// 2026-11-30), though Quank now gives one too. Undoes the Georemy half of
// 20261201170000_quank_starter_kit: his start rod and his line about it.

const GEOREMY_QUEST = 'The Luxmere Investigation';
const START_ITEMS = [{ itemName: 'Ambren Fishing Rod', qty: 1 }];
const LINE_WITH_ROD = 'Three, so I know it was not luck. Take the rod. I carry a spare, and no patience for a man who borrows one twice.';
const LINE_WITHOUT = 'Three, so I know it was not luck. Bring your own rod. I have no patience for a man who borrows one.';

async function swapLine(knex: Knex, from: string, to: string) {
    const npc = await knex('npcs').where({ name: 'Georemy' }).first();
    if (!npc) throw new Error('georemy_keeps_his_rod: NPC "Georemy" not found');
    const row = await knex('npc_dialogues').where({ npc_id: npc.id, stage_key: 'offer' }).first();
    if (!row) throw new Error('georemy_keeps_his_rod: Georemy has no "offer" stage');
    const lines: string[] = row.text_lines;
    if (lines.includes(to)) return;
    const at = lines.indexOf(from);
    if (at < 0) throw new Error(`georemy_keeps_his_rod: Georemy "offer" has neither line about the rod`);
    const next = [...lines];
    next[at] = to;
    await knex('npc_dialogues').where({ id: row.id }).update({ text_lines: next });
}

async function quest(knex: Knex) {
    const q = await knex('quests').where({ name: GEOREMY_QUEST }).first();
    if (!q) throw new Error(`georemy_keeps_his_rod: quest "${GEOREMY_QUEST}" not found`);
    return q;
}

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    if (!(await knex('items').where({ name: 'Ambren Fishing Rod' }).first())) throw new Error('georemy_keeps_his_rod: item "Ambren Fishing Rod" not found');
    await knex('quests').where({ id: (await quest(knex)).id }).update({ start_items: JSON.stringify(START_ITEMS) });
    await swapLine(knex, LINE_WITHOUT, LINE_WITH_ROD);
}

export async function down(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    await knex('quests').where({ id: (await quest(knex)).id }).update({ start_items: null });
    await swapLine(knex, LINE_WITH_ROD, LINE_WITHOUT);
}
