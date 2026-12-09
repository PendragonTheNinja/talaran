import db from '../db';
import { offerTip } from './tips';
import { logger } from '../lib/logger';
import { levelFromXp, levelTaper } from './xp';
import { incrementStats } from './stats';
import { updateQuestObjectiveProgress } from '../routes/quests';
import { missingBuildTool, missingBuildTools, materialShortfall, buildShortfall, BUILD_MALLET, BUILD_SAW } from './construction';
import { awardXp as awardSkillXp, type AwardXpOptions } from './xp';
import { addItemToInventory, takeItemsWithin } from './inventory';
import { jewelryAid, noteJewelry } from './jewelry';
import { SERVER_ERROR } from '../lib/serviceResult';
import { noteDeed } from './chronicle';
import { buffedSeconds, skillForWork, provisionBonus } from './buffs'
import { holdingShare, holdingRank, fieldRanks, fieldsElsewhere } from '../lib/holdingShare';
import { homesteadPlace, islandHere } from './islands';
import { tierOfLevel, workingTier } from '../lib/tiers';
import { toolTierSpeedFactor } from '../lib/actionTimers';

// Farming M1 (docs/homestead-farming-spec.md). A player builds a farmstead at
// Novita, encloses fields, then works them: till → sow → (passive grow) → harvest.
//
// Every player-driven step is a TIMED action resolved by the game tick, not an
// instant call: raising the farmstead is a long Carpentry job, and tilling, sowing,
// and harvesting are real Farming work. Growth itself stays passive and real-time
// (ready_at, checked on read — the tanning-job pattern).
//
// XP: the timed steps pay the ACTIVE rate for the seconds spent. Harvesting pays
// that on top of the crop's per-seed XP, which is where the bulk of the skill's
// experience lands — see harvestSeedXp below for the two rules that keep it in
// check: a level taper, and perennials paying in full only on the first harvest.

// The only town where a farmstead may be raised (see startEstablish). Exported
// so the manual's training-path can name the town rather than guessing, and so
// a second farming town later means changing one line.
/** Taiar's homestead place; each island's own is its islands row (services/islands.ts). */
export const FARMSTEAD_TOWN = 'Novita';
export const PLOT_CAPACITY = 10;          // seeds per plot
const PLOT_MAX = 20;                      // Taiar's ceiling; each island's is islands.plot_max
const CARPENTRY_REQ = 1;
// Building is joinery. Tools are held, not consumed. The mallet is the tool in
// your hands, so it must be EQUIPPED (mainhand) like the hoe on tilling; the saw
// is bench kit and only needs to be carried.
const BUILD_TOOLS = [BUILD_MALLET.itemName, BUILD_SAW.itemName];

export const FARM_ESTABLISH_COST = [
    { itemName: 'Lanai Planks', qty: 500 },
    { itemName: 'Granite Block', qty: 500 },
    { itemName: 'Ambren Nails', qty: 1000 },
];

/**
 * A homestead's tiers are for storage (docs/antura-plan.md §6, Nathan,
 * 2026-11-17). Tier 2 can be built outright or upgraded from tier 1, and
 * needs Carpentry 13 either way. Each upgrade costs the same count in its own
 * tier's planks, blocks, and nails (Lanai and Granite span tiers 1 and 2, so
 * only the nails change), and building a tier outright costs the tier 1 build
 * and every upgrade to it together, in that tier's nails. Any island's
 * homestead may be any tier: crops and animals are gated by their own skills.
 */
export interface HomesteadTier {
    tier: number
    storageSlots: number
    carpentry: number
    build: { cost: { itemName: string; qty: number }[]; seconds: number }
    /** From the tier below; null for tier 1. */
    upgrade: { cost: { itemName: string; qty: number }[]; seconds: number } | null
}

export const HOMESTEAD_TIERS: HomesteadTier[] = [
    { tier: 1, storageSlots: 50, carpentry: 1, build: { cost: FARM_ESTABLISH_COST, seconds: 600 }, upgrade: null },
    {
        tier: 2, storageSlots: 80, carpentry: 13,
        build: { cost: [
            { itemName: 'Lanai Planks', qty: 750 },
            { itemName: 'Granite Block', qty: 750 },
            { itemName: 'Serph Nails', qty: 1500 },
        ], seconds: 900 },
        upgrade: { cost: [
            { itemName: 'Lanai Planks', qty: 250 },
            { itemName: 'Granite Block', qty: 250 },
            { itemName: 'Serph Nails', qty: 500 },
        ], seconds: 300 },
    },
];

export function homesteadTier(tier: number): HomesteadTier | null {
    return HOMESTEAD_TIERS.find(t => t.tier === tier) ?? null;
}

// ── timers (seconds) ────────────────────────────────────────────────────────
const ESTABLISH_SECONDS = HOMESTEAD_TIERS[0].build.seconds;   // raising a farmstead is a day's work
const ESTABLISH_XP_BONUS = 1.25;          // pays a little over normal carpentry
const BUILD_PLOT_SECONDS = 180;           // fencing a field
const TILL_SECONDS = 90;                  // rare, but real work
const SOW_SECONDS_PER_SEED = 6;           // 60s for a full 10-seed plot
export const HARVEST_SECONDS_PER_SEED = 8; // 80s for a full plot

// The scythe (Nathan, 2026-11-12). Grain and flax are cut by hand without one,
// taking what the hand can gather; a scythe cuts the stalk low, so more of the
// field comes in, and quicker. It never threshes: straw still comes from
// threshing the sheaves, so more sheaves means more straw. Never required.
// Held in the main hand, as the hoe is.
export const SCYTHE_CROP_TYPES = ['grain', 'fiber'];
/** Share of a field's yield a scythe adds, at least one more. */
export const SCYTHE_YIELD_SHARE = 0.25;
/** A field's harvest time with a scythe, as a share of the time by hand. */
export const SCYTHE_TIMER_SHARE = 0.8;

// ── soil (M2) ───────────────────────────────────────────────────────────────
// Three states. A hungry crop drops the soil a step when harvested; legumes lift
// it; a field left to rest lifts slowly; manure lifts it at once. Soil scales the
// HARVEST YIELD only — never XP, since the work was the same either way.
const SOIL_ORDER = ['depleted', 'normal', 'rich'];
const SOIL_YIELD: Record<string, number> = { depleted: 0.6, normal: 1.0, rich: 1.25 };
const FALLOW_SECONDS = 18 * 3600;   // one step of recovery per 18h at rest
const MANURE_SECONDS = 60;
const TEND_SECONDS_PER_PLOT = 15;
const TEND_SPEEDUP = 0.10;          // trims 10% off each plot's REMAINING grow time
const MANURE_COST = 5;

function shiftSoil(state: string, dir: number): string {
    const i = SOIL_ORDER.indexOf(state);
    const next = Math.max(0, Math.min(SOIL_ORDER.length - 1, (i < 0 ? 1 : i) + dir));
    return SOIL_ORDER[next];
}

// Fallow recovery, applied on read the same way growth is.
async function refreshFallow(propertyId: number): Promise<void> {
    const plots = await db('farm_plots')
        .where({ property_id: propertyId })
        .whereNull('crop_id')
        .whereNotNull('rested_since');
    const now = Date.now();
    for (const p of plots) {
        if (p.soil_state === 'rich') continue;
        const elapsed = (now - new Date(p.rested_since).getTime()) / 1000;
        const steps = Math.floor(elapsed / FALLOW_SECONDS);
        if (steps < 1) continue;
        const idx = SOIL_ORDER.indexOf(p.soil_state);
        const room = (SOIL_ORDER.length - 1) - (idx < 0 ? 1 : idx);
        const applied = Math.min(steps, room);
        if (applied < 1) continue;
        await db('farm_plots').where({ id: p.id }).update({
            soil_state: shiftSoil(p.soil_state, applied),
            rested_since: new Date(new Date(p.rested_since).getTime() + applied * FALLOW_SECONDS * 1000),
        });
    }
}

// XP band: one copy in lib/xpRates.ts, shared with the XP writer's rate check.
import { activeXpForSeconds } from '../lib/xpRates';
export { activeXpForSeconds };

// Plots are built one at a time and capped by Farming level: 1 at level 1,
// +1 every 3 levels, up to the island's ceiling (islands.plot_max: Taiar's 20,
// reached around level 57; 10 on every island after, Nathan 2026-11-15).
export function plotCapForLevel(level: number, max: number = PLOT_MAX): number {
    return Math.min(max, 1 + Math.floor(level / 3));
}

// Enclosing a field: fencing plus a stone border. Escalates per plot.
export function plotCost(plotNumber: number): { itemName: string; qty: number }[] {
    const step = plotNumber - 1;
    return [
        { itemName: 'Fence Panel', qty: 10 + step * 5 },
        { itemName: 'Granite Block', qty: 15 + step * 10 },
    ];
}

