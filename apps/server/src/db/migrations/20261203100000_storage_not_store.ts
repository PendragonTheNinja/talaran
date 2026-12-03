import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// "Store" meant two things (forum, 2026-12-02): a player's shop, and the
// storage at their homestead or shop. The spells that reach into storage now
// say storage. The server's own lines say the same (services/spells.ts,
// services/husbandry.ts).

const DESCRIPTIONS: [string, string, string][] = [
    ['larder_ward',
        'Set a ward over the pens at your farmstead. While it holds, an empty trough is filled from your store and the bedding can wait. The more head you keep, the more it takes.',
        'Set a ward over the pens at your homestead. While it holds, an empty trough is filled from your homestead storage and the bedding can wait. The more head you keep, the more it takes.'],
    ['sending',
        'Send one stack from your pack to a store of your own, or fetch one back, from anywhere on the island.',
        "Send one stack from your pack to your homestead's storage or your shop's, or fetch one back, from anywhere on the island."],
];

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    for (const [key, , text] of DESCRIPTIONS) {
        const n = await knex('spells').where({ key }).update({ description: text });
        if (n !== 1) throw new Error(`storage_not_store: spell ${key} not found`);
    }
}

export async function down(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    for (const [key, text] of DESCRIPTIONS) {
        await knex('spells').where({ key }).update({ description: text });
    }
}
