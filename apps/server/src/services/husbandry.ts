import type { Knex } from 'knex';
import db from '../db';
import { offerTip } from './tips';
import { logger } from '../lib/logger';
import { holdingShare } from '../lib/holdingShare';
import { homesteadPlace } from './islands';
import { tierOfLevel, workingTier } from '../lib/tiers';
import { toolTierSpeedFactor } from '../lib/actionTimers';
import { levelFromXp, levelTaper } from './xp';
import { incrementStats } from './stats';
import { notifyInventoryChanged, addItemToInventoryWithin, removeItemFromInventoryWithin } from './inventory';
import { getSeason } from '../lib/gameTime';
import { activeXpForSeconds } from './farming';
import { updateQuestObjectiveProgress } from '../routes/quests';
import { isLiquid, canFill, addLiquid, liquidState } from './liquids';
import { missingBuildTool as sharedMissingBuildTool, missingBuildTools, materialShortfall, buildShortfall } from './construction';
import { awardXp as awardSkillXp, type AwardXpOptions } from './xp';
import { SERVER_ERROR } from '../lib/serviceResult';
import { afterCommit } from '../lib/afterCommit';
import { noteDeed } from './chronicle';
import { lockReservoir, spendTalarWithin, HUNDREDTHS } from './talar';
import { buffedSeconds, skillForWork } from './buffs';

// Husbandry (docs/husbandry-design.md). Pens are raised on the Novita farmstead
// beside the fields, then stocked with animals found in the wild: feed → collect
// → muck → and eventually slaughter, or halter, if the animal is a mount.
//
// THE ONE IDEA WORTH KNOWING: animal clocks are PAUSE-AWARE. An animal ages and
// makes product only while its pen is fed. We store accrued fed-seconds and fold
// in elapsed time on read, so an unfed pen simply stops rather than starving.
// Nothing here can die — there is no death path, by design.
//
// Farming is a transaction (sow, wait, harvest, gone). Husbandry is a standing
// relationship: the animal persists, needs feeding, and yields again and again.
// That is why growth is not a ready_at stamp but an accrued total.

const H = 3600;

/** Taiar's homestead place; each island's own is its islands row (services/islands.ts). */
export const HUSBANDRY_TOWN = 'Novita';
const PEN_MAX = 12;                       // hard ceiling (reached around level 33)
const COOP_CAPACITY = 6;                  // small stock
const PADDOCK_CAPACITY = 3;               // large stock
const APIARY_CAPACITY = 3;                // hives; see the beekeeping migration

// One place to say what a pen type is, so adding a fourth does not mean hunting
// down six hardcoded coop/paddock ternaries again.
const PEN_TYPES: Record<string, { label: string; capacity: number }> = {
    coop: { label: 'Coop', capacity: COOP_CAPACITY },
    paddock: { label: 'Paddock', capacity: PADDOCK_CAPACITY },
    apiary: { label: 'Apiary', capacity: APIARY_CAPACITY },
};

export function penCapacity(penType: string): number {
    return PEN_TYPES[penType]?.capacity ?? PADDOCK_CAPACITY;
}

export function penLabel(penType: string): string {
    return PEN_TYPES[penType]?.label ?? 'Pen';
}

// Feeding fills a pen for this long; every animal inside accrues while it lasts.
const FED_SECONDS = 12 * H;
// Mucking falls due on WALL-CLOCK time, not fed time: a neglected pen still
// wants shovelling out. An overdue pen accrues nothing until it is cleaned.
const MUCK_INTERVAL = 24 * H;

const BUILD_PEN_SECONDS = 180;
const FEED_SECONDS_PER_HEAD = 8;
const MUCK_SECONDS = 60;
const COLLECT_SECONDS = 20;
const SLAUGHTER_SECONDS = 45;
const TAME_SECONDS = 30;

// Tools, by the slot each must be EQUIPPED in (the foraging TOOL_SLOT_COLUMN
// pattern — carrying one is not enough).
// Raising a pen is Carpentry work, so it carries the same tool requirement every
// other structure does. That rule now lives in services/construction.ts: mallet
// equipped mainhand, saw equipped offhand.
// Mucking out lays FRESH BEDDING, so it costs straw and returns manure. That
// gives Farming's straw a sink and Farming's soil restore its only faucet, which
// is the loop this skill was meant to close.
export const BEDDING = { itemName: 'Straw', perHead: 1 };


const TOOL_SLOT_COLUMN: Record<string, string> = {
    mallet: 'mainhand_item_id',
    saw: 'offhand_item_id',
    pail: 'offhand_item_id',
    fork: 'mainhand_item_id',
    halter: 'hands_item_id',
    butcher_knife: 'mainhand_item_id',
};

// Milk (and any future liquid) is poured into buckets rather than handed over as
// a loose item — services/liquids.ts owns that. Everything else is an ordinary
// item and goes straight to the pack.

export const PEN_COST: Record<string, (n: number) => { itemName: string; qty: number }[]> = {
    coop: (n) => [
        { itemName: 'Lanai Planks', qty: 20 + (n - 1) * 8 },
        { itemName: 'Ambren Nails', qty: 30 + (n - 1) * 10 },
    ],
    paddock: (n) => [
        { itemName: 'Fence Panel', qty: 12 + (n - 1) * 6 },
        { itemName: 'Lanai Planks', qty: 15 + (n - 1) * 6 },
        { itemName: 'Ambren Nails', qty: 20 + (n - 1) * 8 },
    ],
    // A stand of hives is the cheapest thing on the farmstead: a few boards to
    // keep the skeps off the wet ground. The bees are the expensive part, and
    // they only come off a tree.
    apiary: (n) => [
        { itemName: 'Lanai Planks', qty: 8 + (n - 1) * 4 },
        { itemName: 'Ambren Nails', qty: 10 + (n - 1) * 4 },
    ],
};

/**
 * Randomised at placement, renameable forever after. The pool lives on the
 * species row (animal_species.name_pool, comma separated) so names can be added
 * by editing the database, without a code change or a deploy.
 */
function randomName(species: { name: string; name_pool?: string | null }): string {
    const pool = (species.name_pool || '')
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean);
    if (!pool.length) return species.name;
    return pool[Math.floor(Math.random() * pool.length)];
}

export interface HusbandryActionResult {
    success: boolean;
    error?: string;
    xp?: number;
    skillName?: string;
    itemName?: string;
    quantity?: number;
    message?: string;
    /** Every item yielded, for the result card and the fly-to-pack animation. */
    drops?: { name: string; quantity: number }[];
}

// ── helpers ────────────────────────────────────────────────────────────────
// Every helper takes an executor so the same code runs inside a transaction or
// outside one. `Ex` is the knex instance or an open trx.
type Ex = Knex | Knex.Transaction;

async function itemByName(name: string, x: Ex = db) {
    return x('items').where({ name }).first();
}

async function skillLevel(playerId: number, skillName: string, x: Ex = db): Promise<number> {
    const skill = await x('skills').where({ name: skillName }).first();
    if (!skill) return 1;
    const ps = await x('player_skills').where({ player_id: playerId, skill_id: skill.id }).first();
    return ps ? levelFromXp(ps.xp) : 1;
}

async function inventoryQty(playerId: number, itemName: string, x: Ex = db): Promise<number> {
    const item = await itemByName(itemName, x);
    if (!item) return 0;
    const inv = await x('player_inventory').where({ player_id: playerId, item_id: item.id }).first();
    return inv?.quantity ?? 0;
}

async function hasMaterials(playerId: number, cost: { itemName: string; qty: number }[], x: Ex = db) {
    const missing: { itemName: string; need: number; have: number }[] = [];
    for (const c of cost) {
        const have = await inventoryQty(playerId, c.itemName, x);
        if (have < c.qty) missing.push({ itemName: c.itemName, need: c.qty, have });
    }
    return { ok: missing.length === 0, missing };
}

/**
 * Adds an item without touching the first-discovery ledger. gameTick calls
 * recordItemFirstByName on the reported itemName and uses the result to fire the
 * sparkle, so recording it here first would make that check return false and the
 * sparkle would never show.
 */
async function giveItem(playerId: number, itemName: string, qty: number, x: Ex = db) {
    const item = await itemByName(itemName, x);
    if (!item) throw new Error(`giveItem: missing item ${itemName}`);
    const inv = await x('player_inventory')
        .where({ player_id: playerId, item_id: item.id }).forUpdate().first();
    if (inv) await x('player_inventory').where({ id: inv.id }).increment('quantity', qty);
    else await x('player_inventory').insert({ player_id: playerId, item_id: item.id, quantity: qty });
}

async function consumeMaterials(playerId: number, cost: { itemName: string; qty: number }[], x: Ex = db) {
    for (const c of cost) {
        const item = await itemByName(c.itemName, x);
        if (!item) throw new Error(`consumeMaterials: missing item ${c.itemName}`);
        const inv = await x('player_inventory')
            .where({ player_id: playerId, item_id: item.id }).forUpdate().first();
        if (!inv || inv.quantity < c.qty) throw new Error('SHORT_MATERIALS');
        if (inv.quantity === c.qty) await x('player_inventory').where({ id: inv.id }).delete();
        else await x('player_inventory').where({ id: inv.id }).update({ quantity: inv.quantity - c.qty });
    }
}

// ── Feeds (docs/foraging-farming-ladder.md §2; migration 20261119190000) ─────
//
// A species eats whatever it really would (animal_feeds): every feed counts
// the same, only the amount a head differs. By hand the player picks; Feed All
// and Larder Ward take the cheapest the pack or storehouse holds enough of.
// A species with no rows falls back to its one feed_item_name.

export interface FeedOption { itemName: string; qty: number }

/** A species' feeds, cheapest a head first (value x amount; an unpriced feed last). */
export async function feedsFor(x: Ex, species: any): Promise<FeedOption[]> {
    if (!species) return [];
    const rows = await x('animal_feeds as f').leftJoin('items as i', 'i.name', 'f.item_name')
        .where({ 'f.species_id': species.id, 'f.is_active': true })
        .select('f.item_name', 'f.qty', 'f.display_order', 'i.value');
    if (!rows.length) {
        return species.feed_item_name && Number(species.feed_qty) >= 1
            ? [{ itemName: species.feed_item_name, qty: Number(species.feed_qty) }] : [];
    }
    const cost = (r: any) => (Number(r.value) > 0 ? Number(r.value) * Number(r.qty) : Infinity);
    return rows
        .sort((a: any, b: any) => (cost(a) - cost(b)) || (Number(a.display_order) - Number(b.display_order)))
        .map((r: any) => ({ itemName: r.item_name, qty: Number(r.qty) }));
}

/**
 * The feed for `head` animals: the one asked for, if the species eats it, or
 * else the cheapest that `held` covers. `short` names what is missing when
 * nothing will do (the asked-for feed, or the cheapest).
 */
async function pickFeed(
    options: FeedOption[], head: number, held: (itemName: string) => Promise<number>, wanted?: string | null,
    preferred?: string | null,
): Promise<{ feed: FeedOption | null; short?: { itemName: string; need: number; have: number }; refused?: string }> {
    if (!options.length) return { feed: null };
    const chosen = wanted ? options.find(o => o.itemName.toLowerCase() === wanted.toLowerCase()) : null;
    if (wanted && !chosen) return { feed: null, refused: `They will not eat ${wanted}.` };
    // The pen's own feed choice goes first, then the rest, cheapest first
    // (player_pens.feed_choice; forum, 2026-11-28).
    const pref = !chosen && preferred ? options.find(o => o.itemName.toLowerCase() === preferred.toLowerCase()) : null;
    const order = chosen ? [chosen] : pref ? [pref, ...options.filter(o => o !== pref)] : options;
    for (const o of order) {
        const have = await held(o.itemName);
        if (have >= o.qty * head) return { feed: o };
        if (chosen) return { feed: null, short: { itemName: o.itemName, need: o.qty * head, have } };
    }
    const first = options[0];
    return { feed: null, short: { itemName: first.itemName, need: first.qty * head, have: await held(first.itemName) } };
}

/** "Grain, Barley, or Peas": what a species eats, for a refusal. */
function feedNames(options: FeedOption[]): string {
    const n = options.map(o => o.itemName);
    return n.length <= 1 ? (n[0] ?? '') : n.length === 2 ? `${n[0]} or ${n[1]}` : `${n.slice(0, -1).join(', ')}, or ${n[n.length - 1]}`;
}

async function equippedTool(playerId: number, subtype: string, x: Ex = db) {
    const column = TOOL_SLOT_COLUMN[subtype];
    if (!column) return null;
    const equipment = await x('player_equipment').where({ player_id: playerId }).first();
    const id = equipment?.[column];
    if (!id) return null;
    return x('items').where({ id, subtype }).first();
}

// Kept as a thin local name so the call sites below read unchanged; the write
// itself lives in services/xp.ts with every other skill's.
async function awardXp(playerId: number, skillName: string, xp: number, x: Ex = db, opts: AwardXpOptions = {}): Promise<void> {
    await awardSkillXp(playerId, skillName, xp, x, opts);
}

/**
 * First unmet build-tool requirement, or null when properly kitted.
 *
 * This skill had the rule right before the others did; it now defers to
 * services/construction.ts so there is a single definition to correct.
 */
async function missingBuildTool(playerId: number, x: Ex = db): Promise<string | null> {
    return (await sharedMissingBuildTool(playerId, x))?.message ?? null;
}

/** The player's homestead on the island they stand on, and the place it stands (services/islands.ts). */
async function playerProperty(playerId: number, x: Ex = db) {
    const home = await homesteadPlace(x, playerId);
    if (!home) return { home: null, property: null };
    const property = await x('player_properties')
        .where({ player_id: playerId, location_id: home.id, type: 'farmstead' }).first();
    return { home, property };
}

async function ownedPen(playerId: number, penId: number, x: Ex = db) {
    return x('player_pens')
        .join('player_properties', 'player_pens.property_id', 'player_properties.id')
        .where('player_pens.id', penId)
        .where('player_properties.player_id', playerId)
        .select('player_pens.*')
        .first();
}

async function busy(playerId: number): Promise<boolean> {
    const a = await db('player_actions').where({ player_id: playerId }).first();
    return !!a;
}

async function startAction(playerId: number, type: string, seconds: number, data: string | null, locationId: number | null) {
    const now = new Date();
    // The provision for the skill this work pays (audit 2026-11-09).
    seconds = await buffedSeconds(playerId, skillForWork(type, 'Husbandry'), seconds);
    await db('player_actions').insert({
        player_id: playerId,
        action_type: type,
        action_data: data,
        location_id: locationId,
        started_at: now,
        completes_at: new Date(now.getTime() + seconds * 1000),
        // Checklist item 1: set on the INITIAL insert, not only on restarts, or
        // the client has no timer length to render after a refresh.
        last_timer_seconds: seconds,
        auto_restart: false,
        last_bot_check: now,
        bot_check_pending: false,
    });
    return seconds;
}

// Pens are built one at a time and capped by Husbandry level: 1 at level 1,
// +1 every 3 levels, hitting the 12 ceiling around level 33. Mirrors plots.
export function penCapForLevel(level: number): number {
    return Math.min(PEN_MAX, 1 + Math.floor(level / 3));
}

/** What the player is told when a pen finishes. One per type, or an apiary
 *  reads as a paddock, which is how a stand of skeps came to have a gate. */
const PEN_BUILT_TEXT: Record<string, string> = {
    coop: 'The coop is finished \u2014 boarded tight, with a door that latches. Something ought to live in it.',
    paddock: 'Posts sunk, panels hung, gate swinging true. The paddock stands empty and waiting.',
    apiary: 'A low bench under a shingle roof, set back from the path and out of the wind. Nothing to do now but find some bees.',
};