export interface FarmActionResult {
    success: boolean;
    error?: string;
    xp?: number;
    skillName?: string;
    itemName?: string;
    quantity?: number;
    message?: string;
    /**
     * The XP each unit of work should price a gold find from: one entry per
     * field harvested. It is the ACTIVE part only — the seconds of digging —
     * because a harvest's total is mostly per-seed XP for the growing wait, and
     * gold is priced from attention, never elapsed time (services/goldFinds.ts).
     */
    goldBasisXp?: number[];
    /** Hand tools this work actually used, for tool wear (services/toolWear.ts): the scythe on grain and flax. */
    toolsUsed?: string[];
}

// ── helpers ────────────────────────────────────────────────────────────────
async function itemByName(name: string) {
    return db('items').where({ name }).first();
}

/**
 * The per-seed XP a harvest pays. Farming is a processing skill.
 *
 * The seed is the input, the plot is a slow furnace, the crop is the output.
 * Every seed in the game comes from foraging — no harvest or recipe makes one —
 * so each annual harvest is paid for by a seed somebody went and found, and
 * paying per seed is the same bargain smelting makes per ore.
 *
 * That model was always right. Two things went wrong around it, and this
 * function carries one rule for each.
 *
 * PERENNIALS. A perennial is sown once and then fruits indefinitely, so paying
 * full per-seed XP on every regrowth paid, forever, for a seed nobody replaced.
 * Strawberry and Raspberry are tier 1 crops, and that is how a player reached
 * Farming 57 on tier 1 crops while their next best skill sat thirteen levels
 * back. Now the first harvest after sowing pays in full, since that one used a
 * seed, and every regrowth pays PERENNIAL_REGROWTH_SHARE of it. A perennial is
 * a low-effort trickle; an annual is the full rate for the work of re-sowing.
 *
 * THE LEVEL GAP. Plots multiply twenty-fold between Farming 1 and 57 while the
 * XP band grows about fourfold, so a per-seed model left alone lets a full farm
 * of an early crop outrun the band late on. The fix players already understand
 * from every MMO: a crop far below you teaches less. It teaches in full until
 * it is TAPER_GRACE_LEVELS (services/xp.ts) below you, then in proportion to the gap. Nothing is
 * capped and nothing is taken away — more fields are always more XP — but a
 * level 7 crop cannot carry anyone to level 57. The taper also says, plainly,
 * when a player has outgrown their crops, which is the signal for the next rung
 * of the crop ladder rather than a wall.
 *
 * Considered and rejected on the way here, so nobody has to re-derive it: a
 * daily XP allowance (it works, and players hate a cap); pricing the wait
 * against work seconds (makes a 20-hour crop pay less per hour waited than a
 * 12-hour one). A payout divided by plot count was rejected here too, as
 * reading dishonest, until the plot count proved to be the problem: a full
 * farm earned more than a whole active day (Nathan, 2026-11-13). It is now a
 * fixed share per field by its place (lib/holdingShare.ts), shown on each
 * field, rather than one divisor that shifts with what is planted.
 */
// The taper itself lives in services/xp.ts, shared with Husbandry.
export const PERENNIAL_REGROWTH_SHARE = 0.2;

/**
 * A new farmer learns faster, for the first few levels.
 *
 * A level 1 farm is one plot, so however fair the per-seed price, the skill
 * opens at about 0.17x the band — slow enough that a player trying it out has
 * no reason to stay. This multiplies the per-seed XP by 1 + NOVICE_BONUS at
 * level 1, fading in a straight line to nothing at NOVICE_UNTIL_LEVEL, so the
 * first harvests feel like progress and the bonus is gone well before the
 * mid-game, where the plot count carries the rate on its own.
 *
 * It fades out at 10 rather than 8 on purpose: at 8 the bonus ends while the
 * farm is still three plots, and the rate would drop from 0.9x to 0.7x for no
 * reason a player could see.
 */
export const NOVICE_BONUS = 1.5;
export const NOVICE_UNTIL_LEVEL = 10;

function noviceMultiplier(level: number): number {
    const remaining = Math.max(0, (NOVICE_UNTIL_LEVEL - level) / (NOVICE_UNTIL_LEVEL - 1));
    return 1 + NOVICE_BONUS * remaining;
}

export function harvestSeedXp(
    level: number,
    crop: { xp_per_seed: number; plant_level: number; is_perennial?: boolean },
    seedCount: number,
    harvestsSinceSow: number,
): number {
    if (seedCount < 1) return 0;

    const taper = levelTaper(crop.plant_level, level);
    const regrowth = crop.is_perennial && harvestsSinceSow > 0 ? PERENNIAL_REGROWTH_SHARE : 1;

    return Math.max(1, Math.round(
        seedCount * crop.xp_per_seed * taper * regrowth * noviceMultiplier(level),
    ));
}

async function skillLevel(playerId: number, skillName: string): Promise<number> {
    const skill = await db('skills').where({ name: skillName }).first();
    if (!skill) return 1;
    const ps = await db('player_skills').where({ player_id: playerId, skill_id: skill.id }).first();
    return ps ? levelFromXp(ps.xp) : 1;
}

async function inventoryQty(playerId: number, itemName: string): Promise<number> {
    const item = await itemByName(itemName);
    if (!item) return 0;
    const inv = await db('player_inventory').where({ player_id: playerId, item_id: item.id }).first();
    return inv?.quantity ?? 0;
}

async function hasMaterials(playerId: number, cost: { itemName: string; qty: number }[]) {
    const missing: { itemName: string; need: number; have: number }[] = [];
    for (const c of cost) {
        const have = await inventoryQty(playerId, c.itemName);
        if (have < c.qty) missing.push({ itemName: c.itemName, need: c.qty, have });
    }
    return { ok: missing.length === 0, missing };
}

async function giveItem(playerId: number, itemName: string, qty: number) {
    const item = await itemByName(itemName);
    if (!item) throw new Error(`giveItem: missing item ${itemName}`);
    // One atomic upsert (rule 13; audit B9).
    await addItemToInventory(playerId, item.id, qty);
}

// Build-tool checks live in services/construction.ts. The old local version
// treated the saw as merely CARRIED, which let a player build with it sitting
// in the pack. Do not reintroduce a copy here.

// Non-build tools (the hoe) are still checked locally. Mainhand only.
async function equippedTool(playerId: number, subtype: string) {
    const equipment = await db('player_equipment').where({ player_id: playerId }).first();
    const id = equipment?.mainhand_item_id;
    if (!id) return null;
    return db('items').where({ id, subtype }).first();
}

/** The scythe in hand, if this plot's crop is one a scythe cuts; null otherwise. */
async function scytheFor(playerId: number, plot: any): Promise<any | null> {
    if (!plot?.crop_id) return null;
    const crop = await db('crops').where({ id: plot.crop_id }).first('crop_type');
    if (!crop || !SCYTHE_CROP_TYPES.includes(crop.crop_type)) return null;
    return equippedTool(playerId, 'scythe');
}

/**
 * How long one field takes to bring in, by hand or with a scythe. A scythe
 * above the crop's tier is quicker still (Nathan, 2026-11-27; the gathering
 * tools' rule, against the tier of the crop's planting level).
 */
async function harvestSecondsFor(playerId: number, plot: any): Promise<number> {
    const byHand = Math.max(1, plot.seed_count) * HARVEST_SECONDS_PER_SEED;
    const scythe = await scytheFor(playerId, plot);
    if (!scythe) return byHand;
    const crop = await db('crops').where({ id: plot.crop_id }).first('plant_level');
    const faster = toolTierSpeedFactor(workingTier(scythe), tierOfLevel(Number(crop?.plant_level) || 1));
    return Math.max(1, Math.round(byHand * SCYTHE_TIMER_SHARE * faster));
}

// Thin local name over the shared writer in services/xp.ts.
async function awardXp(playerId: number, skillName: string, xp: number, opts: AwardXpOptions = {}): Promise<void> {
    await awardSkillXp(playerId, skillName, xp, db, opts);
}

/** The player's homestead on the island they stand on, and the place it stands (services/islands.ts). */
async function playerProperty(playerId: number) {
    const home = await homesteadPlace(db, playerId);
    if (!home) return { home: null, property: null };
    const property = await db('player_properties')
        .where({ player_id: playerId, location_id: home.id, type: 'farmstead' }).first();
    return { home, property };
}

async function ownedPlot(playerId: number, plotId: number) {
    return db('farm_plots')
        .join('player_properties', 'farm_plots.property_id', 'player_properties.id')
        .where('farm_plots.id', plotId)
        .where('player_properties.player_id', playerId)
        .select('farm_plots.*')
        .first();
}

async function busy(playerId: number): Promise<boolean> {
    const a = await db('player_actions').where({ player_id: playerId }).first();
    return !!a;
}

async function startAction(playerId: number, type: string, seconds: number, data: string | null, locationId: number | null) {
    const now = new Date();
    // The provision for the skill this work pays (audit 2026-11-09).
    seconds = await buffedSeconds(playerId, skillForWork(type, 'Farming'), seconds);
    await db('player_actions').insert({
        player_id: playerId,
        action_type: type,
        action_data: data,
        location_id: locationId,
        started_at: now,
        completes_at: new Date(now.getTime() + seconds * 1000),
        // Tool wear prices a break from this (services/toolWear.ts); left
        // empty it read as a 1-second job and a hoe almost never broke (audit B3).
        last_timer_seconds: seconds,
        auto_restart: false,
        last_bot_check: now,
        bot_check_pending: false,
    });
    return seconds;
}

