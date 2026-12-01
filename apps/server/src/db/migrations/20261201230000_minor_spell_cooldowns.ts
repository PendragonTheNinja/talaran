import type { Knex } from 'knex';
import { hasContent } from '../../lib/migrationContent';

// The minor spells wait less (Nathan, 2026-11-30): gem supply already limits how
// much anyone casts, and a cooldown on a cheap, small spell only kept players
// from using what they had lit. Wearsight: 1 minute; Sending: 2 minutes. The
// strong spells keep theirs (Daily Step, Portal, Kindle, Tether, Larder Ward).
//
// Cast XP follows the cooldown (services/spells.ts castMinutes), and is capped
// so a spell recast the moment it is ready teaches at most a fifth of its band:
// lighting gems stays the way to train.

const NEW: Record<string, number> = { wearsight: 60, sending: 120 };
const OLD: Record<string, number> = { wearsight: 600, sending: 600 };

export async function up(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    for (const [key, seconds] of Object.entries(NEW)) {
        const n = await knex('spells').where({ key }).update({ cooldown_kind: 'timer', cooldown_seconds: seconds });
        if (!n) throw new Error(`minor_spell_cooldowns: spell "${key}" not found`);
    }
}

export async function down(knex: Knex): Promise<void> {
    if (!(await hasContent(knex))) return;
    for (const [key, seconds] of Object.entries(OLD)) {
        await knex('spells').where({ key }).update({ cooldown_seconds: seconds });
    }
}