export function penCost(penType: string, penNumber: number): { itemName: string; qty: number }[] {
    return (PEN_COST[penType] ?? PEN_COST.paddock)(penNumber);
}

// ── the clock ───────────────────────────────────────────────────────────────
// Everything about an animal's state is derived from two accrued totals, folded
// forward on read. A pen contributes time only while it is BOTH fed and clean.

/** Does butchering this animal actually yield anything? */
function hasSlaughterYield(species: any): boolean {
    try {
        const table = species.slaughter_table
            ? (typeof species.slaughter_table === 'string'
                ? JSON.parse(species.slaughter_table)
                : species.slaughter_table)
            : [];
        return Array.isArray(table) && table.length > 0;
    } catch {
        return false;
    }
}

/**
 * An apiary is not a pen full of livestock.
 *
 * Bees feed themselves and do not foul their own hive, so an apiary has no
 * feeding and no mucking. Without this it inherits the livestock clock, which
 * gates on fed_until, which is never set for a hive, so the bees would sit
 * "paused, needs feeding" forever and never make a thing.
 *
 * Every per-pen path checked this and both ROUND paths did not, which is what
 * broke Feed All the moment a skep went into an apiary: `pensNeedingFeed`
 * counted the hive as unfed forever (its fed_until is never set), then
 * `roundCost` read the bee species' `feed_item_name`, which is deliberately
 * NULL, and put a null into the cost. Hence a button reading "1 - 0 null" and
 * a Server Error on every round, including the pens that did need feeding.
 */
export function isApiary(penType: string): boolean {
    return penType === 'apiary';
}

function penRunningUntil(pen: any, now: number): number {
    // Hives run continuously. The only thing that slows them is the season and
    // how much is in bloom nearby.
    if (isApiary(pen.pen_type)) return now;
    const fed = pen.fed_until ? new Date(pen.fed_until).getTime() : 0;
    // A Larder Ward holds the muck deadline off until it ends (see below).
    const ward = pen.warded_until ? new Date(pen.warded_until).getTime() : 0;
    const muckDue = pen.muck_due_at ? Math.max(new Date(pen.muck_due_at).getTime(), ward) : Infinity;
    return Math.min(fed, muckDue, now);
}

/** Is a Larder Ward over this pen at `now`? */
function isWarded(pen: any, now: number): boolean {
    return !!pen.warded_until && new Date(pen.warded_until).getTime() > now;
}

/**
 * Folds elapsed time into an animal's accrued clocks and persists the result.
 * Safe to call as often as we like; it is the only writer of accrued_at.
 */
async function accrue(animal: any, pen: any, now = Date.now(), x: Ex = db) {
    const from = new Date(animal.accrued_at).getTime();
    const until = penRunningUntil(pen, now);
    const gained = Math.max(0, Math.floor((until - from) / 1000));

    const grow = animal.grow_seconds_accrued + gained;
    const product = animal.product_seconds_accrued + gained;

    if (gained > 0) {
        await x('player_animals').where({ id: animal.id }).update({
            grow_seconds_accrued: grow,
            product_seconds_accrued: product,
            accrued_at: new Date(until),
        });
    }

    return { ...animal, grow_seconds_accrued: grow, product_seconds_accrued: product };
}

function stageOf(animal: any, species: any): 'juvenile' | 'adult' | 'elder' {
    // A caught colony is already a working hive. There is no such thing as a
    // young bee you wait on, and grow_seconds of 0 makes that literal rather
    // than a special case downstream.
    if (!species.grow_seconds) return 'adult';
    const g = animal.grow_seconds_accrued;
    if (g < species.grow_seconds) return 'juvenile';
    if (g < species.grow_seconds + species.elder_seconds) return 'adult';
    return 'elder';
}

/**
 * Seasonal yield, as a multiplier on the wait between products.
 *
 * species.season_yield is a percentage per season, null for anything that does
 * not care what month it is, which is every animal except bees. Expressed as a
 * longer interval rather than a smaller yield so a lean season still produces
 * whole items: a hive at 33% takes three times as long per comb rather than
 * handing over a third of one.
 *
 * Production never reaches zero. A recipe that needs honey must not become
 * unmakeable for three months of the year.
 */
function seasonMultiplier(species: any): number {
    if (!species.season_yield) return 1;
    let map: Record<string, number>;
    try {
        map = typeof species.season_yield === 'string'
            ? JSON.parse(species.season_yield)
            : species.season_yield;
    } catch {
        return 1;
    }
    const pct = Number(map?.[getSeason()]);
    if (!isFinite(pct) || pct <= 0) return 1;
    return 100 / pct;
}

export const APIARY_FLOWER_SLOTS = 10;


/**
 * Flowers slow or speed a hive, expressed as a multiplier on the wait.
 *
 * An empty apiary runs at FLOWER_FLOOR and a full one at full rate, sliding
 * linearly between. Bees with nothing flowering nearby still make honey, just
 * slowly: production must never reach zero or a recipe becomes unmakeable.
 *
 * Only apiaries care. Every other pen passes 0 flowers and gets 1.
 */
const FLOWER_FLOOR = 0.4;

/** What is in an apiary right now, ordered by slot. */
export async function penFlowers(penId: number, trx?: Knex.Transaction): Promise<{ slotIndex: number; itemName: string }[]> {
    const q = (trx ?? db)('pen_flowers').where({ pen_id: penId }).orderBy('slot_index', 'asc');
    const rows = await q;
    return rows.map((r: any) => ({ slotIndex: r.slot_index, itemName: r.item_name }));
}

export async function penFlowerCount(penId: number, trx?: Knex.Transaction): Promise<number> {
    const row = await (trx ?? db)('pen_flowers').where({ pen_id: penId }).count({ c: '*' }).first();
    return Number(row?.c ?? 0);
}

/**
 * A hive's working rate as a percentage, for showing the player.
 *
 * The two multipliers are intervals (how much LONGER a comb takes), which is the
 * right shape for the clock and the wrong shape for a person. Inverted here into
 * "this hive is working at 67%", which is the sentence a keeper actually wants.
 */
export function hiveRate(species: any, flowerCount: number): {
    seasonPct: number; flowerPct: number; totalPct: number;
} {
    const seasonPct = Math.round(100 / seasonMultiplier(species));
    const flowerPct = Math.round(100 / flowerMultiplier('apiary', flowerCount));
    return { seasonPct, flowerPct, totalPct: Math.round(seasonPct * flowerPct / 100) };
}

export function flowerMultiplier(penType: string, flowerCount: number): number {
    if (penType !== 'apiary') return 1;
    const filled = Math.max(0, Math.min(APIARY_FLOWER_SLOTS, flowerCount));
    const rate = FLOWER_FLOOR + (1 - FLOWER_FLOOR) * (filled / APIARY_FLOWER_SLOTS);
    return 1 / rate;
}

/**
 * Carry the pen's flower count on the species row.
 *
 * The species object is what flows through a dozen helpers that never see the
 * pen, so threading a pen argument through all of them would mean touching
 * thirteen call sites to serve one animal. Set this once wherever a pen and its
 * species are loaded together; everything downstream picks it up.
 */
export function withPenContext(species: any, pen: any, flowerCount: number): any {
    if (!species) return species;
    return { ...species, __penType: pen?.pen_type ?? '', __flowerCount: flowerCount };
}

// Elders take longer between products. They do NOT butcher out any smaller —
// only the repeating yield slows with age.
function productInterval(species: any, stage: string): number {
    if (!species.product_seconds) return Infinity;
    const base = stage === 'elder'
        ? Math.round(species.product_seconds * Number(species.elder_time_multiplier))
        : species.product_seconds;
    const flowers = flowerMultiplier(species.__penType ?? '', species.__flowerCount ?? 0);
    return Math.round(base * seasonMultiplier(species) * flowers);
}

/**
 * How many finished products an animal is holding, capped by the species.
 * An animal at its cap stops accruing usefully — the surplus is simply lost when
 * collected, which is what makes a neglected farm wasteful without punishing it.
 */
function productUnits(animal: any, species: any, stage: string): number {
    if (!species.product_item_name || stage === 'juvenile') return 0;
    const interval = productInterval(species, stage);
    if (!isFinite(interval) || interval <= 0) return 0;
    const cap = species.product_max_stored ?? 4;
    return Math.min(cap, Math.floor(productSeconds(animal, species) / interval));
}

/**
 * Fed-seconds that count toward products: only those lived grown.
 *
 * accrue() runs the growth and product clocks together from placement, and the
 * product clock used to count from then too, so a calf banked milk through its
 * whole childhood and came of age holding a near-full pail (forum, 2026-10).
 * Both clocks start at 0 together, so time lived as a grown animal is the
 * growth clock past grow_seconds. Clamped on read, which also corrects an
 * animal that already matured with a banked childhood. Bees (grow_seconds 0)
 * are unaffected. Every reader of product_seconds_accrued goes through this.
 */
function productSeconds(animal: any, species: any): number {
    const grownFor = Math.max(0, animal.grow_seconds_accrued - (species.grow_seconds || 0));
    return Math.min(animal.product_seconds_accrued, grownFor);
}

function productReady(animal: any, species: any, stage: string): boolean {
    return productUnits(animal, species, stage) >= 1;
}

/**
 * Seconds left on the clock after collecting `units`. At the cap the remainder is
 * discarded rather than carried, so a full animal genuinely wasted the time.
 */
function accruedAfterCollect(animal: any, species: any, stage: string, units: number): number {
    const cap = species.product_max_stored ?? 4;
    if (units >= cap) return 0;
    return productSeconds(animal, species) - units * productInterval(species, stage);
}

/**
 * The share of a full life an animal has lived, capped at 1.0 from elderhood on.
 * Slaughter XP is paid at this fraction: without it, butchering the moment an
 * animal matured paid up to 6.4x the intended rate, because the milestones all
 * land at or before adulthood and only the product XP requires waiting.
 */
/**
 * The stored XP for a husbandry action, tapered by how far below the player
 * the animal sits.
 *
 * Husbandry is a processing skill, like Farming. A cull consumes a young
 * animal — a calf from a hunt, a piglet or chick from a trap — and a collect is
 * paid for by the feed eaten to produce it. So the stored figures in
 * xp_product, xp_mature and xp_slaughter are the price of those inputs, and
 * they stand as set.
 *
 * An earlier revision of this file replaced them with an attention-based rule
 * (K x band x the seconds an action takes), on the reasoning that slaughtering
 * a pig paid 4,267 XP for 45 seconds — about forty bands an hour. That figure
 * assumed an unlimited supply of piglets. With the real supply, one or two a
 * day from four traps at a 4% share of catches, the cull loop runs at roughly
 * 0.8x band per hunting-hour for calves and under 0.2x for trapped young. The
 * input was already the gate, the same way seeds gate annual crops, and the
 * attention rule cut a loop that was never out of band. It is gone.
 *
 * What does need a check is the KEEP loop, since an adult is not consumed: it
 * produces until it ages, like a perennial. The level taper handles that,
 * shared with Farming (services/xp.ts), so a paddock of level 9 cows teaches in
 * full to Husbandry 24 and less after.
 */
function taperedXp(level: number, species: any, column: 'xp_product' | 'xp_mature' | 'xp_slaughter'): number {
    const stored = Number(species[column] ?? 0);
    if (stored <= 0) return 0;
    return Math.max(1, Math.round(stored * levelTaper(Number(species.husbandry_level) || 1, level)));
}

/**
 * Each pen's place on the farmstead for its share of produce XP
 * (lib/holdingShare.ts), best producers first (Nathan, 2026-11-13). A pen's
 * worth is what its grown animals' produce teaches an hour, from the animals
 * alone: species, stage, and the player's level. Never from feeding, mucking,
 * or an apiary's flowers, which can be switched at will: a pen let go hungry
 * would drop below the next, have that one collected in full, and be fed
 * again. Young produce nothing and count nothing. Ties, and pens worth
 * nothing, go by pen number. So the only way to move a pen up is to have
 * fewer good animals in the pens above it. Returns pen id to 0-based place.
 */
async function penRanks(x: Ex, playerId: number, level: number): Promise<Map<number, number>> {
    // Every pen the player owns, on every island's homestead: best first carries
    // across islands unchanged (CLAUDE.md §8). Ties go by homestead, then pen number.
    const pens = (await x('player_pens as pn').join('player_properties as p', 'p.id', 'pn.property_id')
        .where('p.player_id', playerId).orderBy([{ column: 'p.id' }, { column: 'pn.slot_index' }])
        .select('pn.id', 'pn.slot_index'))
        .map((p: any, i: number) => ({ id: p.id, slot_index: i }));
    const animals = pens.length
        ? await x('player_animals').whereIn('pen_id', pens.map((p: any) => p.id)).select('pen_id', 'species_id', 'grow_seconds_accrued')
        : [];
    const speciesIds = [...new Set(animals.map((a: any) => Number(a.species_id)))];
    const species = new Map<number, any>(speciesIds.length
        ? (await x('animal_species').whereIn('id', speciesIds)).map((sp: any) => [Number(sp.id), sp])
        : []);
    const worth = new Map<number, number>(pens.map((p: any) => [Number(p.id), 0]));
    for (const a of animals) {
        const sp = species.get(Number(a.species_id));
        if (!sp?.product_item_name || !(Number(sp.product_seconds) > 0)) continue;
        const stage = stageOf(a, sp);
        if (stage === 'juvenile') continue;
        const seconds = Number(sp.product_seconds) * (stage === 'elder' ? Number(sp.elder_time_multiplier) || 1 : 1);
        const perHour = taperedXp(level, sp, 'xp_product') * (Number(sp.product_chance ?? 100) / 100) * 3600 / seconds;
        worth.set(Number(a.pen_id), (worth.get(Number(a.pen_id)) ?? 0) + perHour);
    }
    const order = [...pens].sort((p: any, q: any) =>
        (worth.get(Number(q.id))! - worth.get(Number(p.id))!) || (Number(p.slot_index) - Number(q.slot_index)));
    return new Map(order.map((p: any, i: number) => [Number(p.id), i]));
}

/** One pen's share of its produce XP, by its place (penRanks). */
async function penShare(x: Ex, pen: { id: number; property_id: number }, level: number): Promise<number> {
    const owner = await x('player_properties').where({ id: pen.property_id }).first('player_id');
    if (!owner) return 1;
    const ranks = await penRanks(x, Number(owner.player_id), level);
    return holdingShare(ranks.get(Number(pen.id)) ?? 0);
}

function lifeFraction(animal: any, species: any): number {
    const full = species.grow_seconds + species.elder_seconds;
    return Math.min(1, animal.grow_seconds_accrued / Math.max(1, full));
}

async function accrueAllInPen(pen: any, x: Ex = db, now = Date.now()) {
    const animals = await x('player_animals').where({ pen_id: pen.id });
    const out = [];
    for (const a of animals) out.push(await accrue(a, pen, now, x));
    return out;
}

/**
 * Pays the one-off maturity XP the first time we observe an animal as an adult.
 * Kept idempotent by a flag, since the clock is folded forward on every read.
 */
async function payMaturityXp(playerId: number, animal: any, species: any): Promise<number> {
    if (animal.mature_xp_paid) return 0;
    // Something with no growing to do (bees: a caught hive is working the day
    // it is hung) never grows up, so it is never paid for it. Before this,
    // every new hive paid its xp_mature on the next look at the pens.
    if (!(species.grow_seconds > 0)) return 0;
    if (stageOf(animal, species) === 'juvenile') return 0;
    await db('player_animals').where({ id: animal.id }).update({ mature_xp_paid: true });

    // Counted here rather than on an action, because raising something is not
    // a thing you click: it is a thing that happens because you kept a pen fed
    // for a fortnight. The mature_xp_paid guard above fires once per animal,
    // and the grow-time guard keeps a caught hive from counting as "raised".
    await incrementStats(playerId, { total_animals_raised: 1 });

    if (species.xp_mature > 0) {
        // Anchored to the taming that began this animal's cycle. awardXp counts
        // the lifetime total itself.
        const lvl = await skillLevel(playerId, 'Husbandry');
        const matureXp = taperedXp(lvl, species, 'xp_mature');
        // Paid for weeks of time passing, not for an action: never raised by
        // a world event, and never takes from its pool.
        await awardXp(playerId, 'Husbandry', matureXp, db, { eventBonus: false });
        return matureXp;
    }
    return 0;
}