// ── farm state ──────────────────────────────────────────────────────────────
export async function getFarmState(playerId: number) {
    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    const { home, property } = await playerProperty(playerId);
    const atNovita = !!home && player?.current_location_id === home.id;

    const farmingLvl = await skillLevel(playerId, 'Farming');
    const hoe = await equippedTool(playerId, 'hoe');
    // The harvest's tool beside the hoe (forum, 2026-12-02): the hoe tills, sows,
    // and uproots; a scythe only quickens and fattens a grain or flax harvest.
    const scythe = await equippedTool(playerId, 'scythe');
    // The crops a scythe cuts, by name, so the farm screen can say which (a new
    // grain crop joins the list with no code; forum, 2026-12-03).
    const scytheCrops = (await db('crops').where({ is_active: true }).whereIn('crop_type', SCYTHE_CROP_TYPES)
        .orderBy(['plant_level', 'name']).pluck('name')) as string[];

    // Crops this homestead's soil takes (its island's, or any that grow anywhere:
    // the sow check in startSow), with how many seeds the player is holding.
    const region = home?.region ?? null;
    const crops = (await db('crops').where({ is_active: true }).orderBy('plant_level', 'asc'))
        .filter((c: any) => !c.region || c.grows_anywhere || c.region === region);
    // What each crop actually teaches THIS player, from the same functions the
    // harvest pays through. Without it the level taper is invisible: a level 40
    // farmer planting Flax just earns less and has no way to know why, which
    // reads as a bug. Shown, it reads as advice — "you've outgrown this".
    const cropList = [];
    for (const c of crops) {
        const unlocked = farmingLvl >= c.plant_level;
        cropList.push({
            id: c.id, name: c.name, seedItem: c.seed_item_name, produceItem: c.produce_item_name,
            plantLevel: c.plant_level, growSeconds: c.grow_seconds, yieldPerSeed: c.yield_per_seed,
            cropType: c.crop_type, isPerennial: !!c.is_perennial,
            // Out of ten seeds sown, about how many come back at harvest.
            seedReturnTenths: Math.round((Number(c.seed_return_chance) || 0) * 10),
            unlocked,
            seedsHeld: await inventoryQty(playerId, c.seed_item_name),
            // Per seed, on a first harvest (which is every harvest of an annual).
            xpPerSeed: unlocked ? harvestSeedXp(farmingLvl, c, 1, 0) : null,
            // A perennial's rate once it is established.
            regrowthXpPerSeed: unlocked && c.is_perennial ? harvestSeedXp(farmingLvl, c, 1, 1) : null,
            teachesPercent: unlocked ? Math.round(levelTaper(c.plant_level, farmingLvl) * 100) : null,
        });
    }
    // True once every crop the player can plant is below full teaching: the
    // plain-language signal that they have outgrown what they know.
    const unlockedCrops = cropList.filter((c) => c.unlocked);
    const outgrownCrops = unlockedCrops.length > 0
        && unlockedCrops.every((c) => (c.teachesPercent ?? 100) < 100);

    const carpLevel = await skillLevel(playerId, 'Carpentry');
    const missingToolName = (await missingBuildTool(playerId))?.itemName ?? null;

    // This homestead's fields against the player's others, which count first
    // by island tier (lib/holdingShare.ts), so the screen can say when one
    // island's fields push another's down (CLAUDE.md §8).
    const island = await islandHere(db, playerId);
    const fieldOrder = await fieldsElsewhere(db, playerId, island.tier, property ? Number(property.id) : null);

    if (!property) {
        const matCheck = await hasMaterials(playerId, FARM_ESTABLISH_COST);
        // Every tier that can be raised outright, so the panel can offer tier 2
        // from the start (Nathan, 2026-11-19).
        const builds = [];
        for (const t of HOMESTEAD_TIERS) {
            const check = await hasMaterials(playerId, t.build.cost);
            builds.push({
                tier: t.tier, storageSlots: t.storageSlots, carpentryReq: t.carpentry,
                carpentryOk: carpLevel >= t.carpentry,
                cost: t.build.cost, canAfford: check.ok, missing: check.missing, seconds: t.build.seconds,
            });
        }
        return {
            hasFarmstead: false,
            atNovita,
            fieldOrder,
            homeName: home?.name ?? null,
            builds,
            farmingLevel: farmingLvl,
            hasHoe: !!hoe,
            hasScythe: !!scythe,
            scytheCrops,
            build: {
                carpentryReq: CARPENTRY_REQ,
                cost: FARM_ESTABLISH_COST,
                canAfford: matCheck.ok,
                missing: matCheck.missing,
                plotsGranted: 1,
                plotCapacity: PLOT_CAPACITY,
                seconds: ESTABLISH_SECONDS,
                tools: BUILD_TOOLS,
                missingTool: missingToolName,
            },
            crops: cropList,
        };
    }

    const tierNow = Number(property.tier) || 1;
    const next = homesteadTier(tierNow + 1);
    const upgradeCheck = next?.upgrade ? await hasMaterials(playerId, next.upgrade.cost) : null;
    const upgrade = next?.upgrade && upgradeCheck ? {
        tier: next.tier, storageSlots: next.storageSlots, carpentryReq: next.carpentry,
        carpentryOk: carpLevel >= next.carpentry,
        cost: next.upgrade.cost, canAfford: upgradeCheck.ok, missing: upgradeCheck.missing,
        seconds: next.upgrade.seconds, missingTool: missingToolName,
    } : null;

    await refreshFallow(property.id);
    // A homestead's first look: how soil works (services/tips.ts).
    void offerTip(playerId, 'homestead');

    const plots = await db('farm_plots').where({ property_id: property.id }).orderBy('slot_index', 'asc');
    // Places count across every field the player owns, on every island (lib/holdingShare.ts).
    const ranks = await fieldRanks(db, playerId);
    const now = Date.now();
    const manureHeld = await inventoryQty(playerId, 'Manure');
    const bucketHeld = await inventoryQty(playerId, 'Lanai Bucket');
    const missingBuild = (await missingBuildTool(playerId))?.itemName ?? null;
    const plotView = plots.map((p) => {
        const rank = ranks.get(Number(p.id)) ?? 0;
        const crop = crops.find(c => c.id === p.crop_id) || null;
        const readyAt = p.ready_at ? new Date(p.ready_at).getTime() : null;
        const isReady = p.state === 'growing' && readyAt !== null && now >= readyAt;
        return {
            id: p.id, slotIndex: p.slot_index,
            // What a crop here teaches, by the field's place (lib/holdingShare.ts).
            xpShare: Math.round(100 * holdingShare(rank)),
            state: isReady ? 'ready' : p.state,
            soilState: p.soil_state,
            // The seed and the crop by item name, so the field card can draw what
            // is in the ground (Nathan, 2026-12-01).
            crop: crop ? { id: crop.id, name: crop.name, isPerennial: !!crop.is_perennial, seedItem: crop.seed_item_name, produceItem: crop.produce_item_name, scythed: SCYTHE_CROP_TYPES.includes(crop.crop_type) } : null,
            seedCount: p.seed_count,
            readyAt: p.ready_at,
            secondsRemaining: readyAt ? Math.max(0, Math.round((readyAt - now) / 1000)) : null,
            tended: !!p.tended,
            yieldModifier: SOIL_YIELD[p.soil_state] ?? 1,
            restingSecondsToNextStep: (!p.crop_id && p.rested_since && p.soil_state !== 'rich')
                ? Math.max(0, Math.round(FALLOW_SECONDS - (now - new Date(p.rested_since).getTime()) / 1000))
                : null,
        };
    });

    const plotMax = island.plot_max;
    const cap = plotCapForLevel(farmingLvl, plotMax);
    const nextPlotNumber = plots.length + 1;
    const nextCost = nextPlotNumber <= cap ? plotCost(nextPlotNumber) : null;
    const nextCheck = nextCost ? await hasMaterials(playerId, nextCost) : { ok: false, missing: [] };

    return {
        hasFarmstead: true,
        atNovita,
        fieldOrder,
        farmingLevel: farmingLvl,
        hasHoe: !!hoe,
        hasScythe: !!scythe,
        scytheCrops,
        homeName: home?.name ?? null,
        property: { id: property.id, tier: tierNow, plotSlots: property.plot_slots, storageSlots: Number(property.storage_slots ?? 50) },
        upgrade,
        plotCapacity: PLOT_CAPACITY,
        plots: plotView,
        crops: cropList,
        outgrownCrops,
        plotCap: cap,
        plotMax,
        timers: { till: TILL_SECONDS, sowPerSeed: SOW_SECONDS_PER_SEED, harvestPerSeed: HARVEST_SECONDS_PER_SEED, buildPlot: BUILD_PLOT_SECONDS, manure: MANURE_SECONDS },
        // Sent rather than repeated in the client, so the button and the server
        // can never disagree about when harvest-all unlocks.
        harvestAllMinPlots: HARVEST_ALL_MIN_PLOTS,
        manure: { held: manureHeld, cost: MANURE_COST },
        tend: {
            hasBucket: bucketHeld > 0,
            plots: plots.filter(p => p.state === 'growing' && !p.tended && p.ready_at).length,
            secondsPerPlot: TEND_SECONDS_PER_PLOT,
            speedup: TEND_SPEEDUP,
        },
        nextPlot: nextCost
            ? { number: nextPlotNumber, cost: nextCost, canAfford: nextCheck.ok, missing: nextCheck.missing, seconds: BUILD_PLOT_SECONDS, missingTool: missingBuild }
            : null,
    };
}

