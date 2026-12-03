import { Router, Request, Response } from 'express';
import db from '../db';
import { logger } from '../lib/logger';
import { xpForLevel } from '../services/xp';
import { plotCost, plotCapForLevel, FARMSTEAD_TOWN, PERENNIAL_REGROWTH_SHARE } from '../services/farming';
import { BUILD_SECONDS } from '../services/guildHall';
import { ESTABLISH_COST, ESTABLISH_SECONDS, SHOP_TOWN, SHOP_TIERS, CARPENTRY_REQ, SALE_TAX_RATE } from '../services/shops';
import { extraQueries, talarPathRows } from '../services/manualQueries';
import { buildItemPage, buildKindPage } from '../services/itemPage';
import { buildSpellPage, spellIndexRows } from '../services/spellPage';
import { searchManual } from '../services/manualSearch';
import { gateSkill } from '../services/equipGates';

// The Manual's dynamic data blocks (docs/manual-spec.md §4).
//
// Manual prose is authored markdown served as a static asset. Numbers are NOT —
// they are read live from the same tables the game executes against, so a recipe
// added through the admin Content tab is correct in the manual before anyone
// writes a word about it.
//
// Content can only invoke queries registered here. A directive never carries a
// table name or SQL — it carries a registry key. Unknown key = 404.
//
// PUBLIC: no requireAuth. The manual page must render logged out.

const router = Router();

// ── response shape ──────────────────────────────────────────────────────────
// Every query returns this, so the client renders any block generically and new
// queries need zero client work.
export interface ManualTable {
    title: string;
    columns: {
        key: string;
        label: string;
        align?: 'left' | 'right';
        /**
         * Row key holding an ITEM NAME to draw an icon from. The display text and
         * the icon source differ often enough to need separating: a recipe is
         * called "Tie Snare" but produces a "Snare". The client resolves the image
         * by name and hides it silently when there is no art yet, so a missing
         * icon costs nothing.
         */
        icon?: string;
    }[];
    rows: Record<string, string | number>[];
    note?: string;
    /** Item name for an icon beside the table's own title. */
    icon?: string;
}

// ── cache ───────────────────────────────────────────────────────────────────
// This data changes on content edits, not per request.
const TTL_MS = 60_000;
const cache = new Map<string, { at: number; data: ManualTable }>();

function cached(key: string): ManualTable | null {
    const hit = cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > TTL_MS) {
        cache.delete(key);
        return null;
    }
    return hit.data;
}

/** Clear the manual cache. Call after bulk content edits if you want it instant. */
export function clearManualCache(): void {
    cache.clear();
}

// ── helpers ─────────────────────────────────────────────────────────────────
function fmtSeconds(s: number): string {
    if (s < 60) return `${s}s`;

    const m = Math.floor(s / 60);
    const rem = s % 60;
    if (m < 60) return rem ? `${m}m ${rem}s` : `${m}m`;

    const h = Math.floor(m / 60);
    const mins = m % 60;
    // "4h", not "4h 0m".
    return mins ? `${h}h ${mins}m` : `${h}h`;
}

function fmtNumber(n: number): string {
    return n.toLocaleString('en-US');
}

// ── Where recipe work happens ───────────────────────────────────────────────
//
// Recipe work is town-locked. The gate lives in the client: LocationPanel opens a
// craft submenu only in that craft's town, so nowhere else offers the work.
//
//   Emberra  → Forge       → Smithing
//   Verdale  → Workshop    → Carpentry
//   Caliwen  → Craftworks  → Crafting (tanning included)
//   Novita   → Farmstead   → Farming
//
// Those four cover every row in `recipes`; no recipe is gated by any other skill.
// `recipes.station` is NOT the gate — it governs the public-bench timer penalty
// (the legacy `usingBlacksmith ? timer * 2 : timer`), which is why a station can
// be null on work that is still town-locked.
//
// Note that setupWorkstation() itself does not check location, so the server
// would accept a workstation raised anywhere. Unreachable through the UI, but it
// means the town lock is enforced by content rather than by code.
const RECIPE_TOWNS: Record<string, string> = {
    smithing: 'Emberra',
    carpentry: 'Verdale',
    crafting: 'Caliwen',
    farming: 'Your homestead',
    // Churning and pressing happen at the farmstead, the same as tilling.
    // Missing this line is why Churn Butter and Press Cheese both read
    // "Where: Unknown" — exactly the failure the note below warns about, one
    // skill later.
    husbandry: 'Your homestead',
    cooking: 'Phoenwick',
};

/**
 * The town a bench of a given STATION type stands in.
 *
 * Keyed on the station rather than the skill, because that is what the recipe
 * row actually carries. A per-skill map has to be remembered every time a skill
 * ships, and Cooking proved the point: every one of its recipes read "Unknown"
 * because nobody added a line here.
 */
const STATION_TOWNS: Record<string, string> = {
    smithing: 'Emberra',
    carpentry: 'Verdale',
    tanning: 'Caliwen',
    cooking: 'Phoenwick',
    // Geosper's public lapidary (services/workstations.ts PUBLIC_STATIONS).
    lapidary: 'Caliwen',
};

