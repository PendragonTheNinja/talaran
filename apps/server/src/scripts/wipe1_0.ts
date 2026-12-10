/**
 * The 1.0 wipe (docs/wipe-1.0-plan.md; Nathan, 2026-11-30).
 *
 *   pnpm wipe:1.0                                     a dry run: does all of it, prints, rolls back
 *   pnpm wipe:1.0 --backup <file> --yes-wipe-the-alpha   does it, and commits
 *
 * Accounts stay; progress goes. One transaction: any failure, or any of the
 * checks at the end, rolls back everything, so a run either completes
 * entirely or changes nothing. The dry run is the same code ending in a
 * rollback, so what it reports is exactly what the real run will do.
 *
 * Safety:
 *   - Every table that refers to a player must be named below as KEEP, CLEAR,
 *     or SPECIAL. A table nobody has decided about stops the run, so one added
 *     between now and the day cannot slip through.
 *   - Clearing a table must never cascade into a KEEP table; checked first.
 *   - Refuses while anything else is connected to the database (the game
 *     server holds connections): stop it with `pm2 stop talaran` first.
 *   - The real run needs `--backup <file>`: a pg_dump of this database, made
 *     within the last day.
 */

import fs from 'fs';
import knexLib, { type Knex } from 'knex';
import { setUpNewPlayerWithin } from '../services/newPlayer';
import { STORE_TITLES } from '../services/store';
import { ALPHA_ARCHIVE } from '../lib/alphaArchive';

// ── What happens to every table that refers to a player ──────────────────────

/** Untouched: accounts, money, purchases, settings, moderation, community. */
const KEEP = [
    'taler_purchases', 'taler_ledger', 'taler_adjustments', 'store_gifts', 'player_unlocks',
    'player_settings', 'player_palettes', 'push_subscriptions', 'player_journal_notes', 'player_ignores', 'player_friendships',
    'mod_permissions', 'mutes', 'warnings', 'filter_flags', 'filter_warnings',
    // anti-cheat evidence (docs/anti-cheat-plan.md)
    'player_connections', 'player_sessions', 'behaviour_events', 'input_hourly', 'known_households', 'known_household_members',
    'countdowns',
    // staff records (docs/anti-cheat-plan.md, staff tools)
    'staff_actions', 'staff_notes', 'staff_alerts', 'player_reports', 'xp_hourly', 'server_flags',
    'forum_poll_votes', 'forum_post_votes', 'forum_posts', 'forum_thread_follows', 'forum_thread_reads', 'forum_threads', 'messages', 'news_posts',
    'crier_chit_ledger', 'crier_poll_dismissals', 'crier_poll_responses', 'crier_polls',
    'content_changes', 'manual_pages',
    'guilds', 'guild_members', 'guild_applications', 'guild_invites',
    'guild_forum_categories', 'guild_forum_posts', 'guild_forum_threads',
];

/** Kept in part: see wipeSpecial. */
const SPECIAL = ['player_feats', 'player_pets', 'player_name_changes', 'workstations'];