/**
 * Pens, summarised for the Tally Board. Lives here rather than in tally.ts so
 * the pause-aware clock logic has exactly one implementation: a pen only counts
 * as working while it is fed and clean, and that rule is easy to get subtly
 * wrong a second time.
 *
 * Shares the accrual side-effect with getHusbandryState — reading folds elapsed
 * time forward, which is idempotent and is how every other read here behaves.
 */
export async function husbandryTallyEntries(playerId: number): Promise<{
    what: string; where: string; island: string;
    status: 'ready' | 'working' | 'idle'; readyAt: string | null; detail: string;
}[]> {
    await settleWards(playerId);
    const pens = await db('player_pens')
        .join('player_properties', 'player_pens.property_id', 'player_properties.id')
        .leftJoin('locations', 'player_properties.location_id', 'locations.id')
        .where('player_properties.player_id', playerId)
        .select(
            'player_pens.*',
            'locations.name as location_name',
            'locations.region as island',
        );

    const now = Date.now();
    const out = [];

    for (const pen of pens) {
        const label = `Pen ${pen.slot_index + 1} (${penLabel(pen.pen_type).toLowerCase()})`;
        const base = {
            what: label,
            where: pen.location_name || 'Unknown',
            island: pen.island || '',
        };

        const animals = await accrueAllInPen(pen);
        if (!animals.length) {
            out.push({ ...base, status: 'idle' as const, readyAt: null, detail: 'Empty' });
            continue;
        }

        const species = withPenContext(
            await db('animal_species').where({ id: pen.species_id }).first(),
            pen,
            pen.pen_type === 'apiary' ? await penFlowerCount(pen.id) : 0,
        );
        // A hive is never fed or mucked (see isApiary), so it is never halted
        // for either. The Tally Board used to check both for every pen, and a
        // hive's fed_until is never set, so bees always read "hungry, nothing
        // growing".
        const apiary = isApiary(pen.pen_type);
        const fed = apiary || (pen.fed_until && new Date(pen.fed_until).getTime() > now);
        const needsMuck = !apiary && !isWarded(pen, now) && pen.muck_due_at && new Date(pen.muck_due_at).getTime() <= now;
        // Counted as the game calls them: hives, not "Bees" (the species name
        // is already plural, so adding an s read "Beess").
        const head = apiary
            ? `${animals.length} ${animals.length === 1 ? 'hive' : 'hives'}`
            : `${animals.length} ${species.name}${animals.length === 1 ? '' : 's'}`;

        // A halted pen is idle, not working: nothing accrues until it is fixed,
        // and telling the player which of the two is wrong saves a journey.
        if (!fed || needsMuck) {
            out.push({
                ...base,
                status: 'idle' as const,
                readyAt: null,
                detail: `${head} — ${!fed ? 'hungry' : 'needs mucking'}, nothing growing`,
            });
            continue;
        }

        let units = 0;
        let grown = 0;
        let soonest: number | null = null;

        for (const a of animals) {
            const stage = stageOf(a, species);
            units += productUnits(a, species, stage);
            if (stage !== 'juvenile') grown++;
            if (stage === 'juvenile') {
                const left = Math.max(0, species.grow_seconds - a.grow_seconds_accrued);
                const at = now + left * 1000;
                if (soonest === null || at < soonest) soonest = at;
            } else if (species.product_item_name) {
                const interval = productInterval(species, stage);
                const left = Math.max(0, interval - productSeconds(a, species));
                const at = now + left * 1000;
                if (soonest === null || at < soonest) soonest = at;
            }
        }

        if (units > 0) {
            out.push({
                ...base,
                status: 'ready' as const,
                readyAt: new Date(now).toISOString(),
                detail: `${head} — ${units} ${species.product_item_name?.toLowerCase() ?? 'product'} ready`,
            });
            continue;
        }

        out.push({
            ...base,
            status: 'working' as const,
            readyAt: soonest ? new Date(soonest).toISOString() : null,
            detail: grown < animals.length
                ? `${head} — ${animals.length - grown} still growing`
                : `${head} — fed and working`,
        });
    }

    return out;
}

// ── Larder Ward (Talar; docs/talar-spec.md §6) ──────────────────────────────
// A spell cast at the farmstead over every pen there, for some hours. While it
// holds, a trough that runs dry is topped up from the FARMSTEAD'S STORAGE with
// the species' normal feed, and the muck deadline waits until the ward ends
// (penRunningUntil). Feed is still bought and eaten; Talar pays for the
// convenience, never the food. A top-up pays no feeding XP: nobody fed them.
//
// It never makes a clock run faster, only removes downtime, so a warded pen
// earns exactly what a fed pen earns and parity with Farming holds.
//
// Lazy, like the rest of this file: top-ups are settled on read, under the
// pen's lock with the storage row locked, at the moment each trough ran dry.
// warded_from is the earliest a top-up may happen. It starts at the cast and
// moves up to "now" whenever a top-up finds the store short, so feed put in
// later is never counted as eaten earlier. Deposits and withdrawals at the
// farmstead settle first (services/property.ts) for the same reason.

/** Feed from the farmstead's store, all or nothing; false when it is short. */
async function takeFromStorage(trx: Knex.Transaction, propertyId: number, itemId: number, qty: number): Promise<boolean> {
    const row = await trx('property_storage').where({ property_id: propertyId, item_id: itemId }).forUpdate().first();
    if (!row || Number(row.quantity) < qty) return false;
    if (Number(row.quantity) === qty) await trx('property_storage').where({ id: row.id }).delete();
    else await trx('property_storage').where({ id: row.id }).decrement('quantity', qty);
    return true;
}

/** Settle every warded trough that has run dry, inside the caller's transaction. Returns top-ups made. */
export async function settleWardsWithin(trx: Knex.Transaction, playerId: number, nowMs = Date.now()): Promise<number> {
    const { property } = await playerProperty(playerId, trx);
    if (!property) return 0;
    const now = new Date(nowMs);
    // Locked, and filtered in the same statement: a second settle waiting on
    // the lock re-reads the row, sees the trough already filled, and skips it.
    const pens = await trx('player_pens')
        .where({ property_id: property.id })
        .whereNotNull('species_id')
        .whereNotNull('warded_until')
        // Dry by now (a trough empty at the very moment of the cast counts),
        // and the ward begun and not yet over at the moment it ran dry.
        .whereRaw('coalesce(fed_until, to_timestamp(0)) <= ?::timestamptz', [now])
        .whereRaw('coalesce(fed_until, to_timestamp(0)) < warded_until')
        .whereRaw('warded_from <= ?::timestamptz', [now])
        .whereRaw('warded_from < warded_until')
        .orderBy('id')
        .forUpdate();

    let topUps = 0;
    for (const pen of pens) {
        if (isApiary(pen.pen_type)) continue;
        const species = await trx('animal_species').where({ id: pen.species_id }).first();
        const options = await feedsFor(trx, species);
        if (!options.length) continue;
        // From the storehouse, the cheapest feed it holds enough of.
        const stored = async (itemName: string) => {
            const it = await itemByName(itemName, trx);
            const row = it ? await trx('property_storage').where({ property_id: property.id, item_id: it.id }).first('quantity') : null;
            return Number(row?.quantity ?? 0);
        };

        const wardEnd = new Date(pen.warded_until).getTime();
        let current = pen;
        for (;;) {
            const fed = current.fed_until ? new Date(current.fed_until).getTime() : 0;
            const at = Math.max(fed, new Date(current.warded_from).getTime());
            if (at > nowMs || at >= wardEnd) break;

            // Up to the moment it ran dry, under the old trough.
            const animals = await accrueAllInPen(current, trx, at);
            if (!animals.length) break;
            const { feed: choice } = await pickFeed(options, animals.length, stored, null, pen.feed_choice);
            const feed = choice ? await itemByName(choice.itemName, trx) : null;
            if (!choice || !feed || !(await takeFromStorage(trx, property.id, feed.id, choice.qty * animals.length))) {
                await trx('player_pens').where({ id: pen.id }).update({ warded_from: now });
                break;
            }
            const fedUntil = new Date(at + FED_SECONDS * 1000);
            await trx('player_pens').where({ id: pen.id }).update({ fed_until: fedUntil });
            // Nothing ran between the trough emptying and the top-up.
            await trx('player_animals').where({ pen_id: pen.id }).update({ accrued_at: new Date(at) });
            current = { ...current, fed_until: fedUntil };
            topUps++;
        }
    }
    return topUps;
}

/** Settle in a transaction of its own, before a read or an action. Never fails the caller. */
export async function settleWards(playerId: number): Promise<void> {
    try {
        await db.transaction((trx) => settleWardsWithin(trx, playerId));
    } catch (err) {
        logger.error(`settleWards error (player ${playerId}): ${err}`);
    }
}

/** Head a ward would cover: every animal in a pen that eats (not hives). */
/**
 * Lift the ward over every pen now, inside the caller's transaction (a ward
 * ended early). Troughs it was due to fill up to now are filled first, so the
 * hours before the lifting are honoured exactly. Returns how many pens it held.
 */
export async function liftWardsWithin(trx: Knex.Transaction, playerId: number, nowMs = Date.now()): Promise<number> {
    await settleWardsWithin(trx, playerId, nowMs);
    const { property } = await playerProperty(playerId, trx);
    if (!property) return 0;
    const now = new Date(nowMs);
    return trx('player_pens').where({ property_id: property.id }).where('warded_until', '>', now).update({ warded_until: now });
}

/** Head in the pens at the farmstead (not hives), wherever the player stands; 0 without one. */
export async function farmHead(playerId: number, x: Ex = db): Promise<number> {
    const { property } = await playerProperty(playerId, x);
    if (!property) return 0;
    const row = await x('player_animals as a')
        .join('player_pens as p', 'p.id', 'a.pen_id')
        .where('p.property_id', property.id)
        .whereNot('p.pen_type', 'apiary')
        .count({ c: '*' }).first();
    return Number(row?.c ?? 0);
}

/**
 * For the spellbook (forum, 2026-11-03: "not sure how to tell"): whether the
 * player stands at their farmstead, where a ward is cast, and when the last
 * ward over their pens ran out. Read from the pens themselves, so it covers
 * wards cast before larder_wards existed and wards ended early (which set
 * warded_until to the moment they were lifted).
 */
export async function wardStanding(playerId: number, x: Ex = db): Promise<{ atFarm: boolean; town: string; lastEndedAt: string | null }> {
    const player = await x('players').where({ id: playerId }).select('current_location_id').first();
    const { home, property } = await playerProperty(playerId, x);
    const atFarm = !!(home && property && player?.current_location_id === home.id);
    if (!property) return { atFarm, town: home?.name ?? HUSBANDRY_TOWN, lastEndedAt: null };
    const row = await x('player_pens').where({ property_id: property.id }).max({ until: 'warded_until' }).first();
    const until = row?.until ? new Date(row.until) : null;
    return { atFarm, town: home?.name ?? HUSBANDRY_TOWN, lastEndedAt: until && until.getTime() <= Date.now() ? until.toISOString() : null };
}

export async function wardableHead(playerId: number, x: Ex = db): Promise<{ error: string } | { head: number }> {
    const player = await x('players').where({ id: playerId }).select('current_location_id').first();
    const { home, property } = await playerProperty(playerId, x);
    if (!property || !home) return { error: 'A Larder Ward is set over your own pens, and you have no farmstead.' };
    if (player?.current_location_id !== home.id) return { error: `Go to your farmstead in ${home.name} to set a Larder Ward.` };
    const row = await x('player_animals as a')
        .join('player_pens as p', 'p.id', 'a.pen_id')
        .where('p.property_id', property.id)
        .whereNot('p.pen_type', 'apiary')
        .count({ c: '*' }).first();
    const head = Number(row?.c ?? 0);
    if (head < 1) return { error: 'There is nothing in your pens to ward.' };
    return { head };
}

/**
 * Lay the ward over every pen at the farmstead for `hours`, inside the cast's
 * transaction. Every pen is folded to now first, and time a pen spent stopped
 * before the cast is dropped, as feeding or mucking does, so holding the muck
 * deadline off can never pay for time before the ward. Hungry troughs are then
 * topped up straight away.
 */
export async function wardFarmsteadWithin(
    trx: Knex.Transaction, playerId: number, hours: number, nowMs = Date.now(),
): Promise<{ error: string } | { head: number; pens: number; toppedUp: number; warning: string | null }> {
    const { property } = await playerProperty(playerId, trx);
    if (!property) return { error: 'You have no farmstead.' };
    const pens = await trx('player_pens').where({ property_id: property.id }).orderBy('id').forUpdate();
    const now = new Date(nowMs);
    const until = new Date(nowMs + hours * H * 1000);
    let head = 0;
    let warded = 0;
    for (const pen of pens) {
        if (isApiary(pen.pen_type)) continue;
        const animals = await accrueAllInPen(pen, trx, nowMs);
        if (!animals.length) continue;
        await trx('player_animals').where({ pen_id: pen.id }).update({ accrued_at: now });
        await trx('player_pens').where({ id: pen.id }).update({ warded_from: now, warded_until: until });
        head += animals.length;
        warded++;
    }
    if (!head) return { error: 'There is nothing in your pens to ward.' };
    // Counted before the first troughs fill, so a store too small for even those is said.
    const warning = await wardFeedWarning(trx, property.id, nowMs, until.getTime());
    const toppedUp = await settleWardsWithin(trx, playerId, nowMs);
    return { head, pens: warded, toppedUp, warning };
}

/**
 * Said at the cast when the storehouse cannot keep every pen on the feed it is
 * set to for the whole ward (forum, 2026-11-28): each pen then takes the
 * cheapest other feed it eats from the store, and goes unfed with none. Null
 * when the store will last. Counts the troughs each pen will need filled.
 */