/** The town a skill's recipe work belongs to, or null if the skill has none. */
function recipeTown(skill: string): string | null {
    return RECIPE_TOWNS[skill.toLowerCase()] ?? null;
}

/**
 * The town, or a complaint in the log.
 *
 * "Unknown" printed to a player is indistinguishable from a broken page, and it
 * has now happened twice for the same reason: a skill shipped and nobody added
 * a line to the maps above. Cooking did it, then Husbandry did it. The word
 * still appears, because inventing a town would be worse, but it no longer
 * appears silently.
 */
function townOrComplain(skill: string): string {
    const town = recipeTown(skill);
    if (town) return town;
    logger.warn(`[manual] no town mapped for skill "${skill}" — its recipes will read "Unknown"`);
    return 'Unknown';
}

/**
 * Where one recipe is made.
 *
 * Station first, since it is the truth on the row; the skill map is the
 * fallback. A station-less recipe is done anywhere, which is worth saying
 * rather than leaving blank.
 */
function recipeWhere(skill: string, station: string | null, requiredTools: string | null, benchTowns: Map<string, string[]> = new Map()): string {
    // A station-less recipe still belongs to its skill's town. Cut Granite Block
    // names no bench and is Caliwen work all the same, so the skill map is the
    // right answer here rather than "Anywhere".
    if (!station) {
        // A skill's benchless work, where a bench of the skill's own name
        // stands (Crafting: Caliwen or Wendhaven).
        const towns = benchTowns.get(skill.toLowerCase());
        return towns?.length ? towns.join(' or ') : townOrComplain(skill);
    }

    // Every town that allows this bench (locations.bench_types), so Serph
    // work reads "Emberra or Mettlefell"; the fixed map is the fallback.
    const listed = benchTowns.get(String(station).toLowerCase());
    const town = (listed?.length ? listed.join(' or ') : null) ?? STATION_TOWNS[String(station).toLowerCase()] ?? recipeTown(skill);
    if (!town) return townOrComplain(skill);

    // A cooking recipe that names no tool needs only a fire, and a campfire is
    // a fire. Worth saying: it is the difference between walking to Phoenwick
    // and cooking where you stand.
    if (String(station).toLowerCase() === 'cooking') {
        let tools: string[] = [];
        try { tools = requiredTools ? JSON.parse(requiredTools) : []; } catch { tools = []; }
        if (tools.length === 0) return `${town} or a campfire`;
    }
    return town;
}

interface PathRow { level: number; unlock: string; island: string; where: string; iconName: string | null; details: string }

/**
 * Training-path rows for the level gates that live in tables of their own
 * (the same ones services/unlocks.ts names for the level-up pop-up).
 */