/** Emptied: everything earned by playing, and the world's record of it. */
const CLEAR = [
    // what a character has and does
    'player_actions', 'combat_fights', 'player_inventory', 'player_equipment', 'player_loadouts', 'death_loadouts',
    'player_liquids', 'player_bait', 'player_item_wear', 'player_buffs', 'player_round_buffs', 'larder_wards',
    'player_skills', 'player_stats', 'player_talar', 'player_talar_open_gem', 'player_spells',
    'player_away', 'player_away_gains', 'ready_reminders_sent', 'player_tips',
    'player_quests', 'player_quest_objectives', 'player_errands', 'errand_log', 'player_daily_tasks', 'player_daily_accepts', 'player_item_locks',
    'player_creature_kills', 'player_drop_luck', 'player_sea_chest_luck', 'player_hints',
    'player_exploration', 'player_fishing_discoveries', 'player_fishing_records', 'player_foraging_discoveries',
    'player_artefacts_found', 'player_islet_finds', 'player_islets_found', 'player_quank_met', 'player_sailor_found',
    'player_item_firsts', 'player_animals', 'player_traps', 'player_tally_licences',
    // property, work in progress, boats, and trade
    'player_properties', 'property_hires', 'property_partners', 'property_storage_ledger', 'shop_transactions',
    'tally_boards', 'kiln_jobs', 'tanning_jobs', 'brew_jobs',
    'player_vessels', 'player_voyages', 'vessel_builds', 'vessel_build_hands', 'ship_log_voyages',
    'portals', 'portal_riders', 'trades', 'trade_offers', 'trade_gold', 'gold_ledger',
    'npc_purchase_daily', 'npc_sale_daily', 'travel_log', 'loot_log_sources', 'loot_shares', 'skill_snapshots', 'ground_pickups',
    // guild halls (the guilds themselves are kept)
    'guild_halls', 'guild_hall_contributions', 'guild_hall_hands', 'guild_storage_ledger', 'guild_storage_requests',
    // the world's history
    'item_firsts', 'road_firsts', 'skill_milestone_firsts', 'museum_donations',
    'chronicle_deeds', 'chronicle_lines', 'chronicle_mentions', 'chronicle_ballads',
    'islet_names', 'islet_name_proposals', 'ore_veins', 'ground_items', 'chat_messages',
    'world_events', 'world_event_participation', 'world_event_shares', 'world_event_want_sales', 'invasion_rewards',
];

/** World tables with no player in them that are emptied too. */
const CLEAR_WORLD = ['chronicle_days', 'chronicle_verse_uses', 'ground_item_despawns', 'loot_log_entries'];

/** What a kept account goes back to: a new character's values (the column defaults). */
const PLAYER_RESET = {
    gold: 0, hp_missing: 0, total_seconds_played: 0, tally_licences: 1, failed_bot_checks: 0,
    first_login: true, has_seen_welcome: false,
    last_bot_check: null, bot_check_answer: null, loot_reset_at: null, chronicle_seen_day: null,
    // Every account confirms its email again for 1.0 (Nathan, 2026-11-30): the
    // alpha's accounts were all marked verified without a link, and an address
    // that was never real should not carry into the permanent server.
    email_verified_at: null, verify_token: null, verify_token_expires: null, verify_sent_at: null,
};

/** Did at least an hour of actions: the XP law pays at least this much for every hour of work. */
const PIONEER_XP = 2000;

// ── The run ──────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const REAL = args.includes('--yes-wipe-the-alpha');
const backupAt = args.indexOf('--backup');
const BACKUP = backupAt >= 0 ? args[backupAt + 1] : null;

class Rollback extends Error {}
class Refusal extends Error {}

const count = async (x: Knex | Knex.Transaction, table: string, where?: (q: Knex.QueryBuilder) => void) => {
    const q = x(table); if (where) where(q);
    return Number((await q.count<{ n: string }[]>('* as n'))[0].n);
};

async function main(): Promise<void> {
    if (!process.env.DATABASE_URL) throw new Refusal('DATABASE_URL is not set.');
    // One connection of our own, so any other connection belongs to someone else.
    const db = knexLib({ client: 'pg', connection: process.env.DATABASE_URL, pool: { min: 1, max: 1 } });
    try {
        await preflight(db);
        console.log(REAL ? '\nTHE WIPE: this run commits.\n' : '\nDry run: everything below is done, then rolled back. Nothing changes.\n');
        try {
            await db.transaction(async trx => {
                const report = await wipe(trx);
                for (const line of report) console.log(line);
                if (!REAL) throw new Rollback();
            });
            console.log('\nDone. The wipe is committed.');
        } catch (e) {
            if (e instanceof Rollback) { console.log('\nDry run finished: rolled back, nothing changed.'); return; }
            throw e;
        }
    } finally {
        await db.destroy();
    }
}