// ── starts (validate, then create a timed action) ───────────────────────────
export async function startEstablish(playerId: number, tierRaw: unknown = 1): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const t = homesteadTier(Math.floor(Number(tierRaw ?? 1)) || 1);
    if (!t) return { ok: false, error: 'There is no farmstead of that kind to raise.' };
    const { home, property } = await playerProperty(playerId);
    if (!home) return { ok: false, error: 'There is no homestead ground on this island.' };
    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    if (!player || player.current_location_id !== home.id) return { ok: false, error: `You must be in ${home.name} to raise a farmstead.` };
    if (property) return { ok: false, error: 'You already have a farmstead here.' };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const carp = await skillLevel(playerId, 'Carpentry');
    const carpNeed = Math.max(CARPENTRY_REQ, t.carpentry);
    // Everything missing at once: the level, the tools, and the materials.
    const lacking = buildShortfall([
        ...(carp < carpNeed ? [`Carpentry level ${carpNeed}`] : []),
        ...(await missingBuildTools(playerId)),
        ...materialShortfall((await hasMaterials(playerId, t.build.cost)).missing),
    ]);
    if (lacking) return { ok: false, error: lacking };

    const started = await startAction(playerId, 'farm_establish', t.build.seconds, String(t.tier), home.id);
    return { ok: true, timerSeconds: started };
}

/** Raise the farmstead here by one tier (docs/antura-plan.md §6). */
export async function startUpgrade(playerId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const { home, property } = await playerProperty(playerId);
    if (!home || !property) return { ok: false, error: 'You have no farmstead here.' };
    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    if (!player || player.current_location_id !== home.id) return { ok: false, error: `You must be in ${home.name} to work on your farmstead.` };
    const next = homesteadTier((Number(property.tier) || 1) + 1);
    if (!next?.upgrade) return { ok: false, error: 'Your farmstead is as large as farmsteads come.' };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const carp = await skillLevel(playerId, 'Carpentry');
    const lacking = buildShortfall([
        ...(carp < next.carpentry ? [`Carpentry level ${next.carpentry}`] : []),
        ...(await missingBuildTools(playerId)),
        ...materialShortfall((await hasMaterials(playerId, next.upgrade.cost)).missing),
    ]);
    if (lacking) return { ok: false, error: lacking };

    const started = await startAction(playerId, 'farm_upgrade', next.upgrade.seconds, String(next.tier), home.id);
    return { ok: true, timerSeconds: started };
}

export async function startBuildPlot(playerId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const { home, property } = await playerProperty(playerId);
    if (!home || !property) return { ok: false, error: 'You have no farmstead here.' };
    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    if (!player || player.current_location_id !== home.id) return { ok: false, error: 'You must be at your farmstead to enclose a field.' };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const plots = await db('farm_plots').where({ property_id: property.id });
    const farmingLvl = await skillLevel(playerId, 'Farming');
    const plotMax = (await islandHere(db, playerId)).plot_max;
    const cap = plotCapForLevel(farmingLvl, plotMax);
    if (plots.length >= cap) {
        return {
            ok: false,
            error: plots.length >= plotMax
                ? 'Your farm is as large as any in Talaran.'
                : `You can work ${cap} fields at Farming level ${farmingLvl}. Level up to enclose more.`,
        };
    }

    const cost = plotCost(plots.length + 1);
    const lacking = buildShortfall([
        ...(await missingBuildTools(playerId)),
        ...materialShortfall((await hasMaterials(playerId, cost)).missing),
    ]);
    if (lacking) return { ok: false, error: lacking };

    const started = await startAction(playerId, 'farm_build_plot', BUILD_PLOT_SECONDS, null, home.id);
    return { ok: true, timerSeconds: started };
}

