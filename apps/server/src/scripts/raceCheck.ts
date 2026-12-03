/**
 * Race regression check (audit §5.5). Run before every deploy:
 *
 *     RACECHECK_DATABASE_URL=postgres://…/talaran_racecheck pnpm race:check
 *
 * Every dupe the audits proved had one shape: several requests for the same
 * thing land together, each passes the "have you got enough?" check before any
 * of them writes, and items or gold appear from nowhere. This fires those
 * requests at the REAL app (real routes, real middleware, real HTTP) and checks
 * that nothing was created or destroyed. A failure here is a dupe that would
 * have shipped.
 *
 * How it stays honest and safe:
 *   - It never touches your real data. It needs RACECHECK_DATABASE_URL, a
 *     separate throwaway database whose name contains "racecheck", and it
 *     refuses to run against DATABASE_URL. Create it once:
 *         createdb talaran_racecheck
 *   - Its schema is copied from DATABASE_URL on every run (structure only, no
 *     rows), so it tests the schema you actually have, migrations included.
 *     Needs `pg_dump` and `psql` on the PATH.
 *   - Every scenario starts from an empty database and seeds only what it
 *     needs, then runs several rounds, because a race that loses once in five
 *     tries is still a dupe.
 *   - Email is switched off for the run.
 *
 * Exit code 0 when every scenario holds, 1 when any fails.
 */
import { killXp } from '../lib/combatMath';
import 'dotenv/config';
import { execFileSync } from 'child_process';
import type { AddressInfo } from 'net';

// ── Safety, before anything connects ────────────────────────────────────────

const SOURCE_URL = process.env.DATABASE_URL;
const TARGET_URL = process.env.RACECHECK_DATABASE_URL;

function dbName(url: string): string {
    return new URL(url).pathname.replace(/^\//, '');
}

function refuse(why: string): never {
    console.error(`race:check refused: ${why}`);
    process.exit(2);
}

if (!SOURCE_URL) refuse('DATABASE_URL is not set, so there is no schema to copy.');
if (!TARGET_URL) refuse('set RACECHECK_DATABASE_URL to a throwaway database (e.g. createdb talaran_racecheck).');
if (TARGET_URL === SOURCE_URL || dbName(TARGET_URL) === dbName(SOURCE_URL)) {
    refuse('RACECHECK_DATABASE_URL points at the same database as DATABASE_URL.');
}
if (!/racecheck/i.test(dbName(TARGET_URL))) {
    refuse(`the target database "${dbName(TARGET_URL)}" must have "racecheck" in its name. Its contents are wiped every run.`);
}

// The app's db module reads DATABASE_URL when it is first imported, so point it
// at the throwaway database now, before the dynamic imports below.
process.env.DATABASE_URL = TARGET_URL;
// Emptied, never deleted: a later dotenv load (db/index.ts) refills a key that
// is missing, which on live put the mail key back, switched email verification
// on, and sent the scratch players' trusted-only requests back as 403s.
process.env.RESEND_API_KEY = '';

// ── Schema: copy the structure of the real database ─────────────────────────

function copySchema(): void {
    execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', TARGET_URL!, '-c',
        'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;'], { stdio: 'pipe' });
    const ddl = execFileSync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', SOURCE_URL!],
        { maxBuffer: 64 * 1024 * 1024 });
    execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', TARGET_URL!], { input: ddl, stdio: ['pipe', 'pipe', 'pipe'] });
}

// ── The run ─────────────────────────────────────────────────────────────────

type Db = typeof import('../db').default;

interface Ctx {
    db: Db;
    seed: Seeder;
    post: (playerId: number, path: string, body: unknown) => Promise<number>;
    /** Issue the player's token and warm their session cache, so a later burst arrives together. */
    warm: (playerId: number) => Promise<void>;
    /**
     * Fire n requests together for one player. The token is issued and the
     * session cache warmed FIRST, so every request reaches the route at the
     * same moment. Without that, each request logs in on the way and they
     * arrive staggered, which hides exactly the races this looks for.
     */
    burst: (playerId: number, n: number, fn: (i: number) => Promise<number>) => Promise<number[]>;
    itemTotal: (itemId: number) => Promise<number>;
}

interface Scenario {
    /** Audit id, e.g. "C1". */
    id: string;
    name: string;
    rounds: number;
    /** Returns null when the round held, or a description of what broke. */
    run: (ctx: Ctx, round: number) => Promise<string | null>;
}

/**
 * Inserts rows while filling any NOT NULL column that has no default and was
 * not given, so fixtures survive new required columns without edits. A
 * required foreign key cannot be guessed and must be passed explicitly.
 */
class Seeder {
    private columns = new Map<string, { name: string; type: string; maxLen: number | null; required: boolean }[]>();
    private foreignKeys = new Map<string, Set<string>>();

    constructor(private db: Db) {}

    async load(): Promise<void> {
        const { rows: cols } = await this.db.raw(`
            SELECT table_name, column_name, data_type, character_maximum_length,
                   (is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO') AS required
            FROM information_schema.columns WHERE table_schema = 'public'
            ORDER BY table_name, ordinal_position`);
        for (const c of cols) {
            if (!this.columns.has(c.table_name)) this.columns.set(c.table_name, []);
            this.columns.get(c.table_name)!.push({
                name: c.column_name, type: c.data_type, maxLen: c.character_maximum_length, required: c.required,
            });
        }
        const { rows: fks } = await this.db.raw(`
            SELECT kcu.table_name, kcu.column_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
            WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`);
        for (const f of fks) {
            if (!this.foreignKeys.has(f.table_name)) this.foreignKeys.set(f.table_name, new Set());
            this.foreignKeys.get(f.table_name)!.add(f.column_name);
        }
    }

    async row(table: string, given: Record<string, unknown>): Promise<any> {
        const cols = this.columns.get(table);
        if (!cols) throw new Error(`race:check seed: no table "${table}" in the copied schema`);
        const values: Record<string, unknown> = { ...given };
        // A confirmed email, as every real account has once verification is
        // enforced (it is wherever RESEND_API_KEY is set, live included), or
        // the trusted-only routes (drop, shops, trades, gifts, the Crier) answer
        // 403 and those scenarios fail without ever racing.
        if (table === 'players' && !('email_verified_at' in values)) values.email_verified_at = new Date();
        for (const c of cols) {
            if (!c.required || c.name in values) continue;
            if (this.foreignKeys.get(table)?.has(c.name)) {
                throw new Error(`race:check seed: ${table}.${c.name} is a required foreign key; pass it explicitly`);
            }
            values[c.name] = placeholder(table, c);
        }
        const [inserted] = await this.db(table).insert(values).returning('*');
        return inserted;
    }
}

function placeholder(table: string, c: { name: string; type: string; maxLen: number | null }): unknown {
    switch (c.type) {
        case 'integer': case 'bigint': case 'smallint': case 'numeric': case 'real': case 'double precision':
            return 0;
        case 'boolean':
            return false;
        case 'timestamp with time zone': case 'timestamp without time zone': case 'date':
            return new Date();
        case 'json': case 'jsonb':
            return JSON.stringify({});
        case 'ARRAY':
            return [];
        default: {
            const text = `${table}_${c.name}`;
            return c.maxLen ? text.slice(0, c.maxLen) : text;
        }
    }
}