async function otherPathRows(s: string): Promise<PathRow[]> {
    const rows: PathRow[] = [];
    if (s === 'foraging') {
        const habitats = await db('foraging_habitats as h').leftJoin('locations as l', 'l.id', 'h.location_id')
            .where('h.is_active', true)
            .select('h.name', 'h.required_level', 'h.base_timer', 'l.name as where', 'l.region as island');
        for (const h of habitats) {
            rows.push({ level: h.required_level, unlock: h.name, island: h.island || '', where: h.where || 'Unknown',
                iconName: null, details: `Search · ${fmtSeconds(h.base_timer)}` });
        }
    }
    if (s === 'hunting') {
        const animals = await db('huntable_animals as a').leftJoin('locations as l', 'l.id', 'a.location_id')
            .where('a.is_active', true)
            .select('a.name', 'a.required_level', 'a.base_timer', 'a.base_catch_chance', 'a.xp_success', 'l.name as where', 'l.region as island');
        for (const a of animals) {
            rows.push({ level: a.required_level, unlock: a.name, island: a.island || '', where: a.where || 'Unknown',
                iconName: null, details: `Hunt · ${fmtSeconds(a.base_timer)} · ${a.base_catch_chance}% to start · ${a.xp_success} XP` });
        }
        const traps = await db('trap_types').where({ is_active: true }).select('name', 'item_name', 'required_level');
        for (const t of traps) {
            rows.push({ level: t.required_level, unlock: t.name, island: '', where: 'Any trapping ground',
                iconName: t.item_name, details: 'Set and leave' });
        }
    }
    if (s === 'husbandry') {
        const species = await db('animal_species').where({ is_active: true })
            .select('name', 'husbandry_level', 'baby_item_name', 'pen_type');
        for (const a of species) {
            rows.push({ level: a.husbandry_level, unlock: a.name, island: '', where: 'Your homestead',
                iconName: a.baby_item_name, details: `Raise · ${a.pen_type}` });
        }
    }
    if (s === 'carpentry' || s === 'wayfaring') {
        const column = s === 'carpentry' ? 'build_level' : 'sail_level';
        const boats = await db('vessel_types').where({ is_active: true }).select('name', 'tier', column);
        for (const b of boats) {
            rows.push({ level: b[column], unlock: s === 'carpentry' ? `Build a ${b.name}` : `Sail a ${b.name}`,
                island: '', where: s === 'carpentry' ? 'A slip' : 'At sea', iconName: null, details: `Tier ${b.tier} boat` });
        }
    }
    if (s === 'carpentry') {
        const { HOMESTEAD_TIERS } = await import('../services/farming');
        for (const t of HOMESTEAD_TIERS) {
            if (t.tier > 1) rows.push({ level: t.carpentry, unlock: `A tier ${t.tier} homestead`, island: '', where: 'Your homestead', iconName: null, details: 'Build or raise' });
        }
        for (const [n, t] of Object.entries(SHOP_TIERS)) {
            if (Number(n) > 1) rows.push({ level: t.carpentry, unlock: `A tier ${n} shop`, island: '', where: 'A port', iconName: null, details: 'Build or raise' });
        }
        const halls = await db('guild_hall_tiers').where('tier', '>', 1).select('tier', 'build_level');
        for (const h of halls) rows.push({ level: h.build_level, unlock: `A guild hall's tier ${h.tier}`, island: '', where: 'Your guild hall', iconName: null, details: 'Built with your guild' });
    }
    if (s === 'cooking') {
        const { BREW_LEVEL, BREW_SECONDS, maxBatchesFor } = await import('../services/brewing');
        rows.push({ level: BREW_LEVEL, unlock: 'Brewing Ale', island: '', where: 'The cask at Mettlefell', iconName: 'Ale',
            details: `${maxBatchesFor(BREW_LEVEL)} batches a cask · ${fmtSeconds(BREW_SECONDS)}` });
        for (let lv = BREW_LEVEL + 1; lv <= 100; lv++) {
            if (maxBatchesFor(lv) > maxBatchesFor(lv - 1)) {
                rows.push({ level: lv, unlock: `A cask of ${maxBatchesFor(lv)} batches`, island: '', where: 'The cask at Mettlefell', iconName: 'Ale', details: 'More Ale a brew' });
            }
        }
    }
    // Gear this skill gates (services/equipGates.ts): Wayfaring's mounts, a
    // trade's own tools. Melee and Defense have tables of their own.
    if (s !== 'melee' && s !== 'defense' && s !== 'constitution') {
        const gear = await db('items').where({ is_active: true }).where('level_required', '>', 0)
            .select('name', 'level_required', 'weapon_form', 'armour', 'subtype', 'aim', 'power', 'type');
        // A tool this skill also makes is already a recipe row.
        const made = new Set((await db('recipes').whereRaw('LOWER(skill) = ?', [s]).pluck('output_item_name')) as string[]);
        for (const g of gear) {
            if ((gateSkill(g) ?? '').toLowerCase() !== s || made.has(g.name)) continue;
            rows.push({ level: g.level_required, unlock: g.name, island: '', where: g.type === 'mount' ? 'Ridden' : 'Worn or held',
                iconName: g.name, details: g.type === 'mount' ? 'A mount' : g.subtype === 'sailors_set' ? 'A sea journey 1% shorter' : 'A tool of the trade' });
        }
    }
    const roads = await db('location_connections as c')
        .join('locations as a', 'a.id', 'c.from_location_id')
        .join('locations as b', 'b.id', 'c.to_location_id')
        .whereRaw('LOWER(c.required_skill) = ?', [s])
        .select('a.name as from', 'b.name as to', 'a.region as island', 'c.required_level as level');
    for (const r of roads) {
        rows.push({ level: r.level, unlock: `The road to ${r.to}`, island: r.island || '', where: r.from, iconName: null, details: 'Travel' });
    }
    return rows;
}

// ── registry ────────────────────────────────────────────────────────────────
type QueryHandler = (param: string | undefined) => Promise<ManualTable>;