export async function startTill(playerId: number, plotId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const plot = await ownedPlot(playerId, plotId);
    if (!plot) return { ok: false, error: 'That is not your plot.' };
    if (plot.state !== 'empty') return { ok: false, error: 'That plot is already worked.' };
    const hoe = await equippedTool(playerId, 'hoe');
    if (!hoe) return { ok: false, error: 'You need a hoe equipped to till the soil.' };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const seconds = await tillSecondsFor(playerId, hoe);
    const { home } = await playerProperty(playerId);
    const started = await startAction(playerId, 'farm_till', seconds, String(plotId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

/** One field's tilling. A hoe above the island's tier is quicker (the gathering
 *  tools' rule): tilling has no crop yet, so the ground's own tier is the island's. */
async function tillSecondsFor(playerId: number, hoe: any): Promise<number> {
    const ground = (await islandHere(db, playerId)).tier;
    return Math.round(TILL_SECONDS * toolTierSpeedFactor(workingTier(hoe), ground));
}

export async function startSow(playerId: number, plotId: number, cropId: number, seedCount: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const plot = await ownedPlot(playerId, plotId);
    if (!plot) return { ok: false, error: 'That is not your plot.' };
    if (plot.state !== 'tilled') return { ok: false, error: 'That plot must be tilled first.' };

    const crop = await db('crops').where({ id: cropId, is_active: true }).first();
    if (!crop) return { ok: false, error: 'Unknown crop.' };

    const farmingLvl = await skillLevel(playerId, 'Farming');
    if (farmingLvl < crop.plant_level) return { ok: false, error: `Requires Farming level ${crop.plant_level}.` };

    if (crop.region && !crop.grows_anywhere) {
        const property = await db('player_properties').where({ id: plot.property_id }).first();
        const loc = property ? await db('locations').where({ id: property.location_id }).first() : null;
        if (!loc || loc.region !== crop.region) return { ok: false, error: `${crop.name} will not take root in this soil.` };
    }

    const count = Math.max(1, Math.min(PLOT_CAPACITY, Math.floor(seedCount)));
    const matCheck = await hasMaterials(playerId, [{ itemName: crop.seed_item_name, qty: count }]);
    if (!matCheck.ok) return { ok: false, error: `You need ${count}x ${crop.seed_item_name}.` };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const seconds = count * SOW_SECONDS_PER_SEED;
    const { home } = await playerProperty(playerId);
    const started = await startAction(playerId, 'farm_sow', seconds, JSON.stringify({ p: plotId, c: cropId, n: count }), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function startHarvest(playerId: number, plotId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const plot = await ownedPlot(playerId, plotId);
    if (!plot) return { ok: false, error: 'That is not your plot.' };
    if (plot.state !== 'growing' || !plot.crop_id) return { ok: false, error: 'Nothing to harvest here.' };
    if (!plot.ready_at || Date.now() < new Date(plot.ready_at).getTime()) return { ok: false, error: 'The crop is not ready yet.' };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const seconds = await harvestSecondsFor(playerId, plot);
    const { home } = await playerProperty(playerId);
    const started = await startAction(playerId, 'farm_harvest', seconds, String(plotId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

// ── uproot ──────────────────────────────────────────────────────────────────
// Any crop can be pulled up and the plot returned to tilled soil. Perennials
// made this necessary: strawberries regrow forever by design, so without an
// uproot the plot they sit in is theirs permanently and the player has one fewer
// field for the rest of the game.
//
// Nothing is refunded and no XP is paid. Sowing pays XP, so a sow/uproot/sow
// cycle would otherwise be free experience; giving the seeds back would make it
// free outright. Uprooting costs you the crop, which is the honest price of
// changing your mind.

const UPROOT_SECONDS = 20;

export async function startUproot(playerId: number, plotId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const plot = await ownedPlot(playerId, plotId);
    if (!plot) return { ok: false, error: 'That is not your plot.' };
    if (!plot.crop_id || plot.state === 'empty' || plot.state === 'tilled') {
        return { ok: false, error: 'There is nothing growing there.' };
    }
    if (!(await equippedTool(playerId, 'hoe'))) {
        return { ok: false, error: 'You need a hoe equipped to break the ground.' };
    }
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const started = await startAction(playerId, 'farm_uproot', UPROOT_SECONDS, String(plotId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveUproot(playerId: number, plotIdRaw: string | null): Promise<FarmActionResult> {
    try {
        const plotId = plotIdRaw ? parseInt(plotIdRaw) : 0;
        const plot = await ownedPlot(playerId, plotId);
        if (!plot || !plot.crop_id) return { success: false, error: 'There is nothing growing there.' };

        const crop = await db('crops').where({ id: plot.crop_id }).first();

        // Left exactly as a harvest leaves it: tilled and ready to sow again.
        // An annual pulled early neither feeds nor drains the soil. Tearing out
        // a perennial does (Nathan, 2026-11-13): its roots have held that ground
        // for seasons, and they take the soil with them, a step down, as a
        // hungry crop's harvest does. A perennial never drains it while it
        // stands, so without this a strawberry bed was free soil.
        const soilBefore = plot.soil_state || 'normal';
        const soilAfter = crop?.is_perennial ? shiftSoil(soilBefore, -1) : soilBefore;
        await db('farm_plots').where({ id: plot.id }).update({
            soil_state: soilAfter,
            state: 'tilled',
            crop_id: null,
            seed_count: 0,
            planted_at: null,
            ready_at: null,
            tended: false,
            rested_since: new Date(),
        });

        return {
            success: true,
            xp: 0,
            skillName: 'Farming',
            message: `You break the roots and turn the ${crop?.name?.toLowerCase() ?? 'crop'} back into the soil. The plot is bare again.`
                + (soilAfter !== soilBefore ? ' The old roots tear the ground as they come up, and the soil is poorer for it.' : ''),
        };
    } catch (err) {
        logger.error(`resolveUproot error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// Tending is the SPEED lever — soil handles yield, this handles time. One action
// covers every growing plot that hasn't been tended this cycle; each gets 10% cut
// from its REMAINING grow time, so tending early is worth far more than tending
// late. A bucket must be carried (not worn — you'd otherwise be swapping the hoe
// out every time).
async function tendablePlots(propertyId: number) {
    // Only fields still growing: tending trims the time left, and a ripe field
    // has none, so it was offered (and charged a tending's time) for nothing.
    return db('farm_plots')
        .where({ property_id: propertyId, state: 'growing', tended: false })
        .whereNotNull('ready_at')
        .where('ready_at', '>', new Date());
}

export async function startTend(playerId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const { home, property } = await playerProperty(playerId);
    if (!home || !property) return { ok: false, error: 'You have no farmstead here.' };
    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    if (!player || player.current_location_id !== home.id) return { ok: false, error: 'You must be at your farmstead to tend it.' };
    if ((await inventoryQty(playerId, 'Lanai Bucket')) < 1) return { ok: false, error: 'You need a bucket to carry water.' };

    const plots = await tendablePlots(property.id);
    if (plots.length === 0) return { ok: false, error: 'Nothing here needs tending.' };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const seconds = plots.length * TEND_SECONDS_PER_PLOT;
    const started = await startAction(playerId, 'farm_tend', seconds, null, home.id);
    return { ok: true, timerSeconds: started };
}

export async function resolveTend(playerId: number): Promise<FarmActionResult> {
    try {
        const { property } = await playerProperty(playerId);
        if (!property) return { success: false, error: 'You have no farmstead here.' };

        if ((await inventoryQty(playerId, 'Lanai Bucket')) < 1) {
            return { success: false, error: 'You need a bucket to carry water.' };
        }

        const plots = await tendablePlots(property.id);
        if (plots.length === 0) return { success: false, error: 'Nothing needed tending.' };

        const now = Date.now();
        let tended = 0;
        for (const p of plots) {
            const remaining = new Date(p.ready_at).getTime() - now;
            if (remaining <= 0) continue;                       // already ripe; nothing to hurry
            await db('farm_plots').where({ id: p.id }).update({
                ready_at: new Date(now + remaining * (1 - TEND_SPEEDUP)),
                tended: true,
            });
            tended++;
        }
        if (tended === 0) return { success: false, error: 'Nothing needed tending.' };

        const lvl = await skillLevel(playerId, 'Farming');
        const xp = activeXpForSeconds(lvl, plots.length * TEND_SECONDS_PER_PLOT);
        await awardXp(playerId, 'Farming', xp, { units: tended });
        await incrementStats(playerId, { total_actions_completed: 1});

        return {
            success: true, xp, skillName: 'Farming',
            message: `You water and weed ${tended} field${tended === 1 ? '' : 's'}. They will come on the sooner for it.`,
        };
    } catch (err) {
        logger.error(`resolveTend error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

export async function startManure(playerId: number, plotId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const plot = await ownedPlot(playerId, plotId);
    if (!plot) return { ok: false, error: 'That is not your plot.' };
    if (plot.soil_state === 'rich') return { ok: false, error: 'That ground is already in good heart.' };
    const check = await hasMaterials(playerId, [{ itemName: 'Manure', qty: MANURE_COST }]);
    if (!check.ok) return { ok: false, error: `You need ${MANURE_COST}x Manure.` };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const { home } = await playerProperty(playerId);
    const started = await startAction(playerId, 'farm_manure', MANURE_SECONDS, String(plotId), home?.id ?? null);
    return { ok: true, timerSeconds: started };
}

export async function resolveManure(playerId: number, plotIdRaw: string | null): Promise<FarmActionResult> {
    try {
        const plotId = plotIdRaw ? parseInt(plotIdRaw) : 0;
        const plot = await ownedPlot(playerId, plotId);
        if (!plot) return { success: false, error: 'That is not your plot.' };
        if (plot.soil_state === 'rich') return { success: false, error: 'That ground is already in good heart.' };

        // Taken, locked, in the same transaction as the effect (audit §5.1).
        const done = await db.transaction(async (trx) => {
            const took = await takeItemsWithin(trx, playerId, [{ name: 'Manure', quantity: MANURE_COST }]);
            if (!took.ok) return false;
            await trx('farm_plots').where({ id: plotId }).update({ soil_state: shiftSoil(plot.soil_state, 1) });
            return true;
        });
        if (!done) return { success: false, error: 'You no longer have the manure.' };

        const lvl = await skillLevel(playerId, 'Farming');
        const xp = activeXpForSeconds(lvl, MANURE_SECONDS);
        await awardXp(playerId, 'Farming', xp);
        await incrementStats(playerId, { total_actions_completed: 1});

        return { success: true, xp, skillName: 'Farming', message: 'You spread the muck and turn it in. The field will thank you.' };
    } catch (err) {
        logger.error(`resolveManure error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── resolvers (called by the game tick when the timer completes) ────────────
export async function resolveEstablish(playerId: number, tierRaw: string | null = null): Promise<FarmActionResult> {
    try {
        const t = homesteadTier(Math.floor(Number(tierRaw ?? 1)) || 1) ?? HOMESTEAD_TIERS[0];
        const { home, property } = await playerProperty(playerId);
        if (!home) return { success: false, error: 'There is no homestead ground on this island.' };
        if (property) return { success: false, error: 'You already have a farmstead here.' };

        const missingTool = await missingBuildTool(playerId);
        if (missingTool) return { success: false, error: missingTool.message };
        if (await skillLevel(playerId, 'Carpentry') < t.carpentry) return { success: false, error: `Requires Carpentry level ${t.carpentry}.` };

        // The new property's id, or null when the materials were gone.
        const propertyId = await db.transaction(async (trx) => {
            const took = await takeItemsWithin(trx, playerId,
                t.build.cost.map((c) => ({ name: c.itemName, quantity: c.qty })));
            if (!took.ok) return null;
            return raiseFarmsteadWithin(trx, playerId, home.id, t);
        });
        if (propertyId === null) return { success: false, error: 'You no longer have the materials.' };

        const carpLvl = await skillLevel(playerId, 'Carpentry');
        const xp = buildXpFor(carpLvl, t.build.seconds);
        await awardXp(playerId, 'Carpentry', xp);
        await incrementStats(playerId, { total_actions_completed: 1});

        await updateQuestObjectiveProgress(playerId, 'build', 'Farmstead', 1);

        logger.info(`Player ${playerId} raised a tier ${t.tier} farmstead at ${home.name} (${propertyId})`);
        return {
            success: true, xp, skillName: 'Carpentry',
            message: t.tier > 1
                ? `Your farmstead stands at last, with a barn to hold ${t.storageSlots} kinds of thing. The first field is yours to work.`
                : 'Your farmstead stands at last. The first field is yours to work.',
        };
    } catch (err) {
        logger.error(`resolveEstablish error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

export class UpgradeAbort extends Error {}

/**
 * Put up a farmstead for `ownerId` at `homeId`, inside the caller's
 * transaction, which has already taken the materials. Shared by a player's
 * own build and a hired carpenter's (services/hires.ts). Returns its id.
 */
export async function raiseFarmsteadWithin(trx: any, ownerId: number, homeId: number, t: HomesteadTier): Promise<number> {
    const [row] = await trx('player_properties').insert({
        player_id: ownerId, location_id: homeId, type: 'farmstead', tier: t.tier, plot_slots: 1,
        storage_slots: t.storageSlots,
    }).returning('id');
    const id: number = typeof row === 'object' ? row.id : row;
    await trx('farm_plots').insert({
        property_id: id, slot_index: 0, state: 'empty', soil_state: 'normal', seed_count: 0,
    });
    return id;
}

/**
 * Raise a farmstead one tier, to `next`. The tier flip is the gate: only a
 * farmstead still at the tier below grows, so the work is paid for once; any
 * other throws UpgradeAbort and the caller's transaction rolls back.
 */
export async function upgradeFarmsteadWithin(trx: any, propertyId: number, next: HomesteadTier): Promise<void> {
    const from = homesteadTier(next.tier - 1);
    if (!from || !next.upgrade) throw new UpgradeAbort('There is nothing more to build on.');
    const flipped = await trx('player_properties')
        .where({ id: propertyId, tier: from.tier, type: 'farmstead' })
        .update({ tier: next.tier, storage_slots: trx.raw('COALESCE(storage_slots, ?) + ?', [from.storageSlots, next.storageSlots - from.storageSlots]) });
    if (flipped !== 1) throw new UpgradeAbort('That work is already done.');
}

/** What building pays a carpenter: the work's time at their own level, a little over. */
export function buildXpFor(carpentryLevel: number, seconds: number): number {
    return Math.round(activeXpForSeconds(carpentryLevel, seconds) * ESTABLISH_XP_BONUS);
}

export async function resolveUpgrade(playerId: number, tierRaw: string | null): Promise<FarmActionResult> {
    try {
        const next = homesteadTier(Math.floor(Number(tierRaw)) || 0);
        if (!next?.upgrade) return { success: false, error: 'There is nothing more to build on.' };
        const { home, property } = await playerProperty(playerId);
        if (!home || !property) return { success: false, error: 'You have no farmstead here.' };
        const missingTool = await missingBuildTool(playerId);
        if (missingTool) return { success: false, error: missingTool.message };
        if (await skillLevel(playerId, 'Carpentry') < next.carpentry) return { success: false, error: `Requires Carpentry level ${next.carpentry}.` };
        const upgrade = next.upgrade;

        // The tier flip is the gate: only a farmstead still at the tier below
        // takes the materials and grows, so it can never be paid for twice.
        try {
            await db.transaction(async (trx) => {
                await upgradeFarmsteadWithin(trx, property.id, next);
                const took = await takeItemsWithin(trx, playerId, upgrade.cost.map((c) => ({ name: c.itemName, quantity: c.qty })));
                if (!took.ok) throw new UpgradeAbort('You no longer have the materials.');
            });
        } catch (e) {
            if (e instanceof UpgradeAbort) return { success: false, error: e.message };
            throw e;
        }

        const carpLvl = await skillLevel(playerId, 'Carpentry');
        const xp = buildXpFor(carpLvl, upgrade.seconds);
        await awardXp(playerId, 'Carpentry', xp);
        await incrementStats(playerId, { total_actions_completed: 1 });

        logger.info(`Player ${playerId} raised their farmstead at ${home.name} to tier ${next.tier}`);
        return {
            success: true, xp, skillName: 'Carpentry',
            message: `The new barn is up and roofed. Your farmstead holds ${next.storageSlots} kinds of thing now.`,
        };
    } catch (err) {
        logger.error(`resolveUpgrade error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

export async function resolveBuildPlot(playerId: number): Promise<FarmActionResult> {
    try {
        const { property } = await playerProperty(playerId);
        if (!property) return { success: false, error: 'You have no farmstead here.' };

        const missingTool = await missingBuildTool(playerId);
        if (missingTool) return { success: false, error: missingTool.message };

        const plots = await db('farm_plots').where({ property_id: property.id });
        const farmingLvl = await skillLevel(playerId, 'Farming');
        if (plots.length >= plotCapForLevel(farmingLvl, (await islandHere(db, playerId)).plot_max)) {
            return { success: false, error: 'You cannot work another field yet.' };
        }

        const cost = plotCost(plots.length + 1);
        const done = await db.transaction(async (trx) => {
            const took = await takeItemsWithin(trx, playerId, cost.map((c) => ({ name: c.itemName, quantity: c.qty })));
            if (!took.ok) return false;

            const nextIndex = plots.length ? Math.max(...plots.map(p => p.slot_index)) + 1 : 0;
            await trx('farm_plots').insert({
                property_id: property.id, slot_index: nextIndex, state: 'empty', soil_state: 'normal', seed_count: 0,
            });
            await trx('player_properties').where({ id: property.id }).update({ plot_slots: plots.length + 1 });
            return true;
        });
        if (!done) return { success: false, error: 'You no longer have the materials.' };

        // The Chronicle (services/chronicle.ts): the twentieth field makes a farm (Taiar's ceiling).
        if (plots.length + 1 === PLOT_MAX) noteDeed(db, { kind: 'field_twenty', playerId, data: { fields: PLOT_MAX } });

        const carpLvl = await skillLevel(playerId, 'Carpentry');
        const xp = activeXpForSeconds(carpLvl, BUILD_PLOT_SECONDS);
        await awardXp(playerId, 'Carpentry', xp);
        await incrementStats(playerId, { total_actions_completed: 1});

        return { success: true, xp, skillName: 'Carpentry', message: 'The new field is fenced and ready to break.' };
    } catch (err) {
        logger.error(`resolveBuildPlot error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

export async function resolveTill(playerId: number, plotIdRaw: string | null): Promise<FarmActionResult> {
    try {
        const plotId = plotIdRaw ? parseInt(plotIdRaw) : 0;
        const plot = await ownedPlot(playerId, plotId);
        if (!plot || plot.state !== 'empty') return { success: false, error: 'That plot could not be tilled.' };
        if (!(await equippedTool(playerId, 'hoe'))) {
            return { success: false, error: 'You need a hoe equipped to till the soil.' };
        }

        await db('farm_plots').where({ id: plotId }).update({ state: 'tilled' });

        const lvl = await skillLevel(playerId, 'Farming');
        const xp = activeXpForSeconds(lvl, TILL_SECONDS);
        await awardXp(playerId, 'Farming', xp);
        await incrementStats(playerId, { total_actions_completed: 1, total_plots_tilled: 1});

        await updateQuestObjectiveProgress(playerId, 'till', 'Field', 1);

        return { success: true, xp, skillName: 'Farming', message: 'The soil is broken and ready for seed.' };
    } catch (err) {
        logger.error(`resolveTill error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

export async function resolveSow(playerId: number, dataRaw: string | null): Promise<FarmActionResult> {
    try {
        const data = dataRaw ? JSON.parse(dataRaw) : null;
        if (!data) return { success: false, error: 'Sowing failed.' };
        const plot = await ownedPlot(playerId, data.p);
        if (!plot || plot.state !== 'tilled') return { success: false, error: 'That plot is no longer ready for seed.' };

        const crop = await db('crops').where({ id: data.c }).first();
        if (!crop) return { success: false, error: 'Unknown crop.' };

        const count = Math.max(1, Math.min(PLOT_CAPACITY, data.n));
        const now = new Date();
        const done = await db.transaction(async (trx) => {
            const took = await takeItemsWithin(trx, playerId, [{ name: crop.seed_item_name, quantity: count }]);
            if (!took.ok) return false;
            await trx('farm_plots').where({ id: plot.id }).update({
                state: 'growing', crop_id: crop.id, seed_count: count,
                planted_at: now, ready_at: new Date(now.getTime() + crop.grow_seconds * 1000),
                rested_since: null, tended: false,
                // Fresh seed in the ground, so the next harvest pays in full.
                harvests_since_sow: 0,
            });
            return true;
        });
        if (!done) return { success: false, error: `You no longer have ${count}x ${crop.seed_item_name}.` };

        const lvl = await skillLevel(playerId, 'Farming');
        const xp = activeXpForSeconds(lvl, count * SOW_SECONDS_PER_SEED);
        await awardXp(playerId, 'Farming', xp);
        await incrementStats(playerId, { total_actions_completed: 1, total_seeds_sown: 1});

        await updateQuestObjectiveProgress(playerId, 'sow', crop.name, count);

        return { success: true, xp, skillName: 'Farming', message: `${count} ${crop.name} sown. Now it needs only time.` };
    } catch (err) {
        logger.error(`resolveSow error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

/** No crop gives back every seed, ring or no ring: a field never seeds more fields than it took. */
export const SEED_RETURN_MAX = 0.9;

/** How many of `n` seeds come back, each on its own `chance`. */
export function rollSeeds(n: number, chance: number): number {
    if (n <= 0 || chance <= 0) return 0;
    let back = 0;
    for (let i = 0; i < n; i++) if (Math.random() < chance) back++;
    return back;
}

/** "6 Wild Grain kept back for sowing." or nothing. */
function seedsLine(n: number, seedItem: string): string {
    return n > 0 ? ` ${n} ${seedItem} kept back for sowing.` : '';
}

/**
 * One plot's harvest: the produce, the plot's next state, and what it paid.
 *
 * The single harvest and harvest-all both come through here, so there is one
 * set of harvest rules — the per-seed XP, the perennial regrowth rule, soil,
 * quest progress — and the bulk action cannot drift from the single one. It
 * gives the produce and moves the plot on, but deliberately does NOT award XP
 * or bump stats: the caller does that once, so a harvest-all of twenty fields
 * is one award and one socket push rather than twenty.
 */
async function harvestPlot(playerId: number, plot: any, level: number): Promise<{
    xp: number;
    /** The digging alone, which is what gold is priced from. */
    activeXp: number;
    crop: any;
    yieldQty: number;
    /** Seed that came back with the crop, crop chance and ring together. */
    seedsBack: number;
    soilChange: -1 | 0 | 1;
    /** What the scythe brought in beyond the hand's share; 0 without one. */
    scytheExtra: number;
    scytheName: string | null;
} | null> {
    if (plot.state !== 'growing' || !plot.crop_id) return null;
    const crop = await db('crops').where({ id: plot.crop_id }).first();
    if (!crop) return null;

    const soilBefore = plot.soil_state || 'normal';
    const byHand = Math.max(1, Math.round(plot.seed_count * crop.yield_per_seed * (SOIL_YIELD[soilBefore] ?? 1)));
    const scythe = await scytheFor(playerId, plot);
    const scytheExtra = scythe ? Math.max(1, Math.round(byHand * SCYTHE_YIELD_SHARE)) : 0;
    const yieldQty = byHand + scytheExtra;

    // Per-seed XP for the crop, shared by the field's place on the farm
    // (lib/holdingShare.ts), plus active pay for the digging in full. A
    // perennial's regrowth already pays a flat PERENNIAL_REGROWTH_SHARE and
    // takes no further share; its first harvest, which used a seed, does.
    const activeXp = activeXpForSeconds(level, plot.seed_count * HARVEST_SECONDS_PER_SEED);
    const regrowth = !!crop.is_perennial && Number(plot.harvests_since_sow) > 0;
    const share = regrowth ? 1 : holdingShare(await holdingRank(db, plot));
    const xp = Math.max(1, Math.round(harvestSeedXp(level, crop, plot.seed_count, Number(plot.harvests_since_sow) || 0) * share))
        + activeXp;

    await giveItem(playerId, crop.produce_item_name, yieldQty);

    // Seed kept back: each seed sown comes back with the crop's own chance, and
    // a Seedsaver's Ring (docs/talar-spec.md §8) adds its strength to that.
    // Only the seeds that took a sowing: a perennial's regrowth sowed nothing.
    let seedsBack = 0;
    if (crop.seed_item_name) {
        const sown = Number(plot.harvests_since_sow) > 0 ? 0 : Number(plot.seed_count) || 0;
        const base = Math.min(SEED_RETURN_MAX, Math.max(0, Number(crop.seed_return_chance) || 0));
        seedsBack = rollSeeds(sown, base);
        // A Ploughman's Lunch (provisionBonus 'seed_return') adds its points to the
        // chance, rolled like the ring's on the seeds the crop did not give back.
        const lunch = sown > 0 ? await provisionBonus(playerId, 'seed_return') : null;
        if (lunch) {
            const total = Math.min(SEED_RETURN_MAX, base + lunch.magnitude / 100);
            const extra = rollSeeds(sown - seedsBack, base >= 1 ? 0 : Math.max(0, (total - base) / (1 - base)));
            if (extra > 0) {
                seedsBack += extra;
                noteJewelry(db, playerId, `Your ${lunch.sourceItem} kept back ${extra} more ${crop.seed_item_name}.`);
            }
        }
        const ring = sown > 0 ? await jewelryAid(db, playerId, 'harvest') : null;
        if (ring) {
            // The ring's seeds come from those the crop did not give back, at
            // the chance that makes the total base + strength (capped).
            const total = Math.min(SEED_RETURN_MAX, base + ring.strength);
            const extra = rollSeeds(sown - seedsBack, base >= 1 ? 0 : (total - base) / (1 - base));
            if (extra > 0) {
                seedsBack += extra;
                noteJewelry(db, playerId, `Your ${ring.name} kept back ${extra} more ${crop.seed_item_name} for next year.`);
            }
        }
        if (seedsBack > 0) await giveItem(playerId, crop.seed_item_name, seedsBack);
    }

    // Hungry crops take from the soil, legumes give back, bushes are neutral.
    const dir: -1 | 0 | 1 = crop.soil_effect === 'restore' ? 1 : crop.soil_effect === 'neutral' ? 0 : -1;
    const soilAfter = dir === 0 ? soilBefore : shiftSoil(soilBefore, dir);

    if (crop.is_perennial && crop.regrow_seconds) {
        // Regrowth: the next harvest will not have used a seed.
        await db('farm_plots').where({ id: plot.id }).update({
            state: 'growing', planted_at: new Date(),
            ready_at: new Date(Date.now() + crop.regrow_seconds * 1000),
            soil_state: soilAfter, tended: false,
            harvests_since_sow: (Number(plot.harvests_since_sow) || 0) + 1,
        });
    } else {
        await db('farm_plots').where({ id: plot.id }).update({
            state: 'tilled', crop_id: null, seed_count: 0, planted_at: null, ready_at: null,
            soil_state: soilAfter, rested_since: new Date(), harvests_since_sow: 0,
        });
    }

    await updateQuestObjectiveProgress(playerId, 'harvest', crop.produce_item_name, 1);

    return { xp, activeXp, crop, yieldQty, seedsBack, soilChange: soilAfter === soilBefore ? 0 : dir, scytheExtra, scytheName: scythe?.name ?? null };
}

export async function resolveHarvest(playerId: number, plotIdRaw: string | null): Promise<FarmActionResult> {
    try {
        const plotId = plotIdRaw ? parseInt(plotIdRaw) : 0;
        const plot = await ownedPlot(playerId, plotId);
        if (!plot || plot.state !== 'growing' || !plot.crop_id) return { success: false, error: 'Nothing to harvest here.' };

        const lvl = await skillLevel(playerId, 'Farming');
        const done = await harvestPlot(playerId, plot, lvl);
        if (!done) return { success: false, error: 'Crop definition missing.' };

        await awardXp(playerId, 'Farming', done.xp);
        // Count the CROPS, not the harvest. "Bring in a thousand crops" read
        // one per lift of a whole field, so a 50-sheaf harvest counted as 1 and
        // the feat silently meant a thousand harvests.
        await incrementStats(playerId, {
            total_actions_completed: 1,
            total_crops_harvested: done.yieldQty,
        });

        const { crop } = done;
        return {
            success: true, xp: done.xp, skillName: 'Farming',
            itemName: crop.produce_item_name, quantity: done.yieldQty,
            goldBasisXp: [done.activeXp],
            message: (crop.is_perennial
                ? `You strip the ${crop.name.toLowerCase()} canes clean. They will bear again.`
                : `You lift the ${crop.name.toLowerCase()} crop from the earth.`)
                + (done.soilChange > 0
                    ? ' The ground is the better for having held it.'
                    : done.soilChange < 0
                        ? ' The soil is poorer for the taking.'
                        : '')
                + seedsLine(done.seedsBack, crop.seed_item_name)
                + (done.scytheExtra > 0 ? ` Your ${done.scytheName} cut it low: ${done.scytheExtra} more ${crop.produce_item_name} than the hand would take.` : ''),
            toolsUsed: done.scytheExtra > 0 ? ['scythe'] : [],
        };
    } catch (err) {
        logger.error(`resolveHarvest error: ${err}`);
        return { success: false, error: SERVER_ERROR };
    }
}

// ── harvest all ─────────────────────────────────────────────────────────────
// Every ripe field in one go, once a farm is big enough that doing them one by
// one is the chore. Husbandry has had feed-all, muck-all, collect-all and
// slaughter-all from the start; farming was the odd one out, and a twenty-plot
// farmer was clicking twenty separate harvests.
//
// It saves CLICKS, not time. The timer is the sum of every field's own harvest,
// and each field pays exactly what harvesting it alone would — same per-seed XP,
// same perennial rule, same soil — because it goes through harvestPlot above.

/**
 * Fields needed before Harvest All is offered. It brought every ripe field in
 * under one timer, all or nothing, so it waited for four fields to be worth it.
 * Now it is a chain of ordinary harvests (forum, 2026-11-11), so two will do.
 */
export const HARVEST_ALL_MIN_PLOTS = 2;

/** Ripe plots on a farmstead, in slot order. */
async function ripePlots(propertyId: number) {
    const now = Date.now();
    const growing = await db('farm_plots')
        .where({ property_id: propertyId, state: 'growing' })
        .whereNotNull('crop_id')
        .orderBy('slot_index', 'asc');
    return growing.filter((p: any) => p.ready_at && new Date(p.ready_at).getTime() <= now);
}

export async function startHarvestAll(playerId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const { home, property } = await playerProperty(playerId);
    if (!home || !property) return { ok: false, error: 'You have no farmstead here.' };

    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    if (!player || player.current_location_id !== home.id) {
        return { ok: false, error: 'You must be at your farmstead to bring in the harvest.' };
    }

    const ripe = await ripePlots(property.id);
    if (ripe.length === 0) return { ok: false, error: 'Nothing is ready to harvest yet.' };
    if (ripe.length < HARVEST_ALL_MIN_PLOTS) {
        return { ok: false, error: 'Only one field is ready. Harvest it on its own.' };
    }
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    // One field at a time, each on its own timer, in slot order. The fields
    // are fixed when the work BEGINS: a crop that ripens on the way is not
    // added, or its seconds would never have been spent.
    const seconds = await harvestSecondsFor(playerId, ripe[0]);
    const plotIds = ripe.map((p: any) => p.id).join(',');
    const started = await startAction(playerId, 'farm_harvest_all', seconds, plotIds, home.id);
    return { ok: true, timerSeconds: started };
}

/** One step of a chain of farm work: what this step paid, and the next step, if any. */
export interface FarmChainStep {
    result: FarmActionResult
    next: { seconds: number; actionData: string } | null
}

/**
 * One field of a Harvest All: harvest the first field on the list, exactly as
 * harvesting it on its own does (same timer, XP, yield and seeds), then name
 * the next. It used to bring every field in at the end of one long timer, so
 * stopping part-way kept nothing (forum, 2026-11-11). Fields uprooted or
 * harvested by hand on the way are skipped.
 */
export async function resolveHarvestStep(playerId: number, plotIdsRaw: string | null): Promise<FarmChainStep> {
    const ids = (plotIdsRaw || '').split(',').map((s) => parseInt(s)).filter((n) => n > 0);
    let result: FarmActionResult | null = null;
    while (ids.length && !result) {
        const r = await resolveHarvest(playerId, String(ids.shift()));
        if (r.success) result = r;
        else if (r.error === SERVER_ERROR) return { result: r, next: null };
    }
    if (!result) return { result: { success: false, error: 'The fields had nothing left to give.' }, next: null };

    const waiting: any[] = [];
    for (const id of ids) {
        const plot = await ownedPlot(playerId, id);
        if (plot && plot.state === 'growing' && plot.crop_id) waiting.push(plot);
    }
    if (!waiting.length) return { result, next: null };
    result.message = `${result.message ? `${result.message} ` : ''}${waiting.length} field${waiting.length === 1 ? '' : 's'} still to bring in.`;
    return {
        result,
        next: {
            seconds: await buffedSeconds(playerId, 'Farming', await harvestSecondsFor(playerId, waiting[0])),
            actionData: waiting.map((p) => p.id).join(','),
        },
    };
}

// ── till all, sow all ───────────────────────────────────────────────────────
// Chains of single tills and sows, one field a step, exactly as Harvest All is
// (Nathan, 2026-12-03): each field on its own timer, paying what working it by
// hand pays, so stopping part-way keeps every field already done. Tilling finds
// gold per field (farm_till_all in GOLD_FIND_ACTIONS), as Harvest All does and
// as every repeating gatherer does per action; sowing finds none, alone or not.
// The fields are fixed when the work begins, in slot order.

/** Fields Till All and Sow All ask for: one field is worked on its own. */
export const BULK_FIELD_MIN = HARVEST_ALL_MIN_PLOTS;

async function plotsInState(propertyId: number, state: string) {
    return db('farm_plots').where({ property_id: propertyId, state }).orderBy('slot_index', 'asc');
}

/** Standing at the homestead, with a property: what Harvest All asks first. */
async function atFarmstead(playerId: number, doing: string) {
    const { home, property } = await playerProperty(playerId);
    if (!home || !property) return { error: 'You have no farmstead here.' };
    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    if (!player || player.current_location_id !== home.id) return { error: `You must be at your farmstead to ${doing}.` };
    return { home, property };
}

export async function startTillAll(playerId: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const at = await atFarmstead(playerId, 'till the fields');
    if ('error' in at) return { ok: false, error: at.error };
    const empty = await plotsInState(at.property.id, 'empty');
    if (empty.length === 0) return { ok: false, error: 'Every field is already worked.' };
    if (empty.length < BULK_FIELD_MIN) return { ok: false, error: 'Only one field wants tilling. Till it on its own.' };
    const hoe = await equippedTool(playerId, 'hoe');
    if (!hoe) return { ok: false, error: 'You need a hoe equipped to till the soil.' };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const seconds = await tillSecondsFor(playerId, hoe);
    const started = await startAction(playerId, 'farm_till_all', seconds, empty.map((p: any) => p.id).join(','), at.home.id);
    return { ok: true, timerSeconds: started };
}

/** One field of a Till All: tilled exactly as tilling it alone, then the next named. */
export async function resolveTillStep(playerId: number, plotIdsRaw: string | null): Promise<FarmChainStep> {
    const ids = (plotIdsRaw || '').split(',').map((s) => parseInt(s)).filter((n) => n > 0);
    let result: FarmActionResult | null = null;
    while (ids.length && !result) {
        const id = ids.shift()!;
        const plot = await ownedPlot(playerId, id);
        if (!plot || plot.state !== 'empty') continue;   // worked by hand on the way
        const r = await resolveTill(playerId, String(id));
        if (!r.success) return { result: r, next: null };   // the hoe went, or a fault
        result = r;
    }
    if (!result) return { result: { success: false, error: 'The fields were already worked.' }, next: null };

    const waiting: any[] = [];
    for (const id of ids) {
        const plot = await ownedPlot(playerId, id);
        if (plot && plot.state === 'empty') waiting.push(plot);
    }
    if (!waiting.length) return { result, next: null };
    const hoe = await equippedTool(playerId, 'hoe');
    if (!hoe) return { result, next: null };
    result.message = `${result.message ? `${result.message} ` : ''}${waiting.length} field${waiting.length === 1 ? '' : 's'} still to till.`;
    return {
        result,
        next: {
            seconds: await buffedSeconds(playerId, 'Farming', await tillSecondsFor(playerId, hoe)),
            actionData: waiting.map((p) => p.id).join(','),
        },
    };
}

export async function startSowAll(playerId: number, cropId: number, seedCount: number): Promise<{ ok: boolean; error?: string; timerSeconds?: number }> {
    const at = await atFarmstead(playerId, 'sow the fields');
    if ('error' in at) return { ok: false, error: at.error };

    const crop = await db('crops').where({ id: cropId, is_active: true }).first();
    if (!crop) return { ok: false, error: 'Unknown crop.' };
    const farmingLvl = await skillLevel(playerId, 'Farming');
    if (farmingLvl < crop.plant_level) return { ok: false, error: `Requires Farming level ${crop.plant_level}.` };
    if (crop.region && !crop.grows_anywhere && at.home.region !== crop.region) {
        return { ok: false, error: `${crop.name} will not take root in this soil.` };
    }

    const tilled = await plotsInState(at.property.id, 'tilled');
    if (tilled.length === 0) return { ok: false, error: 'No field is tilled and ready for seed.' };
    if (tilled.length < BULK_FIELD_MIN) return { ok: false, error: 'Only one field is ready for seed. Sow it on its own.' };

    // As many fields as the seed in the pack fills, each with the same count.
    const count = Math.max(1, Math.min(PLOT_CAPACITY, Math.floor(Number(seedCount)) || 1));
    const held = await inventoryQty(playerId, crop.seed_item_name);
    const fields = Math.min(tilled.length, Math.floor(held / count));
    if (fields === 0) return { ok: false, error: `You need ${count}x ${crop.seed_item_name}.` };
    if (fields < BULK_FIELD_MIN) return { ok: false, error: `You have seed for only one field of ${count}. Sow it on its own.` };
    if (await busy(playerId)) return { ok: false, error: 'You are already performing an action.' };

    const plots = tilled.slice(0, fields).map((p: any) => p.id);
    const started = await startAction(playerId, 'farm_sow_all', count * SOW_SECONDS_PER_SEED,
        JSON.stringify({ c: crop.id, n: count, p: plots }), at.home.id);
    return { ok: true, timerSeconds: started };
}

/** One field of a Sow All: sown exactly as sowing it alone, then the next named. */
export async function resolveSowStep(playerId: number, dataRaw: string | null): Promise<FarmChainStep> {
    let data: { c: number; n: number; p: number[] } | null = null;
    try { data = dataRaw ? JSON.parse(dataRaw) : null; } catch { data = null; }
    if (!data || !Array.isArray(data.p)) return { result: { success: false, error: 'Sowing failed.' }, next: null };
    const ids = data.p.map((n) => Math.floor(Number(n))).filter((n) => n > 0);

    let result: FarmActionResult | null = null;
    while (ids.length && !result) {
        const id = ids.shift()!;
        const plot = await ownedPlot(playerId, id);
        if (!plot || plot.state !== 'tilled') continue;   // sown by hand on the way
        const r = await resolveSow(playerId, JSON.stringify({ p: id, c: data.c, n: data.n }));
        if (!r.success) return { result: r, next: null };   // out of seed, or a fault
        result = r;
    }
    if (!result) return { result: { success: false, error: 'The fields were already sown.' }, next: null };

    const waiting: number[] = [];
    for (const id of ids) {
        const plot = await ownedPlot(playerId, id);
        if (plot && plot.state === 'tilled') waiting.push(id);
    }
    if (!waiting.length) return { result, next: null };
    result.message = `${result.message ? `${result.message} ` : ''}${waiting.length} field${waiting.length === 1 ? '' : 's'} still to sow.`;
    return {
        result,
        next: {
            seconds: await buffedSeconds(playerId, 'Farming', data.n * SOW_SECONDS_PER_SEED),
            actionData: JSON.stringify({ c: data.c, n: data.n, p: waiting }),
        },
    };
}