async function main(): Promise<void> {
    const started = Date.now();
    console.log(`race:check: copying the schema of "${dbName(SOURCE_URL!)}" into "${dbName(TARGET_URL!)}"`);
    copySchema();

    const { default: db } = await import('../db');
    const { app, server } = await import('../index');
    const { issueSession } = await import('../lib/sessions');
    void app;

    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as AddressInfo).port;

    const seed = new Seeder(db);
    await seed.load();

    const tokens = new Map<number, string>();
    const ctx: Ctx = {
        db,
        seed,
        post: async (playerId, path, body) => {
            if (!tokens.has(playerId)) tokens.set(playerId, await issueSession(playerId));
            const r = await fetch(`http://127.0.0.1:${port}/api${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.get(playerId)}` },
                body: JSON.stringify(body),
            });
            // A service that fails unexpectedly returns { error: SERVER_ERROR }
            // and its route answers 500 (lib/serviceResult.ts). Any route that
            // still forwards that body under another status is counted as a
            // 500 anyway: in a burst it usually means a race hit the database's
            // CHECK backstop.
            const answer = await r.json().catch(() => null) as { error?: string } | null;
            return answer?.error === 'Server error' ? 500 : r.status;
        },
        warm: async (playerId) => {
            if (!tokens.has(playerId)) tokens.set(playerId, await issueSession(playerId));
            await fetch(`http://127.0.0.1:${port}/api/equipment`, {
                headers: { Authorization: `Bearer ${tokens.get(playerId)}` },
            }).then((r) => r.arrayBuffer());
        },
        burst: async (playerId, n, fn) => {
            await ctx.warm(playerId);
            return Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
        },
        itemTotal: (itemId) => itemTotal(db, itemId),
    };

    // Between rounds, clear only the tables that have rows, with DELETE in
    // foreign-key order (children before the rows they point at). TRUNCATE
    // was most of the run time: TRUNCATE players CASCADE also truncates every
    // table that references players, empty or not, and each one is rebuilt on
    // disk, which is slow on WSL. A round only fills a handful of tables, so
    // deleting those few rows is near free. If the order cannot be settled (a
    // cycle of foreign keys among the filled tables), it falls back to TRUNCATE.
    const { rows: tables } = await db.raw(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'
        AND tablename NOT LIKE 'knex_migrations%'`);
    const whichHaveRows = tables
        .map((t: any) => `SELECT '${t.tablename}' AS t WHERE EXISTS (SELECT 1 FROM "${t.tablename}")`)
        .join(' UNION ALL ');
    const { rows: fkRows } = await db.raw(`
        SELECT DISTINCT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
        FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE c.contype = 'f' AND n.nspname = 'public' AND c.conrelid <> c.confrelid`);
    const parentsOf = new Map<string, Set<string>>();
    for (const r of fkRows) {
        const child = String(r.child).replace(/^public\./, '').replace(/"/g, '');
        const parent = String(r.parent).replace(/^public\./, '').replace(/"/g, '');
        if (!parentsOf.has(child)) parentsOf.set(child, new Set());
        parentsOf.get(child)!.add(parent);
    }
    /** Children before parents, or null if the filled tables reference each other in a loop. */
    const deleteOrder = (used: string[]): string[] | null => {
        const left = new Set(used);
        const order: string[] = [];
        while (left.size) {
            // A table can go once nothing still waiting to be cleared points at it.
            const next = [...left].find((t) => ![...left].some((o) => o !== t && parentsOf.get(o)?.has(t)));
            if (!next) return null;
            order.push(next);
            left.delete(next);
        }
        return order;
    };
    const truncateAll = `TRUNCATE ${tables.map((t: any) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`;
    const wipe = async () => {
        const { rows } = await db.raw(whichHaveRows);
        const used = rows.map((r: any) => r.t as string);
        if (!used.length) return;
        const order = deleteOrder(used);
        if (!order) { await db.raw(truncateAll); return; }
        try {
            await db.transaction(async (trx) => {
                for (const t of order) await trx.raw(`DELETE FROM "${t}"`);
            });
        } catch {
            await db.raw(truncateAll);
        }
    };

    // `pnpm race:check H6 C1` runs only those ids; no arguments runs them all.
    const only = process.argv.slice(2).map((a) => a.toLowerCase());
    const chosen = only.length ? SCENARIOS.filter((s) => only.includes(s.id.toLowerCase())) : SCENARIOS;
    if (!chosen.length) refuse(`no scenario has the id ${only.join(' or ')}.`);

    let failed = 0;
    for (const s of chosen) {
        const problems: string[] = [];
        for (let round = 1; round <= s.rounds; round++) {
            await wipe();
            tokens.clear();
            try {
                const broke = await s.run(ctx, round);
                if (broke) problems.push(`round ${round}: ${broke}`);
            } catch (err) {
                problems.push(`round ${round}: threw ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        if (problems.length) failed++;
        const verdict = problems.length ? 'FAIL' : 'ok  ';
        console.log(`${verdict} ${s.id.padEnd(4)} ${s.name} (${s.rounds} rounds)`);
        for (const p of problems.slice(0, 5)) console.log(`       ${p}`);
    }

    console.log(failed
        ? `race:check: ${failed} of ${chosen.length} scenario${chosen.length === 1 ? '' : 's'} FAILED (${Date.now() - started} ms)`
        : `race:check: ${chosen.length === 1 ? 'the scenario' : `all ${chosen.length} scenarios`} held (${Date.now() - started} ms)`);

    const { io } = await import('../index');
    io.close();
    server.close();
    await db.destroy();
    process.exit(failed ? 1 : 0);
}

// ── Where an item can be ───────────────────────────────────────────────────

const SLOT_COLUMNS = [
    'head_item_id', 'neck_item_id', 'back_item_id', 'chest_item_id', 'mainhand_item_id', 'offhand_item_id',
    'legs_item_id', 'hands_item_id', 'feet_item_id', 'finger_item_id', 'mount_item_id', 'trophy_item_id',
];

/** Every copy of an item that exists anywhere: packs, stores, the ground, shop shelves, bench slots (a broken tool is not one), and worn. */
async function itemTotal(db: Db, itemId: number): Promise<number> {
    const worn = SLOT_COLUMNS.map((c) => `(SELECT count(*) FROM player_equipment WHERE ${c} = $1)`).join(' + ');
    const { rows } = await db.raw(`
        SELECT (SELECT coalesce(sum(quantity), 0) FROM player_inventory WHERE item_id = $1)
             + (SELECT coalesce(sum(quantity), 0) FROM property_storage WHERE item_id = $1)
             + (SELECT coalesce(sum(quantity), 0) FROM ground_items    WHERE item_id = $1)
             + (SELECT coalesce(sum(quantity), 0) FROM shop_listings   WHERE item_id = $1)
             + (SELECT coalesce(sum(quantity), 0) FROM guild_storage   WHERE item_id = $1)
             + (SELECT coalesce(sum(quantity), 0) FROM guild_storage_requests WHERE item_id = $1 AND status = 'approved')
             + (SELECT count(*) FROM workstation_slots ws JOIN items i ON i.name = ws.item_name WHERE i.id = $1 AND ws.broken_at IS NULL)
             + ${worn} AS total`.replace(/\$1/g, '?'), Array(7 + SLOT_COLUMNS.length).fill(itemId));
    return Number(rows[0].total);
}

// ── A small world ───────────────────────────────────────────────────────────

/** Talador, the in-game test account "Pendragon", a plain item and three wearable ones. */
async function world(ctx: Ctx) {
    const town = await ctx.seed.row('locations', { name: 'Talador' });
    const player = await ctx.seed.row('players', { username: 'Pendragon', email: 'pendragon@racecheck.test', current_location_id: town.id });
    const plank = await ctx.seed.row('items', { name: 'Oak Plank', type: 'material' });
    const hatchet = await ctx.seed.row('items', { name: 'Ambren Hatchet', type: 'tool', slot: 'mainhand', level_required: 1 });
    const axeA = await ctx.seed.row('items', { name: 'Crude Axe', type: 'tool', slot: 'mainhand', level_required: 1 });
    const axeB = await ctx.seed.row('items', { name: 'Chipped Axe', type: 'tool', slot: 'mainhand', level_required: 1 });
    return { town, player, plank, hatchet, axeA, axeB };
}

/**
 * Pendragon leading a guild whose finished tier-1 hall stands in Talador,
 * holding `capacity` items, with `officers` more members standing there too.
 * The storehouse is shared, so its races are between different players: one
 * player's requests already queue on their own player row.
 */
async function guildWorld(ctx: Ctx, capacity: number, officers = 0) {
    const w = await world(ctx);
    await ctx.db('locations').where({ id: w.town.id }).update({ region: 'Racecheck Isle' });
    const guild = await ctx.seed.row('guilds', { name: 'Racecheck Guild', tag: 'RCG', founder_id: w.player.id, leader_id: w.player.id });
    await ctx.seed.row('guild_members', { guild_id: guild.id, player_id: w.player.id, role: 'founder' });
    await ctx.db('players').where({ id: w.player.id }).update({ guild_id: guild.id, guild_tag: 'RCG', guild_role: 'founder' });
    const members: { id: number }[] = [];
    for (let i = 0; i < officers; i++) {
        const m = await ctx.seed.row('players', { username: `Officer${i}`, email: `officer${i}@racecheck.test`, current_location_id: w.town.id, guild_id: guild.id, guild_tag: 'RCG', guild_role: 'officer' });
        await ctx.seed.row('guild_members', { guild_id: guild.id, player_id: m.id, role: 'officer' });
        members.push(m);
    }
    await ctx.seed.row('guild_hall_tiers', { tier: 1, capacity, requirements: JSON.stringify([]) });
    const hall = await ctx.seed.row('guild_halls', { guild_id: guild.id, island: 'Racecheck Isle', location_id: w.town.id, tier: 1 });
    const other = await ctx.seed.row('items', { name: 'Racecheck Ore', type: 'material' });
    return { w, guild, hall, other, members };
}

/** One request from each player, all at once (sessions warmed first so they land together). */
async function together<T extends { id: number }>(ctx: Ctx, players: T[], fn: (p: T) => Promise<number>): Promise<number[]> {
    for (const p of players) await ctx.warm(p.id);
    return Promise.all(players.map(fn));
}

/**
 * Pendragon's Racecheck Skiff on the slip in Talador, its one piece wanting
 * `wanted` planks, with a mallet and saw seeded for anyone who works on it.
 */
async function hireWorld(ctx: Ctx, wanted = 7) {
    const w = await world(ctx);
    await ctx.db('locations').where({ id: w.town.id }).update({ has_slip: true });
    await ctx.seed.row('skills', { name: 'Carpentry' });
    const type = await ctx.seed.row('vessel_types', {
        key: 'rc_skiff', name: 'Racecheck Skiff', tier: 1, build_level: 1, sail_level: 1,
        pieces: JSON.stringify([{ key: 'hull', name: 'Hull', materials: [{ item: w.plank.name, qty: wanted }] }]),
    });
    const build = await ctx.seed.row('vessel_builds', { player_id: w.player.id, vessel_type_id: type.id, location_id: w.town.id });
    const mallet = await ctx.seed.row('items', { name: 'Lanai Mallet', type: 'tool', subtype: 'mallet', slot: 'mainhand' });
    const saw = await ctx.seed.row('items', { name: 'Ambren Saw', type: 'tool', subtype: 'saw', slot: 'offhand' });
    return { w, type, build, mallet, saw };
}

async function stockAt(ctx: Ctx, buildId: number, itemId: number): Promise<number> {
    return Number((await ctx.db('vessel_build_stock').where({ build_id: buildId, item_id: itemId }).first())?.quantity ?? 0);
}

async function inPack(ctx: Ctx, playerId: number, itemId: number, quantity: number) {
    await ctx.seed.row('player_inventory', { player_id: playerId, item_id: itemId, quantity });
}

async function wearing(ctx: Ctx, playerId: number, column: string, itemId: number) {
    await ctx.seed.row('player_equipment', { player_id: playerId, [column]: itemId });
}

async function homestead(ctx: Ctx, playerId: number, locationId: number, slots = 20) {
    return ctx.seed.row('player_properties', {
        player_id: playerId, location_id: locationId, type: 'homestead', storage_slots: slots,
    });
}

/** A shop in Talador owned by someone other than Pendragon, with the given storage room. */
async function shopWorld(ctx: Ctx, w: Awaited<ReturnType<typeof world>>, storageSlots = 20) {
    const owner = await ctx.seed.row('players', { username: 'Shopkeeper', email: 'keeper@racecheck.test', current_location_id: w.town.id });
    const property = await ctx.seed.row('player_properties', {
        player_id: owner.id, location_id: w.town.id, type: 'shop', storage_slots: storageSlots,
    });
    const shop = await ctx.seed.row('player_shops', { property_id: property.id, name: 'Racecheck Goods', is_open: true });
    return { owner, property, shop };
}

async function storedIn(ctx: Ctx, propertyId: number, itemId: number): Promise<number> {
    const row = await ctx.db('property_storage').where({ property_id: propertyId, item_id: itemId }).first();
    return Number(row?.quantity ?? 0);
}

/**
 * An active trade in Talador: Pendragon offers 10 planks, a second player
 * ("Trader", holding 100 gold) offers 100 gold. Neither has accepted yet and
 * both are looking at offer version 1.
 */
async function tradeWorld(ctx: Ctx, w: Awaited<ReturnType<typeof world>>) {
    const buyer = await ctx.seed.row('players', { username: 'Trader', email: 'trader@racecheck.test', current_location_id: w.town.id });
    await fund(ctx, buyer.id, 100);
    await inPack(ctx, w.player.id, w.plank.id, 10);
    const trade = await ctx.seed.row('trades', {
        player1_id: w.player.id, player2_id: buyer.id, location_id: w.town.id,
        status: 'active', offer_version: 1, player1_accepted: false, player2_accepted: false,
    });
    await ctx.seed.row('trade_offers', { trade_id: trade.id, player_id: w.player.id, item_id: w.plank.id, quantity: 10 });
    await ctx.seed.row('trade_gold', { trade_id: trade.id, player_id: buyer.id, gold_amount: 100 });
    return { buyer, trade };
}

/** One verse of each kind a four-stanza ballad needs (services/chronicleBallads.ts). */
async function balladVerses(ctx: Ctx) {
    for (const kind of ['ballad_open', 'ballad_numbers', 'ballad_deed_work', 'ballad_close']) {
        await ctx.seed.row('chronicle_verses', { kind, text: `A ${kind} for {guild}.`, needs: ['guild'] });
    }
}

/**
 * Pendragon's guild hall in Talador at tier 1, its tier 2 wanting `wanted`
 * planks, with `hands` carpenters from outside the guild named to build it,
 * each standing there with a mallet, a saw, and `planks` in the pack.
 */
async function hallHireWorld(ctx: Ctx, wanted: number, hands = 0, planks = 0) {
    const g = await guildWorld(ctx, 100);
    await ctx.seed.row('skills', { name: 'Carpentry' });
    await ctx.seed.row('guild_hall_tiers', { tier: 2, capacity: 200, requirements: JSON.stringify([{ item: g.w.plank.name, qty: wanted }]) });
    const mallet = await ctx.seed.row('items', { name: 'Lanai Mallet', type: 'tool', subtype: 'mallet', slot: 'mainhand' });
    const saw = await ctx.seed.row('items', { name: 'Ambren Saw', type: 'tool', subtype: 'saw', slot: 'offhand' });
    const crew: { id: number }[] = [];
    for (let i = 0; i < hands; i++) {
        const h = await ctx.seed.row('players', { username: `Hand${i}`, email: `hand${i}@racecheck.test`, current_location_id: g.w.town.id });
        await ctx.seed.row('player_equipment', { player_id: h.id, mainhand_item_id: mallet.id, offhand_item_id: saw.id });
        if (planks) await inPack(ctx, h.id, g.w.plank.id, planks);
        await ctx.seed.row('guild_hall_hands', { hall_id: g.hall.id, player_id: h.id });
        crew.push(h);
    }
    return { ...g, crew };
}

async function hallPurse(ctx: Ctx, hallId: number): Promise<number> {
    return Number((await ctx.db('guild_halls').where({ id: hallId }).first()).fund_gold);
}

/**
 * An NPC in Talador with a quest of `objectives`, its dialogue offering the
 * start on 'intro' and the hand-in on 'ready'. `group` makes it one of a
 * rival pair (quests.exclusive_group).
 */
async function questGiver(ctx: Ctx, townId: number, name: string, objectives: { type: string; target: string | null; amount: number }[], extra: Record<string, unknown> = {}) {
    const npc = await ctx.seed.row('npcs', { name, title: 'Racecheck', location_id: townId, is_active: true });
    const quest = await ctx.seed.row('quests', { name: `${name}'s Errand`, description: 'x', npc_name: name, location_id: townId, is_active: true, reward_gold: 100, ...extra });
    for (const [i, o] of objectives.entries()) {
        await ctx.seed.row('quest_objectives', { quest_id: quest.id, order: i + 1, description: 'x', type: o.type, target_item: o.target, required_amount: o.amount });
    }
    for (const [key, action] of [['intro', `start_quest:${quest.id}`], ['ready', `complete_talk_objective:${quest.id}`], ['progress', 'close'], ['complete', 'close'], ['rival', 'close']]) {
        await ctx.seed.row('npc_dialogues', { npc_id: npc.id, stage_key: key, text_lines: ['x'], options: JSON.stringify([{ label: 'x', next_stage: null, action }]) });
    }
    return { npc, quest };
}

/** Two errand NPCs in Talador and a one-leg errand between them carrying planks. */
async function errandWorld(ctx: Ctx) {
    const w = await world(ctx);
    const from = await ctx.seed.row('npcs', { name: 'Brother A', title: 'x', location_id: w.town.id, is_active: true, errand_pool: 'rc' });
    const to = await ctx.seed.row('npcs', { name: 'Brother B', title: 'x', location_id: w.town.id, is_active: true, errand_pool: 'rc' });
    const legs = [{ from: 'Brother A', to: 'Brother B', item: w.plank.name, offer: ['x'], waiting: ['x'], on_time: ['x'], late: ['x'], very_late: ['x'] }];
    const errand = await ctx.seed.row('errands', { key: 'rc', pool: 'rc', name: 'x', legs: JSON.stringify(legs), reward_gold: 40, reward_xp: 0 });
    return { w, from, to, errand };
}

/**
 * Pendragon wanting a tier 1 shop in Talador (Taiar's port, the islands
 * fallback), and Wright, a carpenter standing there with a mallet and saw
 * and materials for two shops in his pack. With `fee`, the hire is already made.
 */
async function propertyHireWorld(ctx: Ctx, fee: number | null = null) {
    const w = await world(ctx);
    await ctx.seed.row('skills', { name: 'Carpentry' });
    const wright = await ctx.seed.row('players', { username: 'Wright', email: 'wright@racecheck.test', current_location_id: w.town.id });
    const mallet = await ctx.seed.row('items', { name: 'Lanai Mallet', type: 'tool', subtype: 'mallet', slot: 'mainhand' });
    const saw = await ctx.seed.row('items', { name: 'Ambren Saw', type: 'tool', subtype: 'saw', slot: 'offhand' });
    await ctx.seed.row('player_equipment', { player_id: wright.id, mainhand_item_id: mallet.id, offhand_item_id: saw.id });
    const planks = await ctx.seed.row('items', { name: 'Lanai Planks', type: 'material' });
    const blocks = await ctx.seed.row('items', { name: 'Granite Block', type: 'material' });
    const nails = await ctx.seed.row('items', { name: 'Ambren Nails', type: 'material' });
    await inPack(ctx, wright.id, planks.id, 700);
    await inPack(ctx, wright.id, blocks.id, 700);
    await inPack(ctx, wright.id, nails.id, 1400);
    const hire = fee === null ? null : await ctx.seed.row('property_hires', {
        owner_id: w.player.id, carpenter_id: wright.id, kind: 'shop', work: 'establish', tier: 1, location_id: w.town.id, fee_gold: fee,
    });
    return { w, wright, planks, hire };
}

/** Shops Pendragon owns, and gold anywhere in a hire's keeping: the owner's, the carpenter's, and the fee laid. */
async function hireTally(ctx: Ctx, h: Awaited<ReturnType<typeof propertyHireWorld>>) {
    const shops = Number((await ctx.db('player_shops as s').join('player_properties as p', 'p.id', 's.property_id')
        .where('p.player_id', h.w.player.id).count({ n: '*' }).first())?.n ?? 0);
    const laid = Number((await ctx.db('property_hires').sum({ g: 'fee_gold' }).first())?.g ?? 0);
    const gold = (await goldOf(ctx, h.w.player.id)) + (await goldOf(ctx, h.wright.id)) + laid;
    return { shops, gold, planks: await ctx.itemTotal(h.planks.id) };
}

/** A burst where the number of successes legitimately varies: only server errors fail it. */
function noServerErrors(statuses: number[]): string | null {
    const errors = statuses.filter((s) => s >= 500).length;
    return errors ? `${errors} request(s) hit a server error (statuses ${statuses.join(',')}): a race reached the database backstop` : null;
}

async function talersOf(ctx: Ctx, playerId: number): Promise<number> {
    return Number((await ctx.db('taler_ledger').where({ player_id: playerId }).sum('delta as b').first())?.b ?? 0);
}

function changed(what: string, before: number, after: number): string | null {
    return before === after ? null : `${what} went ${before} -> ${after}`;
}

/** Gold is in two places that must agree: players.gold and the sum of each player's ledger rows. */
async function ledgerProblem(ctx: Ctx): Promise<string | null> {
    const { rows } = await ctx.db.raw(`
        SELECT p.username, p.gold, coalesce(sum(l.delta), 0) AS ledger
        FROM players p LEFT JOIN gold_ledger l ON l.player_id = p.id
        GROUP BY p.id HAVING p.gold <> coalesce(sum(l.delta), 0)`);
    return rows.length ? `gold and ledger disagree for ${rows[0].username}: ${rows[0].gold} vs ${rows[0].ledger}` : null;
}

async function goldOf(ctx: Ctx, playerId: number): Promise<number> {
    return Number((await ctx.db('players').where({ id: playerId }).first()).gold);
}

/** Give a player gold through the ledger, the way the game does, so reconciliation holds. */
async function fund(ctx: Ctx, playerId: number, amount: number) {
    await ctx.db('players').where({ id: playerId }).update({ gold: amount });
    await ctx.seed.row('gold_ledger', { player_id: playerId, delta: amount, balance_after: amount, reason: 'racecheck_seed' });
}

/**
 * How many of a burst must have succeeded. Without this a scenario whose
 * requests were all refused for some unrelated reason (a seeding mistake, a
 * missing requirement) would "hold" while testing nothing.
 */
/**
 * Pendragon mid-fight at a Talador spot against one creature, with the fight's
 * clocks set by the caller (services/combatFights.ts settles them on read).
 */
async function inFight(ctx: Ctx, creature: Record<string, unknown>, clock: { enemyHp: number; playerNextAt: number; enemyNextAt: number }) {
    const w = await world(ctx);
    for (const name of ['Melee', 'Defense', 'Constitution']) await ctx.seed.row('skills', { name, type: 'combat' });
    const foe = await ctx.seed.row('creatures', { key: 'rc_foe', name: 'Racecheck Rat', level: 1, xp_per_kill: 26, ...creature });
    const spot = await ctx.seed.row('fighting_spots', { key: 'rc_docks', location_id: w.town.id, name: 'The Docks', kind: 'drawn' });
    await ctx.seed.row('fighting_spot_creatures', { spot_id: spot.id, creature_id: foe.id, weight: 1 });
    const now = Date.now();
    const action = await ctx.seed.row('player_actions', {
        player_id: w.player.id, action_type: 'combat', action_data: String(spot.id), location_id: w.town.id,
        completes_at: new Date(now + 60_000), bot_check_pending: false,
    });
    await ctx.seed.row('combat_fights', {
        action_id: action.id, player_id: w.player.id, spot_id: spot.id, creature_id: foe.id, enemy_hp: clock.enemyHp,
        engage_at: new Date(now - 10_000), player_next_at: new Date(clock.playerNextAt), enemy_next_at: new Date(clock.enemyNextAt),
        settled_at: new Date(now - 10_000),
    });
    const food = await ctx.seed.row('items', { name: 'Cooked Sabreling', type: 'food', heal_amount: 30 });
    return { ...w, foe, spot, food };
}

/**
 * A tear (docs/invasions-spec.md) open at Talador with `left` of its horde
 * left, and `fighters` players each mid-fight there with a killing blow
 * overdue: whoever settles lands a kill that takes one from the horde.
 */
async function tearFight(ctx: Ctx, fighters: number, left: number) {
    const w = await world(ctx);
    for (const name of ['Melee', 'Defense', 'Constitution']) await ctx.seed.row('skills', { name, type: 'combat' });
    await ctx.seed.row('world_event_settings', { id: 1 });
    const now = Date.now();
    const event = await ctx.seed.row('world_events', {
        name: 'A tear onto Racecheck', kind: 'invasion', location_id: w.town.id, xp_multiplier: 1.25,
        pool_total: left, pool_left: left, starts_at: new Date(now - 60_000), opened_at: new Date(now - 60_000),
        ends_at: new Date(now + 3_600_000), min_kills: 1,
    });
    const foe = await ctx.seed.row('creatures', { key: 'rc_invader', name: 'Racecheck Invader', level: 1, xp_per_kill: 26, defence: 0.01 });
    const spot = await ctx.seed.row('fighting_spots', { key: 'tear_rc', location_id: w.town.id, name: 'The Tear over Talador', kind: 'chosen', world_event_id: event.id });
    await ctx.seed.row('fighting_spot_creatures', { spot_id: spot.id, creature_id: foe.id, weight: 1 });
    const blade = await ctx.seed.row('items', { name: 'Racecheck Blade', type: 'weapon', slot: 'mainhand', weapon_form: 'onehand', damage_type: 'slash', aim: 5000, power: 40 });
    const players = [w.player];
    for (let i = 1; i < fighters; i++) {
        players.push(await ctx.seed.row('players', { username: `Fighter ${i}`, email: `fighter${i}@racecheck.test`, current_location_id: w.town.id }));
    }
    for (const p of players) {
        await wearing(ctx, p.id, 'mainhand_item_id', blade.id);
        const action = await ctx.seed.row('player_actions', {
            player_id: p.id, action_type: 'combat', action_data: String(spot.id), location_id: w.town.id,
            completes_at: new Date(now + 60_000), bot_check_pending: false,
        });
        await ctx.seed.row('combat_fights', {
            action_id: action.id, player_id: p.id, spot_id: spot.id, chosen_creature_id: foe.id, creature_id: foe.id, enemy_hp: 1,
            engage_at: new Date(now - 10_000), player_next_at: new Date(now - 9_000), enemy_next_at: new Date(now + 60_000),
            settled_at: new Date(now - 10_000),
        });
    }
    return { ...w, event, spot, foe, players };
}

/** Wait for a tear's after-commit payment to land (services/invasions.ts finishTear). */
async function tearPaid(ctx: Ctx, eventId: number): Promise<boolean> {
    for (let i = 0; i < 50; i++) {
        const row = await ctx.db('world_events').where({ id: eventId }).first('rewards_paid_at');
        if (row?.rewards_paid_at) return true;
        await new Promise((r) => setTimeout(r, 100));
    }
    return false;
}

/** A two-hand weapon never shares the hands with anything in the offhand (combat step 2). */
async function bothHandsHeld(ctx: Ctx, playerId: number, twoHandIds: number[]): Promise<string | null> {
    const row = await ctx.db('player_equipment').where({ player_id: playerId }).first();
    return row && twoHandIds.includes(row.mainhand_item_id) && row.offhand_item_id
        ? `a two-hand weapon (item ${row.mainhand_item_id}) is worn beside item ${row.offhand_item_id} in the offhand`
        : null;
}

function succeeded(statuses: number[], expected: number): string | null {
    // A server error is a failure even when every total balances. With the
    // non-negative CHECK constraints in place, a missing lock usually shows up
    // as exactly this: the database refuses the write that would have minted
    // items, and the player gets a 500 instead of a clean refusal.
    const errors = statuses.filter((s) => s >= 500).length;
    if (errors) return `${errors} request(s) hit a server error (statuses ${statuses.join(',')}): a race reached the database backstop`;
    const ok = statuses.filter((s) => s >= 200 && s < 300).length;
    return ok === expected ? null : `expected ${expected} to succeed, ${ok} did (statuses ${statuses.join(',')})`;
}

// ── Scenarios ───────────────────────────────────────────────────────────────

const SCENARIOS: Scenario[] = [
    {
        id: 'C1', name: 'unequip the same worn item five times at once', rounds: 10,
        run: async (ctx) => {
            const w = await world(ctx);
            await wearing(ctx, w.player.id, 'mainhand_item_id', w.hatchet.id);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/equipment/unequip', { slot: 'mainhand' }));
            return changed('hatchets', 1, await ctx.itemTotal(w.hatchet.id)) ?? succeeded(st, 1);
        },
    },
    {
        id: 'C2', name: 'equip two different items over a worn one at once', rounds: 10,
        run: async (ctx) => {
            // Wearing a hatchet and equipping two cheap axes together: both
            // requests used to see the hatchet worn and both returned it to the
            // pack, so one hatchet became two.
            const w = await world(ctx);
            await wearing(ctx, w.player.id, 'mainhand_item_id', w.hatchet.id);
            await inPack(ctx, w.player.id, w.axeA.id, 1);
            await inPack(ctx, w.player.id, w.axeB.id, 1);
            const st = await ctx.burst(w.player.id, 2, (i) =>
                ctx.post(w.player.id, '/equipment/equip', { itemId: i === 0 ? w.axeA.id : w.axeB.id }));
            return changed('hatchets', 1, await ctx.itemTotal(w.hatchet.id))
                ?? changed('crude axes', 1, await ctx.itemTotal(w.axeA.id))
                ?? changed('chipped axes', 1, await ctx.itemTotal(w.axeB.id))
                ?? succeeded(st, 2);
        },
    },
    {
        id: 'C2', name: 'two two-hand weapons over a worn shield at once', rounds: 10,
        run: async (ctx) => {
            // A two-hand weapon puts the shield in the offhand away (combat
            // step 2). Both requests must not each find the shield and each
            // return it: the offhand is read from the locked row, like the slot.
            const w = await world(ctx);
            const shield = await ctx.seed.row('items', { name: 'Ambren Buckler', type: 'armor', subtype: 'metal_armor', slot: 'offhand', level_required: 1, armour: 10 });
            const sword = await ctx.seed.row('items', { name: 'Ambren Greatsword', type: 'weapon', subtype: 'greatsword', slot: 'mainhand', level_required: 1, weapon_form: 'twohand', damage_type: 'slash', aim: 100, power: 64 });
            const maul = await ctx.seed.row('items', { name: 'Ambren Maul', type: 'weapon', subtype: 'maul', slot: 'mainhand', level_required: 1, weapon_form: 'twohand', damage_type: 'crush', aim: 90, power: 66 });
            await wearing(ctx, w.player.id, 'offhand_item_id', shield.id);
            await inPack(ctx, w.player.id, sword.id, 1);
            await inPack(ctx, w.player.id, maul.id, 1);
            const st = await ctx.burst(w.player.id, 2, (i) =>
                ctx.post(w.player.id, '/equipment/equip', { itemId: i === 0 ? sword.id : maul.id }));
            return changed('bucklers', 1, await ctx.itemTotal(shield.id))
                ?? changed('greatswords', 1, await ctx.itemTotal(sword.id))
                ?? changed('mauls', 1, await ctx.itemTotal(maul.id))
                ?? await bothHandsHeld(ctx, w.player.id, [sword.id, maul.id])
                ?? succeeded(st, 2);
        },
    },
    {
        id: 'C2', name: 'a shield and a two-hand weapon over each other at once', rounds: 10,
        run: async (ctx) => {
            // Wearing a two-hand weapon: a shield puts it away, while a second
            // two-hand weapon swaps it out. Sent together, the weapon held at
            // the start must come back to the pack once, not twice.
            const w = await world(ctx);
            const shield = await ctx.seed.row('items', { name: 'Ambren Buckler', type: 'armor', subtype: 'metal_armor', slot: 'offhand', level_required: 1, armour: 10 });
            const sword = await ctx.seed.row('items', { name: 'Ambren Greatsword', type: 'weapon', subtype: 'greatsword', slot: 'mainhand', level_required: 1, weapon_form: 'twohand', damage_type: 'slash', aim: 100, power: 64 });
            const maul = await ctx.seed.row('items', { name: 'Ambren Maul', type: 'weapon', subtype: 'maul', slot: 'mainhand', level_required: 1, weapon_form: 'twohand', damage_type: 'crush', aim: 90, power: 66 });
            await wearing(ctx, w.player.id, 'mainhand_item_id', sword.id);
            await inPack(ctx, w.player.id, shield.id, 1);
            await inPack(ctx, w.player.id, maul.id, 1);
            const st = await ctx.burst(w.player.id, 2, (i) =>
                ctx.post(w.player.id, '/equipment/equip', { itemId: i === 0 ? shield.id : maul.id }));
            return changed('bucklers', 1, await ctx.itemTotal(shield.id))
                ?? changed('greatswords', 1, await ctx.itemTotal(sword.id))
                ?? changed('mauls', 1, await ctx.itemTotal(maul.id))
                ?? await bothHandsHeld(ctx, w.player.id, [sword.id, maul.id])
                ?? succeeded(st, 2);
        },
    },
    {
        id: 'C3', name: 'withdraw a full stored stack five times at once', rounds: 10,
        run: async (ctx) => {
            const w = await world(ctx);
            const home = await homestead(ctx, w.player.id, w.town.id);
            await ctx.seed.row('property_storage', { property_id: home.id, item_id: w.plank.id, quantity: 100 });
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/property/storage/withdraw', { itemId: w.plank.id, quantity: 100 }));
            return changed('planks', 100, await ctx.itemTotal(w.plank.id)) ?? succeeded(st, 1);
        },
    },
    {
        id: 'C3', name: 'deposit a full pack stack onto a stored stack five times at once', rounds: 10,
        run: async (ctx) => {
            // The store already holds some. The old deposit topped the stored
            // stack up once per request; with an empty store the unique stack
            // rule happened to turn the extras away, which hid the bug.
            const w = await world(ctx);
            const home = await homestead(ctx, w.player.id, w.town.id);
            await ctx.seed.row('property_storage', { property_id: home.id, item_id: w.plank.id, quantity: 5 });
            await inPack(ctx, w.player.id, w.plank.id, 100);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/property/storage/deposit', { itemId: w.plank.id, quantity: 100 }));
            return changed('planks', 105, await ctx.itemTotal(w.plank.id)) ?? succeeded(st, 1);
        },
    },
    {
        id: 'store-all', name: '"Store all shown" with two stacks five times at once', rounds: 10,
        run: async (ctx) => {
            // Each request moves both whole stacks; a later one finds them gone
            // and stores nothing, so every one answers 200. Only the totals tell.
            const w = await world(ctx);
            const home = await homestead(ctx, w.player.id, w.town.id);
            await ctx.seed.row('property_storage', { property_id: home.id, item_id: w.plank.id, quantity: 5 });
            await inPack(ctx, w.player.id, w.plank.id, 100);
            await inPack(ctx, w.player.id, w.hatchet.id, 1);
            await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/property/storage/deposit-many', { itemIds: [w.hatchet.id, w.plank.id] }));
            return changed('planks', 105, await ctx.itemTotal(w.plank.id)) ?? changed('hatchets', 1, await ctx.itemTotal(w.hatchet.id));
        },
    },
    {
        id: 'share', name: 'owner and partner each take a shared full stack three times at once', rounds: 10,
        run: async (ctx) => {
            // A shared homestead (services/propertyPartners.ts): the owner's
            // withdraw and the partner's go through different routes into the
            // same stored stack. Exactly one may have it.
            const w = await world(ctx);
            const partner = await ctx.seed.row('players', { username: 'Partner', email: 'partner@racecheck.test', current_location_id: w.town.id });
            const home = await ctx.seed.row('player_properties', { player_id: w.player.id, location_id: w.town.id, type: 'farmstead', storage_slots: 20 });
            await ctx.seed.row('property_partners', { property_id: home.id, partner_id: partner.id });
            await ctx.seed.row('property_storage', { property_id: home.id, item_id: w.plank.id, quantity: 100 });
            await Promise.all([ctx.warm(w.player.id), ctx.warm(partner.id)]);
            const st = await Promise.all([
                ...Array.from({ length: 3 }, () => ctx.post(w.player.id, '/property/storage/withdraw', { itemId: w.plank.id, quantity: 100 })),
                ...Array.from({ length: 3 }, () => ctx.post(partner.id, '/property/shared/withdraw', { propertyId: home.id, itemId: w.plank.id, quantity: 100 })),
            ]);
            const lines = await ctx.db('property_storage_ledger').where({ property_id: home.id }).count('* as n').first();
            return changed('planks', 100, await ctx.itemTotal(w.plank.id))
                ?? changed('ledger lines', 1, Number(lines?.n))
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'share-end', name: 'a partner deposits five times while the owner takes the key back', rounds: 10,
        run: async (ctx) => {
            // Ending a partnership races the partner's own moves. Whatever lands,
            // nothing is lost or made, and nothing lands after the key is gone.
            const w = await world(ctx);
            const partner = await ctx.seed.row('players', { username: 'Partner', email: 'partner@racecheck.test', current_location_id: w.town.id });
            const home = await ctx.seed.row('player_properties', { player_id: w.player.id, location_id: w.town.id, type: 'farmstead', storage_slots: 20 });
            await ctx.seed.row('property_partners', { property_id: home.id, partner_id: partner.id });
            await inPack(ctx, partner.id, w.plank.id, 50);
            await Promise.all([ctx.warm(w.player.id), ctx.warm(partner.id)]);
            const st = await Promise.all([
                ...Array.from({ length: 5 }, () => ctx.post(partner.id, '/property/shared/deposit', { propertyId: home.id, itemId: w.plank.id, quantity: 10 })),
                ctx.post(w.player.id, '/property/share/end', { propertyId: home.id }),
            ]);
            const stored = Number((await ctx.db('property_storage').where({ property_id: home.id, item_id: w.plank.id }).first())?.quantity ?? 0);
            const logged = Number((await ctx.db('property_storage_ledger').where({ property_id: home.id }).sum('delta as n'))[0].n ?? 0);
            const still = await ctx.db('property_partners').where({ property_id: home.id }).first();
            const errors = st.filter((x) => x >= 500).length;
            return changed('planks', 50, await ctx.itemTotal(w.plank.id))
                ?? changed('planks stored against the ledger', stored, logged)
                ?? (still ? 'the partnership outlived the owner taking the key back' : null)
                ?? (errors ? `${errors} request(s) hit a server error (statuses ${st.join(',')})` : null);
        },
    },
    {
        id: 'C4', name: 'drop a full stack five times at once', rounds: 10,
        run: async (ctx) => {
            const w = await world(ctx);
            await inPack(ctx, w.player.id, w.plank.id, 100);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/ground-items/drop', { itemId: w.plank.id, quantity: 100 }));
            return changed('planks', 100, await ctx.itemTotal(w.plank.id)) ?? succeeded(st, 1);
        },
    },
    {
        id: 'C4', name: 'drop 30 of 100 five times at once', rounds: 10,
        run: async (ctx) => {
            const w = await world(ctx);
            await inPack(ctx, w.player.id, w.plank.id, 100);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/ground-items/drop', { itemId: w.plank.id, quantity: 30 }));
            // 30, 30, 30, then the last 10; the fifth finds nothing left.
            return changed('planks', 100, await ctx.itemTotal(w.plank.id)) ?? succeeded(st, 4);
        },
    },
    {
        id: 'C5', name: 'load the kiln five times at once from one set of logs', rounds: 10,
        run: async (ctx) => {
            // Forty logs, a twenty-log load sent five times. Exactly one burn
            // may start, and it may take exactly twenty logs.
            const w = await world(ctx);
            const smithing = await ctx.seed.row('skills', { name: 'Smithing' });
            await ctx.seed.row('player_skills', { player_id: w.player.id, skill_id: smithing.id, xp: 0 });
            const logs = await ctx.seed.row('items', { name: 'Poor Oak Log', type: 'log', quality: 'poor', tier: 1 });
            await inPack(ctx, w.player.id, logs.id, 40);
            const st = await ctx.burst(w.player.id, 5, () =>
                ctx.post(w.player.id, '/smithing/kiln/load', { logCount: 20, quality: 'poor' }));
            const jobs = Number((await ctx.db('kiln_jobs').where({ player_id: w.player.id }).count('* as c').first())!.c);
            return (jobs === 1 ? null : `${jobs} burns started from one set of logs`)
                ?? changed('logs', 20, await ctx.itemTotal(logs.id))
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'C5', name: 'collect one finished burn ten times at once', rounds: 20,
        run: async (ctx) => {
            // Collecting is resolved by the tick, not a route, so this calls it
            // the way two overlapping resolves would. A 60-Charc burn pays 60.
            const w = await world(ctx);
            const smithing = await ctx.seed.row('skills', { name: 'Smithing' });
            await ctx.seed.row('player_skills', { player_id: w.player.id, skill_id: smithing.id, xp: 0 });
            const charc = await ctx.seed.row('items', { name: 'Charc', type: 'material' });
            await ctx.seed.row('kiln_jobs', {
                player_id: w.player.id, location_id: w.town.id, logs_added: 20, charc_yield: 60, xp_reward: 50,
                ready_at: new Date(Date.now() - 60_000), is_collected: false,
            });
            const { collectKiln } = await import('../services/smithing');
            const results = await Promise.all(Array.from({ length: 10 }, () => collectKiln(w.player.id, w.town.id)));
            const paid = results.filter((r) => r.success).length;
            return changed('Charc', 60, await ctx.itemTotal(charc.id))
                ?? (paid === 1 ? null : `${paid} collects succeeded`);
        },
    },
    {
        id: 'brew', name: 'fill the cask five times at once from one set of barley', rounds: 10,
        run: async (ctx) => {
            // services/brewing.ts startBrew: the player row is locked first and
            // one open brew per player is a unique index, so five fills of ten
            // batches take 30 Barley and 10 Meadowsweet once.
            const w = await world(ctx);
            await ctx.db('locations').where({ id: w.town.id }).update({ has_cask: true });
            const cooking = await ctx.seed.row('skills', { name: 'Cooking' });
            await ctx.seed.row('player_skills', { player_id: w.player.id, skill_id: cooking.id, xp: 2_000_000 });   // level 50
            const barley = await ctx.seed.row('items', { name: 'Barley', type: 'material' });
            const sweet = await ctx.seed.row('items', { name: 'Meadowsweet', type: 'material' });
            await inPack(ctx, w.player.id, barley.id, 60);
            await inPack(ctx, w.player.id, sweet.id, 20);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/brewing/start', { batches: 10 }));
            const jobs = Number((await ctx.db('brew_jobs').where({ player_id: w.player.id }).count('* as c').first())!.c);
            return (jobs === 1 ? null : `${jobs} brews started`)
                ?? changed('Barley', 30, await ctx.itemTotal(barley.id))
                ?? changed('Meadowsweet', 10, await ctx.itemTotal(sweet.id))
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'brew', name: 'draw off one finished brew five times at once', rounds: 10,
        run: async (ctx) => {
            // collectBrew: the flip of is_collected is the gate, so 40 Ale is paid once.
            const w = await world(ctx);
            await ctx.db('locations').where({ id: w.town.id }).update({ has_cask: true });
            await ctx.seed.row('skills', { name: 'Cooking' });
            const ale = await ctx.seed.row('items', { name: 'Ale', type: 'food' });
            await ctx.seed.row('brew_jobs', {
                player_id: w.player.id, location_id: w.town.id, batches: 10, ale_yield: 40, xp_reward: 600,
                ready_at: new Date(Date.now() - 60_000), is_collected: false,
            });
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/brewing/collect', {}));
            return changed('Ale', 40, await ctx.itemTotal(ale.id)) ?? succeeded(st, 1);
        },
    },
    {
        id: 'round', name: 'stand one round five times at once with Ale for one', rounds: 10,
        run: async (ctx) => {
            // services/rounds.ts standRound: the buyer is locked first and the
            // Ale taken all or nothing, so three Ale for three people pour once.
            const w = await world(ctx);
            await ctx.seed.row('taverns', { location_id: w.town.id, name: 'Racecheck Tavern' });
            const ale = await ctx.seed.row('items', { name: 'Ale', type: 'food' });
            const a = await ctx.seed.row('players', { username: 'Drinker A', email: 'da@racecheck.test', current_location_id: w.town.id });
            const b = await ctx.seed.row('players', { username: 'Drinker B', email: 'db@racecheck.test', current_location_id: w.town.id });
            const { markOnline, markOffline } = await import('../lib/presence');
            for (const id of [w.player.id, a.id, b.id]) markOnline(id);
            try {
                await inPack(ctx, w.player.id, ale.id, 3);
                const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/rounds', {}));
                const buffs = Number((await ctx.db('player_round_buffs').count('* as c').first())!.c);
                return changed('Ale', 0, await ctx.itemTotal(ale.id))
                    ?? (buffs === 3 ? null : `${buffs} round buffs given`)
                    ?? succeeded(st, 1);
            } finally {
                for (const id of [w.player.id, a.id, b.id]) markOffline(id);
            }
        },
    },
    {
        id: 'round', name: "buy one keeper's ale five times at once with gold for one", rounds: 10,
        run: async (ctx) => {
            // services/rounds.ts buyAle: debitGoldWithin locks the player and
            // refuses short, so 30 gold buys one Ale once.
            const w = await world(ctx);
            await ctx.seed.row('taverns', { location_id: w.town.id, name: 'Racecheck Taproom', ale_price: 30, keeper_name: 'Racecheck Keeper' });
            const ale = await ctx.seed.row('items', { name: 'Ale', type: 'food' });
            await fund(ctx, w.player.id, 30);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/rounds/buy', { quantity: 1 }));
            return changed('gold', 0, await goldOf(ctx, w.player.id))
                ?? changed('Ale', 1, await ctx.itemTotal(ale.id))
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'H3', name: 'hand in one finished quest twenty times at once', rounds: 10,
        run: async (ctx) => {
            // The completion every hand-in goes through. It must flip the quest
            // once and pay 100 gold, two planks, 500 Woodcutting XP and 300
            // Melee XP (reward_skill_xp) exactly once.
            const w = await world(ctx);
            const woodcutting = await ctx.seed.row('skills', { name: 'Woodcutting' });
            const melee = await ctx.seed.row('skills', { name: 'Melee', type: 'combat' });
            const quest = await ctx.seed.row('quests', {
                name: 'The Plank Run', description: 'Bring planks.', npc_name: 'Geonsen', location_id: w.town.id,
                skill: 'Woodcutting', reward_xp: 500, reward_gold: 100,
                reward_skill_xp: JSON.stringify([{ skill: 'Melee', xp: 300 }]),
                reward_items: JSON.stringify([{ itemName: 'Oak Plank', qty: 2 }]),
            });
            const objective = await ctx.seed.row('quest_objectives', {
                quest_id: quest.id, description: 'Talk to Geonsen', type: 'talk', required_amount: 1,
            });
            await ctx.seed.row('player_quests', { player_id: w.player.id, quest_id: quest.id, status: 'active' });
            await ctx.seed.row('player_quest_objectives', {
                player_id: w.player.id, objective_id: objective.id, current_amount: 1, is_complete: true,
            });
            const { checkQuestCompletion } = await import('../routes/quests');
            // allSettled, not all: one hand-in throwing must not hide what the others paid.
            const results = await Promise.allSettled(Array.from({ length: 20 }, () => checkQuestCompletion(w.player.id, quest.id)));
            const paid = results.filter((r) => r.status === 'fulfilled' && r.value).length;
            const xp = await ctx.db('player_skills').where({ player_id: w.player.id, skill_id: woodcutting.id }).first();
            const meleeXp = await ctx.db('player_skills').where({ player_id: w.player.id, skill_id: melee.id }).first();
            return (paid === 1 ? null : `${paid} hand-ins were paid`)
                ?? changed('gold', 100, await goldOf(ctx, w.player.id))
                ?? changed('reward planks', 2, await ctx.itemTotal(w.plank.id))
                ?? changed('Woodcutting XP', 500, Number(xp?.xp ?? 0))
                ?? changed('Melee XP', 300, Number(meleeXp?.xp ?? 0))
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'quest', name: 'accept a quest that offers a choice ten times at once, mace and spear alternating', rounds: 10,
        run: async (ctx) => {
            // Georold's start (routes/npcs.ts): one start, one weapon of the
            // two, one helping of fish. The insert into player_quests is the
            // gate, and the chosen weapon must be granted behind it too.
            const w = await world(ctx);
            const fish = await ctx.seed.row('items', { name: 'Cooked Whiting', type: 'food', heal_amount: 10 });
            const mace = await ctx.seed.row('items', { name: 'Ambren Mace', type: 'weapon', slot: 'mainhand', level_required: 1 });
            const spear = await ctx.seed.row('items', { name: 'Ambren Spear', type: 'weapon', slot: 'mainhand', level_required: 1 });
            const quest = await ctx.seed.row('quests', {
                name: "The Warden's Count", description: 'Ten rats.', npc_name: 'Georold', location_id: w.town.id,
                start_items: JSON.stringify([{ itemName: 'Cooked Whiting', qty: 5 }]),
                start_choices: JSON.stringify([
                    { key: 'mace', items: [{ itemName: 'Ambren Mace', qty: 1 }] },
                    { key: 'spear', items: [{ itemName: 'Ambren Spear', qty: 1 }] },
                ]),
            });
            await ctx.seed.row('quest_objectives', { quest_id: quest.id, description: 'Kill 10 Dock Rats', type: 'kill', target_item: 'Dock Rat', required_amount: 10 });
            const npc = await ctx.seed.row('npcs', { name: 'Georold', location_id: w.town.id, is_active: true });
            await ctx.seed.row('npc_dialogues', {
                npc_id: npc.id, stage_key: 'intro', text_lines: ['Pick one.'],
                options: JSON.stringify([
                    { label: 'Mace', next_stage: null, action: `start_quest:${quest.id}:mace` },
                    { label: 'Spear', next_stage: null, action: `start_quest:${quest.id}:spear` },
                ]),
            });
            const st = await ctx.burst(w.player.id, 10, (i) =>
                ctx.post(w.player.id, `/npcs/${npc.id}/interact`, { action: `start_quest:${quest.id}:${i % 2 ? 'spear' : 'mace'}` }));
            const starts = Number((await ctx.db('player_quests').where({ player_id: w.player.id }).count('* as c').first())!.c);
            const weapons = await ctx.itemTotal(mace.id) + await ctx.itemTotal(spear.id);
            const errors = st.filter((s) => s >= 500).length;
            return (starts === 1 ? null : `${starts} starts`)
                ?? changed('weapons handed over', 1, weapons)
                ?? changed('fish handed over', 5, await ctx.itemTotal(fish.id))
                ?? (errors ? `${errors} request(s) hit a server error (statuses ${st.join(',')})` : null);
        },
    },
    {
        id: 'H7', name: 'six buys against a merchant limit of two, at once', rounds: 10,
        run: async (ctx) => {
            const w = await world(ctx);
            await ctx.db('items').where({ id: w.plank.id }).update({ value: 10, is_active: true });
            const merchant = await ctx.seed.row('merchants', { key: 'rc_timber', name: 'Timber Merchant', location_id: w.town.id, sells: true });
            await ctx.seed.row('merchant_stock', { merchant_id: merchant.id, item_id: w.plank.id, is_core: true, min_qty: 2, max_qty: 2 });
            await fund(ctx, w.player.id, 10_000);
            const st = await ctx.burst(w.player.id, 6, () =>
                ctx.post(w.player.id, '/marketplace/buy', { merchantId: merchant.id, itemId: w.plank.id, quantity: 1 }));
            const spent = 10_000 - await goldOf(ctx, w.player.id);
            const bought = await ctx.itemTotal(w.plank.id);
            return changed('planks bought', 2, bought)
                ?? (spent > 0 && spent % 2 === 0 ? null : `charged ${spent}g for ${bought} planks`)
                ?? await ledgerProblem(ctx)
                ?? succeeded(st, 2);
        },
    },
    {
        id: 'shop', name: 'five buyers take three each from a shelf of five, at once', rounds: 10,
        run: async (ctx) => {
            // One shelf, five buyers. Exactly one purchase fits. Goods and gold
            // must both balance: what buyers paid is what the till and the
            // tithe received.
            const w = await world(ctx);
            const s = await shopWorld(ctx, w);
            const listing = await ctx.seed.row('shop_listings', { shop_id: s.shop.id, item_id: w.plank.id, quantity: 5, unit_price: 10 });
            const buyers = [];
            for (let i = 0; i < 5; i++) {
                const b = await ctx.seed.row('players', { username: `Buyer${i}`, email: `buyer${i}@racecheck.test`, current_location_id: w.town.id });
                await fund(ctx, b.id, 1_000);
                buyers.push(b);
            }
            await Promise.all(buyers.map((b) => ctx.warm(b.id)));
            const st = await Promise.all(buyers.map((b) =>
                ctx.post(b.id, '/shops/buy', { listingId: listing.id, quantity: 3, expectedUnitPrice: 10 })));
            const paid = (await Promise.all(buyers.map((b) => goldOf(ctx, b.id)))).reduce((a, g) => a + (1_000 - g), 0);
            const shop = await ctx.db('player_shops').where({ id: s.shop.id }).first();
            const tax = Number((await ctx.db('shop_transactions').sum('tax as t').first())?.t ?? 0);
            return changed('planks', 5, await ctx.itemTotal(w.plank.id))
                ?? (paid === Number(shop.till_gold) + tax ? null : `buyers paid ${paid}g, till got ${shop.till_gold}g and tithe ${tax}g`)
                ?? await ledgerProblem(ctx)
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'merchant', name: "five buyers take three each from the travelling merchant's five, at once", rounds: 10,
        run: async (ctx) => {
            // His cart is shared by the server. Exactly one purchase fits; the
            // planks in packs plus what is left in his cart stays five, and
            // what was paid is exactly one purchase.
            const w = await world(ctx);
            const visit = await ctx.seed.row('world_events', { name: 'The Travelling Merchant', kind: 'merchant', location_id: w.town.id,
                xp_multiplier: 1, pool_total: 5, pool_left: 5, ends_at: new Date(Date.now() + 3600_000) });
            await ctx.seed.row('world_event_stock', { event_id: visit.id, item_id: w.plank.id, quantity_total: 5, quantity_left: 5, price: 10 });
            const buyers = [];
            for (let i = 0; i < 5; i++) {
                const b = await ctx.seed.row('players', { username: `Buyer${i}`, email: `buyer${i}@racecheck.test`, current_location_id: w.town.id });
                await fund(ctx, b.id, 1_000);
                buyers.push(b);
            }
            await Promise.all(buyers.map((b) => ctx.warm(b.id)));
            const st = await Promise.all(buyers.map((b) =>
                ctx.post(b.id, '/events/merchant/buy', { eventId: visit.id, itemId: w.plank.id, quantity: 3, price: 10 })));
            const paid = (await Promise.all(buyers.map((b) => goldOf(ctx, b.id)))).reduce((a, g) => a + (1_000 - g), 0);
            const cart = await ctx.db('world_event_stock').where({ event_id: visit.id }).first();
            const after = await ctx.db('world_events').where({ id: visit.id }).first();
            return changed('planks in packs and cart', 5, await ctx.itemTotal(w.plank.id) + cart.quantity_left)
                ?? changed('gold paid', 30, paid)
                ?? changed("his unsold pool", cart.quantity_left, after.pool_left)
                ?? await ledgerProblem(ctx)
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'merchant', name: 'sell the travelling merchant three planks five times at once, against a cap of four', rounds: 10,
        run: async (ctx) => {
            // services/travellingMerchant.ts sellToMerchant: your share is a
            // conditional upsert, so only one sale of three fits under four.
            const w = await world(ctx);
            const visit = await ctx.seed.row('world_events', { name: 'The Travelling Merchant', kind: 'merchant', location_id: w.town.id,
                xp_multiplier: 1, pool_total: 1, pool_left: 1, ends_at: new Date(Date.now() + 3600_000) });
            await ctx.seed.row('world_event_wants', { event_id: visit.id, item_id: w.plank.id, quantity_total: 20, quantity_left: 20, price: 10, player_cap: 4 });
            await inPack(ctx, w.player.id, w.plank.id, 15);
            await fund(ctx, w.player.id, 100);
            const st = await ctx.burst(w.player.id, 5, () =>
                ctx.post(w.player.id, '/events/merchant/sell', { eventId: visit.id, itemId: w.plank.id, quantity: 3, price: 10 }));
            const want = await ctx.db('world_event_wants').where({ event_id: visit.id }).first();
            const mine = await ctx.db('world_event_want_sales').where({ event_id: visit.id, player_id: w.player.id }).first();
            return changed('planks in the pack', 12, await ctx.itemTotal(w.plank.id))
                ?? changed('gold', 130, await goldOf(ctx, w.player.id))
                ?? changed('what he still wants', 17, want.quantity_left)
                ?? changed('your share sold', 3, Number(mine?.quantity ?? 0))
                ?? await ledgerProblem(ctx)
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'merchant', name: 'five sellers offer the travelling merchant three each when he wants five, at once', rounds: 10,
        run: async (ctx) => {
            // What he still wants is a conditional decrement: one sale of three fits.
            const w = await world(ctx);
            const visit = await ctx.seed.row('world_events', { name: 'The Travelling Merchant', kind: 'merchant', location_id: w.town.id,
                xp_multiplier: 1, pool_total: 1, pool_left: 1, ends_at: new Date(Date.now() + 3600_000) });
            await ctx.seed.row('world_event_wants', { event_id: visit.id, item_id: w.plank.id, quantity_total: 5, quantity_left: 5, price: 10, player_cap: 5 });
            const sellers = [];
            for (let i = 0; i < 5; i++) {
                const b = await ctx.seed.row('players', { username: `Seller${i}`, email: `seller${i}@racecheck.test`, current_location_id: w.town.id });
                await inPack(ctx, b.id, w.plank.id, 3);
                await fund(ctx, b.id, 100);
                sellers.push(b);
            }
            await Promise.all(sellers.map((b) => ctx.warm(b.id)));
            const st = await Promise.all(sellers.map((b) =>
                ctx.post(b.id, '/events/merchant/sell', { eventId: visit.id, itemId: w.plank.id, quantity: 3, price: 10 })));
            const earned = (await Promise.all(sellers.map((b) => goldOf(ctx, b.id)))).reduce((a, g) => a + (g - 100), 0);
            const want = await ctx.db('world_event_wants').where({ event_id: visit.id }).first();
            return changed('planks in packs', 12, await ctx.itemTotal(w.plank.id))
                ?? changed('gold earned', 30, earned)
                ?? changed('what he still wants', 2, want.quantity_left)
                ?? await ledgerProblem(ctx)
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'museum', name: 'one player gives five times and four others once, to one case, at once', rounds: 10,
        run: async (ctx) => {
            // Pendragon fires five donations of the same item; four others give
            // theirs alongside. Each player gives once: five planks leave the
            // world (the museum is a sink), five donations exist, and exactly
            // one of them is the plaque's first.
            const w = await world(ctx);
            const museum = await ctx.seed.row('museums', { key: 'taiar', name: 'Taiar Museum', island: 'Taiar Island', location_id: w.town.id });
            const exhibit = await ctx.seed.row('museum_exhibits', { museum_id: museum.id, name: 'Timber' });
            const theCase = await ctx.seed.row('museum_cases', { exhibit_id: exhibit.id, item_id: w.plank.id });
            await inPack(ctx, w.player.id, w.plank.id, 5);
            const givers = [w.player];
            for (let i = 0; i < 4; i++) {
                const g = await ctx.seed.row('players', { username: `Giver${i}`, email: `giver${i}@racecheck.test`, current_location_id: w.town.id });
                await inPack(ctx, g.id, w.plank.id, 1);
                givers.push(g);
            }
            await Promise.all(givers.map((g) => ctx.warm(g.id)));
            const st = await Promise.all([
                ...Array.from({ length: 4 }, () => ctx.post(w.player.id, '/museum/donate', { caseId: theCase.id })),
                ...givers.map((g) => ctx.post(g.id, '/museum/donate', { caseId: theCase.id })),
            ]);
            const donations = await ctx.db('museum_donations').where({ case_id: theCase.id }).count('* as n').first();
            const firsts = await ctx.db('chat_messages').where('message', 'like', '%is the first to give%').count('* as n').first();
            return changed('planks in the world', 9 - 5, await ctx.itemTotal(w.plank.id))
                ?? changed('donations', 5, Number(donations?.n))
                ?? changed('first-donor announcements', 1, Number(firsts?.n))
                ?? succeeded(st, 5);
        },
    },
    {
        id: 'H6', name: 'five sells of ten into an order wanting twenty, at once', rounds: 10,
        run: async (ctx) => {
            // Partial fills are normal: the first two fill it, the rest are told
            // it is filled. Nothing may be lost or made on either side.
            const w = await world(ctx);
            const s = await shopWorld(ctx, w);
            await ctx.db('player_shops').where({ id: s.shop.id }).update({ buy_fund_gold: 1_000 });
            const buyOrder = await ctx.seed.row('shop_buy_orders', { shop_id: s.shop.id, item_id: w.plank.id, quantity_wanted: 20, quantity_filled: 0, unit_price: 10 });
            await inPack(ctx, w.player.id, w.plank.id, 50);
            const st = await ctx.burst(w.player.id, 5, () =>
                ctx.post(w.player.id, '/shops/sell', { orderId: buyOrder.id, quantity: 10, expectedUnitPrice: 10 }));
            const order = await ctx.db('shop_buy_orders').where({ id: buyOrder.id }).first();
            const shop = await ctx.db('player_shops').where({ id: s.shop.id }).first();
            const earned = await goldOf(ctx, w.player.id);
            const tax = Number((await ctx.db('shop_transactions').sum('tax as t').first())?.t ?? 0);
            return changed('planks', 50, await ctx.itemTotal(w.plank.id))
                ?? changed('planks in shop storage', 20, await storedIn(ctx, s.property.id, w.plank.id))
                ?? changed('planks filled', 20, Number(order.quantity_filled))
                ?? (1_000 - Number(shop.buy_fund_gold) === earned + tax ? null : `fund paid ${1_000 - Number(shop.buy_fund_gold)}g, seller got ${earned}g, tithe ${tax}g`)
                ?? await ledgerProblem(ctx)
                ?? succeeded(st, 2);
        },
    },
    {
        id: 'H6', name: 'five sells into a shop with no room to store them, at once', rounds: 10,
        run: async (ctx) => {
            // The shop cannot take the goods. Every sale is refused and the
            // seller keeps all of them (this once kept the goods and paid nothing).
            const w = await world(ctx);
            const s = await shopWorld(ctx, w, 0);
            await ctx.db('player_shops').where({ id: s.shop.id }).update({ buy_fund_gold: 1_000 });
            const buyOrder = await ctx.seed.row('shop_buy_orders', { shop_id: s.shop.id, item_id: w.plank.id, quantity_wanted: 20, quantity_filled: 0, unit_price: 10 });
            await inPack(ctx, w.player.id, w.plank.id, 50);
            const st = await ctx.burst(w.player.id, 5, () =>
                ctx.post(w.player.id, '/shops/sell', { orderId: buyOrder.id, quantity: 10, expectedUnitPrice: 10 }));
            const pack = await ctx.db('player_inventory').where({ player_id: w.player.id, item_id: w.plank.id }).first();
            return changed('planks in the seller\'s pack', 50, Number(pack?.quantity ?? 0))
                ?? changed('seller gold', 0, await goldOf(ctx, w.player.id))
                ?? succeeded(st, 0);
        },
    },
    {
        id: 'H4', name: 'offer impossible quantities in a trade, at once', rounds: 5,
        run: async (ctx) => {
            // -50 once reversed the move at accept: the offerer GAINED fifty and
            // the partner lost them. Every one of these must be refused and the
            // table left exactly as it was.
            const w = await world(ctx);
            const t = await tradeWorld(ctx, w);
            const bad: unknown[] = [-50, 0, 'abc', -1.5, '', null];
            const st = await ctx.burst(w.player.id, bad.length, (i) =>
                ctx.post(w.player.id, '/trades/offer/item', { tradeId: t.trade.id, itemId: w.plank.id, quantity: bad[i] }));
            const offers = await ctx.db('trade_offers').where({ trade_id: t.trade.id });
            const trade = await ctx.db('trades').where({ id: t.trade.id }).first();
            return (offers.length === 1 && Number(offers[0].quantity) === 10 ? null : `the table changed: ${JSON.stringify(offers.map((o: any) => o.quantity))}`)
                ?? changed('offer version', 1, Number(trade.offer_version))
                ?? changed('planks', 10, await ctx.itemTotal(w.plank.id))
                ?? succeeded(st, 0);
        },
    },
    {
        id: 'H5', name: 'both sides press accept five times each, at once', rounds: 10,
        run: async (ctx) => {
            // The trade must complete once: ten planks one way, a hundred gold
            // the other, nothing made or lost.
            const w = await world(ctx);
            const t = await tradeWorld(ctx, w);
            await Promise.all([ctx.warm(w.player.id), ctx.warm(t.buyer.id)]);
            const st = await Promise.all(Array.from({ length: 10 }, (_, i) => {
                const who = i % 2 === 0 ? w.player.id : t.buyer.id;
                return ctx.post(who, '/trades/accept', { tradeId: t.trade.id, offerVersion: 1 });
            }));
            const trade = await ctx.db('trades').where({ id: t.trade.id }).first();
            const buyerPlanks = await ctx.db('player_inventory').where({ player_id: t.buyer.id, item_id: w.plank.id }).first();
            return (trade.status === 'completed' ? null : `trade ended ${trade.status}`)
                ?? changed('planks', 10, await ctx.itemTotal(w.plank.id))
                ?? changed('planks received', 10, Number(buyerPlanks?.quantity ?? 0))
                ?? changed('seller gold', 100, await goldOf(ctx, w.player.id))
                ?? changed('buyer gold', 0, await goldOf(ctx, t.buyer.id))
                ?? await ledgerProblem(ctx)
                ?? noServerErrors(st);
        },
    },
    {
        id: 'H5', name: 'the seller pulls the goods as the buyer accepts', rounds: 20,
        run: async (ctx) => {
            // The seller has accepted. The buyer accepts what they see (ten
            // planks for a hundred gold) at the same moment the seller takes the
            // planks off the table. Either the trade completes as the buyer saw
            // it, or nothing moves. It must never take the gold for nothing.
            const w = await world(ctx);
            const t = await tradeWorld(ctx, w);
            await ctx.db('trades').where({ id: t.trade.id }).update({ player1_accepted: true });
            await Promise.all([ctx.warm(w.player.id), ctx.warm(t.buyer.id)]);
            const st = await Promise.all([
                ctx.post(t.buyer.id, '/trades/accept', { tradeId: t.trade.id, offerVersion: 1 }),
                ctx.post(w.player.id, '/trades/offer/item/remove', { tradeId: t.trade.id, itemId: w.plank.id }),
            ]);
            const trade = await ctx.db('trades').where({ id: t.trade.id }).first();
            const buyerGold = await goldOf(ctx, t.buyer.id);
            const buyerPlanks = Number((await ctx.db('player_inventory').where({ player_id: t.buyer.id, item_id: w.plank.id }).first())?.quantity ?? 0);
            const asSeen = trade.status === 'completed'
                ? (buyerGold === 0 && buyerPlanks === 10 ? null : `completed, but the buyer has ${buyerPlanks} planks and ${buyerGold}g`)
                : (buyerGold === 100 && buyerPlanks === 0 ? null : `not completed, but the buyer has ${buyerPlanks} planks and ${buyerGold}g`);
            return asSeen
                ?? changed('planks', 10, await ctx.itemTotal(w.plank.id))
                ?? changed('gold in the world', 100, buyerGold + await goldOf(ctx, w.player.id))
                ?? await ledgerProblem(ctx)
                ?? noServerErrors(st);
        },
    },
    {
        id: 'M3', name: 'resolve a two-input craft ten times with inputs for one', rounds: 10,
        run: async (ctx) => {
            // A box is two planks and a nail. With ten planks and one nail,
            // exactly one box may be made and exactly two planks spent. The old
            // craft consumed the planks, then found the nail gone and returned,
            // destroying them; and once made two boxes from one nail.
            const w = await world(ctx);
            const nail = await ctx.seed.row('items', { name: 'Iron Nail', type: 'material' });
            const box = await ctx.seed.row('items', { name: 'Wooden Box', type: 'material' });
            const recipe = await ctx.seed.row('recipes', {
                skill: 'Carpentry', name: 'Wooden Box', output_item_name: 'Wooden Box', output_qty: 1,
                inputs: JSON.stringify([{ itemName: 'Oak Plank', qty: 2 }, { itemName: 'Iron Nail', qty: 1 }]),
                required_level: 1, timer_seconds: 30, xp: 10, mode: 'active', is_active: true,
            });
            await inPack(ctx, w.player.id, w.plank.id, 10);
            await inPack(ctx, w.player.id, nail.id, 1);
            const { resolveRecipe } = await import('../services/recipes');
            const results = await Promise.allSettled(Array.from({ length: 10 }, () => resolveRecipe(w.player.id, recipe.id)));
            const made = results.filter((r) => r.status === 'fulfilled' && r.value.success).length;
            const crashed = results.filter((r) => r.status === 'rejected'
                || (r.status === 'fulfilled' && !r.value.success && r.value.error === 'Server error')).length;
            return changed('boxes', 1, await ctx.itemTotal(box.id))
                ?? changed('planks', 8, await ctx.itemTotal(w.plank.id))
                ?? changed('nails', 0, await ctx.itemTotal(nail.id))
                ?? (made === 1 ? null : `${made} crafts reported success`)
                ?? (crashed ? `${crashed} craft(s) hit a server error` : null);
        },
    },
    {
        id: 'M5', name: 'one approved refund delivered five times at once', rounds: 10,
        run: async (ctx) => {
            // Paddle delivers at least once, so copies can land together. The
            // refund must take the Talers back exactly once, and no copy may
            // fail with a server error.
            const w = await world(ctx);
            const purchase = await ctx.seed.row('taler_purchases', {
                player_id: w.player.id, paddle_transaction_id: 'txn_racecheck', usd_cents: 1000, talers: 1050,
                status: 'completed', currency_code: 'USD', subtotal_minor: 1000,
            });
            await ctx.seed.row('taler_ledger', { player_id: w.player.id, delta: 1050, reason: 'purchase', ref_type: 'taler_purchase', ref_id: purchase.id });
            const { applyPaddleAdjustment } = await import('../services/talers');
            const results = await Promise.allSettled(Array.from({ length: 5 }, () => applyPaddleAdjustment({
                paddleAdjustmentId: 'adj_racecheck', paddleTransactionId: 'txn_racecheck',
                action: 'refund', type: 'full', subtotalMinor: 1000, currencyCode: 'USD' })));
            const crashed = results.filter((r) => r.status === 'rejected').length;
            const applied = results.filter((r) => r.status === 'fulfilled' && r.value.outcome === 'applied').length;
            return changed('Talers', 0, await talersOf(ctx, w.player.id))
                ?? (applied === 1 ? null : `${applied} copies applied`)
                ?? (crashed ? `${crashed} cop${crashed === 1 ? 'y' : 'ies'} threw (would answer Paddle 500)` : null);
        },
    },
    {
        id: 'M5', name: 'a chargeback lands while the player spends five times', rounds: 10,
        run: async (ctx) => {
            // 500 Talers bought; five 200-Taler spends race a full chargeback.
            // At most two spends fit in 500, and none once the chargeback has
            // landed. Whatever the order, the ledger ends at the spends that
            // went through plus the chargeback's -500, nothing lost or doubled.
            const w = await world(ctx);
            const purchase = await ctx.seed.row('taler_purchases', {
                player_id: w.player.id, paddle_transaction_id: 'txn_racecheck2', usd_cents: 500, talers: 500,
                status: 'completed', currency_code: 'USD', subtotal_minor: 500,
            });
            await ctx.seed.row('taler_ledger', { player_id: w.player.id, delta: 500, reason: 'purchase', ref_type: 'taler_purchase', ref_id: purchase.id });
            const { applyPaddleAdjustment, spendTalers } = await import('../services/talers');
            const [back, ...spends] = await Promise.all([
                applyPaddleAdjustment({ paddleAdjustmentId: 'adj_racecheck2', paddleTransactionId: 'txn_racecheck2',
                    action: 'chargeback', type: 'full', subtotalMinor: 500, currencyCode: 'USD' }),
                ...Array.from({ length: 5 }, () => spendTalers({ playerId: w.player.id, amount: 200, reason: 'racecheck' })),
            ]);
            const spent = spends.filter((r) => r.ok).length;
            return (spent <= 2 ? null : `${spent} spends of 200 went through on a 500 balance`)
                ?? (back.outcome === 'applied' && back.talers === -500 ? null : `chargeback ${back.outcome} ${back.talers}`)
                ?? changed('Talers', -200 * spent, await talersOf(ctx, w.player.id));
        },
    },
    {
        id: '5.1', name: 'saw five times at once with logs for two', rounds: 10,
        run: async (ctx) => {
            // The shared craft (craftItems): inputs taken and output given as
            // one locked unit. Two saws fit; the other three must be refused
            // cleanly, with no server error, and no plank made or lost.
            const w = await world(ctx);
            await ctx.seed.row('skills', { name: 'Carpentry' });
            await ctx.seed.row('workstations', { player_id: w.player.id, location_id: w.town.id, type: 'carpentry' });
            // Sawing at your own workshop wants a saw in hand (services/carpentry.ts canSawHere).
            const saw = await ctx.seed.row('items', { name: 'Ambren Saw', type: 'tool', subtype: 'saw', slot: 'offhand', level_required: 1 });
            await wearing(ctx, w.player.id, 'offhand_item_id', saw.id);
            const logs = await ctx.seed.row('items', { name: 'Poor Lanai Log', type: 'log' });
            const planks = await ctx.seed.row('items', { name: 'Lanai Planks', type: 'material' });
            await inPack(ctx, w.player.id, logs.id, 2);
            const { sawPlanks } = await import('../services/carpentry');
            const results = await Promise.allSettled(Array.from({ length: 5 }, () => sawPlanks(w.player.id, w.town.id, 'lanai_poor')));
            const ok = results.filter((r) => r.status === 'fulfilled' && r.value.success).length;
            const crashed = results.filter((r) => r.status === 'rejected'
                || (r.status === 'fulfilled' && !r.value.success && r.value.error === 'Server error')).length;
            return (crashed ? `${crashed} saw(s) hit a server error` : null)
                ?? changed('logs', 0, await ctx.itemTotal(logs.id))
                ?? changed('planks', 2, await ctx.itemTotal(planks.id))
                ?? (ok === 2 ? null : `${ok} saws succeeded`);
        },
    },
    {
        id: '5.1', name: 'a shop is raised as its granite is dropped', rounds: 20,
        run: async (ctx, round) => {
            // Either the shop is built and every material is gone, or there is
            // no shop and every material still exists. Never a shop with the
            // materials left over (they used to be taken after the build, by a
            // helper that skipped anything missing).
            const w = await world(ctx);
            await ctx.seed.row('skills', { name: 'Carpentry' });
            const cost = { 'Lanai Planks': 350, 'Granite Block': 350, 'Ambren Nails': 700 } as Record<string, number>;
            const ids: Record<string, number> = {};
            for (const [name, qty] of Object.entries(cost)) {
                const item = await ctx.seed.row('items', { name, type: 'material' });
                ids[name] = item.id;
                await inPack(ctx, w.player.id, item.id, qty);
            }
            const mallet = await ctx.seed.row('items', { name: 'Lanai Mallet', type: 'tool', subtype: 'mallet', slot: 'mainhand' });
            const saw = await ctx.seed.row('items', { name: 'Ambren Saw', type: 'tool', subtype: 'saw', slot: 'offhand' });
            await ctx.seed.row('player_equipment', { player_id: w.player.id, mainhand_item_id: mallet.id, offhand_item_id: saw.id });
            await ctx.warm(w.player.id);
            const { resolveEstablishShop } = await import('../services/shops');
            // The build does several reads before it starts writing, so a drop
            // sent at the same instant always wins. Each round sends it a
            // little later, sweeping the window where the two overlap; both
            // outcomes must occur for this to test anything.
            const [built, dropped] = await Promise.all([
                resolveEstablishShop(w.player.id),
                new Promise((r) => setTimeout(r, (round - 1) * 3))
                    .then(() => ctx.post(w.player.id, '/ground-items/drop', { itemId: ids['Granite Block'], quantity: 350 })),
            ]);
            const shop = await ctx.db('player_properties').where({ player_id: w.player.id, type: 'shop' }).first();
            const left = {} as Record<string, number>;
            for (const name of Object.keys(cost)) left[name] = await ctx.itemTotal(ids[name]);
            const allGone = Object.values(left).every((q) => q === 0);
            const allThere = Object.entries(cost).every(([n, q]) => left[n] === q);
            return (built.success === !!shop ? null : `resolve said ${built.success} but a shop ${shop ? 'exists' : 'does not exist'}`)
                ?? (shop ? (allGone ? null : `shop built with materials left: ${JSON.stringify(left)}`)
                         : (allThere ? null : `no shop, but materials went missing: ${JSON.stringify(left)}`))
                ?? (!built.success && built.error === 'Server error' ? 'the build hit a server error' : null)
                ?? noServerErrors([dropped]);
        },
    },
    {
        id: '5.1', name: 'a field is sown as its seed is dropped', rounds: 20,
        run: async (ctx) => {
            // Either the field is growing and the seed is gone, or it is still
            // tilled and the seed still exists. Never a crop for no seed.
            const w = await world(ctx);
            await ctx.seed.row('skills', { name: 'Farming' });
            const seed = await ctx.seed.row('items', { name: 'Barley Seed', type: 'seed' });
            const crop = await ctx.seed.row('crops', { name: 'Barley', seed_item_name: 'Barley Seed', grow_seconds: 600 });
            const property = await ctx.seed.row('player_properties', { player_id: w.player.id, location_id: w.town.id, type: 'farmstead', plot_slots: 1 });
            const plot = await ctx.seed.row('farm_plots', { property_id: property.id, slot_index: 0, state: 'tilled', soil_state: 'normal', seed_count: 0 });
            await inPack(ctx, w.player.id, seed.id, 5);
            await ctx.warm(w.player.id);
            const { resolveSow } = await import('../services/farming');
            const [sown, dropped] = await Promise.all([
                resolveSow(w.player.id, JSON.stringify({ p: plot.id, c: crop.id, n: 5 })),
                ctx.post(w.player.id, '/ground-items/drop', { itemId: seed.id, quantity: 5 }),
            ]);
            const field = await ctx.db('farm_plots').where({ id: plot.id }).first();
            const seeds = await ctx.itemTotal(seed.id);
            return (field.state === 'growing' ? (seeds === 0 ? null : `sown, but ${seeds} seed still exist`)
                                              : (seeds === 5 ? null : `not sown, but only ${seeds} of 5 seed exist`))
                ?? (sown.success === (field.state === 'growing') ? null : `resolve said ${sown.success}, field is ${field.state}`)
                ?? (!sown.success && sown.error === 'Server error' ? 'the sow hit a server error' : null)
                ?? noServerErrors([dropped]);
        },
    },
    {
        id: 'mine', name: "five miners take a vein's last ore at once", rounds: 10,
        run: async (ctx) => {
            // One ore left. Exactly one miner may get it and the vein must end
            // depleted; the count used to be read, then written back minus one.
            const w = await world(ctx);
            const mining = await ctx.seed.row('skills', { name: 'Mining' });
            const pick = await ctx.seed.row('items', { name: 'Ambren Pickaxe', type: 'tool', subtype: 'pickaxe', slot: 'mainhand', tier: 1 });
            const ore = await ctx.seed.row('items', { name: 'Ambren Ore', type: 'ore', subtype: 'ambren', level_required: 1, tier: 1 });
            // Announced: a vein others may work, which is the only kind several
            // miners can race for (an unannounced one is its finder's alone).
            const vein = await ctx.seed.row('ore_veins', { location_id: w.town.id, ore_item_id: ore.id, remaining_quantity: 1, is_depleted: false, is_announced: true });
            const miners = [w.player];
            for (let i = 0; i < 4; i++) miners.push(await ctx.seed.row('players', { username: `Miner${i}`, email: `miner${i}@racecheck.test`, current_location_id: w.town.id }));
            for (const m of miners) {
                await ctx.seed.row('player_skills', { player_id: m.id, skill_id: mining.id, xp: 0 });
                await ctx.seed.row('player_equipment', { player_id: m.id, mainhand_item_id: pick.id });
            }
            const { processMiningVein } = await import('../services/mining');
            const results = await Promise.allSettled(miners.map((m) => processMiningVein(m.id, vein.id)));
            const got = results.filter((r) => r.status === 'fulfilled' && r.value.success).length;
            const crashed = results.filter((r) => r.status === 'rejected' || (r.status === 'fulfilled' && !r.value.success && r.value.error === 'Server error')).length;
            const after = await ctx.db('ore_veins').where({ id: vein.id }).first();
            return changed('ore mined from a one-ore vein', 1, await ctx.itemTotal(ore.id))
                ?? (got === 1 ? null : `${got} miners were told they got it`)
                ?? (after.is_depleted && Number(after.remaining_quantity) === 0 ? null : `vein left at ${after.remaining_quantity}, depleted=${after.is_depleted}`)
                ?? (crashed ? `${crashed} swing(s) hit a server error` : null);
        },
    },
    {
        id: 'event', name: "twenty actions race for a world event's last five", rounds: 10,
        run: async (ctx) => {
            // A Woodcutting event at Talador with 5 left in its pool. Twenty
            // awards land at once: exactly five may be boosted, and the event
            // must end on its pool.
            const w = await world(ctx);
            await ctx.seed.row('skills', { name: 'Woodcutting' });
            const ev = await ctx.seed.row('world_events', { name: 'Windthrow', kind: 'skill', skill: 'Woodcutting', location_id: w.town.id,
                xp_multiplier: 1.25, pool_total: 5, pool_left: 5, ends_at: new Date(Date.now() + 3600_000) });
            const { refreshLiveEvents } = await import('../services/worldEvents');
            const { awardXp } = await import('../services/xp');
            await refreshLiveEvents();
            const results = await Promise.allSettled(Array.from({ length: 20 }, () => awardXp(w.player.id, 'Woodcutting', 100)));
            const crashed = results.filter((r) => r.status === 'rejected').length;
            const xp = Number((await ctx.db('player_skills').where({ player_id: w.player.id }).first())?.xp ?? 0);
            const after = await ctx.db('world_events').where({ id: ev.id }).first();
            return (crashed ? `${crashed} award(s) threw` : null)
                ?? changed('XP from 20 awards with 5 boosted (5 x 125 + 15 x 100)', 2125, xp)
                ?? (after.pool_left === 0 && after.end_reason === 'pool' ? null : `event left at ${after.pool_left}, ended ${after.end_reason}`);
        },
    },
    {
        id: 'event-bulk', name: "four bulk actions race for a world event's last five", rounds: 10,
        run: async (ctx) => {
            // A Farming event with 5 left. Four Harvest Alls of 10 plots each
            // (1,000 XP apiece) land at once: between them they may take the 5
            // units and no more, so exactly 5 plots' share is raised
            // (5/10 of 1,000 x 0.25 = 125). A growing-up award alongside takes
            // nothing and is never raised.
            const w = await world(ctx);
            await ctx.seed.row('skills', { name: 'Farming' });
            const ev = await ctx.seed.row('world_events', { name: 'Fair Growing Weather', kind: 'skill', skill: 'Farming', location_id: w.town.id,
                xp_multiplier: 1.25, pool_total: 5, pool_left: 5, ends_at: new Date(Date.now() + 3600_000) });
            const { refreshLiveEvents } = await import('../services/worldEvents');
            const { awardXp } = await import('../services/xp');
            await refreshLiveEvents();
            const results = await Promise.allSettled([
                ...Array.from({ length: 4 }, () => awardXp(w.player.id, 'Farming', 1000, ctx.db, { units: 10 })),
                awardXp(w.player.id, 'Farming', 200, ctx.db, { eventBonus: false }),
            ]);
            const crashed = results.filter((r) => r.status === 'rejected').length;
            const xp = Number((await ctx.db('player_skills').where({ player_id: w.player.id }).first())?.xp ?? 0);
            const after = await ctx.db('world_events').where({ id: ev.id }).first();
            return (crashed ? `${crashed} award(s) threw` : null)
                ?? changed('XP from 4 x 1,000 with 5 plots boosted, plus 200 unboosted', 4325, xp)
                ?? (after.pool_left === 0 && after.end_reason === 'pool' ? null : `event left at ${after.pool_left}, ended ${after.end_reason}`);
        },
    },
    {
        id: 'trap', name: 'a sprung trap collected twice at once pays once and never hangs', rounds: 10,
        run: async (ctx) => {
            // The 2026-09-30 outage: collectTrap wrote player_stats through the
            // plain connection inside its transaction, after awardXp had locked
            // that row in the transaction. It waited on itself forever, holding
            // two pool connections, until the pool ran dry. So: finish within
            // ten seconds, pay exactly once.
            const w = await world(ctx);
            await ctx.seed.row('skills', { name: 'Hunting' });
            const type = await ctx.seed.row('trap_types', { name: 'Snare', item_name: 'Snare', required_level: 1, roll_interval_seconds: 1800,
                catch_chance: 100, break_chance: 0, scavenger_safe_hours: 1, scavenger_hourly_chance: 0 });
            const target = await ctx.seed.row('trap_targets', { location_id: w.town.id, trap_type_id: type.id, name: 'Rabbit', weight: 1, xp: 40, drop_table: '[]' });
            const trap = await ctx.seed.row('player_traps', { player_id: w.player.id, trap_type_id: type.id, location_id: w.town.id,
                state: 'caught', caught_target_id: target.id, caught_at: new Date(), next_roll_at: new Date() });
            const { collectTrap } = await import('../services/trapping');
            const hung = Symbol('hung');
            const outcome = await Promise.race([
                Promise.allSettled([collectTrap(w.player.id, trap.id), collectTrap(w.player.id, trap.id)]),
                new Promise((r) => setTimeout(() => r(hung), 10_000)),
            ]);
            if (outcome === hung) return 'collecting hung for 10 s (a transaction waiting on itself)';
            const paid = (outcome as PromiseSettledResult<any>[]).filter((r) => r.status === 'fulfilled' && r.value.success).length;
            const xp = Number((await ctx.db('player_skills').where({ player_id: w.player.id }).first())?.xp ?? 0);
            return (paid === 1 ? null : `${paid} collections paid`) ?? changed('Hunting XP from one catch', 40, xp);
        },
    },
    {
        id: 'trap', name: 'bait one bare snare five times at once', rounds: 10,
        run: async (ctx) => {
            // services/trapping.ts baitTrap locks the snare, refuses one already
            // baited, and spends from the pouch under the pouch row's lock in the
            // same transaction. Five at once: one baits, one bait is spent.
            const w = await world(ctx);
            const type = await ctx.seed.row('trap_types', { name: 'Snare', item_name: 'Snare', required_level: 1, roll_interval_seconds: 1800,
                catch_chance: 100, break_chance: 0, scavenger_safe_hours: 1, scavenger_hourly_chance: 0 });
            await ctx.seed.row('trap_targets', { location_id: w.town.id, trap_type_id: type.id, name: 'Rabbit', weight: 1, xp: 40, drop_table: '[]', bait_category: 'grain' });
            const trap = await ctx.seed.row('player_traps', { player_id: w.player.id, trap_type_id: type.id, location_id: w.town.id,
                state: 'set', next_roll_at: new Date(Date.now() + 3600_000) });
            await ctx.seed.row('player_bait', { player_id: w.player.id, category: 'grain', amount: 3 });
            const { baitTrap } = await import('../services/trapping');
            const results = await Promise.all([1, 2, 3, 4, 5].map(() => baitTrap(w.player.id, trap.id, 'grain')));
            const baited = results.filter(r => r.success).length;
            const left = Number((await ctx.db('player_bait').where({ player_id: w.player.id, category: 'grain' }).first())?.amount ?? -1);
            if (results.some(r => r.error === 'Server error')) return 'a baiting failed with a server error';
            return changed('snares baited', 1, baited) ?? changed('grain bait left', 2, left);
        },
    },
    {
        id: 'fight', name: 'five eats at once, mid-fight, with HP for two', rounds: 10,
        run: async (ctx) => {
            // 50 HP down and five 30-HP fish: the first heals 30, the second
            // the last 20, and the rest are refused at full health. Read
            // unlocked, every eat saw 50 missing and ate a fish.
            const later = Date.now() + 60_000;
            const w = await inFight(ctx, {}, { enemyHp: 100, playerNextAt: later, enemyNextAt: later });
            await ctx.db('players').where({ id: w.player.id }).update({ hp_missing: 50 });
            await inPack(ctx, w.player.id, w.food.id, 5);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/combat/eat', { itemId: w.food.id }));
            const missing = (await ctx.db('players').where({ id: w.player.id }).first()).hp_missing;
            return changed('fish', 3, await ctx.itemTotal(w.food.id)) ?? changed('HP missing', 0, missing) ?? succeeded(st, 2);
        },
    },
    {
        id: 'fight', name: 'eat against a killing blow already due', rounds: 10,
        run: async (ctx) => {
            // One HP left and the creature's blows overdue (it cannot miss
            // five times running at 99%). The fight is settled before the
            // meal, so the player is already down: no eat, one death, the fish
            // still in the pack, wakes in Talador at full HP.
            const now = Date.now();
            const w = await inFight(ctx, { accuracy: 20, power: 10, swing_seconds: 2.4 },
                { enemyHp: 100, playerNextAt: now + 60_000, enemyNextAt: now - 10_000 });
            await ctx.db('players').where({ id: w.player.id }).update({ hp_missing: 99 });
            await inPack(ctx, w.player.id, w.food.id, 1);
            const st = await ctx.burst(w.player.id, 3, () => ctx.post(w.player.id, '/combat/eat', { itemId: w.food.id }));
            const deaths = Number((await ctx.db('player_stats').where({ player_id: w.player.id }).first())?.total_combat_deaths ?? 0);
            const missing = (await ctx.db('players').where({ id: w.player.id }).first()).hp_missing;
            return changed('fish', 1, await ctx.itemTotal(w.food.id))
                ?? changed('deaths', 1, deaths)
                ?? changed('HP missing after waking', 0, missing)
                ?? succeeded(st, 0);
        },
    },
    {
        id: 'fight', name: 'die while picking up from the ground, at once', rounds: 30,
        run: async (ctx, round) => {
            // The killing blow is overdue, so the eat settles a death that
            // drops the pack and the worn gear (not the trophy) where the
            // player fell, while a pickup of their own ground stack is in
            // flight. The pickup used to add to the pack with an unlocked
            // read-then-increment: with the pack emptied in between, the
            // increment matched nothing and the planks vanished.
            const now = Date.now();
            const w = await inFight(ctx, { accuracy: 20, power: 10, swing_seconds: 2.4 },
                { enemyHp: 100, playerNextAt: now + 60_000, enemyNextAt: now - 10_000 });
            await ctx.db('players').where({ id: w.player.id }).update({ hp_missing: 99 });
            const trophy = await ctx.seed.row('items', { name: 'Antler', type: 'collectible', subtype: 'trophy', slot: 'trophy' });
            await ctx.seed.row('player_equipment', { player_id: w.player.id, mainhand_item_id: w.hatchet.id, trophy_item_id: trophy.id });
            await inPack(ctx, w.player.id, w.plank.id, 3);
            await inPack(ctx, w.player.id, w.food.id, 1);
            const ground: { id: number }[] = [];
            for (let i = 0; i < 5; i++) {
                ground.push(await ctx.seed.row('ground_items', {
                    item_id: w.plank.id, quantity: 1, location_id: w.town.id, dropped_by_player_id: w.player.id,
                    dropped_at: new Date(), visible_to_all_at: new Date(),
                }));
            }
            // The window is a pickup's read landing just before the death's
            // delete, so the five pickups are staggered by a few milliseconds
            // and the stagger moves each round, sweeping across the settle.
            const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
            const st = await ctx.burst(w.player.id, 6, async (i) => {
                if (i === 0) return ctx.post(w.player.id, '/combat/eat', { itemId: w.food.id });
                await sleep((round % 10) * 3 + (i - 1) * 2);
                return ctx.post(w.player.id, '/ground-items/pickup', { groundItemId: ground[i - 1].id });
            });
            const deaths = Number((await ctx.db('player_stats').where({ player_id: w.player.id }).first())?.total_combat_deaths ?? 0);
            const worn = await ctx.db('player_equipment').where({ player_id: w.player.id }).first();
            return changed('planks', 8, await ctx.itemTotal(w.plank.id))
                ?? changed('hatchets', 1, await ctx.itemTotal(w.hatchet.id))
                ?? changed('fish', 1, await ctx.itemTotal(w.food.id))
                ?? changed('deaths', 1, deaths)
                ?? (worn?.mainhand_item_id ? 'the hatchet stayed in hand through a death' : null)
                ?? (worn?.trophy_item_id !== trophy.id ? 'the trophy left with the rest' : null)
                ?? noServerErrors(st);
        },
    },
    {
        id: 'ground', name: 'take back a death pile while picking it up, at once', rounds: 20,
        run: async (ctx) => {
            // Four private stacks of the player's own, and one already public.
            // Three take-backs and three single pickups land together: every
            // stack reaches the pack exactly once, and the public one, which
            // take-back must leave alone, stays on the ground.
            const w = await world(ctx);
            const later = new Date(Date.now() + 15 * 60_000);
            const mine: { id: number }[] = [];
            for (let i = 0; i < 4; i++) {
                mine.push(await ctx.seed.row('ground_items', {
                    item_id: w.plank.id, quantity: 2, location_id: w.town.id, dropped_by_player_id: w.player.id,
                    dropped_at: new Date(), visible_to_all_at: later,
                }));
            }
            const gone = await ctx.seed.row('ground_items', {
                item_id: w.plank.id, quantity: 1, location_id: w.town.id, dropped_by_player_id: w.player.id,
                dropped_at: new Date(Date.now() - 20 * 60_000), visible_to_all_at: new Date(Date.now() - 5 * 60_000),
            });
            const st = await ctx.burst(w.player.id, 6, (i) => i < 3
                ? ctx.post(w.player.id, '/ground-items/take-back', {})
                : ctx.post(w.player.id, '/ground-items/pickup', { groundItemId: mine[i - 3].id }));
            const stillThere = await ctx.db('ground_items').where({ id: gone.id }).first();
            return changed('planks', 9, await ctx.itemTotal(w.plank.id))
                ?? (stillThere ? null : 'take-back took a stack that had already gone public')
                ?? noServerErrors(st);
        },
    },
    {
        id: 'ground', name: 'take back a death pile that puts gear back on, while equipping, at once', rounds: 20,
        run: async (ctx) => {
            // Died wearing the hatchet: it lies in the private pile with some
            // planks and a spare crude axe, the hatchet remembered as worn.
            // Since respawning the player wears another crude axe and carries a
            // chipped one. The spare in the pile is what makes the race real:
            // the take-back holds the crude axe's pack row while an equip,
            // holding the equipment row, puts the worn crude axe into the pack. Take-backs, a pickup of the
            // hatchet's stack and equips of the chipped axe all land together.
            // The hatchet goes back on once, whatever it replaces lands in the
            // pack, and no axe is made or lost. Restoring took the equipment
            // lock after the pack's, against the equip button's order, and the
            // two deadlocked (a 500 here).
            const w = await world(ctx);
            const diedAt = new Date(Date.now() - 60_000);
            const later = new Date(diedAt.getTime() + 15 * 60_000);
            const hatchetStack = await ctx.seed.row('ground_items', {
                item_id: w.hatchet.id, quantity: 1, location_id: w.town.id, dropped_by_player_id: w.player.id,
                dropped_at: diedAt, visible_to_all_at: later,
            });
            await ctx.seed.row('ground_items', {
                item_id: w.plank.id, quantity: 5, location_id: w.town.id, dropped_by_player_id: w.player.id,
                dropped_at: diedAt, visible_to_all_at: later,
            });
            await ctx.seed.row('ground_items', {
                item_id: w.axeA.id, quantity: 1, location_id: w.town.id, dropped_by_player_id: w.player.id,
                dropped_at: diedAt, visible_to_all_at: later,
            });
            await ctx.seed.row('death_loadouts', {
                player_id: w.player.id, slot: 'mainhand', item_id: w.hatchet.id, location_id: w.town.id, died_at: diedAt,
            });
            await wearing(ctx, w.player.id, 'mainhand_item_id', w.axeA.id);
            await inPack(ctx, w.player.id, w.axeB.id, 1);
            const st = await ctx.burst(w.player.id, 6, (i) => i < 2
                ? ctx.post(w.player.id, '/ground-items/take-back', {})
                : i < 4
                    ? ctx.post(w.player.id, '/ground-items/pickup', { groundItemId: hatchetStack.id })
                    : ctx.post(w.player.id, '/equipment/equip', { itemId: w.axeB.id }));
            return changed('hatchets', 1, await ctx.itemTotal(w.hatchet.id))
                ?? changed('crude axes', 2, await ctx.itemTotal(w.axeA.id))
                ?? changed('chipped axes', 1, await ctx.itemTotal(w.axeB.id))
                ?? changed('planks', 5, await ctx.itemTotal(w.plank.id))
                ?? noServerErrors(st);
        },
    },
    {
        id: 'fight', name: 'equip a replacement as the old blade breaks on a kill', rounds: 40,
        run: async (ctx, round) => {
            // A blade past its guarantee that always breaks, the killing
            // swing overdue, and a second blade equipped at the same moment.
            // Whichever lands first, a blade either broke (gone) or still
            // exists, never both: broken + blades left == 2. Without the
            // equipment row locked by the settle, the equip swapped the
            // breaking blade back into the pack, and it broke and stayed.
            const now = Date.now();
            const w = await inFight(ctx, { defence: 0.01 }, { enemyHp: 1, playerNextAt: now - 9_000, enemyNextAt: now + 60_000 });
            await ctx.seed.row('durability_tiers', { tier: 1, guaranteed_uses: 200, break_chance_pct: 1 });
            const brittle = await ctx.seed.row('items', { name: 'Racecheck Brittle Blade', type: 'weapon', slot: 'mainhand', tier: 1,
                weapon_form: 'onehand', damage_type: 'slash', aim: 5000, power: 40, durability_uses: 0, durability_break_pct: 100 });
            const spare = await ctx.seed.row('items', { name: 'Racecheck Spare Blade', type: 'weapon', slot: 'mainhand', tier: 1,
                weapon_form: 'onehand', damage_type: 'slash', aim: 5000, power: 40 });
            await wearing(ctx, w.player.id, 'mainhand_item_id', brittle.id);
            await inPack(ctx, w.player.id, spare.id, 1);
            const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
            const st = await ctx.burst(w.player.id, 2, async (i) => {
                if (i === 0) return ctx.post(w.player.id, '/combat/flee', {});
                await sleep((round % 20) * 2);
                return ctx.post(w.player.id, '/equipment/equip', { itemId: spare.id });
            });
            const broken = Number((await ctx.db('player_stats').where({ player_id: w.player.id }).first())?.total_gear_broken ?? 0);
            // The spare is fresh (its guarantee is 200) and can never be the
            // one that breaks; the brittle blade is either broken and gone, or
            // was swapped out before the kill and survives.
            return changed('spare blades (never the one to break)', 1, await ctx.itemTotal(spare.id))
                ?? changed('brittle blades left plus broken', 1, await ctx.itemTotal(brittle.id) + broken)
                ?? noServerErrors(st);
        },
    },
    {
        id: 'fight', name: 'flee five times at once as the killing swing settles', rounds: 10,
        run: async (ctx) => {
            // The creature at 1 HP and the player's swings overdue: whichever
            // flee settles first lands the kill and pays it once. Unlocked,
            // every flee settled the same kill and paid it again.
            const now = Date.now();
            const w = await inFight(ctx, { defence: 0.01 }, { enemyHp: 1, playerNextAt: now - 9_000, enemyNextAt: now + 60_000 });
            // A blade that cannot miss (99%, the cap), so the overdue swings
            // always land the kill. Bare fists hit this creature ~61% of the
            // time, and four misses running made the round flaky.
            const blade = await ctx.seed.row('items', { name: 'Racecheck Blade', type: 'weapon', slot: 'mainhand', weapon_form: 'onehand', damage_type: 'slash', aim: 5000, power: 40 });
            await wearing(ctx, w.player.id, 'mainhand_item_id', blade.id);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/combat/flee', {}));
            const melee = await ctx.db('player_skills').join('skills', 'skills.id', 'player_skills.skill_id')
                .where({ 'player_skills.player_id': w.player.id, 'skills.name': 'Melee' }).first();
            const kills = Number((await ctx.db('player_stats').where({ player_id: w.player.id }).first())?.total_creatures_killed ?? 0);
            const left = await ctx.db('player_actions').where({ player_id: w.player.id }).first();
            return changed('kills', 1, kills)
                // The blade one-shots the rat: a clean kill, paid by killXp's rule.
                ?? changed('Melee XP', Math.round(killXp(26, 0, 0).melee), Number(melee?.xp ?? 0))
                ?? (left ? 'the fight is still running after a flee' : null)
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'invasion', name: 'five fighters land a kill at once on a tear with two of its horde left', rounds: 10,
        run: async (ctx) => {
            // Each flee settles first, and each settle lands one kill. Only two
            // may count against the horde: the take is one conditional
            // statement, so the horde never goes below zero and exactly one
            // kill closes the tear. Read and written back, every fighter took
            // one from the same two and the tear never closed.
            const t = await tearFight(ctx, 5, 2);
            const st = await together(ctx, t.players, (p) => ctx.post(p.id, '/combat/flee', {}));
            const event = await ctx.db('world_events').where({ id: t.event.id }).first();
            const counted = Number((await ctx.db('world_event_participation').where({ event_id: t.event.id }).sum('actions as n'))[0].n ?? 0);
            const paid = await tearPaid(ctx, t.event.id);
            const rewards = await ctx.db('invasion_rewards').where({ event_id: t.event.id });
            const ledger = await ctx.db('gold_ledger').where({ reason: 'invasion_reward', ref_id: t.event.id });
            const spot = await ctx.db('fighting_spots').where({ id: t.spot.id }).first('is_active');
            return changed('kills counted against the horde', 2, counted)
                ?? changed('horde left', 0, Number(event.pool_left))
                ?? (event.end_reason !== 'pool' ? `the tear ended as '${event.end_reason}', not held` : null)
                ?? (spot.is_active ? 'the tear\'s spot is still open after it was held' : null)
                ?? (!paid ? 'the top three were never paid' : null)
                ?? changed('rewards paid', 2, rewards.length)
                ?? changed('reward ledger rows', 2, ledger.length)
                ?? await ledgerProblem(ctx)
                ?? succeeded(st, 5);
        },
    },
    {
        id: 'invasion', name: "pay a closed tear's top three five times at once", rounds: 10,
        run: async (ctx) => {
            // A crash between the close and the payment is retried by the
            // sweep, and a held tear is paid from its last kill's commit: the
            // payment must be safe to run any number of times at once. Each
            // place is gated on inserting its invasion_rewards row.
            const t = await tearFight(ctx, 4, 10);
            await ctx.db('world_events').where({ id: t.event.id }).update({ ended_at: new Date(), end_reason: 'time' });
            for (const [i, p] of t.players.entries()) {
                await ctx.seed.row('world_event_participation', { event_id: t.event.id, player_id: p.id, actions: 10 - i, invasion_xp: (10 - i) * 30, last_at: new Date() });
            }
            const { finishTear, rewardFor } = await import('../services/invasions');
            await Promise.all(Array.from({ length: 5 }, () => finishTear(t.event.id)));
            const gold = await Promise.all(t.players.map((p) => goldOf(ctx, p.id)));
            const expected = [rewardFor(1, 300), rewardFor(2, 270), rewardFor(3, 240), 0];
            const wrong = gold.findIndex((g, i) => g !== expected[i]);
            return (wrong >= 0 ? `place ${wrong + 1} holds ${gold[wrong]} gold, not ${expected[wrong]}` : null)
                ?? changed('rewards paid', 3, (await ctx.db('invasion_rewards').where({ event_id: t.event.id })).length)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'name', name: 'change one name five ways at once, with only the free change to spend', rounds: 10,
        run: async (ctx) => {
            // The free change is spent once: the player row is locked before the
            // history is read. Unlocked, every request saw no change yet and all
            // five went through, the last name written winning.
            const w = await world(ctx);
            const st = await ctx.burst(w.player.id, 5, (i) => ctx.post(w.player.id, '/player/name-change', { name: `Renamed ${i}` }));
            const changes = await ctx.db('player_name_changes').where({ player_id: w.player.id });
            return succeeded(st, 1) ?? changed('name changes recorded', 1, changes.length);
        },
    },
    {
        id: 'name', name: 'change one name five ways at once, with one bought change left', rounds: 10,
        run: async (ctx) => {
            // The free change long spent (past the month's wait) and one bought:
            // exactly one change goes through, and the token is spent once.
            const w = await world(ctx);
            await ctx.db('players').where({ id: w.player.id }).update({ name_change_tokens: 1 });
            await ctx.seed.row('player_name_changes', { player_id: w.player.id, old_name: 'Old', new_name: 'Pendragon', paid_with: 'free', changed_at: new Date(Date.now() - 40 * 86_400_000) });
            const st = await ctx.burst(w.player.id, 5, (i) => ctx.post(w.player.id, '/player/name-change', { name: `Renamed ${i}` }));
            const tokens = Number((await ctx.db('players').where({ id: w.player.id }).first('name_change_tokens')).name_change_tokens);
            const changes = await ctx.db('player_name_changes').where({ player_id: w.player.id, paid_with: 'token' });
            return changed('tokens left', 0, tokens) ?? changed('bought changes recorded', 1, changes.length) ?? succeeded(st, 1);
        },
    },
    {
        id: 'gift', name: 'five gifts at once to five players, with Talers for one', rounds: 10,
        run: async (ctx) => {
            // The giver's row is locked (with the recipient's, in id order)
            // before the balance is read, so the Talers are spent once. Unlocked,
            // every gift saw 300 and every one went through.
            const w = await world(ctx);
            await ctx.seed.row('taler_ledger', { player_id: w.player.id, delta: 300, reason: 'racecheck_seed' });
            const friends = [];
            for (let i = 0; i < 5; i++) friends.push(await ctx.seed.row('players', { username: `Friend ${i}`, email: `friend${i}@racecheck.test`, current_location_id: w.town.id }));
            const st = await ctx.burst(w.player.id, 5, (i) => ctx.post(w.player.id, '/store/gift', { key: 'theme:moonveil', to: `Friend ${i}` }));
            const balance = Number((await ctx.db('taler_ledger').where({ player_id: w.player.id }).sum('delta as n'))[0].n);
            const gifts = await ctx.db('store_gifts').where({ from_player_id: w.player.id });
            return changed('Talers left', 0, balance) ?? changed('gifts given', 1, gifts.length) ?? succeeded(st, 1);
        },
    },
    {
        id: 'guild', name: 'five members deposit at once, racing for the last three places in their storehouse', rounds: 10,
        run: async (ctx) => {
            // Room is counted in items: 7 of 10 taken, 3 places left. Five
            // members each put in 2 at once: at most 3 may go in, none may
            // vanish, and the storehouse may never hold more than 10.
            const g = await guildWorld(ctx, 10, 5);
            for (const m of g.members) await inPack(ctx, m.id, g.w.plank.id, 2);
            await ctx.seed.row('guild_storage', { hall_id: g.hall.id, item_id: g.other.id, quantity: 7 });
            const st = await together(ctx, g.members, (m) => ctx.post(m.id, '/guild-hall/deposit', { itemId: g.w.plank.id, quantity: 2 }));
            const stored = Number((await ctx.db('guild_storage').where({ hall_id: g.hall.id }).sum('quantity as n'))[0].n);
            return changed('planks', 10, await ctx.itemTotal(g.w.plank.id))
                ?? (stored > 10 ? `the storehouse holds ${stored} of 10` : null)
                ?? (stored < 10 ? `only ${stored} of 10 places were filled` : null)
                ?? (st.filter(x => x === 200).length < 1 ? 'no deposit succeeded' : null);
        },
    },
    {
        id: 'guild', name: 'five members take three each at once from a guild stack of five', rounds: 10,
        run: async (ctx) => {
            const g = await guildWorld(ctx, 100, 5);
            await ctx.seed.row('guild_storage', { hall_id: g.hall.id, item_id: g.w.plank.id, quantity: 5 });
            const st = await together(ctx, g.members, (m) => ctx.post(m.id, '/guild-hall/withdraw', { itemId: g.w.plank.id, quantity: 3 }));
            const packs = Number((await ctx.db('player_inventory').where({ item_id: g.w.plank.id }).sum('quantity as n'))[0].n ?? 0);
            return changed('planks', 5, await ctx.itemTotal(g.w.plank.id))
                ?? changed('planks in packs', 5, packs)
                ?? (st.filter(x => x === 200).length < 2 ? 'fewer than two withdrawals succeeded' : null);
        },
    },
    {
        id: 'hall', name: 'five members each set 1 to 3 planks into a hall that wants seven, at once', rounds: 20,
        run: async (ctx) => {
            // A build turn sets in 1 to 3 pieces (lib/buildRoll.ts). However the
            // rolls fall, the hall never takes more than its tier wants, every
            // plank is in a pack or in the hall, and the contributions add up
            // to what the hall holds.
            const g = await guildWorld(ctx, 100, 5);
            await ctx.seed.row('skills', { name: 'Carpentry' });
            await ctx.seed.row('guild_hall_tiers', { tier: 2, capacity: 200, requirements: JSON.stringify([{ item: g.w.plank.name, qty: 7 }]) });
            const mallet = await ctx.seed.row('items', { name: 'Lanai Mallet', type: 'tool', subtype: 'mallet', slot: 'mainhand' });
            const saw = await ctx.seed.row('items', { name: 'Ambren Saw', type: 'tool', subtype: 'saw', slot: 'offhand' });
            for (const m of g.members) {
                await inPack(ctx, m.id, g.w.plank.id, 3);
                await ctx.seed.row('player_equipment', { player_id: m.id, mainhand_item_id: mallet.id, offhand_item_id: saw.id });
            }
            const { resolveBuildCycle } = await import('../services/guildHall');
            const results = await Promise.allSettled(g.members.map(m => resolveBuildCycle(m.id, g.w.plank.name)));
            const crashed = results.filter(r => r.status === 'rejected' || (r.status === 'fulfilled' && r.value.error === 'Server error')).length;
            const progress = await ctx.db('guild_hall_progress').where({ hall_id: g.hall.id, item_id: g.w.plank.id }).first();
            const hallTier = Number((await ctx.db('guild_halls').where({ id: g.hall.id }).first()).tier);
            // A finished tier clears its progress rows, so the hall holds seven then.
            const inHall = hallTier === 2 ? 7 : Number(progress?.delivered ?? 0);
            const packs = Number((await ctx.db('player_inventory').where({ item_id: g.w.plank.id }).sum('quantity as n'))[0].n ?? 0);
            const given = Number((await ctx.db('guild_hall_contributions').where({ hall_id: g.hall.id, item_id: g.w.plank.id }).sum('quantity as n'))[0].n ?? 0);
            const built = results.filter(r => r.status === 'fulfilled' && r.value.success).length;
            const refusal = results.map(r => (r.status === 'fulfilled' ? r.value.error : null)).find(e => e) ?? 'none';
            return (crashed ? `${crashed} build turn(s) hit a server error` : null)
                ?? (built < 2 ? `only ${built} build turn(s) went through (a refusal: ${refusal})` : null)
                ?? (inHall > 7 ? `the hall took ${inHall} planks for a tier that wants 7` : null)
                ?? changed('planks in packs and the hall together', 15, packs + inHall)
                ?? changed('planks credited to the builders', inHall, given);
        },
    },
    {
        id: 'boat', name: 'five turns at once on a hull whose piece wants seven planks, with fifteen in the pack', rounds: 20,
        run: async (ctx) => {
            // A boat's build turn sets in 1 to 5 pieces (services/boats.ts,
            // lib/buildRoll.ts). However the rolls fall, the hull never takes
            // more than its piece wants, and every plank is in the pack or the
            // boat. The tick claims each action once; this is the guard if two
            // resolves ever meet.
            const w = await world(ctx);
            await ctx.db('locations').where({ id: w.town.id }).update({ has_slip: true });
            await ctx.seed.row('skills', { name: 'Carpentry' });
            const type = await ctx.seed.row('vessel_types', {
                key: 'rc_skiff', name: 'Racecheck Skiff', tier: 1, build_level: 1, sail_level: 1,
                pieces: JSON.stringify([{ key: 'hull', name: 'Hull', materials: [{ item: w.plank.name, qty: 7 }] }]),
            });
            const build = await ctx.seed.row('vessel_builds', { player_id: w.player.id, vessel_type_id: type.id, location_id: w.town.id });
            const mallet = await ctx.seed.row('items', { name: 'Lanai Mallet', type: 'tool', subtype: 'mallet', slot: 'mainhand' });
            const saw = await ctx.seed.row('items', { name: 'Ambren Saw', type: 'tool', subtype: 'saw', slot: 'offhand' });
            await ctx.seed.row('player_equipment', { player_id: w.player.id, mainhand_item_id: mallet.id, offhand_item_id: saw.id });
            await inPack(ctx, w.player.id, w.plank.id, 15);
            const { resolveBoatBuildCycle } = await import('../services/boats');
            const results = await Promise.allSettled(Array.from({ length: 5 }, () => resolveBoatBuildCycle(w.player.id, `rc_skiff|${w.plank.name}`)));
            const crashed = results.filter(r => r.status === 'rejected' || (r.status === 'fulfilled' && r.value.error === 'Server error')).length;
            const built = results.filter(r => r.status === 'fulfilled' && r.value.success).length;
            const owned = await ctx.db('player_vessels').where({ player_id: w.player.id, vessel_type_id: type.id }).first();
            const progress = await ctx.db('vessel_build_progress').where({ build_id: build.id, item_id: w.plank.id }).first();
            // A finished boat clears its hull and progress, so it holds seven then.
            const inBoat = owned ? 7 : Number(progress?.delivered ?? 0);
            const packs = Number((await ctx.db('player_inventory').where({ item_id: w.plank.id }).sum('quantity as n'))[0].n ?? 0);
            return (crashed ? `${crashed} build turn(s) hit a server error` : null)
                ?? (built < 2 ? `only ${built} build turn(s) went through` : null)
                ?? (inBoat > 7 ? `the hull took ${inBoat} planks for a piece that wants 7` : null)
                ?? changed('planks in the pack and the boat together', 15, packs + inBoat);
        },
    },
    {
        id: 'hire', name: 'an owner lays 30 gold in a slip purse five times at once, with 100', rounds: 10,
        run: async (ctx) => {
            // services/boats.ts layPurse: gold leaves the owner as it enters the
            // purse, never one without the other, and the ledger follows.
            const h = await hireWorld(ctx);
            await fund(ctx, h.w.player.id, 100);
            const st = await ctx.burst(h.w.player.id, 5, () => ctx.post(h.w.player.id, '/boats/purse/lay', { boat: 'rc_skiff', amount: 30 }));
            const purse = Number((await ctx.db('vessel_builds').where({ id: h.build.id }).first()).fund_gold);
            return noServerErrors(st)
                ?? changed('gold with the owner and in the purse together', 100, (await goldOf(ctx, h.w.player.id)) + purse)
                ?? changed('gold in the purse', 90, purse)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'hire', name: 'an owner takes 30 gold back from a slip purse of 100 five times at once', rounds: 10,
        run: async (ctx) => {
            const h = await hireWorld(ctx);
            await ctx.db('vessel_builds').where({ id: h.build.id }).update({ fund_gold: 100 });
            const st = await ctx.burst(h.w.player.id, 5, () => ctx.post(h.w.player.id, '/boats/purse/take', { boat: 'rc_skiff', amount: 30 }));
            const purse = Number((await ctx.db('vessel_builds').where({ id: h.build.id }).first()).fund_gold);
            return noServerErrors(st)
                ?? changed('gold with the owner and in the purse together', 100, (await goldOf(ctx, h.w.player.id)) + purse)
                ?? changed('gold taken back', 90, await goldOf(ctx, h.w.player.id))
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'hire', name: 'an owner lays 4 planks at the slip five times at once, with 10 in the pack', rounds: 10,
        run: async (ctx) => {
            // A hull that wants 50, so the race is the pack's, not the cap's.
            const h = await hireWorld(ctx, 50);
            await inPack(ctx, h.w.player.id, h.w.plank.id, 10);
            const st = await ctx.burst(h.w.player.id, 5, () => ctx.post(h.w.player.id, '/boats/stock/lay', { boat: 'rc_skiff', item: h.w.plank.name, quantity: 4 }));
            const laid = await stockAt(ctx, h.build.id, h.w.plank.id);
            return noServerErrors(st)
                ?? changed('planks in the pack and at the slip together', 10, (await ctx.itemTotal(h.w.plank.id)) + laid)
                ?? changed('planks laid at the slip', 8, laid);
        },
    },
    {
        id: 'hire', name: 'an owner lays 4 planks at the slip five times at once, on a hull that wants 7 more', rounds: 10,
        run: async (ctx) => {
            // Laying is capped by what the hull still wants (services/boats.ts
            // stillWanted), read under the build's lock: never more than 7 laid.
            const h = await hireWorld(ctx, 7);
            await inPack(ctx, h.w.player.id, h.w.plank.id, 20);
            const st = await ctx.burst(h.w.player.id, 5, () => ctx.post(h.w.player.id, '/boats/stock/lay', { boat: 'rc_skiff', item: h.w.plank.name, quantity: 4 }));
            const laid = await stockAt(ctx, h.build.id, h.w.plank.id);
            return noServerErrors(st)
                ?? (laid > 7 ? `${laid} planks laid on a hull that wants 7` : null)
                ?? changed('planks in the pack and at the slip together', 20, (await ctx.itemTotal(h.w.plank.id)) + laid);
        },
    },
    {
        id: 'hire', name: 'an owner takes 4 planks back from the slip five times at once, with 10 laid there', rounds: 10,
        run: async (ctx) => {
            const h = await hireWorld(ctx);
            await ctx.seed.row('vessel_build_stock', { build_id: h.build.id, item_id: h.w.plank.id, quantity: 10 });
            const st = await ctx.burst(h.w.player.id, 5, () => ctx.post(h.w.player.id, '/boats/stock/take', { boat: 'rc_skiff', item: h.w.plank.name, quantity: 4 }));
            const laid = await stockAt(ctx, h.build.id, h.w.plank.id);
            return noServerErrors(st)
                ?? changed('planks in the pack and at the slip together', 10, (await ctx.itemTotal(h.w.plank.id)) + laid)
                ?? changed('planks taken back', 8, await ctx.itemTotal(h.w.plank.id));
        },
    },
    {
        id: 'hire', name: 'five hired hands take a turn at once on one hull, with a purse that pays for four pieces', rounds: 20,
        run: async (ctx) => {
            // A hand is paid for each piece as they place it, from the purse
            // (docs/antura-plan.md §6b): never more pieces than the purse pays
            // for, never a piece unpaid, and every plank and coin accounted for.
            const h = await hireWorld(ctx, 50);
            await ctx.db('vessel_builds').where({ id: h.build.id }).update({ pay_rate: 10, fund_gold: 40 });
            const hands: { id: number }[] = [];
            for (let i = 0; i < 5; i++) {
                const hand = await ctx.seed.row('players', { username: `Hand${i}`, email: `hand${i}@racecheck.test`, current_location_id: h.w.town.id });
                await ctx.seed.row('vessel_build_hands', { build_id: h.build.id, player_id: hand.id });
                await ctx.seed.row('player_equipment', { player_id: hand.id, mainhand_item_id: h.mallet.id, offhand_item_id: h.saw.id });
                await inPack(ctx, hand.id, h.w.plank.id, 10);
                hands.push(hand);
            }
            const { resolveBoatBuildCycle } = await import('../services/boats');
            const results = await Promise.allSettled(hands.map((hand) => resolveBoatBuildCycle(hand.id, `rc_skiff|${h.w.plank.name}|${h.w.player.id}`)));
            const crashed = results.filter(r => r.status === 'rejected' || (r.status === 'fulfilled' && r.value.error === 'Server error')).length;
            const built = results.filter(r => r.status === 'fulfilled' && r.value.success).length;
            const placed = Number((await ctx.db('vessel_build_progress').where({ build_id: h.build.id, item_id: h.w.plank.id }).first())?.delivered ?? 0);
            const purse = Number((await ctx.db('vessel_builds').where({ id: h.build.id }).first()).fund_gold);
            let wages = 0;
            for (const hand of hands) wages += await goldOf(ctx, hand.id);
            return (crashed ? `${crashed} turn(s) hit a server error` : null)
                ?? (built < 1 ? 'no turn went through' : null)
                ?? (placed > 4 ? `${placed} pieces placed with a purse that pays for 4` : null)
                ?? changed('planks in packs and the hull together', 50, (await ctx.itemTotal(h.w.plank.id)) + placed)
                ?? changed('gold in the purse and paid out together', 40, purse + wages)
                ?? changed('gold paid for the pieces placed', placed * 10, wages)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'ferry', name: 'five taps on the ferry at once, with 120 gold and a fare of 50', rounds: 10,
        run: async (ctx) => {
            // routes/travel.ts: a fare is taken in the journey's transaction, and
            // a second tap while already aboard is refused, not charged again.
            const w = await world(ctx);
            const port = await ctx.seed.row('locations', { name: 'Wendhaven', region: 'Antura' });
            await ctx.seed.row('location_connections', {
                from_location_id: w.town.id, to_location_id: port.id, base_travel_time: 420, travel_type: 'sea',
                is_bidirectional: true, ferry_fare: 50, ferry_seconds: 480,
            });
            await fund(ctx, w.player.id, 120);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/travel/start', { toLocationId: port.id, mode: 'ferry' }));
            const aboard = await ctx.db('player_actions').where({ player_id: w.player.id, action_type: 'traveling' }).count('* as n').first();
            return noServerErrors(st)
                ?? succeeded(st, 1)
                ?? changed('gold after one fare of 50', 70, await goldOf(ctx, w.player.id))
                ?? changed('journeys under way', 1, Number(aboard?.n ?? 0))
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'islet', name: 'five chops at once at an islet stand with two chops left', rounds: 20,
        run: async (ctx) => {
            // An islet find is spent one use at a time (services/isletFinds.ts),
            // taken before the log is given, so two turns can never share its
            // last use: five chops at a stand with two left give two logs.
            const w = await world(ctx);
            const islet = await ctx.seed.row('locations', { name: 'Racecheck Islet', region: 'Racecheck Isle', type: 'islet', islet_kind: 'common', islet_weight: 1, is_accessible: false });
            await ctx.db('players').where({ id: w.player.id }).update({ current_location_id: islet.id });
            await ctx.seed.row('skills', { name: 'Woodcutting' });
            const node = await ctx.seed.row('resource_nodes', {
                location_id: w.town.id, skill: 'Woodcutting', name: 'Lanai Tree', required_level: 1, xp_reward: 10,
                base_timer: 45, min_timer: 20, poor_chance: 60, fine_chance: 35, excellent_chance: 5, required_tool_tier: 1,
            });
            const logs = [];
            for (const quality of ['poor', 'fine', 'excellent']) {
                logs.push(await ctx.seed.row('items', { name: `${quality} Lanai Log`, type: 'log', subtype: 'lanai', quality }));
            }
            await ctx.db('items').where({ id: w.hatchet.id }).update({ subtype: 'axe', tier: 1 });
            await ctx.seed.row('player_equipment', { player_id: w.player.id, mainhand_item_id: w.hatchet.id });
            await ctx.seed.row('islet_find_kinds', { key: 'stand', skill: 'Woodcutting', amount_min: 40, amount_max: 40, boost: 3, is_active: true });
            await ctx.seed.row('player_islet_finds', { player_id: w.player.id, location_id: islet.id, kind: 'stand', target_id: node.id, remaining: 2, boost: 3 });
            const { processWoodcuttingAction } = await import('../services/woodcutting');
            const results = await Promise.allSettled(Array.from({ length: 5 }, () => processWoodcuttingAction(w.player.id, node.id)));
            const crashed = results.filter(r => r.status === 'rejected' || (r.status === 'fulfilled' && r.value.error === 'Server error')).length;
            let given = 0;
            for (const l of logs) given += await ctx.itemTotal(l.id);
            return (crashed ? `${crashed} chop(s) hit a server error` : null)
                ?? changed('logs from a stand with two chops left', 2, given);
        },
    },
    {
        id: 'chest', name: 'Geoffrey asked five times at once to unlock one of three chests, with gold for two', rounds: 20,
        run: async (ctx) => {
            // services/chests.ts: every chest is either still locked or swapped
            // for its unlocked twin, never both and never neither; only as many
            // as the purse pays for are unlocked; the gold and its ledger agree.
            const w = await world(ctx);
            const locked = await ctx.seed.row('items', { name: 'Locked Rusty Chest', type: 'collectible', subtype: 'container_locked' });
            const open = await ctx.seed.row('items', { name: 'Rusty Chest', type: 'collectible', subtype: 'container' });
            await ctx.seed.row('chest_locks', { locked_item: 'Locked Rusty Chest', unlocked_item: 'Rusty Chest', fee: 25, is_active: true });
            await inPack(ctx, w.player.id, locked.id, 3);
            await fund(ctx, w.player.id, 50);
            const { unlockChests } = await import('../services/chests');
            const results = await Promise.allSettled(Array.from({ length: 5 }, () => unlockChests(w.player.id, { 'Locked Rusty Chest': 1 })));
            const crashed = results.filter(r => r.status === 'rejected' || (r.status === 'fulfilled' && !r.value.ok && r.value.error === 'Server error')).length;
            const stillLocked = await ctx.itemTotal(locked.id);
            const unlocked = await ctx.itemTotal(open.id);
            const gold = await goldOf(ctx, w.player.id);
            return (crashed ? `${crashed} unlock(s) hit a server error` : null)
                ?? changed('chests, locked and unlocked together', 3, stillLocked + unlocked)
                ?? changed('chests unlocked with gold for two', 2, unlocked)
                ?? changed('gold left after two unlocks at 25', 0, gold)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'loot-share', name: 'share one loot log source to chat five times at once', rounds: 10,
        run: async (ctx) => {
            // services/lootShares.ts: the player row is locked while the
            // minute's cooldown is checked, so five taps make one share and
            // one chat line, never five.
            const w = await world(ctx);
            const source = await ctx.seed.row('loot_log_sources', { player_id: w.player.id, source: 'Woodcutting at Talador', actions: 3, first_at: new Date(), last_at: new Date() });
            await ctx.seed.row('loot_log_entries', { source_id: source.id, kind: 'item', name: 'Oak Plank', amount: 3, first_at: new Date(), last_at: new Date() });
            const statuses = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/chat/send', { channel: 'world', lootShare: 'Woodcutting at Talador' }));
            const shares = Number((await ctx.db('loot_shares').where({ player_id: w.player.id }).count('* as n').first())?.n ?? 0);
            const lines = Number((await ctx.db('chat_messages').where({ player_id: w.player.id }).whereNotNull('loot_share_id').count('* as n').first())?.n ?? 0);
            return noServerErrors(statuses)
                ?? changed('shares made by five taps', 1, shares)
                ?? changed('chat lines posted by five taps', 1, lines);
        },
    },
    {
        id: 'guild', name: 'five members take 30 gold each at once from a guild purse of 100', rounds: 10,
        run: async (ctx) => {
            const g = await guildWorld(ctx, 100, 5);
            await ctx.db('guild_halls').where({ id: g.hall.id }).update({ gold: 100 });
            await together(ctx, g.members, (m) => ctx.post(m.id, '/guild-hall/gold/withdraw', { amount: 30 }));
            const hallGold = Number((await ctx.db('guild_halls').where({ id: g.hall.id }).first()).gold);
            let purses = 0;
            for (const m of g.members) purses += await goldOf(ctx, m.id);
            return changed('gold in purses and the storehouse together', 100, purses + hallGold)
                ?? changed('gold taken', 90, purses)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'guild', name: 'five members put in 30 gold each at once', rounds: 10,
        run: async (ctx) => {
            const g = await guildWorld(ctx, 100, 5);
            for (const m of g.members) await fund(ctx, m.id, 30);
            await together(ctx, g.members, (m) => ctx.post(m.id, '/guild-hall/gold/deposit', { amount: 30 }));
            const hallGold = Number((await ctx.db('guild_halls').where({ id: g.hall.id }).first()).gold);
            let purses = 0;
            for (const m of g.members) purses += await goldOf(ctx, m.id);
            return changed('gold in purses and the storehouse together', 150, purses + hallGold)
                ?? changed('gold given', 150, hallGold)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'guild', name: 'five officers each approve a different request of 2 at once from a shelf of 5', rounds: 10,
        run: async (ctx) => {
            // Ten asked for, five held: at most two requests can be approved,
            // and the shelf may never go below zero or promise twice.
            const g = await guildWorld(ctx, 100, 5);
            await ctx.seed.row('guild_storage', { hall_id: g.hall.id, item_id: g.w.plank.id, quantity: 5 });
            const requests: { id: number }[] = [];
            for (let i = 0; i < 5; i++) {
                requests.push(await ctx.seed.row('guild_storage_requests', { hall_id: g.hall.id, player_id: g.w.player.id, player_name: 'Pendragon', item_id: g.w.plank.id, quantity: 2 }));
            }
            await together(ctx, g.members, (m) => ctx.post(m.id, `/guild-hall/requests/${requests[g.members.indexOf(m)].id}/approve`, {}));
            const approved = (await ctx.db('guild_storage_requests').where({ hall_id: g.hall.id, status: 'approved' })).length;
            return changed('planks', 5, await ctx.itemTotal(g.w.plank.id))
                ?? (approved > 2 ? `${approved} requests of 2 were approved from a shelf of 5` : null)
                ?? (approved < 2 ? `only ${approved} could be approved` : null);
        },
    },
    {
        id: 'guild', name: 'five officers approve one request at once while its requester cancels it', rounds: 10,
        run: async (ctx) => {
            const g = await guildWorld(ctx, 100, 5);
            await ctx.seed.row('guild_storage', { hall_id: g.hall.id, item_id: g.w.plank.id, quantity: 5 });
            const req = await ctx.seed.row('guild_storage_requests', { hall_id: g.hall.id, player_id: g.w.player.id, player_name: 'Pendragon', item_id: g.w.plank.id, quantity: 3 });
            await ctx.warm(g.w.player.id);
            await Promise.all([
                together(ctx, g.members, (m) => ctx.post(m.id, `/guild-hall/requests/${req.id}/approve`, {})),
                ctx.post(g.w.player.id, `/guild-hall/requests/${req.id}/cancel`, {}),
            ]);
            const row = await ctx.db('guild_storage_requests').where({ id: req.id }).first();
            const shelf = Number((await ctx.db('guild_storage').where({ hall_id: g.hall.id, item_id: g.w.plank.id }).first())?.quantity ?? 0);
            return changed('planks', 5, await ctx.itemTotal(g.w.plank.id))
                ?? (row.status === 'cancelled' && shelf !== 5 ? `cancelled, but the shelf holds ${shelf} of 5` : null)
                ?? (row.status === 'approved' && shelf !== 2 ? `approved, but the shelf holds ${shelf}, not 2` : null);
        },
    },
    {
        id: 'talar', name: 'absorb five charged gems at once with room for three, asked and accepting the loss', rounds: 10,
        run: async (ctx, round) => {
            // Capacity at Talar 1 is 300 (services/talar.ts) and each stone holds
            // 100. Asking first (even rounds): three go in, two are refused with
            // the loss named and stay in the pack. Accepting the loss (odd
            // rounds): all five are taken, and the reservoir stops at 300. In
            // neither may a stone be spent without its share landing, or poured
            // twice, or the reservoir pass its cap.
            const accept = round % 2 === 1;
            const w = await world(ctx);
            const lit = await ctx.seed.row('items', { name: 'Lit Quartz', type: 'gem', subtype: 'quartz', quality: 'lit', talar: 100 });
            await inPack(ctx, w.player.id, lit.id, 5);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/talar/absorb', { itemId: lit.id, acceptWaste: accept }));
            const held = Number((await ctx.db('player_talar').where({ player_id: w.player.id }).first())?.hundredths ?? 0);
            return changed('Lit Quartz', accept ? 0 : 2, await ctx.itemTotal(lit.id))
                ?? changed('reservoir hundredths', 30000, held)
                ?? succeeded(st, accept ? 5 : 3);
        },
    },
    {
        id: 'talar', name: 'start filling five times at once with a half-full gem already open', rounds: 10,
        run: async (ctx) => {
            // A stone is already open at 40 Talar and one more waits in the
            // pack. Five starts at the rift: one may start, and it must resume
            // the open stone. Opening the pack's stone instead would overwrite
            // the half-full one and lose it.
            const w = await world(ctx);
            const rift = await ctx.seed.row('locations', { name: 'Racecheck Rift', is_rift: true });
            await ctx.db('players').where({ id: w.player.id }).update({ current_location_id: rift.id });
            const cut = await ctx.seed.row('items', { name: 'Cut Quartz', type: 'gem', subtype: 'quartz', quality: 'cut', tier: 1, talar: 100, talar_per_hour: 100 });
            await inPack(ctx, w.player.id, cut.id, 1);
            await ctx.seed.row('player_talar_open_gem', { player_id: w.player.id, item_id: cut.id, filled_hundredths: 4000 });
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/talar/fill/start', { itemId: cut.id }));
            const open = await ctx.db('player_talar_open_gem').where({ player_id: w.player.id }).first();
            return changed('Cut Quartz in the pack', 1, await ctx.itemTotal(cut.id))
                ?? changed('the open stone\'s Talar (hundredths)', 4000, Number(open?.filled_hundredths ?? -1))
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'talar', name: 'set a half-full stone down and start another kind, five times at once', rounds: 10,
        run: async (ctx) => {
            // A Cut Quartz is open at 40 Talar and being filled; two Flawless
            // wait in the pack. Five starts of Flawless at the rift: one may
            // start, it must open exactly one Flawless beside the Cut stone,
            // and the Cut stone must be left exactly as it was, set down. One
            // stone per player was the rule until 20261102120000, so the old
            // code resumed the Cut stone and opened nothing.
            const w = await world(ctx);
            const rift = await ctx.seed.row('locations', { name: 'Racecheck Rift', is_rift: true });
            await ctx.db('players').where({ id: w.player.id }).update({ current_location_id: rift.id });
            const cut = await ctx.seed.row('items', { name: 'Cut Quartz', type: 'gem', subtype: 'quartz', quality: 'cut', tier: 1, talar: 100, talar_per_hour: 100 });
            const flawless = await ctx.seed.row('items', { name: 'Flawless Quartz', type: 'gem', subtype: 'quartz', quality: 'flawless', tier: 1, talar: 100, talar_per_hour: 100 });
            await inPack(ctx, w.player.id, flawless.id, 2);
            await ctx.seed.row('player_talar_open_gem', { player_id: w.player.id, item_id: cut.id, filled_hundredths: 4000, is_filling: true });
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/talar/fill/start', { itemId: flawless.id }));
            const open = await ctx.db('player_talar_open_gem').where({ player_id: w.player.id });
            const cutRow = open.find((r: any) => r.item_id === cut.id);
            const flawlessRows = open.filter((r: any) => r.item_id === flawless.id);
            return changed('Flawless Quartz in the pack', 1, await ctx.itemTotal(flawless.id))
                ?? changed('open Flawless stones', 1, flawlessRows.length)
                ?? changed('the Cut stone\'s Talar (hundredths)', 4000, Number(cutRow?.filled_hundredths ?? -1))
                ?? changed('stones marked filling', 1, open.filter((r: any) => r.is_filling).length)
                ?? changed('the filling stone is the Flawless', 1, flawlessRows.filter((r: any) => r.is_filling).length)
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'talar', name: 'cast one spell five times at once', rounds: 10,
        run: async (ctx) => {
            // Wearsight has an hour's cooldown and costs 5: one cast may land,
            // the reservoir pays once, and the other four are refused.
            const w = await world(ctx);
            const spell = await ctx.seed.row('spells', { key: 'wearsight', name: 'Wearsight', talar_level: 1, cost: 5, cooldown_kind: 'timer', cooldown_seconds: 3600 });
            await ctx.seed.row('player_spells', { player_id: w.player.id, spell_id: spell.id });
            await ctx.seed.row('player_talar', { player_id: w.player.id, hundredths: 10000 });
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/talar/spells/cast', { key: 'wearsight' }));
            const held = Number((await ctx.db('player_talar').where({ player_id: w.player.id }).first())?.hundredths ?? 0);
            return changed('reservoir hundredths', 9500, held) ?? succeeded(st, 1);
        },
    },
    {
        id: 'talar', name: 'withdraw from a farmstead store five times at once while a warded trough has run dry', rounds: 10,
        run: async (ctx) => {
            // Larder Ward (services/husbandry.ts): a trough under the ward ran
            // dry an hour ago, and the store holds 10 grain. Each withdrawal
            // settles the ward first. Exactly one top-up (2 grain for two hens)
            // may be taken, and the five withdrawals of 1 take 5 more: 3 left
            // in store, 5 in the pack, the trough full for 12 hours from when
            // it ran dry. Two top-ups would mean the pen was fed twice.
            const w = await world(ctx);
            const novita = await ctx.seed.row('locations', { name: 'Novita' });
            await ctx.db('players').where({ id: w.player.id }).update({ current_location_id: novita.id });
            const grain = await ctx.seed.row('items', { name: 'Racecheck Grain', type: 'material' });
            const chick = await ctx.seed.row('items', { name: 'Racecheck Chick', type: 'material' });
            const hen = await ctx.seed.row('animal_species', {
                name: 'Racecheck Hen', pen_type: 'coop', husbandry_level: 1, baby_item_name: chick.name,
                feed_item_name: grain.name, feed_qty: 1, grow_seconds: 3600, elder_seconds: 3600,
                slaughter_table: JSON.stringify([]), is_active: true,
            });
            const farm = await ctx.seed.row('player_properties', { player_id: w.player.id, location_id: novita.id, type: 'farmstead', storage_slots: 20 });
            const now = Date.now();
            const dryAt = new Date(now - 3600_000);
            const pen = await ctx.seed.row('player_pens', {
                property_id: farm.id, slot_index: 0, pen_type: 'coop', species_id: hen.id, capacity: 6,
                fed_until: dryAt, muck_due_at: new Date(now + 3600_000),
                warded_from: new Date(now - 2 * 3600_000), warded_until: new Date(now + 6 * 3600_000),
            });
            for (const name of ['Ada', 'Bea']) {
                await ctx.seed.row('player_animals', {
                    player_id: w.player.id, pen_id: pen.id, species_id: hen.id, name,
                    grow_seconds_accrued: 0, product_seconds_accrued: 0, accrued_at: dryAt, mature_xp_paid: false,
                });
            }
            await ctx.seed.row('property_storage', { property_id: farm.id, item_id: grain.id, quantity: 10 });
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/property/storage/withdraw', { itemId: grain.id, quantity: 1 }));
            const after = await ctx.db('player_pens').where({ id: pen.id }).first();
            const fedFor = Math.round((new Date(after.fed_until).getTime() - dryAt.getTime()) / 3600_000);
            return changed('grain in store', 3, await storedIn(ctx, farm.id, grain.id))
                ?? changed('grain anywhere', 8, await ctx.itemTotal(grain.id))
                ?? changed('hours the trough is full for, from when it ran dry', 12, fedFor)
                ?? succeeded(st, 5);
        },
    },
    {
        id: 'talar', name: 'a vigil resolved twice at once teaches once and spends one gem', rounds: 10,
        run: async (ctx) => {
            // The tick resolves a vigil (services/spells.ts); a second resolve
            // racing it must find the spell already learned and take nothing.
            const w = await world(ctx);
            await ctx.seed.row('churches', { key: 'racecheck_chapel', location_id: w.town.id, name: 'Racecheck Chapel' });
            const lit = await ctx.seed.row('items', { name: 'Lit Quartz', type: 'gem', subtype: 'quartz', quality: 'lit', talar: 100 });
            await inPack(ctx, w.player.id, lit.id, 3);
            await ctx.seed.row('spells', {
                key: 'wearsight', name: 'Wearsight', talar_level: 1, cost: 5, cooldown_kind: 'timer', cooldown_seconds: 3600,
                vigil_minutes: 10, offering_item_name: 'Lit Quartz',
            });
            const { resolveVigil } = await import('../services/spells');
            const results = await Promise.all([1, 2, 3].map(() => resolveVigil(w.player.id, 'wearsight')));
            const learned = await ctx.db('player_spells').where({ player_id: w.player.id }).count('* as c').first();
            return changed('Lit Quartz', 2, await ctx.itemTotal(lit.id))
                ?? changed('spells learned', 1, Number(learned?.c ?? 0))
                ?? changed('vigils that paid', 1, results.filter(r => r.success).length);
        },
    },
    {
        id: 'talar', name: 'send a stack to your store while depositing it at the chest, five at once', rounds: 10,
        run: async (ctx, round) => {
            // Sending (services/spells.ts) and the storage chest share one move
            // (moveIntoStorageWithin in services/property.ts). Casts queue on
            // the player's spell row, but a deposit does not, so the stack's
            // own lock is what keeps the two from both moving it. Three casts
            // and two deposits of the same 10 planks: exactly one may land,
            // and the planks are never in both places or neither. On odd
            // rounds the store has no free slot, so all five are refused and
            // no Talar is spent.
            const w = await world(ctx);
            const property = await ctx.seed.row('player_properties', {
                player_id: w.player.id, location_id: w.town.id, type: 'homestead', storage_slots: round % 2 ? 1 : 5,
            });
            if (round % 2) await ctx.seed.row('property_storage', { property_id: property.id, item_id: w.hatchet.id, quantity: 1 });
            await inPack(ctx, w.player.id, w.plank.id, 10);
            const spell = await ctx.seed.row('spells', { key: 'sending', name: 'Sending', talar_level: 1, cost: 20, cooldown_kind: 'timer', cooldown_seconds: 0 });
            await ctx.seed.row('player_spells', { player_id: w.player.id, spell_id: spell.id });
            await ctx.seed.row('player_talar', { player_id: w.player.id, hundredths: 100000 });
            const st = await ctx.burst(w.player.id, 5, (i) => i % 2
                ? ctx.post(w.player.id, '/property/storage/deposit', { itemId: w.plank.id, quantity: 10 })
                : ctx.post(w.player.id, '/talar/spells/cast', { key: 'sending', propertyId: property.id, itemId: w.plank.id, quantity: 10, direction: 'store' }));
            const held = Number((await ctx.db('player_talar').where({ player_id: w.player.id }).first())?.hundredths ?? 0);
            const castsLanded = st.filter((code, i) => i % 2 === 0 && code === 200).length;
            const landed = round % 2 ? 0 : 1;
            return changed('planks anywhere', 10, await ctx.itemTotal(w.plank.id))
                ?? changed('planks in store', landed * 10, await storedIn(ctx, property.id, w.plank.id))
                ?? changed('reservoir hundredths', 100000 - castsLanded * 2000, held)
                ?? succeeded(st, landed);
        },
    },
    {
        id: 'talar', name: 'two players work a kindled light thirty times each at once', rounds: 10,
        run: async (ctx) => {
            // Kindle (services/spells.ts) lights a pool of 80 with a share of 20
            // a person (world_events.per_player_cap, applied in applyEventBonus).
            // Two players each land thirty awards at once: each must be raised
            // exactly twenty times, the pool must keep exactly forty, and the
            // shares must say so.
            const w = await world(ctx);
            const other = await ctx.seed.row('players', { username: 'Neighbour', email: 'neighbour@racecheck.test', current_location_id: w.town.id });
            await ctx.seed.row('skills', { name: 'Woodcutting' });
            const event = await ctx.seed.row('world_events', {
                name: 'Kindled Light', kind: 'skill', skill: 'Woodcutting', location_id: w.town.id, xp_multiplier: 1.5,
                pool_total: 80, pool_left: 80, per_player_cap: 20, ends_at: new Date(Date.now() + 45 * 60_000),
            });
            const { refreshLiveEvents } = await import('../services/worldEvents');
            const { awardXp } = await import('../services/xp');
            await refreshLiveEvents();
            await Promise.all([w.player.id, other.id].flatMap((id) => Array.from({ length: 30 }, () => awardXp(id, 'Woodcutting', 100))));
            const xpOf = async (id: number) => Number((await ctx.db('player_skills').where({ player_id: id }).first())?.xp ?? 0);
            const left = Number((await ctx.db('world_events').where({ id: event.id }).first()).pool_left);
            return changed('pool left', 40, left)
                ?? changed(`Pendragon's XP (30 awards, 20 raised)`, 30 * 100 + 20 * 50, await xpOf(w.player.id))
                ?? changed(`Neighbour's XP (30 awards, 20 raised)`, 30 * 100 + 20 * 50, await xpOf(other.id));
        },
    },
    {
        id: 'talar', name: 'a ring helps five actions at once with Talar for two', rounds: 10,
        run: async (ctx) => {
            // Jewelry draws 5 hundredths for every action it helps
            // (services/jewelry.ts), in its own transaction when the action has
            // none, as harvesting and vein finds do. Ten hundredths pay for two:
            // two helps, three refusals, never below zero.
            const w = await world(ctx);
            const ring = await ctx.seed.row('items', { name: "Quartz Prospector's Ring", type: 'jewelry', subtype: 'ring', slot: 'finger', tier: 1, jewelry_aid: 'vein' });
            await wearing(ctx, w.player.id, 'finger_item_id', ring.id);
            await ctx.seed.row('player_talar', { player_id: w.player.id, hundredths: 10 });
            const { jewelryAid } = await import('../services/jewelry');
            const helps = await Promise.all([1, 2, 3, 4, 5].map(() => jewelryAid(ctx.db, w.player.id, 'vein')));
            const held = Number((await ctx.db('player_talar').where({ player_id: w.player.id }).first())?.hundredths ?? -1);
            return changed('reservoir hundredths', 0, held) ?? changed('actions helped', 2, helps.filter(Boolean).length);
        },
    },
    {
        id: 'tally', name: 'take down a tally board five times at once', rounds: 10,
        run: async (ctx) => {
            // services/tally.ts tearDownTallyBoard: the DELETE is the claim, so
            // the 50 planks and 100 nails come back once whatever the count.
            const w = await world(ctx);
            const planks = await ctx.seed.row('items', { name: 'Lanai Planks', type: 'plank' });
            const nails = await ctx.seed.row('items', { name: 'Ambren Nails', type: 'material' });
            await ctx.seed.row('tally_boards', { player_id: w.player.id, location_id: w.town.id });
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/tally/teardown', {}));
            const boards = await ctx.db('tally_boards').where({ player_id: w.player.id }).count('* as c').first();
            return changed('Lanai Planks', 50, await ctx.itemTotal(planks.id))
                ?? changed('Ambren Nails', 100, await ctx.itemTotal(nails.id))
                ?? changed('boards', 0, Number(boards?.c ?? -1))
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'tally-licence', name: 'buy a tally licence five times at once on an island with none', rounds: 10,
        run: async (ctx) => {
            // services/tally.ts buyLicence: the island's licence row is made if
            // missing, then locked, so five buys of a second board pay 250 once
            // and leave two licences on that island.
            const w = await world(ctx);
            await ctx.db('locations').where({ id: w.town.id }).update({ region: 'Racecheck Isle' });
            const wc = await ctx.seed.row('skills', { name: 'Woodcutting', is_implemented: true, type: 'gathering' });
            await ctx.seed.row('player_skills', { player_id: w.player.id, skill_id: wc.id, xp: 2_000_000 });   // level 50, over the second board's total of 40
            await fund(ctx, w.player.id, 1_000);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/tally/licence', {}));
            const lic = await ctx.db('player_tally_licences').where({ player_id: w.player.id, island: 'Racecheck Isle' }).first();
            return changed('gold', 750, await goldOf(ctx, w.player.id))
                ?? changed('licences', 2, Number(lic?.licences ?? 1))
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'loadout', name: 'wear two loadouts five times at once, back and forth', rounds: 10,
        run: async (ctx) => {
            // services/loadouts.ts wearLoadout: every piece goes through
            // wearFromPackWithin with the equipment row locked first, so
            // alternating sets never double a hatchet or lose an axe.
            const w = await world(ctx);
            await wearing(ctx, w.player.id, 'mainhand_item_id', w.hatchet.id);
            await inPack(ctx, w.player.id, w.axeA.id, 1);
            const a = await ctx.seed.row('player_loadouts', { player_id: w.player.id, name: 'Hatchet', slots: JSON.stringify({ mainhand: w.hatchet.id }) });
            const b = await ctx.seed.row('player_loadouts', { player_id: w.player.id, name: 'Crude', slots: JSON.stringify({ mainhand: w.axeA.id }) });
            const st = await ctx.burst(w.player.id, 5, (i) => ctx.post(w.player.id, `/equipment/loadouts/${i % 2 ? a.id : b.id}/wear`, {}));
            return changed('hatchets', 1, await ctx.itemTotal(w.hatchet.id))
                ?? changed('crude axes', 1, await ctx.itemTotal(w.axeA.id))
                ?? succeeded(st, 5);
        },
    },
    {
        id: 'trophy', name: 'any item onto the trophy stand, raced against equip and unequip', rounds: 10,
        run: async (ctx) => {
            // routes/equipment.ts { slot: 'trophy' }: the same locked swap
            // (wearFromPackWithin) with the slot named, so an axe raced onto
            // the stand, into the hand, and off both is in one place, once.
            const w = await world(ctx);
            await wearing(ctx, w.player.id, 'mainhand_item_id', w.hatchet.id);
            await inPack(ctx, w.player.id, w.axeA.id, 1);
            await inPack(ctx, w.player.id, w.axeB.id, 1);
            const calls = [
                () => ctx.post(w.player.id, '/equipment/equip', { itemId: w.axeA.id, slot: 'trophy' }),
                () => ctx.post(w.player.id, '/equipment/equip', { itemId: w.axeB.id, slot: 'trophy' }),
                () => ctx.post(w.player.id, '/equipment/equip', { itemId: w.axeA.id }),
                () => ctx.post(w.player.id, '/equipment/unequip', { slot: 'trophy' }),
                () => ctx.post(w.player.id, '/equipment/equip', { itemId: w.axeA.id, slot: 'trophy' }),
                () => ctx.post(w.player.id, '/equipment/unequip', { slot: 'mainhand' }),
            ];
            const st = await ctx.burst(w.player.id, calls.length, (i) => calls[i]());
            return changed('hatchets', 1, await ctx.itemTotal(w.hatchet.id))
                ?? changed('crude axes', 1, await ctx.itemTotal(w.axeA.id))
                ?? changed('other axes', 1, await ctx.itemTotal(w.axeB.id))
                ?? noServerErrors(st);
        },
    },
    {
        id: 'loadout-strip', name: 'loadouts that take a mount off, raced against equip and unequip', rounds: 10,
        run: async (ctx) => {
            // wearLoadout empties every slot the loadout leaves empty, under the
            // equipment lock, so a horse taken off by a hatchet-only set while
            // another set, the equip button and the unequip button all run is
            // in the saddle or in the pack, once.
            const w = await world(ctx);
            const horse = await ctx.seed.row('items', { name: 'Race Pony', type: 'mount', slot: 'mount', level_required: 1 });
            await ctx.seed.row('player_equipment', { player_id: w.player.id, mainhand_item_id: w.hatchet.id, mount_item_id: horse.id });
            await inPack(ctx, w.player.id, w.axeA.id, 1);
            const a = await ctx.seed.row('player_loadouts', { player_id: w.player.id, name: 'Hatchet', slots: JSON.stringify({ mainhand: w.hatchet.id }) });
            const b = await ctx.seed.row('player_loadouts', { player_id: w.player.id, name: 'Riding', slots: JSON.stringify({ mainhand: w.axeA.id, mount: horse.id }) });
            const calls = [
                () => ctx.post(w.player.id, `/equipment/loadouts/${a.id}/wear`, {}),
                () => ctx.post(w.player.id, `/equipment/loadouts/${b.id}/wear`, {}),
                () => ctx.post(w.player.id, '/equipment/unequip', { slot: 'mount' }),
                () => ctx.post(w.player.id, '/equipment/equip', { itemId: horse.id }),
                () => ctx.post(w.player.id, `/equipment/loadouts/${a.id}/wear`, {}),
                () => ctx.post(w.player.id, '/equipment/unequip', { slot: 'mainhand' }),
            ];
            const st = await ctx.burst(w.player.id, calls.length, (i) => calls[i]());
            return changed('hatchets', 1, await ctx.itemTotal(w.hatchet.id))
                ?? changed('crude axes', 1, await ctx.itemTotal(w.axeA.id))
                ?? changed('ponies', 1, await ctx.itemTotal(horse.id))
                ?? noServerErrors(st);
        },
    },
    {
        id: 'tool', name: 'a hatchet breaks while it is taken off five times at once', rounds: 10,
        run: async (ctx) => {
            // services/toolWear.ts wearHandTools: the break reads the hand
            // under the equipment row's lock, the unequip button's lock, so a
            // tool is either taken off whole or breaks in hand, never both.
            const w = await world(ctx);
            const axe = await ctx.seed.row('items', {
                name: 'Brittle Hatchet', type: 'tool', subtype: 'axe', slot: 'mainhand', level_required: 1,
                tier: 1, durability_uses: 0, durability_break_pct: 100,
            });
            await wearing(ctx, w.player.id, 'mainhand_item_id', axe.id);
            const { wearHandTools } = await import('../services/toolWear');
            const [st, breaks] = await Promise.all([
                ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/equipment/unequip', { slot: 'mainhand' })),
                Promise.all([1, 2, 3].map(() => wearHandTools(w.player.id, 'Woodcutting', ['axe'], 30))),
            ]);
            const broke = breaks.flat().length;
            const left = await ctx.itemTotal(axe.id);
            const counted = Number((await ctx.db('player_stats').where({ player_id: w.player.id }).first())?.total_tools_broken ?? 0);
            if (broke > 1) return `the hatchet broke ${broke} times`;
            return changed('hatchets left (one less if it broke)', 1 - broke, left)
                ?? changed('tools broken in the stats', broke, counted)
                ?? (st.some(s => s >= 500) ? 'a request failed with a server error' : null);
        },
    },
    {
        id: 'tool', name: 'a hatchet breaks with a spare in the pack while it is taken off five times at once', rounds: 10,
        run: async (ctx) => {
            // services/toolWear.ts wearHandToolsWithSpares: past the tool's
            // level by SPARE_TOOL_LEVELS, a broken hand tool is replaced by an
            // identical one from the pack, under the equipment row's lock and
            // then the pack's. Taken off first, nothing breaks and two
            // hatchets are left; broken first, the spare goes into the hand, and
            // every break takes exactly one hatchet out of the world.
            const w = await world(ctx);
            const woodcutting = await ctx.seed.row('skills', { name: 'Woodcutting' });
            const { xpForLevel } = await import('../services/xp');
            await ctx.seed.row('player_skills', { player_id: w.player.id, skill_id: woodcutting.id, xp: xpForLevel(8) });
            const axe = await ctx.seed.row('items', {
                name: 'Brittle Spare Hatchet', type: 'tool', subtype: 'axe', slot: 'mainhand', level_required: 1,
                tier: 1, durability_uses: 0, durability_break_pct: 100,
            });
            await wearing(ctx, w.player.id, 'mainhand_item_id', axe.id);
            await ctx.seed.row('player_inventory', { player_id: w.player.id, item_id: axe.id, quantity: 1 });
            const { wearHandToolsWithSpares } = await import('../services/toolWear');
            const [st, wear] = await Promise.all([
                ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/equipment/unequip', { slot: 'mainhand' })),
                Promise.all([1, 2, 3].map(() => wearHandToolsWithSpares(w.player.id, 'Woodcutting', ['axe'], 30))),
            ]);
            const broke = wear.reduce((n, x) => n + x.broken.length, 0);
            const spared = wear.reduce((n, x) => n + x.spared.length, 0);
            // It may break twice: once, and then the spare that replaced it.
            if (spared > 1) return `${spared} spares taken with one in the pack`;
            if (broke > spared + 1) return `the hatchet broke ${broke} times with ${spared} spare taken`;
            return changed('hatchets left (one less for each break)', 2 - broke, await ctx.itemTotal(axe.id))
                ?? (st.some(s => s >= 500) ? 'a request failed with a server error' : null);
        },
    },
    {
        id: 'open', name: 'open the last two nests five times at once', rounds: 10,
        run: async (ctx) => {
            // services/containers.ts resolveOpen takes the container under its
            // stack's lock (takeItemsWithin) and pays XP in the same
            // transaction; what is inside rolls only once that has committed.
            // Two nests, five openings: two open, three find none left.
            const w = await world(ctx);
            const nest = await ctx.seed.row('items', { name: 'Racecheck Nest', type: 'collectible', subtype: 'container' });
            await ctx.seed.row('container_types', { item_id: nest.id, key: 'racecheck_nest', skill: 'Woodcutting', timer_seconds: 10, xp: 8 });
            await ctx.seed.row('player_inventory', { player_id: w.player.id, item_id: nest.id, quantity: 2 });
            const { resolveOpen } = await import('../services/containers');
            const results = await Promise.all([1, 2, 3, 4, 5].map(() => resolveOpen(w.player.id, String(nest.id))));
            const opened = results.filter(r => r.success).length;
            if (results.some(r => !r.success && r.error === 'Server error')) return 'an opening failed with a server error';
            return changed('nests opened', 2, opened) ?? changed('nests left', 0, await ctx.itemTotal(nest.id));
        },
    },
    {
        id: 'luck', name: 'five kills one short of a rare drop\'s mark land at once', rounds: 10,
        run: async (ctx) => {
            // services/drops.ts badLuckRoll: each miss adds one to the player's
            // count, and the one that reaches the mark claims it with a
            // conditional reset. Drops roll after the fight commits, with no
            // transaction, so five kills settling together race for it. The
            // owed blade must come exactly once.
            const w = await world(ctx);
            const blade = await ctx.seed.row('items', { name: 'Racecheck Cutlass', type: 'weapon', subtype: 'rare_weapon' });
            const entry = await ctx.seed.row('drop_table_entries', {
                source_key: 'combat:racecheck_wrecker', item_id: blade.id, chance_one_in: 1000000000, min_qty: 1, max_qty: 1,
                is_active: true, bad_luck_kills: 10,
            });
            await ctx.seed.row('player_drop_luck', { player_id: w.player.id, entry_id: entry.id, kills: 9 });
            const { rollSecondaryDrops } = await import('../services/drops');
            const rolls = await Promise.all([1, 2, 3, 4, 5].map(() => rollSecondaryDrops(w.player.id, 'combat:racecheck_wrecker')));
            const given = rolls.flat().filter(d => d.name === blade.name).length;
            const left = Number((await ctx.db('player_drop_luck').where({ player_id: w.player.id, entry_id: entry.id }).first())?.kills ?? -1);
            return changed('owed blades given', 1, given)
                ?? changed('blades anywhere', 1, await ctx.itemTotal(blade.id))
                ?? (left < 0 || left > 4 ? `the count was left at ${left}` : null);
        },
    },
    {
        id: 'tool', name: 'tongs give out while they are taken from the bench five times at once', rounds: 10,
        run: async (ctx) => {
            // services/toolWear.ts wearBenchTools locks the station, then its
            // slots, as unsocketTool does: the tongs come back to the pack
            // whole, or stay in the bench broken, never both.
            const w = await world(ctx);
            const tongs = await ctx.seed.row('items', { name: 'Brittle Tongs', type: 'tool', tier: 1, durability_uses: 0, durability_break_pct: 100 });
            await ctx.seed.row('workstation_slot_types', { station_type: 'smithing', slot: 'tongs', label: 'Tongs', capacity: 1, accepts_names: JSON.stringify(['Brittle Tongs']), is_required: true, wears: true });
            const station = await ctx.seed.row('workstations', { player_id: w.player.id, location_id: w.town.id, type: 'smithing', tier: 1, is_active: true });
            await ctx.seed.row('workstation_slots', { workstation_id: station.id, slot: 'tongs', slot_index: 0, item_name: 'Brittle Tongs' });
            const recipe = await ctx.seed.row('recipes', {
                name: 'Racecheck Nails', skill: 'Smithing', output_item_name: 'Oak Plank', output_qty: 1, inputs: '[]',
                required_level: 1, timer_seconds: 30, xp: 1, station: 'smithing', required_tools: JSON.stringify(['tongs']),
            });
            const { wearBenchTools } = await import('../services/toolWear');
            const [st, breaks] = await Promise.all([
                ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/workstations/smithing/unsocket', { slot: 'tongs', slotIndex: 0 })),
                Promise.all([1, 2, 3].map(() => wearBenchTools(w.player.id, recipe.id, 30))),
            ]);
            const broke = breaks.flat().length;
            const left = await ctx.itemTotal(tongs.id);
            const brokenRows = await ctx.db('workstation_slots').where({ workstation_id: station.id }).whereNotNull('broken_at').count('* as c').first();
            if (broke > 1) return `the tongs broke ${broke} times`;
            // Broken (left in the bench, or cleared away after), or back in the pack whole.
            return changed('tongs left (none if they broke)', 1 - broke, left)
                ?? (broke === 0 && Number(brokenRows?.c ?? 0) > 0 ? 'a broken row with no break counted' : null)
                ?? (st.some(s => s >= 500) ? 'a request failed with a server error' : null);
        },
    },
    {
        id: 'ballad', name: 'commission a guild ballad five times at once, paid from the purse', rounds: 10,
        run: async (ctx) => {
            // services/chronicleBallads.ts commissionBallad: the guild row is
            // locked before the cooldown is read, so one ballad is paid for.
            const w = await world(ctx);
            const guild = await ctx.seed.row('guilds', { name: 'Racecheck Guild', tag: 'RCG', founder_id: w.player.id, leader_id: w.player.id });
            await ctx.seed.row('guild_members', { guild_id: guild.id, player_id: w.player.id, role: 'founder' });
            await ctx.db('players').where({ id: w.player.id }).update({ guild_id: guild.id, guild_tag: 'RCG', guild_role: 'founder' });
            await ctx.seed.row('taverns', { location_id: w.town.id, name: 'The Racecheck Arms' });
            await balladVerses(ctx);
            await fund(ctx, w.player.id, 25_000);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, '/chronicle/ballads', {}));
            const [{ n }] = await ctx.db('chronicle_ballads').where({ guild_id: guild.id }).count({ n: '*' });
            return changed('gold', 15_000, await goldOf(ctx, w.player.id))
                ?? changed('ballads', 1, Number(n))
                ?? await ledgerProblem(ctx)
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'ballad', name: 'five officers commission a ballad at once, paid from the storehouse', rounds: 10,
        run: async (ctx) => {
            // Different players, one guild and one storehouse: the guild row is the gate.
            const g = await guildWorld(ctx, 10, 4);
            await ctx.db('guild_halls').where({ id: g.hall.id }).update({ gold: 25_000 });
            await ctx.seed.row('taverns', { location_id: g.w.town.id, name: 'The Racecheck Arms' });
            await balladVerses(ctx);
            const st = await together(ctx, [g.w.player, ...g.members], (p) => ctx.post(p.id, '/chronicle/ballads', {}));
            const hall = await ctx.db('guild_halls').where({ id: g.hall.id }).first('gold');
            const [{ n }] = await ctx.db('chronicle_ballads').where({ guild_id: g.guild.id }).count({ n: '*' });
            const [{ rows }] = await ctx.db('guild_storage_ledger').where({ hall_id: g.hall.id }).count({ rows: '*' });
            return changed('storehouse gold', 15_000, Number(hall.gold))
                ?? changed('ballads', 1, Number(n))
                ?? changed('storehouse ledger rows', 1, Number(rows))
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'crier', name: "answer one of the Crier's polls five times at once", rounds: 10,
        run: async (ctx) => {
            // services/crierPolls.ts answerPoll: the response's unique key on
            // (poll_id, player_id) is the gate, so the chits are paid once.
            const w = await world(ctx);
            await ctx.db('players').where({ id: w.player.id }).update({
                created_at: ctx.db.raw("now() - interval '30 days'"), total_seconds_played: 360000, crier_chits: 0,
            });
            const poll = await ctx.seed.row('crier_polls', {
                title: 'Racecheck', chits: 3, min_account_days: 0, min_hours_played: 0,
                opens_at: ctx.db.raw("now() - interval '1 hour'"), closes_at: ctx.db.raw("now() + interval '1 day'"),
            });
            const q = await ctx.seed.row('crier_poll_questions', { poll_id: poll.id, position: 1, kind: 'single', prompt: 'Which?' });
            const a = await ctx.seed.row('crier_poll_options', { question_id: q.id, position: 1, label: 'Yes' });
            await ctx.seed.row('crier_poll_options', { question_id: q.id, position: 2, label: 'No' });
            const st = await ctx.burst(w.player.id, 5, () =>
                ctx.post(w.player.id, `/crier/${poll.id}/answer`, { answers: { [q.id]: { optionId: a.id } } }));
            const p = await ctx.db('players').where({ id: w.player.id }).first('crier_chits');
            const [{ n }] = await ctx.db('crier_chit_ledger').where({ player_id: w.player.id }).count({ n: '*' });
            return changed('chits', 3, Number(p?.crier_chits ?? -1))
                ?? changed('ledger rows', 1, Number(n))
                ?? succeeded(st, 1);
        },
    },
    {
        id: 'property-hire', name: 'an owner hires a carpenter for 30 gold five times at once, with 100', rounds: 10,
        run: async (ctx) => {
            // services/hires.ts offerHire: one hire a place, the fee leaving
            // the owner as it is laid, and the ledger following.
            const h = await propertyHireWorld(ctx);
            await fund(ctx, h.w.player.id, 100);
            const st = await ctx.burst(h.w.player.id, 5, () => ctx.post(h.w.player.id, '/hires', { kind: 'shop', work: 'establish', tier: 1, carpenter: 'Wright', fee: 30 }));
            const hires = Number((await ctx.db('property_hires').count({ n: '*' }).first())?.n ?? 0);
            const t = await hireTally(ctx, h);
            return noServerErrors(st)
                ?? changed('hires made', 1, hires)
                ?? changed('gold with the owner and laid as a fee together', 100, t.gold)
                ?? changed('gold left with the owner', 70, await goldOf(ctx, h.w.player.id))
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'property-hire', name: 'an owner calls off a hire with a 100 gold fee five times at once', rounds: 10,
        run: async (ctx) => {
            const h = await propertyHireWorld(ctx, 100);
            const st = await ctx.burst(h.w.player.id, 5, () => ctx.post(h.w.player.id, '/hires/cancel', { kind: 'shop' }));
            return noServerErrors(st)
                ?? changed('gold returned to the owner', 100, await goldOf(ctx, h.w.player.id))
                ?? changed('gold anywhere', 100, (await hireTally(ctx, h)).gold)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'property-hire', name: 'a hired shop finishes five times at once, with materials for two', rounds: 10,
        run: async (ctx) => {
            // The hire row is the gate: the finish deletes it, so the fee is
            // paid and the materials taken once. The tick claims each action
            // once; this is the guard if two finishes ever meet.
            const h = await propertyHireWorld(ctx, 100);
            const { resolveHireBuild } = await import('../services/hires');
            const results = await Promise.allSettled(Array.from({ length: 5 }, () => resolveHireBuild(h.wright.id, h.hire!.id)));
            const crashed = results.filter(r => r.status === 'rejected' || (r.status === 'fulfilled' && r.value.error === 'Server error')).length;
            const t = await hireTally(ctx, h);
            return (crashed ? `${crashed} finish(es) hit a server error` : null)
                ?? changed('shops raised', 1, t.shops)
                ?? changed('gold paid to the carpenter', 100, await goldOf(ctx, h.wright.id))
                ?? changed('planks left in the pack', 350, t.planks)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'property-hire', name: 'an owner calls off a hire while it finishes', rounds: 20,
        run: async (ctx) => {
            // Either the shop stands and the carpenter is paid, or neither,
            // and the owner has the fee back: never both, never neither.
            const h = await propertyHireWorld(ctx, 100);
            await ctx.warm(h.w.player.id);
            const { resolveHireBuild } = await import('../services/hires');
            const [st] = await Promise.all([
                ctx.post(h.w.player.id, '/hires/cancel', { kind: 'shop' }),
                resolveHireBuild(h.wright.id, h.hire!.id),
            ]);
            const t = await hireTally(ctx, h);
            const owner = await goldOf(ctx, h.w.player.id);
            const paid = await goldOf(ctx, h.wright.id);
            return noServerErrors([st])
                ?? changed('gold anywhere', 100, t.gold)
                ?? (t.shops === 1 && (paid !== 100 || t.planks !== 350) ? `the shop stands, but the carpenter has ${paid} gold and ${t.planks} planks` : null)
                ?? (t.shops === 0 && (owner !== 100 || t.planks !== 700) ? `no shop, but the owner has ${owner} gold and ${t.planks} planks are left` : null)
                ?? (t.shops > 1 ? `${t.shops} shops raised` : null)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'hall-hire', name: 'a member lays 30 gold in a hall purse five times at once, with 100', rounds: 10,
        run: async (ctx) => {
            const g = await hallHireWorld(ctx, 50);
            await fund(ctx, g.w.player.id, 100);
            const st = await ctx.burst(g.w.player.id, 5, () => ctx.post(g.w.player.id, '/guild-hall/hire/purse/lay', { amount: 30 }));
            const purse = await hallPurse(ctx, g.hall.id);
            return noServerErrors(st)
                ?? changed('gold with the member and in the purse together', 100, (await goldOf(ctx, g.w.player.id)) + purse)
                ?? changed('gold in the purse', 90, purse)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'hall-hire', name: 'the leader takes 30 gold from a hall purse of 100 five times at once', rounds: 10,
        run: async (ctx) => {
            const g = await hallHireWorld(ctx, 50);
            await ctx.db('guild_halls').where({ id: g.hall.id }).update({ fund_gold: 100 });
            const st = await ctx.burst(g.w.player.id, 5, () => ctx.post(g.w.player.id, '/guild-hall/hire/purse/take', { amount: 30 }));
            const purse = await hallPurse(ctx, g.hall.id);
            return noServerErrors(st)
                ?? changed('gold with the leader and in the purse together', 100, (await goldOf(ctx, g.w.player.id)) + purse)
                ?? changed('gold taken out', 90, await goldOf(ctx, g.w.player.id))
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'hall-hire', name: 'a member lays 4 planks at a hall five times at once, on a tier that wants 7', rounds: 10,
        run: async (ctx) => {
            // Laying is capped by what the tier still wants, read under the hall's lock.
            const g = await hallHireWorld(ctx, 7);
            await inPack(ctx, g.w.player.id, g.w.plank.id, 20);
            const st = await ctx.burst(g.w.player.id, 5, () => ctx.post(g.w.player.id, '/guild-hall/hire/stock/lay', { item: g.w.plank.name, quantity: 4 }));
            const laid = Number((await ctx.db('guild_hall_stock').where({ hall_id: g.hall.id, item_id: g.w.plank.id }).first())?.quantity ?? 0);
            return noServerErrors(st)
                ?? (laid > 7 ? `${laid} planks laid on a tier that wants 7` : null)
                ?? changed('planks in the pack and at the hall together', 20, (await ctx.itemTotal(g.w.plank.id)) + laid);
        },
    },
    {
        id: 'hall-hire', name: 'five hands each take a turn at once, paid 10 a piece from a purse of 25', rounds: 20,
        run: async (ctx) => {
            // services/guildHall.ts resolveBuildCycle: a hand places no more
            // than the purse pays for, and every piece placed is paid once.
            const g = await hallHireWorld(ctx, 50, 5, 20);
            await ctx.db('guild_halls').where({ id: g.hall.id }).update({ pay_rate: 10, fund_gold: 25 });
            const { resolveBuildCycle } = await import('../services/guildHall');
            const results = await Promise.allSettled(g.crew.map(h => resolveBuildCycle(h.id, `${g.w.plank.name}|hall:${g.hall.id}`)));
            const crashed = results.filter(r => r.status === 'rejected' || (r.status === 'fulfilled' && r.value.error === 'Server error')).length;
            const delivered = Number((await ctx.db('guild_hall_progress').where({ hall_id: g.hall.id, item_id: g.w.plank.id }).first())?.delivered ?? 0);
            let wages = 0;
            for (const h of g.crew) wages += await goldOf(ctx, h.id);
            const purse = await hallPurse(ctx, g.hall.id);
            const built = results.filter(r => r.status === 'fulfilled' && r.value.success).length;
            return (crashed ? `${crashed} build turn(s) hit a server error` : null)
                ?? (built < 1 ? 'no build turn went through' : null)
                ?? changed('gold paid out and left in the purse together', 25, wages + purse)
                ?? changed('wages against pieces placed at 10 each', delivered * 10, wages)
                ?? changed('planks in packs and the hall together', 100, (await ctx.itemTotal(g.w.plank.id)) + delivered)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'quest-give', name: 'a hand-in that keeps 10 planks, pressed five times at once with 10 in the pack', rounds: 10,
        run: async (ctx) => {
            // routes/quests.ts checkQuestCompletion: the status flip is the
            // gate, and the 'give' items are taken under it, so the reward is
            // paid once and the planks taken once.
            const w = await world(ctx);
            const g = await questGiver(ctx, w.town.id, 'Nan', [{ type: 'give', target: w.plank.name, amount: 10 }, { type: 'talk', target: null, amount: 1 }]);
            await inPack(ctx, w.player.id, w.plank.id, 10);
            await ctx.seed.row('player_quests', { player_id: w.player.id, quest_id: g.quest.id, status: 'active' });
            for (const o of await ctx.db('quest_objectives').where({ quest_id: g.quest.id })) {
                await ctx.seed.row('player_quest_objectives', { player_id: w.player.id, objective_id: o.id, current_amount: 0, is_complete: false });
            }
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, `/npcs/${g.npc.id}/interact`, { action: `complete_talk_objective:${g.quest.id}` }));
            const status = (await ctx.db('player_quests').where({ player_id: w.player.id, quest_id: g.quest.id }).first()).status;
            return noServerErrors(st)
                ?? (status === 'completed' ? null : `the quest ended ${status}`)
                ?? changed('gold paid', 100, await goldOf(ctx, w.player.id))
                ?? changed('planks left', 0, await ctx.itemTotal(w.plank.id))
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'quest-rival', name: 'both sides of a quarrel accepted at once', rounds: 10,
        run: async (ctx) => {
            // routes/quests.ts questStartRefusal, with the player's row locked:
            // two rival quests (one exclusive_group) never both start.
            const w = await world(ctx);
            const a = await questGiver(ctx, w.town.id, 'Wat', [{ type: 'harvest', target: 'Cabbage', amount: 3 }, { type: 'talk', target: null, amount: 1 }], { exclusive_group: 'rc_cabbage' });
            const b = await questGiver(ctx, w.town.id, 'Ebba', [{ type: 'harvest', target: 'Cabbage', amount: 3 }, { type: 'talk', target: null, amount: 1 }], { exclusive_group: 'rc_cabbage' });
            await ctx.warm(w.player.id);
            const st = await Promise.all([a, b, a, b, a, b].map(g => ctx.post(w.player.id, `/npcs/${g.npc.id}/interact`, { action: `start_quest:${g.quest.id}` })));
            const started = Number((await ctx.db('player_quests').where({ player_id: w.player.id }).count({ n: '*' }).first())?.n ?? 0);
            return noServerErrors(st) ?? changed('quests started', 1, started);
        },
    },
    {
        id: 'errand', name: 'an errand taken five times at once', rounds: 10,
        run: async (ctx) => {
            // services/errands.ts acceptErrand: one open errand a player, and its item handed over once.
            const e = await errandWorld(ctx);
            const st = await ctx.burst(e.w.player.id, 5, () => ctx.post(e.w.player.id, `/npcs/${e.from.id}/interact`, { action: 'errand_accept' }));
            const open = Number((await ctx.db('player_errands').count({ n: '*' }).first())?.n ?? 0);
            return noServerErrors(st)
                ?? changed('errands open', 1, open)
                ?? changed('planks handed over', 1, await ctx.itemTotal(e.w.plank.id));
        },
    },
    {
        id: 'errand', name: 'an errand handed over five times at once', rounds: 10,
        run: async (ctx) => {
            // deliverErrand: the delete is the gate, so the item goes once and the reward pays once.
            const e = await errandWorld(ctx);
            await inPack(ctx, e.w.player.id, e.w.plank.id, 3);
            await ctx.seed.row('player_errands', { player_id: e.w.player.id, errand_id: e.errand.id, leg: 0, leg_started_at: new Date(), leg_limit_seconds: 600 });
            const st = await ctx.burst(e.w.player.id, 5, () => ctx.post(e.w.player.id, `/npcs/${e.to.id}/interact`, { action: 'errand_deliver' }));
            // Pay wanders ERRAND_PAY_SPREAD either side, so count the payments
            // (exactly one) and check the one is in range.
            const pays = await ctx.db('gold_ledger').where({ player_id: e.w.player.id, reason: 'errand_reward' }).pluck('delta');
            const gold = await goldOf(ctx, e.w.player.id);
            return noServerErrors(st)
                ?? changed('planks left', 2, await ctx.itemTotal(e.w.plank.id))
                ?? changed('payments made', 1, pays.length)
                ?? (gold >= 35 && gold <= 45 ? null : `gold paid was ${gold}, outside 35 to 45`)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'errand-bring', name: 'goods brought for an errand handed over five times at once', rounds: 10,
        run: async (ctx) => {
            // deliverErrand with a brought leg (Leg.supply): the six planks go
            // once, and the goods and the pay are each paid once.
            const e = await errandWorld(ctx);
            await ctx.db('items').where({ id: e.w.plank.id }).update({ value: 5 });
            const legs = [{ from: 'Brother A', to: 'Brother B', item: e.w.plank.name, supply: 6, offer: ['x'], waiting: ['x'], on_time: ['x'], late: ['x'], very_late: ['x'] }];
            await ctx.db('errands').where({ id: e.errand.id }).update({ legs: JSON.stringify(legs) });
            await inPack(ctx, e.w.player.id, e.w.plank.id, 14);
            await ctx.seed.row('player_errands', { player_id: e.w.player.id, errand_id: e.errand.id, leg: 0, leg_started_at: new Date(), leg_limit_seconds: 600 });
            const st = await ctx.burst(e.w.player.id, 5, () => ctx.post(e.w.player.id, `/npcs/${e.to.id}/interact`, { action: 'errand_deliver' }));
            const goodsPaid = await ctx.db('gold_ledger').where({ player_id: e.w.player.id, reason: 'errand_goods' }).pluck('delta');
            const pays = await ctx.db('gold_ledger').where({ player_id: e.w.player.id, reason: 'errand_reward' }).pluck('delta');
            return noServerErrors(st)
                ?? changed('planks left', 8, await ctx.itemTotal(e.w.plank.id))
                ?? changed('goods payments', 1, goodsPaid.length)
                ?? changed('goods paid', 30, Number(goodsPaid[0] ?? 0))
                ?? changed('payments made', 1, pays.length)
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'daily', name: 'a tutor\'s daily handed in five times at once', rounds: 10,
        run: async (ctx) => {
            // services/dailies.ts handInDaily: the day's row is the gate, so the
            // goods go once and the pay, gold and tool, comes once.
            const w = await world(ctx);
            await ctx.seed.row('skills', { name: 'Smithing' });
            await ctx.db('items').where({ id: w.plank.id }).update({ value: 10 });
            const tool = await ctx.seed.row('items', { name: 'Racecheck Hammer', type: 'tool' });
            const npc = await ctx.seed.row('npcs', { name: 'Tutor', title: 'x', location_id: w.town.id, is_active: true, daily_skill: 'Smithing', daily_chatter: JSON.stringify(['x']), daily_tools: JSON.stringify([{ level: 1, items: [tool.name] }]) });
            await ctx.seed.row('daily_tasks', { npc_name: 'Tutor', item_name: w.plank.name, quantity: 5, ask: JSON.stringify(['x']), thanks: JSON.stringify(['x']) });
            await inPack(ctx, w.player.id, w.plank.id, 12);
            const st = await ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, `/npcs/${npc.id}/interact`, { action: 'daily_hand_in' }));
            return noServerErrors(st)
                ?? changed('planks left', 7, await ctx.itemTotal(w.plank.id))
                ?? changed('gold paid', 50, await goldOf(ctx, w.player.id))
                ?? changed('tools given', 1, await ctx.itemTotal(tool.id))
                ?? await ledgerProblem(ctx);
        },
    },
    {
        id: 'islet-name', name: 'five players on an unnamed islet putting names at once, and one putting five', rounds: 10,
        run: async (ctx) => {
            // services/isletNames.ts: the islet's row is locked while a name is
            // put, so five players at once put three names before the council,
            // never more; and one name a player an islet (the partial unique index).
            const w = await world(ctx);
            const islet = await ctx.seed.row('locations', { name: 'Racecheck Islet', region: 'Racecheck Isle', islet_kind: 'common' });
            const islet2 = await ctx.seed.row('locations', { name: 'Racecheck Skerry', region: 'Racecheck Isle', islet_kind: 'common' });
            await ctx.db('players').where({ id: w.player.id }).update({ current_location_id: islet.id });
            const others: number[] = [w.player.id];
            for (let i = 0; i < 4; i++) {
                const p = await ctx.seed.row('players', { username: `Sailor${i}`, email: `sailor${i}@racecheck.test`, current_location_id: islet.id });
                others.push(p.id);
            }
            for (const id of others) await ctx.warm(id);
            const st = await Promise.all(others.map((id, i) => ctx.post(id, '/voyages/name', { name: `Racecheck Rock ${'abcde'[i]}` })));
            const many = Number((await ctx.db('islet_name_proposals').where({ location_id: islet.id }).count('id as n').first())?.n ?? 0);
            // One player, five times, on a second islet.
            const solo = others[1];
            await ctx.db('players').where({ id: solo }).update({ current_location_id: islet2.id });
            const st2 = await ctx.burst(solo, 5, (i) => ctx.post(solo, '/voyages/name', { name: `Racecheck Shoal ${'abcde'[i]}` }));
            const one = Number((await ctx.db('islet_name_proposals').where({ location_id: islet2.id }).count('id as n').first())?.n ?? 0);
            return noServerErrors([...st, ...st2])
                ?? changed('names put for the first islet', 3, many)
                ?? changed('names put for the second islet', 1, one);
        },
    },
    {
        id: 'islet-decide', name: 'three islet names approved at once, five times each', rounds: 10,
        run: async (ctx) => {
            // services/isletNames.ts decideName: only a waiting name flips, once,
            // and the islet's row is locked first, so the third approval opens
            // exactly one ballot (and one announcement) however they land.
            const w = await world(ctx);
            await ctx.db('players').where({ id: w.player.id }).update({ is_admin: true });
            const islet = await ctx.seed.row('locations', { name: 'Racecheck Islet', region: 'Racecheck Isle', islet_kind: 'common' });
            const props: number[] = [];
            for (let i = 0; i < 3; i++) {
                const sailor = await ctx.seed.row('players', { username: `Sailor${i}`, email: `sailor${i}@racecheck.test`, current_location_id: islet.id });
                const prop = await ctx.seed.row('islet_name_proposals', { location_id: islet.id, player_id: sailor.id, name: `Racecheck Rock ${'abc'[i]}`, status: 'pending' });
                props.push(prop.id);
            }
            const before = Number((await ctx.db('chat_messages').whereNull('player_id').count('id as n').first())?.n ?? 0);
            const st = (await Promise.all(props.map((id) => ctx.burst(w.player.id, 5, () => ctx.post(w.player.id, `/admin/islet-names/${id}/decide`, { approve: true }))))).flat();
            await new Promise((r) => setTimeout(r, 300));
            const after = Number((await ctx.db('chat_messages').whereNull('player_id').count('id as n').first())?.n ?? 0);
            const ballots = Number((await ctx.db('crier_polls').where({ islet_location_id: islet.id }).count('id as n').first())?.n ?? 0);
            return noServerErrors(st)
                ?? changed('decisions accepted', 3, st.filter((x) => x === 200).length)
                ?? changed('ballots opened', 1, ballots)
                ?? changed('announcements', 1, after - before);
        },
    },
];

main().catch((err) => {
    console.error('race:check crashed:', err);
    process.exit(1);
});