const registry: Record<string, QueryHandler> = {
    // Skill reference tables live in services/manualQueries.ts. Split out
    // because this file was already long, and because those are pure data
    // shaping with no routing concern of their own.
    ...extraQueries,

    /**
     * Everything a skill unlocks, by level: gathering nodes and craft recipes in
     * one ladder. Gathering skills live in resource_nodes, crafting skills in the
     * unified recipes table, and several skills have both.
     */
    'training-path': async (param) => {
        const skill = (param || '').trim();
        if (!skill) throw new Error('training-path requires a skill');

        const nodes = await db('resource_nodes')
            .leftJoin('locations', 'resource_nodes.location_id', 'locations.id')
            .whereRaw('LOWER(resource_nodes.skill) = ?', [skill.toLowerCase()])
            .where('resource_nodes.is_active', true)
            .select(
                'resource_nodes.name',
                'resource_nodes.required_level',
                'resource_nodes.base_timer',
                'resource_nodes.xp_reward',
                'locations.name as location_name',
                'locations.region as island',
            );

        const recipes = await db('recipes')
            .whereRaw('LOWER(skill) = ?', [skill.toLowerCase()])
            .where('is_active', true)
            .select(
                'name',
                'required_level',
                'output_item_name',
                'output_qty',
                'timer_seconds',
                'xp',
                'station',
                'required_tools',
            );

        // Farming's real progression is neither a node nor a recipe: what you can
        // sow at what level lives in its own table, so without this the Farming
        // page showed only the grain and flax processing recipes.
        const crops = skill.toLowerCase() === 'farming'
            ? await db('crops').where({ is_active: true }).select(
                'name',
                'seed_item_name',
                'produce_item_name',
                'plant_level',
                'grow_seconds',
                'yield_per_seed',
                'seed_return_chance',
                'xp_per_seed',
                'soil_effect',
                'is_perennial',
                'regrow_seconds',
                'region',
                'grows_anywhere',
            )
            : [];

        // Fishing has the same problem Farming does: a fish is neither a resource
        // node nor a recipe, it is a row in fish_species, and all three pieces of
        // fishing gear are made by OTHER skills (rod by Carpentry, net by
        // Crafting, hook by Smithing). Without this the Fishing page would be
        // completely empty rather than merely thin.
        const fish = skill.toLowerCase() === 'fishing'
            ? await db('fish_species')
                .leftJoin('locations', 'fish_species.location_id', 'locations.id')
                .where('fish_species.is_active', true)
                .select(
                    'fish_species.name',
                    'fish_species.item_name',
                    'fish_species.required_level',
                    'fish_species.bait_category',
                    'fish_species.time_window',
                    'fish_species.window_exclusive',
                    'fish_species.seasons',
                    'fish_species.season_exclusive',
                    'fish_species.min_weight_cw',
                    'fish_species.max_weight_cw',
                    'fish_species.xp',
                    'fish_species.kind',
                    'locations.name as location_name',
                    'locations.region as island',
                )
            : [];

        // Talar's ladder is stones to fill, spells and jewelry, none of them
        // nodes or recipes (services/manualQueries.ts).
        const talar = skill.toLowerCase() === 'talar' ? await talarPathRows() : [];

        // The rest of the level gates services/unlocks.ts lists, which are
        // neither nodes nor recipes: habitats, quarry, traps, animals to raise,
        // boats, buildings, gear, and roads. Without these the Foraging,
        // Hunting, and Wayfaring tables were empty.
        const other = await otherPathRows(skill.toLowerCase());

        const benchTowns = new Map<string, string[]>();
        for (const l of await db('locations').whereRaw("bench_types <> '{}'").orderBy('id').select('name', 'bench_types')) {
            for (const t of (l.bench_types as string[]) ?? []) benchTowns.set(t, [...(benchTowns.get(t) ?? []), l.name]);
        }

        // Each island's homestead ground (the islands table), where its crops
        // are sown; Antura's crops read "Novita" before this.
        const homesteadOf = new Map<string, string>(
            (await db('islands').select('name', 'homestead_place'))
                .map((i: { name: string; homestead_place: string }) => [i.name, i.homestead_place]));

        const rows = [
            ...talar,
            ...other,
            ...fish.map((f) => {
                const notes = [`${f.xp} XP`];
                if (f.bait_category) notes.push(`takes ${f.bait_category}`);
                if (f.time_window) {
                    notes.push(f.window_exclusive ? `${f.time_window} only` : `favours ${f.time_window}`);
                }
                if (f.seasons) {
                    notes.push(f.season_exclusive
                        ? `${String(f.seasons).replace(/,/g, ' and ')} only`
                        : `favours ${String(f.seasons).replace(/,/g, ' and ')}`);
                }
                // Salvage (fish_species.kind) is not weighed.
                if (f.kind === 'fish') {
                    notes.push(`${(Number(f.min_weight_cw) / 100).toFixed(2)} to ${(Number(f.max_weight_cw) / 100).toFixed(2)} lb`);
                } else {
                    notes.push('salvage');
                }
                return {
                    level: f.required_level,
                    unlock: f.name,
                    island: f.island || '',
                    where: f.location_name || 'Unknown',
                    iconName: f.item_name,
                    details: notes.join(' · '),
                };
            }),
            ...crops.map((c) => {
                // The row names what its picture shows and its link opens: the
                // harvest. It used to name the crop, so the Wild Grain crop's
                // row showed Grain Sheaves and linked to Grain Sheaves under the
                // words "Wild Grain" (forum, 2026-09). Where the two differ, the
                // seed is said in words instead.
                const notes = [
                    c.name !== c.produce_item_name
                        ? `Sow ${c.seed_item_name} · ${fmtSeconds(c.grow_seconds)} to grow`
                        : `Sow · ${fmtSeconds(c.grow_seconds)} to grow`,
                    `${c.yield_per_seed} per seed`,
                    ...(Number(c.seed_return_chance) > 0
                        ? [`about ${Math.round(Number(c.seed_return_chance) * 10)} in 10 seeds come back`]
                        : []),
                    // Per seed, which is how it is paid. A perennial pays that in
                    // full on its first harvest and a fifth of it on every
                    // regrowth, since it only ever used one seed.
                    c.is_perennial
                        ? `${c.xp_per_seed} XP per seed first harvest, ${Math.round(c.xp_per_seed * PERENNIAL_REGROWTH_SHARE)} after`
                        : `${c.xp_per_seed} XP per seed`,
                ];
                if (c.soil_effect === 'restore') notes.push('restores soil');
                else if (c.soil_effect === 'neutral') notes.push('leaves soil be');
                if (c.is_perennial) {
                    notes.push(c.regrow_seconds
                        ? `regrows in ${fmtSeconds(c.regrow_seconds)}`
                        : 'perennial');
                }

                return {
                    level: c.plant_level,
                    unlock: c.produce_item_name,
                    // grows_anywhere crops ignore the island lock, so they belong
                    // to no island in particular.
                    island: c.grows_anywhere ? '' : (c.region || ''),
                    where: homesteadOf.get(c.region) ?? FARMSTEAD_TOWN,
                    iconName: c.produce_item_name,
                    details: notes.join(' · '),
                };
            }),
            ...nodes.map((n) => ({
                level: n.required_level,
                unlock: n.name,
                // Islands are locations.region. Recipes have a station but no place,
                // so they belong to no island in particular and stay blank.
                island: n.island || '',
                where: n.location_name || 'Unknown',
                iconName: n.name,
                details: `Gather · ${fmtSeconds(n.base_timer)} · ${n.xp_reward} XP`,
            })),
            ...recipes.map((r) => ({
                level: r.required_level,
                unlock: r.name,
                island: '',
                where: recipeWhere(skill, r.station, r.required_tools, benchTowns),
                iconName: r.output_item_name,
                details:
                    `Make ${r.output_qty > 1 ? `${r.output_qty}× ` : ''}${r.output_item_name}`
                    + ` · ${fmtSeconds(r.timer_seconds)} · ${r.xp} XP`,
            })),
        ].sort((a, b) => a.level - b.level || String(a.unlock).localeCompare(String(b.unlock)));

        // Talaran is the world; Taiar Island is only its first island. The island
        // column appears on its own once a skill actually spans more than one, so
        // these tables stay honest as content grows without needing an edit here.
        const islands = new Set(rows.map((r) => r.island).filter(Boolean));

        const columns: ManualTable['columns'] = [
            { key: 'level', label: 'Level', align: 'right' },
            { key: 'unlock', label: 'Unlocks', icon: 'iconName' },
        ];
        if (islands.size > 1) columns.push({ key: 'island', label: 'Island' });
        columns.push({ key: 'where', label: 'Where' }, { key: 'details', label: 'Details' });

        return {
            title: `${skill}: what opens, and when`,
            columns,
            rows,
            note: islands.size === 1
                ? `All of it on ${[...islands][0]}, for now.`
                : undefined,
        };
    },

    /**
     * The XP ladder. Read from the live formula in services/xp.ts rather than a
     * stored table — adjusting the curve never needs a migration, and this block
     * follows it automatically.
     */
    'xp-curve': async () => {
        const levels = [2, 5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100];
        const rows = levels.map((lvl) => ({
            level: lvl,
            step: fmtNumber(xpForLevel(lvl) - xpForLevel(lvl - 1)),
            total: fmtNumber(xpForLevel(lvl)),
        }));

        return {
            title: 'The cost of a level',
            columns: [
                { key: 'level', label: 'Level', align: 'right' },
                { key: 'step', label: 'XP for this level', align: 'right' },
                { key: 'total', label: 'XP from the start', align: 'right' },
            ],
            rows,
            note: 'Every skill uses this same ladder. Only the earning rate differs.',
        };
    },

    /**
     * Field costs at a farmstead. Escalates per plot; the cap is gated on Farming
     * level. Both read from the constants in services/farming.ts.
     */
    // Read from services/shops.ts rather than restated here, so the Manual
    // cannot quietly disagree with the game about what a shop costs.
    'shop-cost': async () => {
        // One shop on each island, in its port (islands.shop_town), by tier.
        const ports = ((await db('islands').orderBy('display_order').pluck('shop_town')) as string[]).filter(Boolean);
        const mins = (sec: number) => `${Math.round(sec / 60)} minutes`;
        const costWords = (cost: { itemName: string; qty: number }[]) => cost.map(c => `${c.qty.toLocaleString('en-US')} ${c.itemName}`).join(', ');
        const tiers = Object.entries(SHOP_TIERS).map(([n, t]) => ({ n: Number(n), t })).sort((a, b) => a.n - b.n);
        return {
            title: 'Raising a shop',
            columns: [
                { key: 'what', label: 'Tier' },
                { key: 'level', label: 'Carpentry', align: 'right' },
                { key: 'cost', label: 'Costs' },
                { key: 'time', label: 'Time', align: 'right' },
                { key: 'holds', label: 'Holds' },
            ],
            rows: tiers.flatMap(({ n, t }) => {
                const holds = `${t.storageSlots} in store, ${t.sellSlots} for sale, ${t.buySlots} to buy`;
                const rows = [{ what: n === 1 ? 'Tier 1' : `Tier ${n}, built outright`, level: t.carpentry, cost: costWords(t.build.cost), time: mins(t.build.seconds), holds }];
                if (t.upgrade) rows.push({ what: `Raised to tier ${n}`, level: t.carpentry, cost: costWords(t.upgrade.cost), time: mins(t.upgrade.seconds), holds });
                return rows;
            }),
            note: `One shop per player on each island, raised in its port (${ports.join(' or ')}), with a mallet and saw equipped. It trades while you are away, and ${Math.round(SALE_TAX_RATE * 100)}% of every sale is a tithe that leaves the world.`,
        };
    },

    'plot-costs': async () => {
        const rows = [];
        for (let plot = 1; plot <= 10; plot++) {
            const cost = plotCost(plot);
            // Lowest Farming level at which this plot number is permitted.
            let need = 0;
            while (plotCapForLevel(need) < plot && need < 200) need++;

            rows.push({
                plot,
                level: need <= 1 ? 1 : need,
                cost: cost.map((c) => `${c.qty}× ${c.itemName}`).join(', '),
            });
        }

        return {
            title: 'Enclosing a field',
            columns: [
                { key: 'plot', label: 'Field', align: 'right' },
                { key: 'level', label: 'Farming', align: 'right' },
                { key: 'cost', label: 'Materials' },
            ],
            rows,
            note: 'Each field takes three minutes to fence, and the twentieth is the last.',
        };
    },

    /**
     * The guild hall's tiers: what each takes and how much the storehouse then
     * holds. A tier naming a material that is not in the world yet is left
     * out, so the page never names something nobody has seen.
     */
    'guild-hall-tiers': async () => {
        const tiers = await db('guild_hall_tiers').orderBy('tier', 'asc');
        const known = new Set((await db('items').select('name')).map((i: { name: string }) => i.name));
        const rows = [];
        for (const t of tiers) {
            const reqs: { item: string; qty: number }[] =
                (typeof t.requirements === 'string' ? JSON.parse(t.requirements) : t.requirements) || [];
            if (!reqs.every((r) => known.has(r.item))) continue;
            rows.push({
                tier: t.tier,
                materials: reqs.map((r) => `${Number(r.qty).toLocaleString()}× ${r.item}`).join(', '),
                room: Number(t.capacity).toLocaleString(),
            });
        }
        return {
            title: 'Raising the hall',
            columns: [
                { key: 'tier', label: 'Tier', align: 'right' },
                { key: 'materials', label: 'Materials' },
                { key: 'room', label: 'Storehouse room', align: 'right' },
            ],
            rows,
            note: `Each piece set into the hall takes ${BUILD_SECONDS} seconds and pays Carpentry.`,
        };
    },

    /**
     * Every quest currently in the world, with who gives it and where. This is the
     * catalogue, not any player's progress; nothing here is per-player.
     */
    quests: async (param) => {
        const skill = (param || '').trim();

        let q = db('quests')
            .leftJoin('locations', 'quests.location_id', 'locations.id')
            .where('quests.is_active', true);

        if (skill) q = q.whereRaw('LOWER(quests.skill) = ?', [skill.toLowerCase()]);

        const quests = await q.select(
            'quests.id',
            'quests.name',
            'quests.skill',
            'quests.npc_name',
            'quests.description',
            'locations.name as location_name',
            'locations.region as island',
        );

        const counts = await db('quest_objectives')
            .whereIn('quest_id', quests.map((x) => x.id))
            .select('quest_id')
            .count('* as steps')
            .groupBy('quest_id');

        const stepsBy = new Map(counts.map((c: any) => [c.quest_id, Number(c.steps)]));

        const rows = quests
            .map((x) => ({
                quest: x.name,
                skill: x.skill,
                island: x.island || '',
                from: x.location_name ? `${x.npc_name}, at ${x.location_name}` : x.npc_name,
                steps: stepsBy.get(x.id) ?? 0,
            }))
            .sort((a, b) =>
                String(a.skill).localeCompare(String(b.skill))
                || String(a.quest).localeCompare(String(b.quest)));

        // Same island rule as training-path: the column earns its place only once
        // quests actually span more than one.
        const islands = new Set(rows.map((r) => r.island).filter(Boolean));

        const columns: ManualTable['columns'] = [
            { key: 'quest', label: 'Quest' },
            { key: 'skill', label: 'Teaches' },
        ];
        if (islands.size > 1) columns.push({ key: 'island', label: 'Island' });
        columns.push(
            { key: 'from', label: 'Ask' },
            { key: 'steps', label: 'Steps', align: 'right' },
        );

        return {
            title: skill ? `${skill} quests` : 'Every quest in Talaran',
            columns,
            rows,
            note: 'None of these appear until the person offering them has spoken to you.',
        };
    },

    /**
     * What can be hunted, where, and how hard it is.
     *
     * base_catch_chance is the figure at the required level with the humblest
     * bow, which is the number a reader actually wants: it is the worst case
     * they will ever face, and everything they do from there improves it.
     */
    'huntable-animals': async () => {
        const rows = await db('huntable_animals')
            .join('locations', 'locations.id', 'huntable_animals.location_id')
            .where('huntable_animals.is_active', true)
            .orderBy('huntable_animals.required_level')
            .select(
                'huntable_animals.name as animal',
                'huntable_animals.required_level as level',
                'huntable_animals.base_catch_chance as chance',
                'huntable_animals.base_timer as timer',
                'huntable_animals.xp_success as xp',
                'locations.name as where',
            );

        return {
            title: 'The quarry',
            columns: [
                { key: 'animal', label: 'Animal' },
                { key: 'where', label: 'Forest' },
                { key: 'level', label: 'Hunting', align: 'right' },
                { key: 'chance', label: 'Base odds', align: 'right' },
                { key: 'timer', label: 'Stalk', align: 'right' },
                { key: 'xp', label: 'XP', align: 'right' },
            ],
            rows: rows.map((r: any) => ({
                animal: r.animal,
                where: r.where,
                level: r.level,
                chance: `${r.chance}%`,
                timer: `${r.timer}s`,
                xp: Number(r.xp).toLocaleString(),
            })),
            note: 'Base odds are at the required level, with arrows of the animal\'s tier. Each level above improves them; a weaker arrow lowers them.',
        };
    },

    /**
     * What a snare can catch, and what tempts it.
     *
     * Deliberately shows RARITY IN WORDS rather than percentages. The exact
     * weights are a balance concern, not a player one, and a table of decimals
     * invites optimising a thing that is meant to feel like luck.
     */
    'trap-targets': async () => {
        const rows = await db('trap_targets')
            .join('locations', 'locations.id', 'trap_targets.location_id')
            .where('trap_targets.is_active', true)
            .select(
                'trap_targets.name as target',
                'trap_targets.weight as weight',
                'trap_targets.xp as xp',
                'trap_targets.bait_category as bait',
                'locations.name as where',
            );

        // Rarity is relative to the location's own table, so a place with only
        // rare things in it does not report everything as common.
        const totals = new Map<string, number>();
        for (const r of rows) totals.set(r.where, (totals.get(r.where) ?? 0) + Number(r.weight));

        const rarity = (share: number) =>
            share >= 0.30 ? 'Common'
                : share >= 0.10 ? 'Uncommon'
                    : share >= 0.02 ? 'Rare'
                        : 'Scarce';

        const shaped = rows.map((r: any) => {
            const share = Number(r.weight) / (totals.get(r.where) || 1);
            return {
                target: r.target,
                where: r.where,
                rarity: rarity(share),
                bait: r.bait ? r.bait.charAt(0).toUpperCase() + r.bait.slice(1) : 'None',
                xp: Number(r.xp).toLocaleString(),
                _share: share,
            };
        }).sort((a, b) => b._share - a._share).map(({ _share, ...rest }) => rest);

        return {
            title: 'What a snare catches',
            columns: [
                { key: 'target', label: 'Animal' },
                { key: 'where', label: 'Where' },
                { key: 'rarity', label: 'How often', align: 'right' },
                { key: 'bait', label: 'Tempted by' },
                { key: 'xp', label: 'XP', align: 'right' },
            ],
            rows: shaped,
            note: 'Bait multiplies its animal eightfold against everything else in the same wood. It never guarantees anything.',
        };
    },

    /** A single item's particulars, for pages that discuss specific gear. */
    'item-stats': async (param) => {
        const name = (param || '').trim();
        if (!name) throw new Error('item-stats requires an item name');

        const item = await db('items').whereRaw('LOWER(name) = ?', [name.toLowerCase()]).first();
        if (!item) return { title: name, columns: [], rows: [] };

        // The columns store lowercase machine values: 'tool', 'bow', 'mainhand'.
        // Printed raw they read like a database row, so they are turned into
        // the words a person would actually use.
        const sentence = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);
        const SLOT_WORDS: Record<string, string> = {
            mainhand: 'Main hand',
            offhand: 'Off hand',
            head: 'Head',
            chest: 'Chest',
            legs: 'Legs',
            feet: 'Feet',
            hands: 'Hands',
            neck: 'Neck',
            ring: 'Ring',
            back: 'Back',
            mount: 'Mount',
        };

        const rows: Record<string, string | number>[] = [
            {
                field: 'Type',
                value: item.subtype
                    ? `${sentence(item.subtype)} ${item.type}`
                    : sentence(item.type),
            },
            { field: 'Tier', value: item.tier ? `Tier ${item.tier}` : 'Untiered' },
            {
                field: 'Worn',
                value: item.slot
                    ? (SLOT_WORDS[item.slot] || sentence(item.slot))
                    : 'Carried, not worn',
            },
            {
                field: 'Level required',
                value: (item.level_required ?? 1) > 1 ? item.level_required : 'None',
            },
        ];

        if (item.travel_speed_modifier && Number(item.travel_speed_modifier) !== 1) {
            const start = Math.round(Number(item.travel_speed_modifier) * 100);
            const floor = item.travel_floor !== null && item.travel_floor !== undefined
                ? Math.round(Number(item.travel_floor) * 100)
                : null;
            rows.push({
                field: 'Travel',
                value: floor !== null
                    ? `${start}% of journey time, falling to ${floor}% as Wayfaring rises`
                    : `${start}% of journey time`,
            });
        }
        if (item.agility_reduction) {
            rows.push({
                field: 'On foot',
                value: `−${Math.round(Number(item.agility_reduction) * 100)}% of the journey time Wayfaring has not already saved`,
            });
        }

        return {
            title: item.name,
            icon: item.name,
            columns: [
                { key: 'field', label: '' },
                { key: 'value', label: '' },
            ],
            rows,
        };
    },
};