async function wardFeedWarning(trx: Knex.Transaction, propertyId: number, nowMs: number, untilMs: number): Promise<string | null> {
    const pens = await trx('player_pens').where({ property_id: propertyId }).whereNotNull('feed_choice').whereNotNull('species_id');
    const need = new Map<string, number>();
    for (const pen of pens) {
        if (isApiary(pen.pen_type)) continue;
        const head = Number((await trx('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first())?.c ?? 0);
        if (!head) continue;
        const species = await trx('animal_species').where({ id: pen.species_id }).first();
        const option = (await feedsFor(trx, species)).find(o => o.itemName.toLowerCase() === String(pen.feed_choice).toLowerCase());
        if (!option) continue;
        let fills = 0;
        for (let t = Math.max(pen.fed_until ? new Date(pen.fed_until).getTime() : 0, nowMs); t < untilMs; t += FED_SECONDS * 1000) fills++;
        if (fills) need.set(option.itemName, (need.get(option.itemName) ?? 0) + fills * option.qty * head);
    }
    const short: string[] = [];
    for (const [itemName, qty] of need) {
        const it = await itemByName(itemName, trx);
        const row = it ? await trx('property_storage').where({ property_id: propertyId, item_id: it.id }).first('quantity') : null;
        const have = Number(row?.quantity ?? 0);
        if (have < qty) short.push(`${itemName} (${have} stored, up to ${qty} wanted)`);
    }
    if (!short.length) return null;
    return `Your homestead storage may run short of ${short.join(' and ')} before the ward ends. When it does, each pen takes the cheapest other feed it eats from storage, and goes unfed if there is none.`;
}

/**
 * Set the feed a pen is given first, or null for the cheapest (the pen's
 * picker; Feed All and the Larder Ward read it). Only a feed its species eats.
 */
export async function setPenFeed(playerId: number, penIdRaw: unknown, feedRaw: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
    const penId = Math.floor(Number(penIdRaw));
    if (!Number.isFinite(penId) || penId < 1) return { ok: false, error: 'No such pen.' };
    const pen = await ownedPen(playerId, penId);
    if (!pen) return { ok: false, error: 'That is not your pen.' };
    const feed = typeof feedRaw === 'string' && feedRaw.trim() ? feedRaw.trim() : null;
    if (feed) {
        if (!pen.species_id) return { ok: false, error: 'Nothing lives in that pen yet.' };
        const species = await db('animal_species').where({ id: pen.species_id }).first();
        const option = (await feedsFor(db, species)).find(o => o.itemName.toLowerCase() === feed.toLowerCase());
        if (!option) return { ok: false, error: `They will not eat ${feed}.` };
        await db('player_pens').where({ id: pen.id }).update({ feed_choice: option.itemName });
    } else {
        await db('player_pens').where({ id: pen.id }).update({ feed_choice: null });
    }
    return { ok: true };
}

// ── state ───────────────────────────────────────────────────────────────────
/** An animal that came of age since the pens were last looked at, and what it paid. */
export interface MaturedAnimal { name: string; species: string; xp: number }

/**
 * Everything the Animals tab renders. Reading it is also when growing up is
 * paid (the clocks are folded forward on read), so a caller that only wants a
 * number from it passes `settleMaturity: false`: otherwise the XP lands with
 * nothing on screen to say so. What was paid comes back as `matured`, and the
 * Animals tab tells the player.
 */
export async function getHusbandryState(playerId: number, opts: { settleMaturity?: boolean } = {}) {
    const settleMaturity = opts.settleMaturity !== false;
    const matured: MaturedAnimal[] = [];
    await settleWards(playerId);
    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    const { home, property } = await playerProperty(playerId);
    const atNovita = !!home && player?.current_location_id === home.id;

    const husbandryLvl = await skillLevel(playerId, 'Husbandry');
    const speciesRows = await db('animal_species').where({ is_active: true }).orderBy('husbandry_level', 'asc');

    const speciesList = [];
    for (const s of speciesRows) {
        speciesList.push({
            id: s.id, name: s.name, penType: s.pen_type, level: s.husbandry_level,
            babyItem: s.baby_item_name, feedItem: s.feed_item_name, feedQty: s.feed_qty,
            // Everything it eats, a head's worth of each (animal_feeds).
            feeds: await feedsFor(db, s),
            productItem: s.product_item_name, productSeconds: s.product_seconds,
            productChance: s.product_chance, growSeconds: s.grow_seconds,
            elderSeconds: s.elder_seconds, isMount: !!s.mount_item_name,
            description: s.description,
            unlocked: husbandryLvl >= s.husbandry_level,
            babiesHeld: await inventoryQty(playerId, s.baby_item_name),
        });
    }

    const base = {
        atNovita, town: home?.name ?? HUSBANDRY_TOWN, husbandryLevel: husbandryLvl,
        penCap: penCapForLevel(husbandryLvl), penMax: PEN_MAX,
        coopCapacity: COOP_CAPACITY, paddockCapacity: PADDOCK_CAPACITY,
        apiaryCapacity: APIARY_CAPACITY,
        season: getSeason(),
        // So the demolish prompt can offer "coax into a skep" only when there is
        // one to coax into, rather than offering it and failing afterwards.
        hasEmptySkep: !!(await db('player_inventory as pi')
            .join('items as i', 'i.id', 'pi.item_id')
            .where('pi.player_id', playerId)
            .where('i.name', 'Straw Skep')
            .where('pi.quantity', '>', 0)
            .first()),
        // Whatever flowers are in the pack, so an apiary can offer them without
        // the client having to know what counts as a flower.
        flowerStock: await db('player_inventory as pi')
            .join('items as i', 'i.id', 'pi.item_id')
            .where('pi.player_id', playerId)
            .where('i.subtype', 'flower')
            .where('pi.quantity', '>', 0)
            .orderBy('i.name', 'asc')
            .select('i.name as itemName', 'pi.quantity as quantity'),
        fedHours: FED_SECONDS / H, muckHours: MUCK_INTERVAL / H,
        species: speciesList,
        hasPail: !!(await equippedTool(playerId, 'pail')),
        hasFork: !!(await equippedTool(playerId, 'fork')),
        hasHalter: !!(await equippedTool(playerId, 'halter')),
        hasKnife: !!(await equippedTool(playerId, 'butcher_knife')),
        missingBuildTool: await missingBuildTool(playerId),
        milk: await liquidState(playerId, 'Milk'),
        // Counts for the farm-wide buttons, so the client can label and disable
        // them without working it out from the pen list.
        ...(await (async () => {
            const feedPens = await pensNeedingFeed(playerId);
            const muckPens = await pensNeedingMuck(playerId);
            const feed = await planFeedRound(playerId, feedPens);
            const muck = await roundCost(muckPens, 'muck');
            return {
                pensToFeed: feedPens.length,
                pensToMuck: muckPens.length,
                // What a full round would take, and whether it is affordable, so
                // the button can say so instead of failing when pressed.
                feedRoundCost: feed.cost,
                muckRoundCost: muck.cost,
                canFeedRound: feed.ok,
                canMuckRound: (await hasMaterials(playerId, muck.cost)).ok,
            };
        })()),
    };

    if (!property) {
        return { ...base, hasFarmstead: false, pens: [], nextPenCost: null };
    }

    const penRows = await db('player_pens').where({ property_id: property.id }).orderBy('slot_index', 'asc');
    // A first pen: how animal clocks work (services/tips.ts).
    if (penRows.length) void offerTip(playerId, 'first_pen');
    const now = Date.now();
    const pens = [];

    for (const pen of penRows) {
        const animals = await accrueAllInPen(pen);
        const flowerCount = pen.pen_type === 'apiary' ? await penFlowerCount(pen.id) : 0;
        const speciesRaw = pen.species_id
            ? await db('animal_species').where({ id: pen.species_id }).first()
            : null;
        const species = withPenContext(speciesRaw, pen, flowerCount);

        const animalList = [];
        for (const a of animals) {
            const sp = species ?? withPenContext(
                await db('animal_species').where({ id: a.species_id }).first(), pen, flowerCount);
            const stage = stageOf(a, sp);
            if (settleMaturity) {
                const xp = await payMaturityXp(playerId, a, sp);
                if (xp > 0) matured.push({ name: a.name, species: sp.name, xp });
            }
            const interval = productInterval(sp, stage);
            animalList.push({
                id: a.id, name: a.name, species: sp.name, stage,
                // The client picks a juvenile's picture from the item it came
                // from, so a Chick looks the same in the coop as in the pack.
                babyItem: sp.baby_item_name,
                isMount: !!sp.mount_item_name,
                productItem: sp.product_item_name,
                productReady: productReady(a, sp, stage),
                productUnits: productUnits(a, sp, stage),
                productMax: sp.product_max_stored ?? 4,
                productProgress: sp.product_seconds && stage !== 'juvenile'
                    ? Math.min(1, productSeconds(a, sp) / interval) : 0,
                growProgress: stage === 'juvenile'
                    ? Math.min(1, a.grow_seconds_accrued / sp.grow_seconds) : 1,
                // Remaining fed-seconds to the next stage, so the client can show
                // "grown in about 3h" rather than a bare bar.
                secondsToAdult: Math.max(0, sp.grow_seconds - a.grow_seconds_accrued),
                secondsToElder: Math.max(0, (sp.grow_seconds + sp.elder_seconds) - a.grow_seconds_accrued),
                // An empty slaughter table means there is nothing to take, which
                // is the honest test rather than naming bees. A mount is spared
                // for its own reason.
                canSlaughter: stage !== 'juvenile'
                    && !sp.mount_item_name
                    && hasSlaughterYield(sp),
                canTame: stage !== 'juvenile' && !!sp.mount_item_name,
            });
        }

        const fedUntil = pen.fed_until ? new Date(pen.fed_until).getTime() : 0;
        const muckDue = pen.muck_due_at ? new Date(pen.muck_due_at).getTime() : 0;
        pens.push({
            id: pen.id, slotIndex: pen.slot_index, penType: pen.pen_type,
            // What this pen's produce teaches, by its place (penRanks), set
            // once every pen's animals are brought up to date, below.
            xpShare: 100,
            // Apiaries only. Everything else reports an empty list and the
            // client never draws the strip.
            flowers: pen.pen_type === 'apiary' ? await penFlowers(pen.id) : [],
            flowerSlots: pen.pen_type === 'apiary' ? APIARY_FLOWER_SLOTS : 0,
            // Why this hive is slow, split into its two causes. A keeper can act
            // on the flowers and can only wait out the season, so telling them
            // apart is the difference between a chore and a grievance.
            hiveRate: pen.pen_type === 'apiary' && species ? hiveRate(species, flowerCount) : null,
            species: species?.name ?? null, speciesId: pen.species_id,
            capacity: pen.capacity, headCount: animals.length,
            // An apiary reports no upkeep at all rather than "fed" or "clean".
            // The client hides the buttons on this, so a greyed-out Feed never
            // appears on something that does not eat.
            hasUpkeep: !isApiary(pen.pen_type),
            fed: isApiary(pen.pen_type) ? true : fedUntil > now,
            fedUntil: isApiary(pen.pen_type) ? null : pen.fed_until,
            canFeed: !isApiary(pen.pen_type) && fedUntil <= now && animals.length > 0,
            needsMucking: !isApiary(pen.pen_type) && muckDue > 0 && muckDue <= now,
            muckDueAt: isApiary(pen.pen_type) ? null : pen.muck_due_at,
            // Larder Ward: troughs refill from store and bedding waits until then.
            wardedUntil: isWarded(pen, now) ? pen.warded_until : null,
            canMuck: !isApiary(pen.pen_type) && animals.length > 0 && (muckDue === 0 || muckDue <= now),
            beddingCost: animals.length * BEDDING.perHead,
            beddingItem: BEDDING.itemName,
            readyUnits: animalList.reduce((n, a) => n + (a.productUnits ?? 0), 0),
            slaughterable: animalList.filter((a) => a.canSlaughter).length,
            // The feed Feed would use now (the cheapest held), and every feed the
            // pen eats with what it would take and what is carried, for the picker.
            ...(await (async () => {
                const options = await feedsFor(db, species);
                const head = animals.length;
                const { feed } = await pickFeed(options, head, (n) => inventoryQty(playerId, n), null, pen.feed_choice);
                const fallback = feed ?? options[0] ?? null;
                return {
                    feedItem: fallback?.itemName ?? null,
                    feedCost: fallback ? fallback.qty * head : 0,
                    // The feed this pen is set to, kept across visits; null for the cheapest.
                    feedChoice: pen.feed_choice ?? null,
                    feeds: await Promise.all(options.map(async o => ({ itemName: o.itemName, qty: o.qty * head, held: await inventoryQty(playerId, o.itemName) }))),
                };
            })()),
            animals: animalList,
        });
    }

    const nextPen = pens.length + 1;
    // Best producers first (penRanks), once growing up has been settled above.
    const ranks = await penRanks(db, Number(property.player_id), husbandryLvl);
    for (const p of pens as any[]) p.xpShare = Math.round(100 * holdingShare(ranks.get(Number(p.id)) ?? 0));

    return {
        ...base,
        hasFarmstead: true,
        matured,
        pens,
        canBuildPen: pens.length < penCapForLevel(husbandryLvl),
        nextPenCost: {
            coop: penCost('coop', nextPen),
            paddock: penCost('paddock', nextPen),
            apiary: penCost('apiary', nextPen),
        },
    };
}

// ── build a pen ─────────────────────────────────────────────────────────────
export async function startBuildPen(playerId: number, penType: string): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    if (!PEN_TYPES[penType]) return { ok: false, error: 'Unknown pen type.' };

    const { home, property } = await playerProperty(playerId);
    if (!property) return { ok: false, error: 'You need a farmstead before you can keep animals.' };

    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    if (player?.current_location_id !== home?.id) return { ok: false, error: `You must be at your farmstead in ${home?.name ?? HUSBANDRY_TOWN}.` };

    const existing = await db('player_pens').where({ property_id: property.id }).count({ c: '*' }).first();
    const count = Number(existing?.c ?? 0);
    const lvl = await skillLevel(playerId, 'Husbandry');
    if (count >= penCapForLevel(lvl)) {
        return { ok: false, error: count >= PEN_MAX ? 'Your farmstead has no room for another pen.' : `Husbandry level ${(count) * 3} is needed for another pen.` };
    }

    // Everything missing at once, tools and materials (forum, 2026-11-27).
    const cost = penCost(penType, count + 1);
    const lacking = buildShortfall([
        ...(await missingBuildTools(playerId)),
        ...materialShortfall((await hasMaterials(playerId, cost)).missing),
    ]);
    if (lacking) return { ok: false, error: lacking };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const started = await startAction(playerId, 'husbandry_build_pen', BUILD_PEN_SECONDS, penType, home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveBuildPen(playerId: number, penTypeRaw: string | null): Promise<HusbandryActionResult> {
    try {
        const penType = penTypeRaw && PEN_TYPES[penTypeRaw] ? penTypeRaw : 'paddock';
        let xp = 0;

        await db.transaction(async (trx) => {
            const { property } = await playerProperty(playerId, trx);
            if (!property) throw new Error('NO_FARMSTEAD');

            const toolProblem = await missingBuildTool(playerId, trx);
            if (toolProblem) throw new Error(`NO_TOOL:${toolProblem}`);

            const rows = await trx('player_pens').where({ property_id: property.id }).forUpdate();
            const cost = penCost(penType, rows.length + 1);
            const matCheck = await hasMaterials(playerId, cost, trx);
            if (!matCheck.ok) throw new Error('SHORT_MATERIALS');
            await consumeMaterials(playerId, cost, trx);

            const nextIndex = rows.length ? Math.max(...rows.map((r: any) => r.slot_index)) + 1 : 0;
            await trx('player_pens').insert({
                property_id: property.id,
                slot_index: nextIndex,
                pen_type: penType,
                species_id: null,
                capacity: penCapacity(penType),
                fed_until: null,
                muck_due_at: null,
            });

            // Raising a pen is Carpentry work — posts, panels and nails — so it
            // pays Carpentry, at the Carpentry rate. Farming does the same for the
            // farmstead and for fencing a field; Husbandry should never have
            // differed. Husbandry is earned by keeping animals, not by building.
            const carpLvl = await skillLevel(playerId, 'Carpentry', trx);
            xp = activeXpForSeconds(carpLvl, BUILD_PEN_SECONDS);
            await awardXp(playerId, 'Carpentry', xp, trx);
            // Target is the pen kind, so a quest can ask for a coop specifically
            // (Geothro's lesson does) rather than any pen at all.
            // Quest progress after the transaction commits (lib/afterCommit): it is
            // written through the plain connection, which inside a transaction borrows a
            // second pool connection, and would count an action that then rolled back.
            afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'build', penType === 'coop' ? 'Coop' : 'Paddock', 1));
        });

        await incrementStats(playerId, { total_actions_completed: 1});
        return {
            success: true, xp, skillName: 'Carpentry',
            message: PEN_BUILT_TEXT[penType] ?? PEN_BUILT_TEXT.paddock,
        };
    } catch (err: any) {
        if (err?.message === 'NO_FARMSTEAD') return { success: false, error: 'No farmstead.' };
        if (err?.message?.startsWith('NO_TOOL:')) return { success: false, error: err.message.slice('NO_TOOL:'.length) };
        if (err?.message === 'SHORT_MATERIALS') return { success: false, error: 'You no longer have the materials.' };
        logger.error(`resolveBuildPen error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── demolish a pen ──────────────────────────────────────────────────────────
// A pen you regret should come down. Without this, a player who builds the wrong
// kind in their only slot is stuck: a paddock cannot hold chickens, and the level
// needed for a second pen cannot be earned without animals to earn it from.
//
// Materials refund in full, and the action pays NO XP. That combination is what
// keeps it honest: build (180s, XP) plus demolish (90s, nothing) yields about 67%
// of the normal Carpentry rate, so cycling pens is strictly worse than simply
// crafting. Paying XP for demolition would invert that and make it a loop.

const DEMOLISH_SECONDS = Math.round(BUILD_PEN_SECONDS / 2);

/**
 * Pulling down an apiary, with the bees still in it.
 *
 * Livestock has to be moved out first, because a cow has somewhere to go. A
 * colony does not: there is no way to take bees out of a hive and hold them,
 * so an apiary with bees in it would be permanently undemolishable.
 *
 *   'recapture' spends a Straw Skep and gives back a Skep of Bees.
 *   'release'   lets them go. The colony is gone for good.
 *
 * Encoded into action_data alongside the pen id, since player_actions carries
 * one string and this has to survive the tick.
 */
export type BeeDisposition = 'recapture' | 'release';

export async function startDemolishPen(
    playerId: number,
    penId: number,
    disposition?: BeeDisposition,
): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const pen = await ownedPen(playerId, penId);
    if (!pen) return { ok: false, error: 'That is not your pen.' };

    const head = await db('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first();
    const occupied = Number(head?.c ?? 0) > 0;

    if (occupied && !isApiary(pen.pen_type)) {
        return { ok: false, error: 'Move the animals out before you pull it down.' };
    }

    if (occupied && isApiary(pen.pen_type)) {
        if (disposition !== 'recapture' && disposition !== 'release') {
            return { ok: false, error: 'Say what should become of the bees first.' };
        }
        if (disposition === 'recapture') {
            const skep = await db('items').where({ name: 'Straw Skep' }).first();
            const held = skep ? await db('player_inventory')
                .where({ player_id: playerId, item_id: skep.id })
                .where('quantity', '>', 0).first() : null;
            if (!held) {
                return { ok: false, error: 'You have no empty skep to coax them into.' };
            }
        }
    }

    const toolProblem = await missingBuildTool(playerId);
    if (toolProblem) return { ok: false, error: toolProblem };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const data = occupied && isApiary(pen.pen_type) ? `${penId}:${disposition}` : String(penId);
    const started = await startAction(playerId, 'husbandry_demolish_pen', DEMOLISH_SECONDS, data, home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveDemolishPen(playerId: number, penIdRaw: string | null): Promise<HusbandryActionResult> {
    try {
        let refund: { itemName: string; qty: number }[] = [];
        let penLabel = 'pen';
        let beeNote = '';

        // action_data is "penId" for a normal pen and "penId:disposition" when
        // an apiary is coming down with bees still in it.
        const [idPart, disposition] = String(penIdRaw ?? '').split(':');

        await db.transaction(async (trx) => {
            const pen = await ownedPen(playerId, idPart ? parseInt(idPart) : 0, trx);
            if (!pen) throw new Error('NOT_YOURS');
            await trx('player_pens').where({ id: pen.id }).forUpdate().first();

            const head = await trx('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first();
            const occupied = Number(head?.c ?? 0) > 0;

            if (occupied && !isApiary(pen.pen_type)) throw new Error('OCCUPIED');

            if (occupied && isApiary(pen.pen_type)) {
                // Bees cannot be moved out first, so they are dealt with here.
                if (disposition === 'recapture') {
                    const skep = await trx('items').where({ name: 'Straw Skep' }).first();
                    const full = await trx('items').where({ name: 'Skep of Bees' }).first();
                    const held = skep ? await trx('player_inventory')
                        .where({ player_id: playerId, item_id: skep.id })
                        .where('quantity', '>', 0).forUpdate().first() : null;
                    if (!held || !full) throw new Error('NO_SKEP');

                    if (held.quantity > 1) {
                        await trx('player_inventory').where({ id: held.id }).decrement('quantity', 1);
                    } else {
                        await trx('player_inventory').where({ id: held.id }).delete();
                    }
                    await addItemToInventoryWithin(trx, playerId, full.id, 1);
                    beeNote = ' The colony is coaxed back into a skep and comes with you.';
                } else {
                    beeNote = ' The bees lift off in a slow spiral and are gone over the trees.';
                }
                // Either way the hive leaves with the stand.
                await trx('player_animals').where({ pen_id: pen.id }).delete();
            }

            // Flowers come back whole; they were only ever standing there.
            const flowers = await trx('pen_flowers').where({ pen_id: pen.id });
            for (const f of flowers) {
                const item = await trx('items').where({ name: f.item_name }).first();
                if (item) await addItemToInventoryWithin(trx, playerId, item.id, 1);
            }
            await trx('pen_flowers').where({ pen_id: pen.id }).delete();

            penLabel = (PEN_TYPES[pen.pen_type]?.label ?? 'pen').toLowerCase();

            // Refund what the pen at THIS position cost. Pen cost scales with how
            // many you have, and slot_index is not the same as position once
            // something has been demolished before, so count what is actually
            // standing and price the last one.
            const rows = await trx('player_pens')
                .where({ property_id: pen.property_id })
                .orderBy('slot_index', 'asc');
            refund = penCost(pen.pen_type, rows.length);

            for (const r of refund) await giveItem(playerId, r.itemName, r.qty, trx);
            await trx('player_pens').where({ id: pen.id }).delete();
        });

        await incrementStats(playerId, { total_actions_completed: 1 });
        return {
            success: true,
            xp: 0,
            skillName: 'Carpentry',
            itemName: refund[0]?.itemName,
            quantity: refund[0]?.qty,
            drops: refund.map((r) => ({ name: r.itemName, quantity: r.qty })),
            message: `You draw the nails and stack the timber. The ${penLabel} comes down, and everything that went into it comes back.${beeNote}`,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'NOT_YOURS') return { success: false, error: 'That is not your pen.' };
        if (m === 'OCCUPIED') return { success: false, error: 'Move the animals out before you pull it down.' };
        if (m === 'NO_SKEP') return { success: false, error: 'You have no empty skep to coax them into.' };
        logger.error(`resolveDemolishPen error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── stock a pen ─────────────────────────────────────────────────────────────
// Instant, not timed: setting a chick down is not work. The animal's clock does
// not start until the pen is fed.
export async function placeAnimal(playerId: number, penId: number, speciesId: number): Promise<HusbandryActionResult> {
    await settleWards(playerId);
    try {
        let name = '';
        let babyItem = '';
        let wardNote = '';

        await db.transaction(async (trx) => {
            // The reservoir before the pen, the order a Larder Ward cast takes
            // them in (services/spells.ts), since a warded pen charges below.
            await lockReservoir(trx, playerId);
            const pen = await ownedPen(playerId, penId, trx);
            if (!pen) throw new Error('NOT_YOURS');
            // Lock the pen so two simultaneous placements cannot both see a free slot.
            await trx('player_pens').where({ id: pen.id }).forUpdate().first();

            const species = await trx('animal_species').where({ id: speciesId, is_active: true }).first();
            if (!species) throw new Error('UNKNOWN_SPECIES');

            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            if (lvl < species.husbandry_level) throw new Error(`LEVEL:${species.husbandry_level}`);
            if (species.pen_type !== pen.pen_type) throw new Error(`WRONG_PEN:${species.pen_type}:${species.name}`);
            if (pen.species_id && pen.species_id !== species.id) {
                const held = await trx('animal_species').where({ id: pen.species_id }).first();
                throw new Error(`PEN_TAKEN:${held?.name?.toLowerCase() ?? 'other stock'}`);
            }

            const head = await trx('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first();
            if (Number(head?.c ?? 0) >= pen.capacity) throw new Error('PEN_FULL');

            const matCheck = await hasMaterials(playerId, [{ itemName: species.baby_item_name, qty: 1 }], trx);
            if (!matCheck.ok) throw new Error(`NO_BABY:${species.baby_item_name}`);
            await consumeMaterials(playerId, [{ itemName: species.baby_item_name, qty: 1 }], trx);

            name = randomName(species);
            babyItem = species.baby_item_name;
            await trx('player_animals').insert({
                player_id: playerId,
                pen_id: pen.id,
                species_id: species.id,
                name,
                grow_seconds_accrued: 0,
                product_seconds_accrued: 0,
                accrued_at: new Date(),
                mature_xp_paid: false,
                born_at: new Date(),
            });

            const patch: any = {};
            if (!pen.species_id) patch.species_id = species.id;
            // First head in an unmucked pen starts the muck clock. Never for a
            // hive: bees keep their own hive clean. This used to run for an
            // apiary too, so a day after its first skep went in, the hive
            // "needed mucking" on the Tally Board.
            if (!pen.muck_due_at && !isApiary(pen.pen_type)) patch.muck_due_at = new Date(Date.now() + MUCK_INTERVAL * 1000);
            // A Larder Ward is priced on the head in the pens when it is cast, so
            // a newcomer pays its own share of the time the ward has left, at
            // the spell's rate. Short of Talar, it still goes in, and this pen's
            // ward ends: nothing rides free, and nobody pays for an empty stall.
            if (!isApiary(pen.pen_type) && isWarded(pen, Date.now())) {
                const ward = await trx('spells').where({ key: 'larder_ward' }).first('cost');
                const hoursLeft = (new Date(pen.warded_until).getTime() - Date.now()) / (H * 1000);
                const owed = Math.ceil(Number(ward?.cost ?? 0) * hoursLeft * HUNDREDTHS);
                if (owed > 0 && await spendTalarWithin(trx, playerId, owed)) {
                    wardNote = ` The ward takes ${Math.round(owed) / HUNDREDTHS} Talar to cover ${name} too.`;
                } else if (owed > 0) {
                    patch.warded_until = new Date();
                    wardNote = ' You have not the Talar to stretch the ward over another, so it lifts from this pen.';
                }
            }
            if (Object.keys(patch).length) await trx('player_pens').where({ id: pen.id }).update(patch);

            afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'place_animal', species.name, 1));
        });

        return {
            success: true, skillName: 'Husbandry',
            message: `You set the ${babyItem.toLowerCase()} down in the pen. You decide to call it ${name}.${wardNote}`,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'NOT_YOURS') return { success: false, error: 'That is not your pen.' };
        if (m === 'UNKNOWN_SPECIES') return { success: false, error: 'Unknown animal.' };
        if (m.startsWith('LEVEL:')) return { success: false, error: `Requires Husbandry level ${m.split(':')[1]}.` };
        if (m.startsWith('WRONG_PEN:')) {
            const [, penType, sp] = m.split(':');
            return {
                success: false,
                error: penType === 'coop'
                    ? `A ${sp.toLowerCase()} belongs in a coop.`
                    : `A ${sp.toLowerCase()} needs a paddock.`,
            };
        }
        if (m.startsWith('PEN_TAKEN:')) return { success: false, error: `That pen is given over to ${m.slice('PEN_TAKEN:'.length)}.` };
        if (m === 'PEN_FULL') return { success: false, error: 'That pen is full.' };
        if (m.startsWith('NO_BABY:')) return { success: false, error: `You have no ${m.slice('NO_BABY:'.length)}.` };
        if (m === 'SHORT_MATERIALS') return { success: false, error: 'You no longer have that animal.' };
        logger.error(`placeAnimal error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

export async function renameAnimal(playerId: number, animalId: number, name: string): Promise<HusbandryActionResult> {
    const clean = (name ?? '').trim().slice(0, 40);
    if (clean.length < 1) return { success: false, error: 'That name is too short.' };
    if (!/^[A-Za-z0-9 '\-]+$/.test(clean)) return { success: false, error: 'Names may use letters, numbers, spaces, apostrophes, and hyphens.' };

    const animal = await db('player_animals').where({ id: animalId, player_id: playerId }).first();
    if (!animal) return { success: false, error: 'That is not your animal.' };

    await db('player_animals').where({ id: animal.id }).update({ name: clean });
    return { success: true, message: `Renamed to ${clean}.` };
}

// ── feed ────────────────────────────────────────────────────────────────────
export async function startFeed(playerId: number, penId: number, feedRaw?: unknown): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    await settleWards(playerId);
    const pen = await ownedPen(playerId, penId);
    if (!pen) return { ok: false, error: 'That is not your pen.' };
    if (!pen.species_id) return { ok: false, error: 'There is nothing in that pen to feed.' };
    if (!(await equippedTool(playerId, 'pail'))) return { ok: false, error: 'You need a Feed Pail equipped to carry feed.' };

    const animals = await db('player_animals').where({ pen_id: pen.id });
    if (!animals.length) return { ok: false, error: 'There is nothing in that pen to feed.' };

    // A fed pen cannot be fed again. Topping up early would let a player stack
    // fed time indefinitely and take the feeding XP every time they did it.
    if (pen.fed_until && new Date(pen.fed_until).getTime() > Date.now()) {
        return { ok: false, error: 'They have been fed. They will want more when the trough runs dry.' };
    }

    const species = await db('animal_species').where({ id: pen.species_id }).first();
    const options = await feedsFor(db, species);
    const wanted = typeof feedRaw === 'string' && feedRaw.trim() ? feedRaw.trim() : null;
    const pick = await pickFeed(options, animals.length, (n) => inventoryQty(playerId, n), wanted);
    if (pick.refused) return { ok: false, error: pick.refused };
    if (!pick.feed) {
        const m = pick.short!;
        return {
            ok: false,
            error: wanted || options.length === 1
                ? `You need ${m.need}x ${m.itemName} to feed them all (you have ${m.have}).`
                : `You have not enough of anything they eat for them all: ${feedNames(options)}.`,
        };
    }
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const seconds = Math.max(5, animals.length * FEED_SECONDS_PER_HEAD);
    // The pen and the feed chosen; resolveFeed re-checks both.
    const started = await startAction(playerId, 'husbandry_feed', seconds, `${penId}|${pick.feed.itemName}`, home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveFeed(playerId: number, penIdRaw: string | null): Promise<HusbandryActionResult> {
    await settleWards(playerId);
    try {
        let xp = 0;
        let head = 0;

        await db.transaction(async (trx) => {
            // "pen|feed" since 2026-11-19; a bare pen id from before takes the cheapest held.
            const [penPart, feedPart] = String(penIdRaw ?? '').split('|');
            const pen = await ownedPen(playerId, penPart ? parseInt(penPart) : 0, trx);
            if (!pen || !pen.species_id) throw new Error('EMPTY_PEN');
            await trx('player_pens').where({ id: pen.id }).forUpdate().first();

            const animals = await accrueAllInPen(pen, trx);
            if (!animals.length) throw new Error('EMPTY_PEN');
            head = animals.length;

            if (pen.fed_until && new Date(pen.fed_until).getTime() > Date.now()) {
                throw new Error('ALREADY_FED');
            }

            const species = await trx('animal_species').where({ id: pen.species_id }).first();
            const options = await feedsFor(trx, species);
            const pick = await pickFeed(options, animals.length, (n) => inventoryQty(playerId, n, trx), feedPart || null);
            if (!pick.feed) throw new Error(`SHORT_FEED:${pick.short?.itemName ?? feedPart ?? species.feed_item_name}`);
            const cost = [{ itemName: pick.feed.itemName, qty: pick.feed.qty * animals.length }];
            await consumeMaterials(playerId, cost, trx);

            // Always from NOW: the pen is empty by the time we get here, and
            // leaving it empty for a week costs the week rather than banking it.
            const now = Date.now();
            await trx('player_pens').where({ id: pen.id }).update({
                fed_until: new Date(now + FED_SECONDS * 1000),
            });
            await trx('player_animals').where({ pen_id: pen.id }).update({ accrued_at: new Date(now) });

            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            xp = activeXpForSeconds(lvl, Math.max(5, animals.length * FEED_SECONDS_PER_HEAD));
            await awardXp(playerId, 'Husbandry', xp, trx);
            afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'feed', species.name, 1));
        });

        await incrementStats(playerId, { total_actions_completed: 1});
        return {
            success: true, xp, skillName: 'Husbandry',
            message: `You tip out the feed and top up the water. ${head === 1 ? 'It eats' : 'They eat'} like nothing else is coming.`,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'EMPTY_PEN') return { success: false, error: 'There is nothing in that pen to feed.' };
        if (m === 'ALREADY_FED') return { success: false, error: 'They have been fed already.' };
        if (m.startsWith('SHORT_FEED:')) return { success: false, error: `You no longer have enough ${m.slice('SHORT_FEED:'.length)}.` };
        if (m === 'SHORT_MATERIALS') return { success: false, error: 'You no longer have enough feed.' };
        logger.error(`resolveFeed error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── feed / muck every pen at once ───────────────────────────────────────────
// A farm at capacity is twelve pens, and walking twelve troughs one button at a
// time is bookkeeping rather than husbandry. Both round actions work through the
// pens in order and stop when the sack runs out, rather than refusing outright:
// feeding four of six pens is a better outcome than feeding none because the
// fifth was short.

/** Pens with animals that are actually hungry, in slot order. */
async function pensNeedingFeed(playerId: number, x: Ex = db) {
    const { property } = await playerProperty(playerId, x);
    if (!property) return [];
    const pens = await x('player_pens')
        .where({ property_id: property.id })
        .whereNotNull('species_id')
        .orderBy('slot_index', 'asc');
    const now = Date.now();
    const out = [];
    for (const pen of pens) {
        // Hives are never in a feed round: they feed themselves.
        if (isApiary(pen.pen_type)) continue;
        if (pen.fed_until && new Date(pen.fed_until).getTime() > now) continue;
        const head = await x('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first();
        if (Number(head?.c ?? 0) > 0) out.push(pen);
    }
    return out;
}

/** Pens with animals whose bedding is actually due, in slot order. */
async function pensNeedingMuck(playerId: number, x: Ex = db) {
    const { property } = await playerProperty(playerId, x);
    if (!property) return [];
    const pens = await x('player_pens')
        .where({ property_id: property.id })
        .orderBy('slot_index', 'asc');
    const now = Date.now();
    const out = [];
    for (const pen of pens) {
        // Same as the feed round: bees do not foul their own hive, and an
        // apiary's muck_due_at is never set, so it would be permanently due.
        if (isApiary(pen.pen_type)) continue;
        if (pen.muck_due_at && new Date(pen.muck_due_at).getTime() > now) continue;
        const head = await x('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first();
        if (Number(head?.c ?? 0) > 0) out.push(pen);
    }
    return out;
}

/**
 * What a full round would cost, summed across the pens that need it. Feed is per
 * species (a cow eats 2, a chicken 1), bedding is a flat rate per head.
 */
async function roundCost(
    pens: any[], kind: 'feed' | 'muck', x: Ex = db,
): Promise<{ cost: { itemName: string; qty: number }[]; head: number }> {
    const totals = new Map<string, number>();
    let head = 0;

    for (const pen of pens) {
        const c = await x('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first();
        const n = Number(c?.c ?? 0);
        if (n < 1) continue;
        head += n;

        if (kind === 'muck') {
            totals.set(BEDDING.itemName, (totals.get(BEDDING.itemName) ?? 0) + BEDDING.perHead * n);
            continue;
        }
        const species = await x('animal_species').where({ id: pen.species_id }).first();
        if (!species) continue;
        // A species that feeds itself has a NULL feed item on purpose. Letting
        // that into the totals map produces a cost line for "null", which the
        // material check cannot look up and the UI renders as the word null.
        if (!species.feed_item_name || species.feed_qty < 1) continue;
        totals.set(species.feed_item_name, (totals.get(species.feed_item_name) ?? 0) + species.feed_qty * n);
    }

    return { cost: [...totals].map(([itemName, qty]) => ({ itemName, qty })), head };
}

// Round actions take EXACTLY as long as doing the same pens one at a time.
//
// The first version was sub-linear, copying Collect All, and it was wrong on two
// counts. A round of six head came out at 18s while a single pen of three took
// 24s, so doing more work finished sooner. And since XP is band x seconds, the
// time discount quietly charged the player XP for the convenience: the same
// chores paid less because they used the better button.
//
// Collect All can afford a discount because its yield is fixed by what the
// animals produced. Feeding and mucking scale with the work, so the honest model
// is no discount at all. The button saves clicks, not labour, and a full round
// earns precisely what the individual rounds would have.
/**
 * A full feeding round, pen by pen: each takes the cheapest feed still in the
 * pack once the pens before it have eaten, as resolveFeedAll does. What it
 * would take (for the button), and a refusal if some pen would go without.
 */
async function planFeedRound(playerId: number, pens: any[], x: Ex = db): Promise<{
    ok: boolean; error?: string; cost: { itemName: string; qty: number }[]; head: number
}> {
    const held = new Map<string, number>();
    const left = async (n: string) => {
        if (!held.has(n)) held.set(n, await inventoryQty(playerId, n, x));
        return held.get(n)!;
    };
    const totals = new Map<string, number>();
    let head = 0;
    for (const pen of pens) {
        const c = await x('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first();
        const n = Number(c?.c ?? 0);
        if (n < 1) continue;
        const species = await x('animal_species').where({ id: pen.species_id }).first();
        const options = await feedsFor(x, species);
        if (!options.length) continue;
        const pick = await pickFeed(options, n, left, null, pen.feed_choice);
        if (!pick.feed) {
            const m = pick.short!;
            return {
                ok: false, cost: [...totals].map(([itemName, qty]) => ({ itemName, qty })), head,
                error: options.length === 1
                    ? `A full round needs ${m.need}x ${m.itemName} (you have ${m.have}).`
                    : `A full round needs more feed: the ${species.name.toLowerCase()}s eat ${feedNames(options)}.`,
            };
        }
        held.set(pick.feed.itemName, (await left(pick.feed.itemName)) - pick.feed.qty * n);
        totals.set(pick.feed.itemName, (totals.get(pick.feed.itemName) ?? 0) + pick.feed.qty * n);
        head += n;
    }
    return { ok: true, cost: [...totals].map(([itemName, qty]) => ({ itemName, qty })), head };
}

function feedRoundSeconds(head: number): number {
    return Math.max(5, head * FEED_SECONDS_PER_HEAD);
}

function muckRoundSeconds(pens: number): number {
    // Single-pen mucking is a flat cost regardless of head count, so a round is
    // simply that cost per pen.
    return Math.max(5, pens * MUCK_SECONDS);
}

export async function startFeedAll(playerId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    await settleWards(playerId);
    if (!(await equippedTool(playerId, 'pail'))) {
        return { ok: false, error: 'You need a Feed Pail equipped to carry feed.' };
    }
    const pens = await pensNeedingFeed(playerId);
    if (!pens.length) return { ok: false, error: 'Every pen has been fed.' };

    // Check the whole round up front. The resolve loop still stops gracefully if
    // stock changes in the meantime, but nobody should sit through a timer only
    // to be told they had no grain when they pressed the button.
    const plan = await planFeedRound(playerId, pens);
    if (!plan.ok) return { ok: false, error: plan.error };
    const head = plan.head;
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const seconds = feedRoundSeconds(head);
    const started = await startAction(playerId, 'husbandry_feed_all', seconds, null, home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveFeedAll(playerId: number): Promise<HusbandryActionResult> {
    await settleWards(playerId);
    try {
        let xp = 0;
        let fedPens = 0;
        let fedHead = 0;
        let ranShort = false;
        let shortItem = '';

        await db.transaction(async (trx) => {
            const pens = await pensNeedingFeed(playerId, trx);
            if (!pens.length) throw new Error('ALL_FED');

            const now = Date.now();
            for (const pen of pens) {
                const animals = await accrueAllInPen(pen, trx);
                if (!animals.length) continue;

                const species = await trx('animal_species').where({ id: pen.species_id }).first();
                // The cheapest feed the pack still holds enough of, pen by pen.
                const pick = await pickFeed(await feedsFor(trx, species), animals.length, (n) => inventoryQty(playerId, n, trx), null, pen.feed_choice);
                if (!pick.feed) {
                    // Out of feed: stop here and keep what has been done.
                    ranShort = true;
                    shortItem = pick.short?.itemName ?? species.feed_item_name ?? 'feed';
                    break;
                }
                const cost = [{ itemName: pick.feed.itemName, qty: pick.feed.qty * animals.length }];
                await consumeMaterials(playerId, cost, trx);

                await trx('player_pens').where({ id: pen.id }).update({
                    fed_until: new Date(now + FED_SECONDS * 1000),
                });
                await trx('player_animals').where({ pen_id: pen.id }).update({ accrued_at: new Date(now) });

                fedPens++;
                fedHead += animals.length;
                afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'feed', species.name, 1));
            }

            if (!fedPens) throw new Error(`NO_FEED:${shortItem}`);

            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            // Priced on what was actually fed, so a round that ran short pays for
            // the pens it reached and no more.
            xp = activeXpForSeconds(lvl, feedRoundSeconds(fedHead));
            await awardXp(playerId, 'Husbandry', xp, trx, { units: fedPens });
        });

        await incrementStats(playerId, { total_actions_completed: 1});
        return {
            success: true, xp, skillName: 'Husbandry',
            message: ranShort
                ? `You get round ${fedPens} ${fedPens === 1 ? 'pen' : 'pens'} before the ${shortItem.toLowerCase()} runs out. The rest go hungry.`
                : `You work along the troughs. ${fedHead} fed, ${fedPens} ${fedPens === 1 ? 'pen' : 'pens'}, nothing left wanting.`,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'ALL_FED') return { success: false, error: 'Every pen has been fed.' };
        if (m.startsWith('NO_FEED:')) {
            const item = m.slice('NO_FEED:'.length);
            return { success: false, error: item ? `You have no ${item} to feed with.` : 'You have nothing to feed them with.' };
        }
        logger.error(`resolveFeedAll error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

export async function startMuckAll(playerId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    await settleWards(playerId);
    if (!(await equippedTool(playerId, 'fork'))) {
        return { ok: false, error: 'You need a Mucking Fork equipped.' };
    }
    const pens = await pensNeedingMuck(playerId);
    if (!pens.length) return { ok: false, error: 'No pen needs mucking out yet.' };

    const { cost, head } = await roundCost(pens, 'muck');
    const matCheck = await hasMaterials(playerId, cost);
    if (!matCheck.ok) {
        const m = matCheck.missing[0];
        return { ok: false, error: `A full round needs ${m.need}x ${m.itemName} (you have ${m.have}).` };
    }
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const seconds = muckRoundSeconds(pens.length);
    const started = await startAction(playerId, 'husbandry_muck_all', seconds, null, home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveMuckAll(playerId: number): Promise<HusbandryActionResult> {
    await settleWards(playerId);
    try {
        let xp = 0;
        let muckedPens = 0;
        let manure = 0;
        let ranShort = false;

        await db.transaction(async (trx) => {
            const pens = await pensNeedingMuck(playerId, trx);
            if (!pens.length) throw new Error('ALL_CLEAN');

            const now = Date.now();
            for (const pen of pens) {
                const animals = await accrueAllInPen(pen, trx);
                if (!animals.length) continue;

                const bedding = [{ itemName: BEDDING.itemName, qty: BEDDING.perHead * animals.length }];
                const beddingCheck = await hasMaterials(playerId, bedding, trx);
                if (!beddingCheck.ok) {
                    ranShort = true;
                    break;
                }
                await consumeMaterials(playerId, bedding, trx);

                manure += animals.length;
                await trx('player_pens').where({ id: pen.id }).update({
                    muck_due_at: new Date(now + MUCK_INTERVAL * 1000),
                });
                await trx('player_animals').where({ pen_id: pen.id }).update({ accrued_at: new Date(now) });

                muckedPens++;
            }

            if (!muckedPens) throw new Error('NO_BEDDING');

            await giveItem(playerId, 'Manure', manure, trx);

            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            xp = activeXpForSeconds(lvl, muckRoundSeconds(muckedPens));
            await awardXp(playerId, 'Husbandry', xp, trx, { units: muckedPens });
            afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'muck', 'Pen', muckedPens));
        });

        await incrementStats(playerId, { total_actions_completed: 1, total_pens_mucked: 1});
        return {
            success: true, xp, skillName: 'Husbandry',
            itemName: 'Manure', quantity: manure,
            drops: [{ name: 'Manure', quantity: manure }],
            message: ranShort
                ? `You clear ${muckedPens} ${muckedPens === 1 ? 'pen' : 'pens'} before the straw runs out.`
                : `You fork out every pen and lay fresh straw throughout. ${muckedPens} done.`,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'ALL_CLEAN') return { success: false, error: 'No pen needs mucking out yet.' };
        if (m === 'NO_BEDDING') return { success: false, error: `You have no ${BEDDING.itemName} for fresh bedding.` };
        logger.error(`resolveMuckAll error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── muck ────────────────────────────────────────────────────────────────────
export async function startMuck(playerId: number, penId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    await settleWards(playerId);
    const pen = await ownedPen(playerId, penId);
    if (!pen) return { ok: false, error: 'That is not your pen.' };
    if (isApiary(pen.pen_type)) return { ok: false, error: 'Bees keep their own hive clean. It never needs mucking.' };
    if (!(await equippedTool(playerId, 'fork'))) return { ok: false, error: 'You need a Mucking Fork equipped.' };

    const head = await db('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first();
    const headCount = Number(head?.c ?? 0);
    if (headCount < 1) return { ok: false, error: 'An empty pen needs no mucking.' };

    // Only when it is actually due. Without this a player could muck on repeat
    // for unlimited manure and XP off a single pen.
    if (pen.muck_due_at && new Date(pen.muck_due_at).getTime() > Date.now()) {
        return { ok: false, error: 'The bedding is still clean. Leave it a while.' };
    }

    const bedding = [{ itemName: BEDDING.itemName, qty: BEDDING.perHead * headCount }];
    const beddingCheck = await hasMaterials(playerId, bedding);
    if (!beddingCheck.ok) {
        const m = beddingCheck.missing[0];
        return { ok: false, error: `You need ${m.need}x ${m.itemName} for fresh bedding (you have ${m.have}).` };
    }

    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const started = await startAction(playerId, 'husbandry_muck', MUCK_SECONDS, String(penId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveMuck(playerId: number, penIdRaw: string | null): Promise<HusbandryActionResult> {
    await settleWards(playerId);
    try {
        let xp = 0;
        let qty = 0;

        await db.transaction(async (trx) => {
            const pen = await ownedPen(playerId, penIdRaw ? parseInt(penIdRaw) : 0, trx);
            if (!pen) throw new Error('NOT_YOURS');
            if (isApiary(pen.pen_type)) throw new Error('APIARY');
            await trx('player_pens').where({ id: pen.id }).forUpdate().first();

            const animals = await accrueAllInPen(pen, trx);
            if (!animals.length) throw new Error('EMPTY_PEN');

            if (pen.muck_due_at && new Date(pen.muck_due_at).getTime() > Date.now()) {
                throw new Error('NOT_DUE');
            }

            // Straw in, manure out — both scale with the stock standing in there.
            // This is manure's only faucet; farm_manure has been consuming
            // something nothing in the game produced.
            const bedding = [{ itemName: BEDDING.itemName, qty: BEDDING.perHead * animals.length }];
            const beddingCheck = await hasMaterials(playerId, bedding, trx);
            if (!beddingCheck.ok) throw new Error(`NO_BEDDING:${BEDDING.itemName}`);
            await consumeMaterials(playerId, bedding, trx);

            qty = Math.max(1, animals.length);
            await giveItem(playerId, 'Manure', qty, trx);

            const now = Date.now();
            await trx('player_pens').where({ id: pen.id }).update({
                muck_due_at: new Date(now + MUCK_INTERVAL * 1000),
            });
            // An overdue pen was contributing nothing; restart its clocks now.
            await trx('player_animals').where({ pen_id: pen.id }).update({ accrued_at: new Date(now) });

            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            xp = activeXpForSeconds(lvl, MUCK_SECONDS);
            await awardXp(playerId, 'Husbandry', xp, trx);
            afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'muck', 'Pen', 1));
        });

        await incrementStats(playerId, { total_actions_completed: 1, total_pens_mucked: 1});
        return {
            success: true, xp, skillName: 'Husbandry',
            itemName: 'Manure', quantity: qty,
            message: 'You fork out the soiled bedding and lay fresh straw. The pen smells of nothing much, which is the best it ever smells.',
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'NOT_YOURS') return { success: false, error: 'That is not your pen.' };
        if (m === 'EMPTY_PEN') return { success: false, error: 'An empty pen needs no mucking.' };
        if (m === 'NOT_DUE') return { success: false, error: 'The bedding is still clean.' };
        if (m === 'APIARY') return { success: false, error: 'Bees keep their own hive clean. It never needs mucking.' };
        if (m.startsWith('NO_BEDDING:')) return { success: false, error: `You no longer have enough ${m.slice('NO_BEDDING:'.length)}.` };
        logger.error(`resolveMuck error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── flowers in the apiary ───────────────────────────────────────────────────
//
// Instant, like equipping. There is no timer and no XP: setting a pot of
// lavender beside a hive is not a feat of husbandry, it is the upkeep that
// replaces the feed bees do not eat.

export async function addPenFlower(
    playerId: number,
    penId: number,
    itemName: string,
): Promise<{ ok: boolean; error?: string }> {
    try {
        const pen = await ownedPen(playerId, penId);
        if (!pen) return { ok: false, error: 'That is not your pen.' };
        if (pen.pen_type !== 'apiary') return { ok: false, error: 'Only an apiary wants flowers.' };

        const item = await db('items').where({ name: itemName }).first();
        if (!item) return { ok: false, error: 'Unknown item.' };
        if (item.subtype !== 'flower') return { ok: false, error: `A ${itemName.toLowerCase()} is not a flower.` };

        await db.transaction(async (trx) => {
            const used = await trx('pen_flowers').where({ pen_id: penId }).forUpdate();
            if (used.length >= APIARY_FLOWER_SLOTS) throw new Error('FULL');

            const taken = await removeItemFromInventoryWithin(trx, playerId, item.id, 1);
            if (!taken) throw new Error('NONE');

            const usedIndexes = new Set(used.map((u: any) => u.slot_index));
            let index = 0;
            while (usedIndexes.has(index)) index++;

            await trx('pen_flowers').insert({ pen_id: penId, slot_index: index, item_name: itemName });
        });

        notifyInventoryChanged(playerId);
        return { ok: true };
    } catch (err: any) {
        const m = String(err?.message ?? err);
        if (m === 'FULL') return { ok: false, error: 'That apiary has all the flowers it can hold.' };
        if (m === 'NONE') return { ok: false, error: `You have no ${itemName.toLowerCase()}.` };
        logger.error(`addPenFlower error: ${err}`);
        return { ok: false, error: SERVER_ERROR };
    }
}

/** Flowers come back whole. Nothing is consumed by standing in a pot. */
export async function removePenFlower(
    playerId: number,
    penId: number,
    slotIndex: number,
): Promise<{ ok: boolean; error?: string }> {
    try {
        const pen = await ownedPen(playerId, penId);
        if (!pen) return { ok: false, error: 'That is not your pen.' };

        await db.transaction(async (trx) => {
            const row = await trx('pen_flowers')
                .where({ pen_id: penId, slot_index: slotIndex }).forUpdate().first();
            if (!row) throw new Error('EMPTY');

            const item = await trx('items').where({ name: row.item_name }).first();
            if (!item) throw new Error('EMPTY');

            await trx('pen_flowers').where({ id: row.id }).delete();
            await addItemToInventoryWithin(trx, playerId, item.id, 1);
        });

        notifyInventoryChanged(playerId);
        return { ok: true };
    } catch (err: any) {
        const m = String(err?.message ?? err);
        if (m === 'EMPTY') return { ok: false, error: 'There is nothing in that spot.' };
        logger.error(`removePenFlower error: ${err}`);
        return { ok: false, error: SERVER_ERROR };
    }
}

// ── collect (eggs, milk, truffles) ──────────────────────────────────────────
export async function startCollect(playerId: number, animalId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const animal = await db('player_animals').where({ id: animalId, player_id: playerId }).first();
    if (!animal) return { ok: false, error: 'That is not your animal.' };

    const pen = await db('player_pens').where({ id: animal.pen_id }).first();
    const species = withPenContext(
        await db('animal_species').where({ id: animal.species_id }).first(),
        pen,
        pen?.pen_type === 'apiary' ? await penFlowerCount(pen.id) : 0,
    );
    if (!species?.product_item_name) return { ok: false, error: 'There is nothing to collect from it.' };

    const fresh = await accrue(animal, pen);
    const stage = stageOf(fresh, species);
    if (stage === 'juvenile') return { ok: false, error: `${fresh.name} is not grown yet.` };
    if (!productReady(fresh, species, stage)) return { ok: false, error: `${fresh.name} has nothing for you yet.` };

    // Milking wants the pail; eggs and truffles are gathered by hand.
    if (species.product_item_name === 'Milk' && !(await equippedTool(playerId, 'pail'))) {
        return { ok: false, error: 'You need a Feed Pail equipped to milk.' };
    }

    // You milk INTO the pail, but it has to end up in something.
    if (isLiquid(species.product_item_name)
        && !(await canFill(playerId, species.product_item_name, species.product_qty))) {
        return { ok: false, error: 'You have nowhere to put it — you need an empty Lanai Bucket.' };
    }
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const started = await startAction(playerId, 'husbandry_collect', COLLECT_SECONDS, String(animalId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveCollect(playerId: number, animalIdRaw: string | null): Promise<HusbandryActionResult> {
    try {
        let xp = 0;
        let found = false;
        let qty = 0;
        let productItem = '';
        let animalName = '';
        let stage = 'adult';
        // Hoisted out of the transaction: the messages are built after it closes.
        let collectText: string | null = null;
        let emptyText: string | null = null;
        let elderNote: string | null = null;

        await db.transaction(async (trx) => {
            const animal = await trx('player_animals')
                .where({ id: animalIdRaw ? parseInt(animalIdRaw) : 0, player_id: playerId })
                .forUpdate().first();
            if (!animal) throw new Error('NOT_YOURS');

            const pen = await trx('player_pens').where({ id: animal.pen_id }).first();
            const species = await trx('animal_species').where({ id: animal.species_id }).first();
            if (!species?.product_item_name) throw new Error('NO_PRODUCT');
            collectText = species.collect_text ?? null;
            emptyText = species.collect_empty_text ?? null;
            elderNote = species.elder_note ?? null;

            const fresh = await accrue(animal, pen, Date.now(), trx);
            stage = stageOf(fresh, species);
            animalName = fresh.name;
            if (!productReady(fresh, species, stage)) throw new Error(`NOT_READY:${fresh.name}`);

            // Take the whole backlog at once. The clock keeps its remainder unless
            // the animal was at its cap, in which case the surplus is lost.
            const units = productUnits(fresh, species, stage);
            await trx('player_animals').where({ id: fresh.id }).update({
                product_seconds_accrued: accruedAfterCollect(fresh, species, stage, units),
            });

            // Each held unit rolls separately, so a sow's truffles stay finds
            // rather than becoming a guaranteed batch.
            let hits = 0;
            for (let i = 0; i < units; i++) {
                if (Math.random() * 100 < Number(species.product_chance)) hits++;
            }


            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            const activeXp = activeXpForSeconds(lvl, COLLECT_SECONDS);
            found = hits > 0;

            if (!found) {
                xp = activeXp;
                await awardXp(playerId, 'Husbandry', xp, trx);
                return;
            }

            productItem = species.product_item_name;
            qty = hits * species.product_qty;
            if (isLiquid(productItem)) {
                // Pours into buckets; comes up short only if empties ran out.
                qty = await addLiquid(playerId, productItem, qty, trx);
                if (qty < 1) throw new Error('NO_ROOM');
            } else {
                await giveItem(playerId, productItem, qty, trx);
            }
            const collectLvl = await skillLevel(playerId, 'Husbandry', trx);
            // The produce's XP shared by the pen's place (lib/holdingShare.ts); the work in full.
            xp = Math.round(taperedXp(collectLvl, species, 'xp_product') * hits * (pen ? await penShare(trx, pen, collectLvl) : 1))
                + activeXp;
            await awardXp(playerId, 'Husbandry', xp, trx);
            afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'collect', productItem, qty));
        });

        await incrementStats(playerId, { total_actions_completed: 1, total_animal_products: 1});

        // Text comes off the species row. It used to be a ternary on the
        // product name that fell through to the pig's line, so bees collected
        // honey by "rooting at the earth for something dark and knuckled".
        const fill = (t: string) => t.replace(/\{name\}/g, animalName);

        if (!found) {
            return {
                success: true, xp, skillName: 'Husbandry',
                message: fill(emptyText ?? '{name} has nothing to give today.'),
            };
        }

        const verb = fill(collectText ?? 'You collect what {name} has produced.');
        const note = stage === 'elder' && elderNote ? ' ' + fill(elderNote) : '';

        return {
            success: true, xp, skillName: 'Husbandry',
            itemName: productItem, quantity: qty,
            message: verb + note,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'NOT_YOURS') return { success: false, error: 'That is not your animal.' };
        if (m === 'NO_PRODUCT') return { success: false, error: 'There is nothing to collect from it.' };
        if (m.startsWith('NOT_READY:')) return { success: false, error: `${m.slice('NOT_READY:'.length)} has nothing for you yet.` };
        if (m === 'NO_ROOM') return { success: false, error: 'You have nowhere to put it — you need an empty Lanai Bucket.' };
        logger.error(`resolveCollect error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── collect all (whole pen) ─────────────────────────────────────────────────
// Six hens, six buttons, six timers is not husbandry, it is data entry. One
// action walks the pen and clears everything ready in it.

export async function startCollectAll(playerId: number, penId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const plan = await collectAllPlan(playerId, penId);
    if (!plan.ok) return plan;
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const started = await startAction(playerId, 'husbandry_collect_all', plan.seconds, String(penId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

/**
 * Gather from every pen with something ready, one pen after another (forum,
 * 2026-11-11). Each pen takes exactly what gathering it on its own takes; the
 * chain only saves the clicks, and stopping part-way keeps what is gathered.
 * Pens that cannot be gathered (no pail for the cows, no bucket for the milk)
 * are left out, and named, rather than stopping the chain.
 */
export async function startGatherAllPens(playerId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number; skipped?: string[] }> {
    const { home, property } = await playerProperty(playerId);
    if (!home || !property) return { ok: false, error: 'You have no farmstead here.' };
    const here = await db('players').where({ id: playerId }).first('current_location_id');
    if (Number(here?.current_location_id) !== Number(home.id)) return { ok: false, error: 'You must be at your farmstead to gather.' };

    const pens = await db('player_pens').where({ property_id: property.id }).whereNotNull('species_id').orderBy('slot_index', 'asc');
    const ready: { id: number; seconds: number }[] = [];
    const skipped: string[] = [];
    for (const pen of pens) {
        const plan = await collectAllPlan(playerId, pen.id);
        if (plan.ok) ready.push({ id: pen.id, seconds: plan.seconds });
        else if (!/^(Nothing is ready yet|There is nothing)/.test(plan.error)) skipped.push(plan.error);
    }
    if (!ready.length) return { ok: false, error: skipped[0] ?? 'Nothing is ready yet.' };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const started = await startAction(playerId, 'husbandry_collect_all', ready[0].seconds, ready.map(p => p.id).join(','), home.id);
    return { ok: true, timerSeconds: started, skipped };
}

/** Whether one pen can be gathered from now, and how long it takes. */
async function collectAllPlan(playerId: number, penId: number): Promise<{ ok: true; seconds: number } | { ok: false; error: string }> {
    const pen = await ownedPen(playerId, penId);
    if (!pen || !pen.species_id) return { ok: false, error: 'There is nothing in that pen.' };

    const species = withPenContext(
        await db('animal_species').where({ id: pen.species_id }).first(),
        pen,
        pen.pen_type === 'apiary' ? await penFlowerCount(pen.id) : 0,
    );
    if (!species?.product_item_name) return { ok: false, error: 'There is nothing to collect from them.' };

    const animals = await accrueAllInPen(pen);
    let units = 0;
    for (const a of animals) units += productUnits(a, species, stageOf(a, species));
    if (units < 1) return { ok: false, error: 'Nothing is ready yet.' };

    if (species.product_item_name === 'Milk' && !(await equippedTool(playerId, 'pail'))) {
        return { ok: false, error: 'You need a Feed Pail equipped to milk.' };
    }
    if (isLiquid(species.product_item_name)
        && !(await canFill(playerId, species.product_item_name, species.product_qty))) {
        return { ok: false, error: 'You have nowhere to put it — you need an empty Lanai Bucket.' };
    }
    return { ok: true, seconds: collectAllSeconds(units) };
}

/**
 * One pen of a gather: gather the first pen on the list exactly as gathering
 * it alone does, then name the next pen that can still be gathered.
 */
export async function resolveGatherStep(playerId: number, penIdsRaw: string | null): Promise<{
    result: Awaited<ReturnType<typeof resolveCollectAll>>
    next: { seconds: number; actionData: string } | null
}> {
    const ids = (penIdsRaw || '').split(',').map(s => parseInt(s)).filter(n => n > 0);
    const first = ids.shift();
    const result = await resolveCollectAll(playerId, first ? String(first) : null);
    if (!result.success) return { result, next: null };
    // Every pen is looked at again after each one, not only those the chain
    // began with (forum, 2026-12-02): a cow paddock left out for want of a
    // pail joins the round as soon as the pail is in hand. A pen just gathered
    // has nothing ready, so it does not come round again.
    const { property } = await playerProperty(playerId);
    const pens = property
        ? await db('player_pens').where({ property_id: property.id }).whereNotNull('species_id').orderBy('slot_index', 'asc').select('id')
        : [];
    const waiting: { id: number; seconds: number }[] = [];
    for (const pen of pens) {
        if (pen.id === first) continue;
        const plan = await collectAllPlan(playerId, pen.id);
        if (plan.ok) waiting.push({ id: pen.id, seconds: plan.seconds });
    }
    if (!waiting.length) return { result, next: null };
    result.message = `${result.message ? `${result.message} ` : ''}${waiting.length} pen${waiting.length === 1 ? '' : 's'} still to gather.`;
    return { result, next: { seconds: await buffedSeconds(playerId, 'Husbandry', waiting[0].seconds), actionData: waiting.map(p => p.id).join(',') } };
}

/** Scales with the work, but sub-linearly — a full pen should beat six singles. */
function collectAllSeconds(units: number): number {
    return Math.max(COLLECT_SECONDS, Math.round(COLLECT_SECONDS * 0.6 * Math.max(1, units) ** 0.7));
}

export async function resolveCollectAll(playerId: number, penIdRaw: string | null): Promise<HusbandryActionResult> {
    try {
        let xp = 0;
        let qty = 0;
        let productItem = '';
        let animalsWorked = 0;

        await db.transaction(async (trx) => {
            const pen = await ownedPen(playerId, penIdRaw ? parseInt(penIdRaw) : 0, trx);
            if (!pen || !pen.species_id) throw new Error('EMPTY_PEN');
            await trx('player_pens').where({ id: pen.id }).forUpdate().first();

            const species = await trx('animal_species').where({ id: pen.species_id }).first();
            if (!species?.product_item_name) throw new Error('NO_PRODUCT');
            productItem = species.product_item_name;

            const animals = await accrueAllInPen(pen, trx);
            const liquid = isLiquid(productItem);
            let totalUnits = 0;
            let hits = 0;

            for (const a of animals) {
                const stage = stageOf(a, species);
                const units = productUnits(a, species, stage);
                if (units < 1) continue;
                animalsWorked++;
                totalUnits += units;

                // Unit by unit: each rolls separately so truffles stay finds, and
                // we stop the moment the player runs out of room. Units not
                // reached stay on the animal rather than evaporating.
                let taken = 0;
                for (let i = 0; i < units; i++) {
                    taken++;
                    if (Math.random() * 100 < Number(species.product_chance)) hits++;
                }

                await trx('player_animals').where({ id: a.id }).update({
                    product_seconds_accrued: accruedAfterCollect(a, species, stage, taken),
                });
            }

            if (totalUnits < 1) throw new Error('NOT_READY');

            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            // The produce's XP shared by the pen's place (lib/holdingShare.ts); the work in full.
            xp = Math.round(taperedXp(lvl, species, 'xp_product') * hits * await penShare(trx, pen, lvl))
                + activeXpForSeconds(lvl, collectAllSeconds(totalUnits));

            if (hits > 0) {
                qty = hits * species.product_qty;
                if (liquid) {
                    // Short only when the empties ran out mid-pen; whatever fit
                    // is kept, and the rest of the milk is spilt rather than
                    // silently banked.
                    qty = await addLiquid(playerId, productItem, qty, trx);
                } else {
                    await giveItem(playerId, productItem, qty, trx);
                }
                if (qty > 0) afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'collect', productItem, qty));
            }
            await awardXp(playerId, 'Husbandry', xp, trx, { units: animalsWorked });
        });

        await incrementStats(playerId, { total_actions_completed: 1, total_animal_products: 1});

        if (qty < 1) {
            return {
                success: true, xp, skillName: 'Husbandry',
                message: 'You go along the pen and come away with nothing worth carrying.',
            };
        }
        return {
            success: true, xp, skillName: 'Husbandry',
            itemName: productItem, quantity: qty,
            message: `You work along the pen and come away with ${qty} ${productItem.toLowerCase()} from ${animalsWorked} of them.`,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'EMPTY_PEN') return { success: false, error: 'There is nothing in that pen.' };
        if (m === 'NO_PRODUCT') return { success: false, error: 'There is nothing to collect from them.' };
        if (m === 'NOT_READY') return { success: false, error: 'Nothing is ready yet.' };
        logger.error(`resolveCollectAll error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── slaughter ───────────────────────────────────────────────────────────────
export async function startSlaughter(playerId: number, animalId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const animal = await db('player_animals').where({ id: animalId, player_id: playerId }).first();
    if (!animal) return { ok: false, error: 'That is not your animal.' };

    const pen = await db('player_pens').where({ id: animal.pen_id }).first();
    const species = await db('animal_species').where({ id: animal.species_id }).first();
    if (species.mount_item_name) return { ok: false, error: 'That is a riding animal.' };

    const fresh = await accrue(animal, pen);
    if (stageOf(fresh, species) === 'juvenile') return { ok: false, error: `${fresh.name} is not grown yet.` };
    const knife = await equippedTool(playerId, 'butcher_knife');
    if (!knife) {
        return { ok: false, error: 'You need an Ambren Butchering Knife equipped.' };
    }
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const seconds = Math.round(SLAUGHTER_SECONDS * knifeFactor(knife, species));
    const started = await startAction(playerId, 'husbandry_slaughter', seconds, String(animalId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveSlaughter(playerId: number, animalIdRaw: string | null): Promise<HusbandryActionResult> {
    try {
        let xp = 0;
        let firstItem: string | undefined;
        let firstQty = 0;
        let animalName = '';
        const drops: { name: string; quantity: number }[] = [];

        await db.transaction(async (trx) => {
            const animal = await trx('player_animals')
                .where({ id: animalIdRaw ? parseInt(animalIdRaw) : 0, player_id: playerId })
                .forUpdate().first();
            if (!animal) throw new Error('NOT_YOURS');

            const pen = await trx('player_pens').where({ id: animal.pen_id }).first();
            const species = await trx('animal_species').where({ id: animal.species_id }).first();
            if (species.mount_item_name) throw new Error('IS_MOUNT');

            const fresh = await accrue(animal, pen, Date.now(), trx);
            if (stageOf(fresh, species) === 'juvenile') throw new Error(`JUVENILE:${fresh.name}`);
            animalName = fresh.name;

            // Drops are FULL value at any adult age — a fresh adult butchers out
            // the same as an elder. Only the XP is weighted by life lived.
            const table = JSON.parse(species.slaughter_table || '[]');
            for (const drop of table) {
                if (Math.random() * 100 >= (drop.chance ?? 100)) continue;
                const q = drop.min + Math.floor(Math.random() * (drop.max - drop.min + 1));
                if (q < 1) continue;
                await giveItem(playerId, drop.itemName, q, trx);
                drops.push({ name: drop.itemName, quantity: q });
                if (!firstItem) { firstItem = drop.itemName; firstQty = q; }
            }

            // lifeFraction still applies: an animal taken young is worth less
            // than one that lived its span.
            const fraction = lifeFraction(fresh, species);
            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            const slaughterXp = taperedXp(lvl, species, 'xp_slaughter');
            xp = Math.max(1, Math.round(slaughterXp * fraction))
                + activeXpForSeconds(lvl, SLAUGHTER_SECONDS);

            await trx('player_animals').where({ id: fresh.id }).delete();
            await clearPenIfEmpty(pen, trx);
            await awardXp(playerId, 'Husbandry', xp, trx);
            afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'slaughter', species.name, 1));
        });

        await incrementStats(playerId, { total_actions_completed: 1, total_animals_slaughtered: 1});
        return {
            success: true, xp, skillName: 'Husbandry',
            itemName: firstItem, quantity: firstQty, drops,
            message: `You do the work quickly and cleanly. ${animalName} keeps the household fed a while yet.`,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'NOT_YOURS') return { success: false, error: 'That is not your animal.' };
        if (m === 'IS_MOUNT') return { success: false, error: 'That is a riding animal.' };
        if (m.startsWith('JUVENILE:')) return { success: false, error: `${m.slice('JUVENILE:'.length)} is not grown yet.` };
        logger.error(`resolveSlaughter error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── slaughter all (whole pen) ───────────────────────────────────────────────
// Clearing a pen of elders to start the wheel again should not be six separate
// confirmations. Mounts are skipped: they leave the pen by halter, never by knife.

export async function startSlaughterAll(playerId: number, penId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const pen = await ownedPen(playerId, penId);
    if (!pen || !pen.species_id) return { ok: false, error: 'There is nothing in that pen.' };

    const species = await db('animal_species').where({ id: pen.species_id }).first();
    if (species.mount_item_name) return { ok: false, error: 'Those are riding animals.' };

    const animals = await accrueAllInPen(pen);
    const grown = animals.filter((a) => stageOf(a, species) !== 'juvenile');
    if (!grown.length) return { ok: false, error: 'None of them are grown yet.' };

    const knife = await equippedTool(playerId, 'butcher_knife');
    if (!knife) {
        return { ok: false, error: 'You need an Ambren Butchering Knife equipped.' };
    }
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const seconds = Math.round(slaughterAllSeconds(grown.length) * knifeFactor(knife, species));
    const started = await startAction(playerId, 'husbandry_slaughter_all', seconds, String(penId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

/**
 * A butchering knife above the animal's tier is quicker (Nathan, 2026-11-27):
 * the gathering tools' rule, against the tier of the species' Husbandry level.
 * The XP for the work is unchanged, as for every tool.
 */
function knifeFactor(knife: any, species: any): number {
    return toolTierSpeedFactor(workingTier(knife), tierOfLevel(Number(species?.husbandry_level) || 1))
}

function slaughterAllSeconds(count: number): number {
    return Math.max(SLAUGHTER_SECONDS, Math.round(SLAUGHTER_SECONDS * 0.7 * Math.max(1, count) ** 0.75));
}

export async function resolveSlaughterAll(playerId: number, penIdRaw: string | null): Promise<HusbandryActionResult> {
    try {
        let xp = 0;
        let killed = 0;
        let firstItem: string | undefined;
        let firstQty = 0;
        const drops: { name: string; quantity: number }[] = [];

        await db.transaction(async (trx) => {
            const pen = await ownedPen(playerId, penIdRaw ? parseInt(penIdRaw) : 0, trx);
            if (!pen || !pen.species_id) throw new Error('EMPTY_PEN');
            await trx('player_pens').where({ id: pen.id }).forUpdate().first();

            const species = await trx('animal_species').where({ id: pen.species_id }).first();
            if (species.mount_item_name) throw new Error('IS_MOUNT');

            const animals = await accrueAllInPen(pen, trx);
            const table = JSON.parse(species.slaughter_table || '[]');
            const tally = new Map<string, number>();
            let speciesXp = 0;

            // One lookup for the whole pen; lifeFraction still varies per head.
            const allLvl = await skillLevel(playerId, 'Husbandry', trx);
            const perHeadSlaughterXp = taperedXp(allLvl, species, 'xp_slaughter');

            for (const a of animals) {
                if (stageOf(a, species) === 'juvenile') continue;   // the young are spared
                killed++;

                for (const drop of table) {
                    if (Math.random() * 100 >= (drop.chance ?? 100)) continue;
                    const q = drop.min + Math.floor(Math.random() * (drop.max - drop.min + 1));
                    if (q < 1) continue;
                    tally.set(drop.itemName, (tally.get(drop.itemName) ?? 0) + q);
                }

                speciesXp += Math.max(1, Math.round(perHeadSlaughterXp * lifeFraction(a, species)));
                await trx('player_animals').where({ id: a.id }).delete();
            }

            if (!killed) throw new Error('NONE_GROWN');

            for (const [itemName, q] of tally) {
                await giveItem(playerId, itemName, q, trx);
                drops.push({ name: itemName, quantity: q });
                if (!firstItem) { firstItem = itemName; firstQty = q; }
            }

            await clearPenIfEmpty(pen, trx);

            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            xp = speciesXp + activeXpForSeconds(lvl, slaughterAllSeconds(killed));
            await awardXp(playerId, 'Husbandry', xp, trx, { units: killed });
            afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'slaughter', species.name, killed));
        });

        await incrementStats(playerId, { total_actions_completed: 1, total_animals_slaughtered: 1});
        return {
            success: true, xp, skillName: 'Husbandry',
            itemName: firstItem, quantity: firstQty, drops,
            message: `You work through the pen. ${killed} of them, done quickly, and the larder is full.`,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'EMPTY_PEN') return { success: false, error: 'There is nothing in that pen.' };
        if (m === 'IS_MOUNT') return { success: false, error: 'Those are riding animals.' };
        if (m === 'NONE_GROWN') return { success: false, error: 'None of them are grown yet.' };
        logger.error(`resolveSlaughterAll error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── tame a mount ────────────────────────────────────────────────────────────
export async function startTame(playerId: number, animalId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const animal = await db('player_animals').where({ id: animalId, player_id: playerId }).first();
    if (!animal) return { ok: false, error: 'That is not your animal.' };

    const pen = await db('player_pens').where({ id: animal.pen_id }).first();
    const species = await db('animal_species').where({ id: animal.species_id }).first();
    if (!species.mount_item_name) return { ok: false, error: 'That animal was not raised to be ridden.' };

    const fresh = await accrue(animal, pen);
    if (stageOf(fresh, species) === 'juvenile') return { ok: false, error: `${fresh.name} is not grown yet.` };
    if (!(await equippedTool(playerId, 'halter'))) return { ok: false, error: 'You need a Halter & Lead equipped.' };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const started = await startAction(playerId, 'husbandry_tame', TAME_SECONDS, String(animalId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveTame(playerId: number, animalIdRaw: string | null): Promise<HusbandryActionResult> {
    try {
        let xp = 0;
        let mountItem = '';
        let animalName = '';

        await db.transaction(async (trx) => {
            const animal = await trx('player_animals')
                .where({ id: animalIdRaw ? parseInt(animalIdRaw) : 0, player_id: playerId })
                .forUpdate().first();
            if (!animal) throw new Error('NOT_YOURS');

            const pen = await trx('player_pens').where({ id: animal.pen_id }).first();
            const species = await trx('animal_species').where({ id: animal.species_id }).first();
            if (!species.mount_item_name) throw new Error('NOT_MOUNT');

            const fresh = await accrue(animal, pen, Date.now(), trx);
            if (stageOf(fresh, species) === 'juvenile') throw new Error(`JUVENILE:${fresh.name}`);
            animalName = fresh.name;
            mountItem = species.mount_item_name;

            // A mount leaves the pen as an item, and an item does not age.
            // Collecting one the moment it matures is the intended play, so this
            // payout is flat rather than weighted by life lived.
            await giveItem(playerId, mountItem, 1, trx);
            await trx('player_animals').where({ id: fresh.id }).delete();
            await clearPenIfEmpty(pen, trx);

            const lvl = await skillLevel(playerId, 'Husbandry', trx);
            xp = taperedXp(lvl, species, 'xp_slaughter')
                + activeXpForSeconds(lvl, TAME_SECONDS);
            await awardXp(playerId, 'Husbandry', xp, trx);
            afterCommit(trx, () => updateQuestObjectiveProgress(playerId, 'tame', species.name, 1));
            // The Chronicle (services/chronicle.ts): a mount led out, fit to ride.
            noteDeed(trx, {
                kind: 'mount_raised', playerId, subject: mountItem,
                data: { mount: mountItem, name: fresh.name, species: species.name, level: Number(species.husbandry_level) || null },
            });
        });

        await incrementStats(playerId, { total_actions_completed: 1});
        return {
            success: true, xp, skillName: 'Husbandry',
            itemName: mountItem, quantity: 1,
            message: `${animalName} takes the halter without much fuss. Yours now, and grown enough to carry you.`,
        };
    } catch (err: any) {
        const m: string = err?.message ?? '';
        if (m === 'NOT_YOURS') return { success: false, error: 'That is not your animal.' };
        if (m === 'NOT_MOUNT') return { success: false, error: 'That animal was not raised to be ridden.' };
        if (m.startsWith('JUVENILE:')) return { success: false, error: `${m.slice('JUVENILE:'.length)} is not grown yet.` };
        logger.error(`resolveTame error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

/** An emptied pen releases its species lock, so it can be turned to other stock. */
async function clearPenIfEmpty(pen: any, x: Ex = db): Promise<void> {
    if (!pen) return;
    const left = await x('player_animals').where({ pen_id: pen.id }).count({ c: '*' }).first();
    if (Number(left?.c ?? 0) === 0) {
        await x('player_pens').where({ id: pen.id }).update({ species_id: null, muck_due_at: null, feed_choice: null });
    }
}