async function preflight(db: Knex): Promise<void> {
    const others = await db.raw(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`);
    if (others.rows[0].n > 0) {
        throw new Refusal(`${others.rows[0].n} other connection(s) to this database. Stop the game server (pm2 stop talaran) and close any other session, then run again.`);
    }
    if (REAL) {
        if (!BACKUP) throw new Refusal('The real run needs --backup <file>: a pg_dump of this database from today.');
        const st = fs.existsSync(BACKUP) ? fs.statSync(BACKUP) : null;
        if (!st || st.size < 1024) throw new Refusal(`No backup at ${BACKUP}, or it is empty.`);
        if (Date.now() - st.mtimeMs > 24 * 3600 * 1000) throw new Refusal(`The backup ${BACKUP} is more than a day old. Make a fresh one.`);
    }

    // Every table that refers to a player is decided.
    const fks = (await db.raw(`
        SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent, c.confdeltype::text AS on_delete
        FROM pg_constraint c WHERE c.contype = 'f'`)).rows as { child: string; parent: string; on_delete: string }[];
    const playerTables = [...new Set(fks.filter(f => f.parent === 'players').map(f => f.child))];
    const decided = new Set([...KEEP, ...SPECIAL, ...CLEAR]);
    const undecided = playerTables.filter(t => !decided.has(t));
    if (undecided.length) {
        throw new Refusal(`These tables refer to players and are not in KEEP, CLEAR, or SPECIAL in scripts/wipe1_0.ts: ${undecided.join(', ')}. Decide each one, then run again.`);
    }
    for (const t of [...decided, ...CLEAR_WORLD]) {
        const exists = (await db.raw(`SELECT to_regclass(?) AS r`, [t])).rows[0].r;
        if (!exists) throw new Refusal(`scripts/wipe1_0.ts names a table that does not exist: ${t}.`);
    }

    // Emptying a CLEAR table must not cascade into a KEEP table.
    const clearing = new Set([...CLEAR, ...CLEAR_WORLD]);
    const keeping = new Set(KEEP);
    const bad = fks.filter(f => clearing.has(f.parent) && keeping.has(f.child) && f.on_delete === 'c');
    if (bad.length) throw new Refusal(`Clearing would cascade into kept tables: ${bad.map(b => `${b.parent} -> ${b.child}`).join(', ')}.`);
}

async function wipe(trx: Knex.Transaction): Promise<string[]> {
    const out: string[] = [];
    const say = (s: string) => out.push(s);

    // ── Before: what must survive, to check against at the end ──
    const keptIds: number[] = (await trx('players').where({ is_guest: false }).pluck('id')).map(Number);
    const guestIds: number[] = (await trx('players').where({ is_guest: true }).pluck('id')).map(Number);
    const talersBefore = await talerBalances(trx);
    const keptBefore = await keptRowCounts(trx, keptIds);

    say(`Accounts kept: ${keptIds.length}. Guest accounts deleted: ${guestIds.length}.`);

    // 1. Alpha Pioneer, before the stats that measure it are cleared.
    const pioneer = await trx('feats').where({ slug: 'alpha-pioneer' }).first('id');
    if (!pioneer) throw new Error('The Alpha Pioneer feat is missing: run the migrations first (20261201110000_wipe_prep).');
    const pioneers: number[] = (await trx('player_stats as s').join('players as p', 'p.id', 's.player_id')
        .where('p.is_guest', false).where('s.total_xp_earned', '>=', PIONEER_XP).pluck('p.id')).map(Number);
    if (pioneers.length) {
        await trx('player_feats').insert(pioneers.map(id => ({ player_id: id, feat_id: pioneer.id })))
            .onConflict(['player_id', 'feat_id']).ignore();
    }
    say(`Alpha Pioneers (${PIONEER_XP.toLocaleString('en-US')}+ XP earned): ${pioneers.length}.`);

    // 2. Guests go entirely (their rows cascade with them).
    if (guestIds.length) await trx('players').whereIn('id', guestIds).delete();

    // 3. Tear spots belong to their events; they go before the events do.
    const tearSpots = await trx('fighting_spots').whereNotNull('world_event_id').delete();
    say(`Tear fighting spots removed: ${tearSpots}.`);

    // 4. Empty every CLEAR table.
    say('');
    say('Cleared:');
    for (const t of [...CLEAR, ...CLEAR_WORLD]) {
        const n = await count(trx, t);
        await trx(t).delete();
        if (n) say(`  ${t.padEnd(32)} ${n.toLocaleString('en-US')}`);
    }

    // 5. The special cases.
    say('');
    for (const line of await wipeSpecial(trx)) say(line);
    for (const line of await archiveAlphaForum(trx)) say(line);

    // 6. Every kept account back to a new character, then set up as one.
    const town = await trx('locations').where({ name: 'Talador' }).first('id');
    if (!town) throw new Error('No location named Talador to start in.');
    await trx('players').whereIn('id', keptIds).update({ ...PLAYER_RESET, current_location_id: town.id });
    await tidyWorn(trx, keptIds);
    for (const id of keptIds) await setUpNewPlayerWithin(trx, id, { noteArrival: false });
    say(`Accounts reset to a new character in Talador: ${keptIds.length}.`);
    // Every account meets the tips afresh, even one that turned them off (Nathan, 2026-12-10; services/tips.ts).
    const tipsBack = await trx('player_settings').where({ show_tips: false }).update({ show_tips: true });
    say(`Tips turned back on for ${tipsBack} account${tipsBack === 1 ? '' : 's'}.`);

    // ── After: check, or roll back ──
    say('');
    for (const line of await verify(trx, keptIds, talersBefore, keptBefore)) say(line);
    return out;
}

/**
 * The public forum's alpha threads move into one read-only category (Nathan,
 * 2026-12-06), so 1.0 opens on an empty forum and nothing is lost. Every
 * thread in a public category moves, locked, its old category written before
 * its title ("[Bug Reports] Bucket vanishes"); staff move back anything still
 * live with the forum's Move tool. Staff-only categories (the Staff Forum) are
 * left where they are, since the archive is public; guild forums and news posts
 * are separate tables and untouched. Posts, votes, and read marks move with
 * their threads, so no row is lost (verify() still counts them).
 */
async function archiveAlphaForum(trx: Knex.Transaction): Promise<string[]> {
    const out: string[] = [];
    let archive = await trx('forum_categories').where({ name: ALPHA_ARCHIVE.name }).first('id');
    if (!archive) {
        const last = await trx('forum_categories').max<{ m: number | null }>('sort_order as m').first();
        [archive] = await trx('forum_categories').insert({
            name: ALPHA_ARCHIVE.name,
            description: ALPHA_ARCHIVE.description,
            sort_order: Number(last?.m ?? 0) + 1,
            staff_only: false,
            admin_post_only: true,
            auto_lock_days: false,
            lock_after_days: null,
            has_voting: false,
        }).returning('id');
    }
    const archiveId = Number(archive!.id);
    const from: { id: number; name: string }[] = await trx('forum_categories')
        .where({ staff_only: false }).whereNot({ id: archiveId }).orderBy('sort_order').select('id', 'name');
    const counts: string[] = [];
    let moved = 0;
    for (const cat of from) {
        const n = await trx('forum_threads').where({ category_id: cat.id }).update({
            category_id: archiveId,
            title: trx.raw('left(? || title, 200)', [`[${cat.name}] `]),
            is_locked: true,
            locked_at: trx.raw('coalesce(locked_at, now())'),
            locked_reason: trx.raw('coalesce(locked_reason, ?)', [ALPHA_ARCHIVE.lockedReason]),
        });
        moved += n;
        if (n) counts.push(`${cat.name} ${n}`);
    }
    out.push(`Forum threads moved to the ${ALPHA_ARCHIVE.name} and locked: ${moved}${counts.length ? ` (${counts.join(', ')})` : ''}. Staff-only categories left in place.`);
    return out;
}

/** The tables kept in part. */
async function wipeSpecial(trx: Knex.Transaction): Promise<string[]> {
    const out: string[] = [];
    // Feats: only the supporter steps and Alpha Pioneer survive.
    const keepFeats = await trx('feats').whereIn('criterion_kind', ['supporter', 'granted']).pluck('id');
    const feats = await trx('player_feats').whereNotIn('feat_id', keepFeats).delete();
    out.push(`Feats earned in play removed: ${feats} (supporter badges and Alpha Pioneer kept).`);
    // Pets: supporter pets stay (holiday pets are store unlocks, untouched).
    const pets = await trx('player_pets').whereNot({ source: 'supporter' }).delete();
    out.push(`Pets found in play removed: ${pets} (supporter pets kept).`);
    // Islet ballots: alpha polls are kept as polls, but no longer stand for an
    // islet, or a closed one would name it again (services/isletNames.ts).
    if (await trx.schema.hasColumn('crier_polls', 'islet_location_id')) {
        const ballots = await trx('crier_polls').whereNotNull('islet_location_id').update({ islet_location_id: null });
        out.push(`Islet ballots set loose from their islets: ${ballots}.`);
    }
    // Name changes: the alpha's free ones stop counting, so everyone has one again.
    const names = await trx('player_name_changes').where({ paid_with: 'free' }).update({ paid_with: 'free_alpha' });
    out.push(`Free name changes given back: ${names} (history kept for staff).`);
    // Workstations: every one a player owns. A public bench has no owner and stays.
    const benches = await trx('workstations').whereNotNull('player_id').delete();
    out.push(`Player-owned workstations removed: ${benches}.`);
    return out;
}

/** Worn title, badge, pet, and showcase: only what the account still owns. */
async function tidyWorn(trx: Knex.Transaction, ids: number[]): Promise<void> {
    const featRows = await trx('player_feats as pf').join('feats as f', 'f.id', 'pf.feat_id')
        .whereIn('pf.player_id', ids).select('pf.player_id', 'f.title', 'f.badge_key');
    const unlocks = await trx('player_unlocks').whereIn('player_id', ids).select('player_id', 'unlock_key');
    const pets = await trx('player_pets as pp').join('pets as p', 'p.id', 'pp.pet_id').whereIn('pp.player_id', ids).select('pp.player_id', 'p.key');
    const players = await trx('players').whereIn('id', ids).select('id', 'worn_title', 'worn_badge', 'worn_pet', 'showcase_badges', 'showcase_pets');
    for (const p of players) {
        const mine = featRows.filter(r => r.player_id === p.id);
        const owned = unlocks.filter(u => u.player_id === p.id).map(u => String(u.unlock_key));
        const titles = new Set([...mine.map(r => r.title).filter(Boolean), ...STORE_TITLES.filter(t => owned.includes(t.key)).map(t => t.title)]);
        const badges = new Set(mine.map(r => r.badge_key).filter(Boolean));
        const petKeys = new Set([...pets.filter(r => r.player_id === p.id).map(r => r.key), ...owned.filter(k => k.startsWith('pet:')).map(k => k.slice(4))]);
        await trx('players').where({ id: p.id }).update({
            worn_title: p.worn_title && titles.has(p.worn_title) ? p.worn_title : null,
            worn_badge: p.worn_badge && badges.has(p.worn_badge) ? p.worn_badge : null,
            worn_pet: p.worn_pet && petKeys.has(p.worn_pet) ? p.worn_pet : null,
            showcase_badges: (p.showcase_badges ?? []).filter((k: string) => badges.has(k)),
            showcase_pets: (p.showcase_pets ?? []).filter((k: string) => petKeys.has(k)),
        });
    }
}

async function talerBalances(x: Knex.Transaction): Promise<Map<number, number>> {
    const rows = await x('taler_ledger').select('player_id').sum<{ player_id: number; s: string }[]>('delta as s').groupBy('player_id');
    return new Map(rows.map(r => [Number(r.player_id), Number(r.s)]));
}

/** Rows in each KEEP table that belong to a kept account. */
async function keptRowCounts(x: Knex.Transaction, ids: number[]): Promise<Map<string, number>> {
    const m = new Map<string, number>();
    const cols = (await x.raw(`
        SELECT DISTINCT c.conrelid::regclass::text AS t, a.attname AS col
        FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.confrelid = 'players'::regclass`)).rows as { t: string; col: string }[];
    for (const { t, col } of cols) {
        if (!KEEP.includes(t)) continue;
        m.set(`${t}.${col}`, await count(x, t, q => { q.whereIn(col, ids); }));
    }
    return m;
}

async function verify(trx: Knex.Transaction, ids: number[], talersBefore: Map<number, number>, keptBefore: Map<string, number>): Promise<string[]> {
    const out: string[] = ['Checks:'];
    const fail = (why: string) => { throw new Error(`Check failed, rolled back: ${why}`); };

    // Talers to the coin.
    const talersAfter = await talerBalances(trx);
    for (const [id, bal] of talersBefore) {
        if (!ids.includes(id)) continue;
        if ((talersAfter.get(id) ?? 0) !== bal) fail(`player ${id}'s Talers changed`);
    }
    out.push(`  Talers unchanged for every account: ${talersBefore.size} balances.`);

    // Kept tables untouched for kept accounts.
    const keptAfter = await keptRowCounts(trx, ids);
    for (const [k, n] of keptBefore) if (keptAfter.get(k) !== n) fail(`${k} changed (${n} before, ${keptAfter.get(k)} after)`);
    out.push(`  Kept tables unchanged for kept accounts: ${keptBefore.size} checked.`);

    // Each account is a new character.
    const skills = await count(trx, 'skills');
    const skillRows = await trx('player_skills').whereIn('player_id', ids).groupBy('player_id').select('player_id').count<{ player_id: number; n: string }[]>('* as n');
    const bad = ids.filter(id => Number(skillRows.find(r => Number(r.player_id) === id)?.n ?? 0) !== skills);
    if (bad.length) fail(`${bad.length} account(s) without every skill`);
    if (await count(trx, 'player_skills', q => { q.where('xp', '>', 0); })) fail('some skill still has experience');
    if (await count(trx, 'player_stats') !== ids.length) fail('not every account has one stats row');
    out.push(`  Every account has all ${skills} skills at zero and a fresh stats row.`);

    // No gold anywhere, and the ledger agrees.
    const gold = Number((await trx('players').sum<{ s: string }[]>('gold as s'))[0].s ?? 0);
    if (gold !== 0 || await count(trx, 'gold_ledger')) fail('gold or gold ledger rows remain');
    out.push('  No gold in any purse, and the gold ledger is empty.');

    // Nothing earned is left.
    for (const t of ['player_quests', 'player_properties', 'player_animals', 'item_firsts', 'museum_donations', 'islet_names', 'chronicle_days', 'ground_items', 'guild_halls']) {
        if (await count(trx, t)) fail(`${t} is not empty`);
    }
    out.push('  Quests, property, animals, firsts, museums, islet names, the Chronicle, ground, and guild halls are empty.');

    if (await count(trx, 'players', q => { q.whereIn('id', ids).whereNotNull('email_verified_at'); })) fail('some account is still marked verified');
    out.push('  Every account must confirm its email again.');
    return out;
}

main().catch(err => {
    if (err instanceof Refusal) console.error(`\nRefused: ${err.message}\n`);
    else console.error(`\nThe wipe failed and changed nothing: ${err.message ?? err}\n`);
    process.exit(1);
});