// ── route ───────────────────────────────────────────────────────────────────
// Express 5 / path-to-regexp v8 removed the ":param?" optional syntax, so the
// two shapes are registered separately against one handler. This also works on
// Express 4, unlike v8's "{/:param}" brace form.
const handleData = async (req: Request, res: Response): Promise<void> => {
    const { query, param } = req.params as { query: string; param?: string };

    const handler = registry[query];
    if (!handler) {
        res.status(404).json({ error: `Unknown manual query "${query}".` });
        return;
    }

    const key = `${query}:${param || ''}`;
    const hit = cached(key);
    if (hit) {
        res.json(hit);
        return;
    }

    try {
        const data = await handler(param);
        cache.set(key, { at: Date.now(), data });
        res.json(data);
    } catch (err) {
        logger.error(`Manual data error (${key}): ${err}`);
        res.status(500).json({ error: 'Could not read that table.' });
    }
};

router.get('/data/:query', handleData);
router.get('/data/:query/:param', handleData);

// ── Live overrides ──────────────────────────────────────────────────────────
// manual_pages shadows the markdown files. Public and unauthenticated, like the
// rest of this router: the manual must render logged out.

/** Published overrides, without content, so the client can merge the manifest. */
/**
 * Search across the manual: the writing, the tables, and every item.
 *
 * Results are kept in three lists rather than ranked together. A reader
 * searching "boarhide" wants an item, one searching "vein" wants a paragraph,
 * one searching "Grundagr" wants table rows. Ranking them into one list buries
 * whichever they meant.
 */
router.get('/search', async (req: Request, res: Response) => {
    const raw = req.query.q;
    const q = typeof raw === 'string' ? raw : '';
    try {
        res.json(await searchManual(q));
    } catch (err) {
        logger.error(`Manual search error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

/**
 * The item index. Active items only, and that is not a filter to be relaxed:
 * a retired item is content the player can no longer obtain, and listing it
 * sends someone hunting for something that is not there any more.
 *
 * The whole list ships at once. Two hundred rows is a few kilobytes, and it
 * makes the manual's search instant and offline rather than a request per
 * keystroke.
 */
router.get('/items', async (_req: Request, res: Response) => {
    try {
        const items = await db('items')
            .where({ is_active: true })
            .orderBy('name')
            .select('name', 'type', 'subtype', 'tier', 'quality');
        // Spells have pages of their own shape, reached the same way.
        res.json({ items: [...items, ...(await spellIndexRows())] });
    } catch (err) {
        logger.error(`Manual item index error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

/**
 * One item, with everything that produces it and everything it feeds.
 * Assembled per request from the live tables; nothing about items is authored.
 */
router.get('/item/:name', async (req: Request, res: Response) => {
    try {
        const raw = req.params.name;
        const name = decodeURIComponent(Array.isArray(raw) ? raw[0] : raw);
        // A spell named in a Manual table links here like an item does.
        // A recipe's wildcard ("Any Cooked Fish") has a page of its own, listing what counts.
        const page = (await buildItemPage(name)) ?? (await buildKindPage(name)) ?? (await buildSpellPage(name));
        if (!page) {
            res.status(404).json({ error: 'No such item.' });
            return;
        }
        res.json(page);
    } catch (err) {
        logger.error(`Manual item page error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.get('/pages', async (_req: Request, res: Response) => {
    try {
        const pages = await db('manual_pages')
            .where({ is_published: true })
            .select('section', 'slug', 'title', 'blurb', 'sort_order')
            .orderBy('sort_order', 'asc');

        res.json({ pages });
    } catch (err) {
        logger.error(`Manual pages error: ${err}`);
        // A failure here must not take the manual down; the client falls back
        // to the shipped manifest on its own.
        res.json({ pages: [] });
    }
});

/** One page's overridden content. 404 means "use the file", not "error". */
router.get('/page/:section/:slug', async (req: Request, res: Response) => {
    const { section, slug } = req.params as { section: string; slug: string };

    try {
        const page = await db('manual_pages')
            .where({ section, slug, is_published: true })
            .first();

        if (!page) {
            res.status(404).json({ error: 'No override for that page.' });
            return;
        }

        res.json({ content: page.content });
    } catch (err) {
        logger.error(`Manual page error (${section}/${slug}): ${err}`);
        res.status(404).json({ error: 'No override for that page.' });
    }
});

/** The registry keys, so the client can validate directives without guessing. */
router.get('/queries', (_req: Request, res: Response) => {
    res.json({ queries: Object.keys(registry) });
});

/**
 * The registry, for anything that needs to read every table rather than serve
 * one. Search uses these to index the data blocks; exposing the two functions
 * keeps `registry` itself private, so nobody can reach in and mutate it.
 */
export function listManualQueries(): { key: string; label: string }[] {
    return Object.keys(registry).map(key => ({ key, label: key.replace(/-/g, ' ') }));
}

export async function runManualQuery(key: string, param?: string): Promise<ManualTable | null> {
    const handler = registry[key];
    if (!handler) return null;
    return handler(param);
}

export default router;
