import { loadRoadFinds } from './travelEvents';
import db from '../db';
import { codeSources, codeUses, kilnSources } from './itemUsageCode';
import { buyPrice } from './marketplace';
import { CHARGED_PREFIXES, CUT_QUALITIES, cutGradeOf } from '../lib/gemGrades';
import { rungOfTier } from '../lib/tiers';
import { isFightFood } from './combatFights';
import { COMBAT, FORMS, STANCE_MULTIPLIER, absorption, type Form } from '../lib/combatMath';
import { aidWords, isJewelryAid } from '../lib/jewelry';
import { gateSkill } from './equipGates';
import { DUG_CHEST_ITEM, QUANK_GIFT_ITEM, QUANK_QUEST, QUANK_RECEIPT_ITEM, withArticleWord } from './isletFinds';
import { FULL_SET_BONUS_PCT, PIECE_CHANCE, SET_SUBTYPE } from './sailorSet';
import { SIGHTING_ITEM, VAST_ONE_IN } from './shipLog';
import { BURNT_BY_SUBTYPE } from './recipes';
import { ALE_ITEM } from './rounds';
import { provisionSeconds } from '../lib/provisionSeconds';
import { HAND_TOOLS_BY_ACTION, TOOL_ACTION_WORDS, CARRIED_TOOLS } from './toolWear';
import { stationWord } from './workstations';
import { HUNT_AMMO } from './hunting';
import { rockSubtypeFor } from './mining';
import { listWords } from '../lib/listWords';
import { givenIsletNames } from './isletNames';

// Item pages.
//
// One page per item, assembled on request rather than authored. There are two
// hundred items and there will be more, so a file each was never going to stay
// true; everything here is derived from the same tables the game runs on, which
// means an item's page is correct the moment its data is.
//
// The page answers three questions, in the order a player asks them:
//   what is it        the item row itself
//   where do I get it every source that can produce it
//   what is it for    every use that consumes it
//
// Sources are deliberately exhaustive. An item that appears nowhere in either
// list is worth knowing about too, because it usually means something is
// unfinished rather than that the item is useless.

export interface ItemSource {
    kind: string;          // 'Foraging', 'Recipe', 'Hunting', ...
    from: string;          // habitat, animal, recipe or node name
    where?: string;        // location, when the source has one
    detail?: string;       // odds, quantity, level
    link?: string;         // manual page worth reading next
    /**
     * What a recipe is made from, as data, so the Manual can link each
     * ingredient to its own page. It used to be flattened into `detail` as
     * "From 2 x Oak Plank, ..." text, which could only be read, not followed.
     */
    inputs?: { name: string; qty: number }[];
}

export interface ItemUse {
    kind: string;
    into: string;
    detail?: string;
    link?: string;
    /**
     * The Manual page `into` opens (an item's or a spell's), set only when
     * there is one. `into` is often a description ("Filling at Talar Rift",
     * "Feeding Chicken"), and the page used to make every one a link, so those
     * opened an empty page (forum, 2026-11-12).
     */
    page?: string;
}

export interface ItemPage {
    name: string;
    description: string | null;
    type: string;
    subtype: string | null;
    quality: string | null;
    tier: number | null;
    slot: string | null;
    levelRequired: number | null;
    value: number | null;
    sources: ItemSource[];
    uses: ItemUse[];
    /** Health it mends when eaten, by the fight's food rule; null when not food. */
    mends: number | null;
    /** What a provision does: its effect, skill, size and how long it lasts. */
    provision: { effect: string; skill: string | null; magnitude: number; seconds: number; also?: string[] } | null;
    /**
     * A creature carries it. Which one is the Bestiary's to tell (CLAUDE.md,
     * Combat), so the page says only that and how many, never the creature.
     * Shown beside the other sources, not only when there are none: Rough
     * Quartz is mined AND carried, and the page used to hide the second.
     */
    fromCreature: boolean;
    /** How many different active creatures carry it. */
    creatureCount: number;
    /**
     * What it does when worn or eaten, in words, with what the numbers mean in
     * a fight (forum, 2026-11-22: a ring's "+3 Power" said nothing on its page,
     * which called it "an end in itself"). Worked out from lib/combatMath.ts,
     * so the page says what the fight does.
     */
    purpose: ItemPurpose[];
    /**
     * A recipe's wildcard ingredient ("Any Cooked Fish": buildKindPage) rather
     * than an item: everything that counts, in the order a recipe spends them.
     */
    members?: { name: string; tier: number | null; heals: number | null }[];
}

export interface ItemPurpose {
    kind: string;
    text: string;
    /** A plain explanation under it. */
    explain?: string;
}

/**
 * What this file reads, declared rather than implied.
 *
 * scripts/auditItemCoverage.ts diffs these two lists against everything in the
 * schema and the services that names an item, and fails when something is not
 * accounted for. That is what stops an item page going quietly wrong the day a
 * new system lands: the audit fails instead of a player finding the hole.
 *
 * Adding a source or use below means adding it here too. If a place is
 * deliberately not surfaced, list it anyway with a note saying why, so the
 * decision is recorded rather than looking like an oversight.
 */
export const COVERED_TABLES: { table: string; column: string; note?: string }[] = [
    { table: 'foraging_habitats', column: 'drop_table' },
    { table: 'huntable_animals', column: 'drop_table' },
    { table: 'animal_species', column: 'slaughter_table' },
    { table: 'animal_species', column: 'product_item_name' },
    { table: 'animal_species', column: 'baby_item_name' },
    { table: 'animal_species', column: 'feed_item_name' },
    { table: 'crops', column: 'produce_item_name' },
    { table: 'recipes', column: 'output_item_name' },
    { table: 'recipes', column: 'inputs' },
    { table: 'bait_values', column: 'item_name' },
    { table: 'drop_table_entries', column: 'item_id' },
    { table: 'merchant_stock', column: 'item_id' },
    { table: 'fish_species', column: 'item_name' },
    { table: 'crops', column: 'seed_item_name' },
    { table: 'trap_targets', column: 'drop_table' },
    // Bench tools: the slot that takes an item is a use of it (toolUses, 2026-12-03).
    { table: 'workstation_slot_types', column: 'accepts_names' },
    // Staff records (docs/anti-cheat-plan.md): who picked up what, and how many of each item exist. Neither is a way to get or use an item.
    { table: 'ground_pickups', column: 'item_id', note: 'anti-cheat record of pickups, not a source' },
    { table: 'item_census', column: 'item_id', note: 'staff item census, not a source' },
    { table: 'trap_types', column: 'item_name' },
    { table: 'quests', column: 'reward_items' },
    { table: 'animal_species', column: 'mount_item_name' },
    { table: 'quests', column: 'start_items' },
    {
        table: 'quest_objectives', column: 'target_item',
        note: 'A \'give\' objective keeps what it asks for and is listed as a use; every other kind only checks, and is not.',
    },
    { table: 'islet_find_items', column: 'item_name' },
    { table: 'strandline_finds', column: 'item_name' },
    { table: 'daily_tasks', column: 'item_name' },
    { table: 'quest_foes', column: 'drop_item_name' },
    { table: 'animal_feeds', column: 'item_name' },
    { table: 'road_finds', column: 'item_name', note: 'Read through codeSources (services/itemUsageCode.ts).' },
    { table: 'recipes', column: 'byproduct_item_name', note: 'Read with the recipe that throws it off.' },
    { table: 'workstation_slots', column: 'item_name', note: 'What a player has put somewhere, not a source or a use.' },
    { table: 'pen_flowers', column: 'item_name', note: 'What a player has put somewhere, not a source or a use.' },
    { table: 'crier_poll_options', column: 'item_name', note: 'What a player has put somewhere, not a source or a use.' },
    { table: 'ground_item_despawns', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'death_loadouts', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'guild_hall_progress', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'guild_hall_contributions', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'guild_storage', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'guild_storage_ledger', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'property_storage_ledger', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'guild_storage_requests', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'world_event_want_sales', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'vessel_build_progress', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'vessel_build_stock', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'property_hire_stock', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'guild_hall_stock', column: 'item_id', note: "Player state or a log, not a source or a use." },
    { table: 'world_event_stock', column: 'item_id', note: "One visit's draw from the merchant's kinds; no item is promised." },
    { table: 'museum_cases', column: 'item_id', note: "Every item has a case; saying so on every page would say nothing." },
    { table: 'world_event_wants', column: 'item_id', note: "One visit's wanted lines, drawn afresh each time." },
    { table: 'merchant_extra_goods', column: 'item_id' },
    { table: 'chest_locks', column: 'locked_item' },
    { table: 'container_types', column: 'item_id' },
    { table: 'chest_locks', column: 'unlocked_item' },
    {
        table: 'player_foraging_discoveries', column: 'item_name',
        note: 'Deliberate. Per-player progress, not a property of the item. The habitat drop tables already describe where a find comes from.',
    },
];

/**
 * Service files whose hardcoded item names are surfaced by this file.
 * Everything not listed here is reported by the audit as a gap.
 */
export const COVERED_CODE: string[] = [
    'services/itemPage.ts',
    'services/itemUsageCode.ts',
    // Read through itemUsageCode, which imports their constants rather than
    // restating them, so a rename breaks the build instead of a manual page.
    'services/travelEvents.ts',
    'services/goldFinds.ts',
    'services/liquids.ts',
    'services/shops.ts',
    'services/construction.ts',
    'services/smithing.ts',
    'services/carpentry.ts',
    'services/husbandry.ts',
    'services/farming.ts',
    'services/tally.ts',
    'services/tanning.ts',
    'services/hunting.ts',
    // Starter kit for a new character. Not a way to obtain anything, since it
    // happens once and cannot be repeated.
    'services/guest.ts',
    // Reads hunting's HUNT_AMMO to spend and recover arrows. The use is stated
    // on the arrow's page from hunting.ts, so restating it here would double it.
    'services/gameTick.ts',
    // Their item names are exported constants the page reads (2026-11-22).
    'services/isletFinds.ts',
    'services/shipLog.ts',
    // The starting kit (as guest.ts). Ale, the cask, and the wild hive are read
    // through itemUsageCode.
    'services/newPlayer.ts',
    'services/rounds.ts',
    'services/brewing.ts',
    'services/woodcutting.ts',
    'services/workstations.ts',
    // Not sources or uses: Gold in museum and Chronicle bookkeeping, Ale in
    // the level-up list, and a type name in Talar's fill picture.
    'services/museum.ts',
    'services/chronicle.ts',
    'services/unlocks.ts',
    'services/talar.ts',
    'services/recipes.ts',
];

/** JSONB columns arrive as objects from pg and as strings from some drivers. */
function asArray(raw: unknown): any[] {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw;
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

/**
 * A duration in words. manualQueries.ts has its own copy for the tables; this
 * is the one this file uses, kept local so item pages do not depend on the
 * manual's query layer for something this small.
 */
function seconds(s: number): string {
    if (!s) return 'no time at all';
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const restS = s % 60;
    if (m < 60) return restS ? `${m}m ${restS}s` : `${m}m`;
    const h = Math.floor(m / 60);
    const restM = m % 60;
    if (h < 24) return restM ? `${h}h ${restM}m` : `${h}h`;
    const d = Math.floor(h / 24);
    const restH = h % 24;
    return restH ? `${d}d ${restH}h` : `${d}d`;
}

function range(min: number, max: number): string {
    return min === max ? String(min) : `${min} to ${max}`;
}

function share(weight: number, total: number): string {
    if (!total) return '';
    const pct = (weight / total) * 100;
    return pct >= 10 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`;
}

const SKILL_PAGE: Record<string, string> = {
    Woodcutting: 'skills/woodcutting',
    Mining: 'skills/mining',
    Fishing: 'skills/fishing',
    Foraging: 'skills/foraging',
    Hunting: 'skills/hunting',
    Carpentry: 'skills/carpentry',
    Smithing: 'skills/smithing',
    Farming: 'skills/farming',
    Husbandry: 'skills/husbandry',
    Crafting: 'skills/crafting',
    Cooking: 'skills/cooking',
    Talar: 'skills/talar',
};

export async function buildItemPage(itemName: string): Promise<ItemPage | null> {
    const item = await db('items')
        .whereRaw('LOWER(name) = LOWER(?)', [itemName])
        .andWhere('is_active', true)
        .first();

    if (!item) return null;

    const name: string = item.name;
    const sources: ItemSource[] = [];
    const uses: ItemUse[] = [];

    // ── Where it comes from ─────────────────────────────────────────────────

    // Gathered from a node. Logs and ore are named "<Quality> <Subtype> <Kind>",
    // so the node is matched on subtype rather than on the item name.
    if (item.subtype && ['log', 'ore', 'rock'].includes(item.type)) {
        const skill = item.type === 'log' ? 'woodcutting' : 'mining';
        const nodes = await db('resource_nodes')
            .join('locations', 'locations.id', 'resource_nodes.location_id')
            .whereRaw('LOWER(resource_nodes.skill) = ?', [skill])
            .andWhere('resource_nodes.is_active', true)
            .select(
                'resource_nodes.name as node',
                'resource_nodes.ore_subtype as ore',
                'resource_nodes.required_level as level',
                'resource_nodes.fine_chance as fine',
                'resource_nodes.excellent_chance as excellent',
                'locations.name as where',
            );

        for (const n of nodes) {
            const matches = item.type === 'ore' || item.type === 'rock'
                ? String(n.ore || '').toLowerCase() === String(item.subtype).toLowerCase()
                : String(n.node).toLowerCase().includes(String(item.subtype).toLowerCase());
            if (!matches) continue;

            const fine = Number(n.fine || 0);
            const exc = Number(n.excellent || 0);
            const odds = item.quality === 'fine' ? fine
                : item.quality === 'excellent' ? exc
                : item.quality === 'poor' ? Math.max(0, 100 - fine - exc)
                : null;

            sources.push({
                kind: item.type === 'log' ? 'Woodcutting' : 'Mining',
                from: n.node,
                where: n.where,
                detail: [
                    `Level ${n.level}`,
                    odds === null ? '' : `${odds}% of what you get`,
                ].filter(Boolean).join(' · '),
                link: item.type === 'log' ? SKILL_PAGE.Woodcutting : SKILL_PAGE.Mining,
            });
        }
    }

    // Foraged. Weights are per habitat, so the share is worked out per table.
    const habitats = await db('foraging_habitats')
        .join('locations', 'locations.id', 'foraging_habitats.location_id')
        .where('foraging_habitats.is_active', true)
        .select(
            'foraging_habitats.name as habitat',
            'foraging_habitats.required_level as level',
            'foraging_habitats.drop_table as drops',
            'locations.name as where',
        );

    for (const h of habitats) {
        const drops = asArray(h.drops);
        const total = drops.reduce((sum: number, d: any) => sum + (d.weight || 0), 0);
        for (const d of drops) {
            if (String(d.itemName).toLowerCase() !== name.toLowerCase()) continue;
            sources.push({
                kind: 'Foraging',
                from: h.habitat,
                where: h.where,
                detail: [
                    `Level ${h.level}`,
                    share(d.weight || 0, total),
                    range(d.min ?? 1, d.max ?? 1) === '1' ? '' : `${range(d.min ?? 1, d.max ?? 1)} at a time`,
                    d.requiresGloves ? 'Gloves needed' : '',
                    d.season || '',
                ].filter(Boolean).join(' · '),
                link: SKILL_PAGE.Foraging,
            });
        }
    }

    // Hunted, and trapped.
    const hunted = await db('huntable_animals')
        .join('locations', 'locations.id', 'huntable_animals.location_id')
        .where('huntable_animals.is_active', true)
        .select(
            'huntable_animals.name as animal',
            'huntable_animals.required_level as level',
            'huntable_animals.drop_table as drops',
            'locations.name as where',
        );

    for (const a of hunted) {
        for (const d of asArray(a.drops)) {
            if (String(d.itemName).toLowerCase() !== name.toLowerCase()) continue;
            sources.push({
                kind: 'Hunting',
                from: a.animal,
                where: a.where,
                detail: [
                    `Level ${a.level}`,
                    d.chance && d.chance < 100 ? `${d.chance}%` : '',
                    range(d.min ?? 1, d.max ?? 1) === '1' ? '' : range(d.min ?? 1, d.max ?? 1),
                ].filter(Boolean).join(' · '),
                link: SKILL_PAGE.Hunting,
            });
        }
    }

    // Grown, and kept.
    const crops = await db('crops').where('is_active', true).select('*');
    for (const c of crops) {
        if (String(c.produce_item_name).toLowerCase() === name.toLowerCase()) {
            sources.push({
                kind: 'Farming',
                from: c.name,
                detail: `Level ${c.plant_level} · ${c.yield_per_seed} per seed`,
                link: SKILL_PAGE.Farming,
            });
        }
    }

    const animals = await db('animal_species').select('*');
    for (const a of animals) {
        if (String(a.product_item_name || '').toLowerCase() === name.toLowerCase()) {
            sources.push({
                kind: 'Husbandry',
                from: a.name,
                detail: `Level ${a.husbandry_level} · every ${Math.round((a.product_seconds || 0) / 60)} minutes`,
                link: SKILL_PAGE.Husbandry,
            });
        }
        for (const d of asArray(a.slaughter_table)) {
            if (String(d.itemName).toLowerCase() !== name.toLowerCase()) continue;
            sources.push({
                kind: 'Butchering',
                from: a.name,
                detail: [
                    (d.chance ?? 100) >= 100 ? 'Always' : `${d.chance}%`,
                    range(d.min ?? 1, d.max ?? 1) === '1' ? '' : range(d.min ?? 1, d.max ?? 1),
                ].filter(Boolean).join(' · '),
                link: SKILL_PAGE.Husbandry,
            });
        }
    }

    // Made at a bench.
    const recipes = await db('recipes').where('is_active', true).select('*');
    for (const r of recipes) {
        if (String(r.output_item_name).toLowerCase() === name.toLowerCase()) {
            const inputs = asArray(r.inputs).map((i: any) => ({
                // A wildcard input ({ subtype, label }) by its label: "Any Cooked Fish", never "undefined".
                name: String(i.itemName ?? i.name ?? i.label ?? i.subtype),
                qty: Number(i.qty ?? i.quantity ?? 1),
            }));
            sources.push({
                kind: r.skill,
                from: r.name,
                where: r.station ? r.station.charAt(0).toUpperCase() + r.station.slice(1) : undefined,
                detail: [
                    `Level ${r.required_level}`,
                    r.output_qty > 1 ? `Makes ${r.output_qty}` : '',
                    // Its time and XP at its own level, as the bench's own card
                    // gives them (forum, 2026-12-07); faster as levels rise.
                    Number(r.timer_seconds) > 0 ? benchTimeWords(Number(r.timer_seconds)) : '',
                    Number(r.xp) > 0 ? `${Number(r.xp).toLocaleString('en-US')} XP` : '',
                ].filter(Boolean).join(' · '),
                inputs: inputs.length ? inputs : undefined,
                link: SKILL_PAGE[r.skill],
            });
        }

        // Made on the side by a recipe for something else. Straw has come from
        // threshing this way since 2026-08-29, but only a recipe's main output
        // was ever listed, so its page showed nothing but a quest and players
        // took straw to be gone.
        if (r.byproduct_item_name && Number(r.byproduct_qty) > 0
            && String(r.byproduct_item_name).toLowerCase() === name.toLowerCase()) {
            const inputs = asArray(r.inputs).map((i: any) => ({
                // A wildcard input ({ subtype, label }) by its label: "Any Cooked Fish", never "undefined".
                name: String(i.itemName ?? i.name ?? i.label ?? i.subtype),
                qty: Number(i.qty ?? i.quantity ?? 1),
            }));
            sources.push({
                kind: r.skill,
                from: r.name,
                where: r.station ? r.station.charAt(0).toUpperCase() + r.station.slice(1) : undefined,
                detail: [
                    `Level ${r.required_level}`,
                    `By-product: ${r.byproduct_qty} with every ${r.output_qty} ${r.output_item_name}`,
                ].join(' · '),
                inputs: inputs.length ? inputs : undefined,
                link: SKILL_PAGE[r.skill],
            });
        }
    }

    // Caught. fish_species.item_name is the item; name is the species label.
    const fish = await db('fish_species')
        .leftJoin('locations', 'locations.id', 'fish_species.location_id')
        .where('fish_species.is_active', true)
        .whereRaw('LOWER(fish_species.item_name) = LOWER(?)', [name])
        .select(
            'fish_species.name as fish',
            'fish_species.required_level as level',
            'fish_species.bait_category as bait',
            'fish_species.time_window as window',
            'fish_species.seasons as seasons',
            'locations.name as where',
        );

    for (const f of fish) {
        sources.push({
            kind: 'Fishing',
            from: f.fish,
            where: f.where || undefined,
            detail: [
                `Level ${f.level}`,
                f.bait ? `${f.bait} bait` : '',
                f.window || '',
                f.seasons || '',
            ].filter(Boolean).join(' · '),
            link: SKILL_PAGE.Fishing,
        });
    }

    // Trapped. The drop table hangs off the target, which hangs off a trap type.
    const trapped = await db('trap_targets')
        .join('trap_types', 'trap_types.id', 'trap_targets.trap_type_id')
        .leftJoin('locations', 'locations.id', 'trap_targets.location_id')
        .where('trap_targets.is_active', true)
        .select(
            'trap_targets.name as target',
            'trap_targets.drop_table as drops',
            'trap_types.name as trap',
            'trap_types.required_level as level',
            'locations.name as where',
        );

    for (const t of trapped) {
        for (const d of asArray(t.drops)) {
            if (String(d.itemName).toLowerCase() !== name.toLowerCase()) continue;
            sources.push({
                kind: 'Trapping',
                from: `${t.target}, in a ${t.trap}`,
                where: t.where || undefined,
                detail: [
                    `Level ${t.level}`,
                    (d.chance ?? 100) >= 100 ? '' : `${d.chance}%`,
                    range(d.min ?? 1, d.max ?? 1) === '1' ? '' : range(d.min ?? 1, d.max ?? 1),
                ].filter(Boolean).join(' · '),
                link: SKILL_PAGE.Hunting,
            });
        }
    }

    // Given by a quest, on starting it or on finishing it.
    //
    // Start items were left out at first, on the argument that kit handed over
    // to begin a quest is not really a way to obtain something. That was wrong:
    // the Lanai Hunting Bow comes from the Huntsman's Lesson and from nowhere
    // else, so excluding start items made the only source of a real item
    // invisible. Both are listed, and which one it is gets said plainly.
    const quests = await db('quests')
        .where('is_active', true)
        .select('name', 'npc_name', 'reward_items', 'start_items');

    for (const q of quests) {
        const grants: [string, unknown][] = [
            ['On taking it up', q.start_items],
            ['On finishing it', q.reward_items],
        ];
        for (const [when, raw] of grants) {
            for (const r of asArray(raw)) {
                if (String(r.itemName).toLowerCase() !== name.toLowerCase()) continue;
                sources.push({
                    kind: 'Quest',
                    from: q.name,
                    where: q.npc_name || undefined,
                    detail: [when, (r.qty ?? 1) > 1 ? `${r.qty} of them` : ''].filter(Boolean).join(' · '),
                    link: 'reference/quests',
                });
            }
        }
    }

    // Secondary drops. These hang off a source_key rather than a table of their
    // own, and they join items by id, which is why nothing that scans for item
    // NAMES could ever see them. This is where a bird's nest out of a Lanai and
    // rough quartz out of granite actually come from, and none of it was
    // reachable from anywhere in the manual before now.
    const secondary = await db('drop_table_entries')
        .join('items', 'items.id', 'drop_table_entries.item_id')
        .where('drop_table_entries.item_id', item.id)
        .andWhere('drop_table_entries.is_active', true)
        // Combat drops are the Bestiary's to tell, a creature's drop list
        // opening up as a fighter kills more of it (combat-spec §8, decided
        // 2026-10-12). The public item page never lists them.
        .andWhereNot('drop_table_entries.source_key', 'like', 'combat:%')
        .select(
            'drop_table_entries.source_key as key',
            'drop_table_entries.chance_one_in as oneIn',
            'drop_table_entries.chance_percent as pct',
            'drop_table_entries.min_qty as minq',
            'drop_table_entries.max_qty as maxq',
        );

    // Which places roll each mining table, keyed as mining keys them (services/mining.ts:
    // a node's own drop_source_key, else its rock's). Two granites with different odds
    // read the same without it (forum, 2026-12-03: the Writ of Kindling's page listed
    // "working Granite" twice, Taiar's and Underway's).
    const placesByKey = new Map<string, string[]>();
    if (secondary.some((d: any) => String(d.key).startsWith('mining:'))) {
        const nodes = await db('resource_nodes as n').join('locations as l', 'l.id', 'n.location_id')
            .where('n.skill', 'mining').where('n.is_active', true)
            .select('n.name', 'n.ore_subtype', 'n.drop_source_key', 'l.id as locationId', 'l.name as place');
        // An islet goes by the name its players gave it, once it has one.
        const given = await givenIsletNames();
        for (const n of nodes) {
            const rock = rockSubtypeFor(n);
            const key = n.drop_source_key || (rock ? `mining:rock:${rock}` : null);
            if (!key) continue;
            const place = String(given.get(Number(n.locationId)) ?? n.place);
            const list = placesByKey.get(key) ?? [];
            if (!list.includes(place)) list.push(place);
            placesByKey.set(key, list);
        }
    }

    for (const d of secondary) {
        // 'woodcutting:lanai' and 'mining:rock:granite' are readable already;
        // they just need the punctuation turning into words.
        // 'mining:ore:ambren' reads as 'Ambren Ore', the ore's own name.
        // A node's own table ('mining:rock:granite@antura') reads as its rock.
        const parts = String(d.key).split('@')[0].split(':');
        const skill = parts[0];
        const isOre = parts[1] === 'ore';
        const rest = parts.slice(1).filter(p => p !== 'rock' && p !== 'saw' && p !== 'ore');
        const pretty = [...rest, ...(isOre ? ['ore'] : [])]
            .map(w => w.charAt(0).toUpperCase() + w.slice(1))
            .join(' ');

        const odds = d.pct !== null && d.pct !== undefined
            ? `${d.pct}%`
            : d.oneIn > 1 ? `Around 1 in ${d.oneIn}` : 'Always';

        // 'open:Sea Chest' is what a chest holds (services/containers.ts).
        if (skill === 'open') {
            sources.push({
                kind: 'Opening', from: `Opening ${withArticleWord(parts.slice(1).join(':'))}`,
                detail: [odds, range(d.minq ?? 1, d.maxq ?? 1) === '1' ? '' : range(d.minq ?? 1, d.maxq ?? 1)].filter(Boolean).join(' · '),
            });
            continue;
        }
        sources.push({
            kind: skill.charAt(0).toUpperCase() + skill.slice(1),
            from: (pretty ? `While working ${pretty}` : 'While working')
                + (placesByKey.get(String(d.key))?.length ? ` at ${listWords(placesByKey.get(String(d.key))!.sort())}` : ''),
            detail: [
                odds,
                range(d.minq ?? 1, d.maxq ?? 1) === '1' ? '' : range(d.minq ?? 1, d.maxq ?? 1),
            ].filter(Boolean).join(' · '),
            link: SKILL_PAGE[skill.charAt(0).toUpperCase() + skill.slice(1)],
        });
    }

    // Bought from a merchant.
    const stocked = await db('merchant_stock')
        .join('merchants', 'merchants.id', 'merchant_stock.merchant_id')
        .leftJoin('locations', 'locations.id', 'merchants.location_id')
        .where('merchant_stock.item_id', item.id)
        .andWhere('merchant_stock.is_active', true)
        .select('merchants.name as merchant', 'locations.name as where');

    for (const m of stocked) {
        sources.push({
            kind: 'Merchant',
            from: m.merchant,
            where: m.where || undefined,
            // What the merchant actually charges: buyPrice, the function the
            // merchant's own stock uses. This printed the item's bare value,
            // so the Manual quoted 74 for gloves Tessa sells for 128.
            detail: item.value ? `${buyPrice(Number(item.value))} gold` : undefined,
            link: 'systems/the-marketplace',
        });
    }

    // ── What it is for ──────────────────────────────────────────────────────

    for (const r of recipes) {
        // By name, or as one of a wildcard's kind: a cooked trout is "any cooked fish".
        const used = asArray(r.inputs).find(
            (i: any) => String(i.itemName ?? i.name ?? '').toLowerCase() === name.toLowerCase()
                || (!!i.subtype && !!item.subtype && i.subtype === item.subtype),
        );
        if (!used) continue;
        uses.push({
            kind: r.skill,
            into: r.output_item_name,
            detail: `Level ${r.required_level} · needs ${used.qty ?? used.quantity ?? 1}${used.subtype ? ` ${String(used.label ?? 'of its kind').toLowerCase()}` : ''}`,
            link: SKILL_PAGE[r.skill],
        });
    }

    // What each animal eats (animal_feeds), or its one feed where it has no list.
    const feeds = await db('animal_feeds').where({ is_active: true }).select('species_id', 'item_name', 'qty');
    for (const a of animals) {
        const own = feeds.filter((f: any) => Number(f.species_id) === Number(a.id));
        const list = own.length ? own.map((f: any) => ({ item: f.item_name, qty: f.qty })) : [{ item: a.feed_item_name, qty: a.feed_qty }];
        const eats = list.find(f => String(f.item || '').toLowerCase() === name.toLowerCase());
        if (eats) {
            uses.push({
                kind: 'Husbandry',
                into: `Feeding ${a.name}`,
                detail: `${eats.qty} a head`,
                link: SKILL_PAGE.Husbandry,
            });
        }
    }

    // A seed is the clearest case of an item with a use and no recipe: you
    // plant it. Without this every seed in the game read as good for nothing.
    for (const c of crops) {
        if (String(c.seed_item_name || '').toLowerCase() !== name.toLowerCase()) continue;
        uses.push({
            kind: 'Farming',
            into: c.produce_item_name,
            detail: [
                `Level ${c.plant_level}`,
                `${c.yield_per_seed} per seed`,
                c.is_perennial ? 'Perennial' : '',
            ].filter(Boolean).join(' · '),
            link: SKILL_PAGE.Farming,
        });
    }

    // The trap itself, rather than what comes out of it.
    const trapTypes = await db('trap_types')
        .where('is_active', true)
        .whereRaw('LOWER(item_name) = LOWER(?)', [name])
        .select('name', 'required_level', 'catch_chance');

    for (const t of trapTypes) {
        uses.push({
            kind: 'Trapping',
            into: `Setting a ${t.name}`,
            detail: `Level ${t.required_level}${t.catch_chance ? ` · ${t.catch_chance}% a check` : ''}`,
            link: SKILL_PAGE.Hunting,
        });
    }

    // A young animal's whole purpose is to stop being one. Without this a chick
    // read as an item with no use at all, when raising it is the entire skill:
    // the page now says what it becomes, where it has to live to get there, and
    // what it is worth once grown.
    for (const a2 of animals) {
        if (String(a2.baby_item_name || '').toLowerCase() !== name.toLowerCase()) continue;

        const grown: string[] = [];
        if (a2.product_item_name) {
            grown.push(a2.product_seconds
                ? `${a2.product_item_name} every ${seconds(a2.product_seconds)}`
                : String(a2.product_item_name));
        }
        if (a2.mount_item_name) grown.push(`can be ridden`);

        uses.push({
            kind: 'Husbandry',
            into: `Raising ${a2.name}`,
            detail: [
                `Level ${a2.husbandry_level}`,
                `Kept in ${/^[aeiou]/i.test(String(a2.pen_type)) ? 'an' : 'a'} ${a2.pen_type}`,
                `Grown in ${seconds(a2.grow_seconds)}`,
                grown.length ? `Then gives ${grown.join(', ')}` : '',
            ].filter(Boolean).join(' · '),
            link: SKILL_PAGE.Husbandry,
        });
    }

    // A grown animal becomes a mount, which is the whole point of raising some.
    for (const a2 of animals) {
        if (String(a2.mount_item_name || '').toLowerCase() !== name.toLowerCase()) continue;
        sources.push({
            kind: 'Husbandry',
            from: `${a2.name}, grown`,
            detail: [
                `Level ${a2.husbandry_level}`,
                a2.baby_item_name ? `Raised from ${a2.baby_item_name}` : '',
                `Takes ${seconds(a2.grow_seconds)}`,
            ].filter(Boolean).join(' · '),
            link: SKILL_PAGE.Husbandry,
        });
    }

    const bait = await db('bait_values')
        .whereRaw('LOWER(item_name) = LOWER(?)', [name])
        .select('category', 'bait_value');

    for (const b of bait) {
        uses.push({
            kind: 'Bait',
            into: b.category,
            detail: `Worth ${b.bait_value}`,
            link: b.category?.toLowerCase().includes('fish') ? SKILL_PAGE.Fishing : SKILL_PAGE.Hunting,
        });
    }

    // ── Talar (docs/talar-spec.md) ─────────────────────────────────────────
    // Gems are graded by a roll, filled at a rift, taken in, offered; writs are
    // given up at a vigil. None of it is a plain recipe output or input, so
    // without this a Polished Quartz had no source and a writ no use.
    const rifts: string = (await db('locations').where({ is_rift: true }).orderBy('name').pluck('name')).join(', ') || 'a rift';

    // A better grade from the lapidary's roll (recipes.grade_outputs).
    const graded = await db('recipes').where('is_active', true).whereNotNull('grade_outputs')
        .select('name', 'skill', 'required_level', 'output_item_name', 'grade_outputs');
    for (const r of graded) {
        const grades = asArray(r.grade_outputs).map(String);
        if (!grades.some(g => g.toLowerCase() === name.toLowerCase()) || r.output_item_name === name) continue;
        sources.push({
            kind: r.skill, from: r.name,
            detail: `Level ${r.required_level} · by the luck of the cut, likelier as your level climbs`,
            link: SKILL_PAGE[r.skill],
        });
    }

    if (item.type === 'gem') {
        // A cut stone the light will fill.
        if (item.talar_per_hour && cutGradeOf(item.quality) >= 0) {
            uses.push({
                kind: 'Talar', into: `Filling at ${rifts}`,
                detail: `Talar level ${rungOfTier(Number(item.tier) || 1)} · holds ${item.talar} Talar`,
                link: SKILL_PAGE.Talar,
            });
        }
        // A charged stone: filled from the cut stone of the same grade.
        const charged = (CHARGED_PREFIXES as readonly string[]).indexOf(String(name).split(' ')[0]);
        if (charged >= 0 && item.talar) {
            const cutWord = CUT_QUALITIES[charged].charAt(0).toUpperCase() + CUT_QUALITIES[charged].slice(1);
            const from = `${cutWord} ${String(name).split(' ').slice(1).join(' ')}`;
            sources.push({ kind: 'Talar', from: `Filling a ${from}`, where: rifts, detail: `Holds ${item.talar} Talar`, link: SKILL_PAGE.Talar });
            uses.push({ kind: 'Talar', into: 'Taking its light into yourself', detail: `${item.talar} Talar to your reservoir`, link: SKILL_PAGE.Talar });
        }
    }

    // Offered, or read and given up, at a vigil (services/spells.ts).
    const vigils = await db('spells').where({ is_active: true })
        .where(q => q.whereRaw('LOWER(offering_item_name) = LOWER(?)', [name]).orWhereRaw('LOWER(writ_item_name) = LOWER(?)', [name]))
        .orderBy('talar_level').select('name', 'talar_level', 'writ_item_name');
    for (const sp of vigils) {
        const isWrit = String(sp.writ_item_name || '').toLowerCase() === name.toLowerCase();
        uses.push({
            kind: 'Talar', into: `Learning ${sp.name}`,
            detail: `Talar level ${sp.talar_level} · ${isWrit ? 'read and given up' : 'offered'} at the vigil`,
            link: SKILL_PAGE.Talar,
        });
    }

    // ── Islets, errands, dailies, and quests that keep what they ask for ──
    // (2026-11-22: these systems arrived after the page did.)

    // Landing on an islet, and the strandline a boat comes home along.
    for (const f of await db('islet_find_items').where({ is_active: true }).whereRaw('LOWER(item_name) = LOWER(?)', [name]).select('island', 'kind', 'min_qty', 'max_qty')) {
        sources.push({
            kind: 'Islets', from: `Landing on an islet (${String(f.kind).replace(/_/g, ' ')})`, where: f.island || undefined,
            detail: Number(f.max_qty) > 1 ? `${f.min_qty} to ${f.max_qty} at a time` : undefined,
        });
    }
    for (const f of await db('strandline_finds').where({ is_active: true }).whereRaw('LOWER(item_name) = LOWER(?)', [name]).select('island', 'min_qty', 'max_qty')) {
        sources.push({
            kind: 'Islets', from: 'The strandline, coming ashore from a voyage', where: f.island || undefined,
            detail: Number(f.max_qty) > 1 ? `${f.min_qty} to ${f.max_qty} at a time` : undefined,
        });
    }

    // An island's relics, found ashore on its islets (services/isletFinds.ts).
    if (item.type === 'curio' && item.subtype === 'artefact' && item.set_island) {
        sources.push({ kind: 'Islets', from: 'Found ashore on an islet', where: item.set_island, detail: 'A relic, now and then, on landing' });
    }
    if (name.toLowerCase() === DUG_CHEST_ITEM.toLowerCase()) {
        sources.push({ kind: 'Islets', from: 'Dug up on an islet', detail: 'Now and then, on landing' });
    }
    if (name.toLowerCase() === QUANK_GIFT_ITEM.toLowerCase()) {
        sources.push({ kind: 'Islets', from: 'Left behind by someone met on an islet', detail: 'Once an island' });
        uses.push({ kind: 'Quest', into: QUANK_QUEST, detail: 'Wanted back, on another island\'s islets', link: 'reference/quests' });
    }
    if (name.toLowerCase() === QUANK_RECEIPT_ITEM.toLowerCase()) {
        sources.push({ kind: 'Quest', from: QUANK_QUEST, detail: 'Given for what was given back', link: 'reference/quests' });
    }
    // The sailor's set comes out of sea chests (services/sailorSet.ts).
    if (item.subtype === SET_SUBTYPE && item.set_island) {
        const chests = await db('container_types as c').join('items as i', 'i.id', 'c.item_id')
            .where({ 'c.set_island': item.set_island, 'c.is_active': true }).pluck('i.name');
        for (const c of chests) {
            sources.push({ kind: 'Opening', from: `Opening ${withArticleWord(c)}`, where: item.set_island, detail: `About 1 in ${Math.round(1 / PIECE_CHANCE)} chests hold a piece of the set` });
        }
    }
    // Sold over a taproom's counter (taverns.ale_price, services/rounds.ts).
    if (name.toLowerCase() === ALE_ITEM.toLowerCase()) {
        for (const t of await db('taverns as t').leftJoin('locations as l', 'l.id', 't.location_id').whereNotNull('t.ale_price').select('t.name', 'l.name as where', 't.ale_price')) {
            sources.push({ kind: 'Tavern', from: `Bought at ${t.name}`, where: t.where || undefined, detail: `${t.ale_price} gold` });
        }
    }
    // Goods the travelling merchant brings on some visits (services/travellingMerchant.ts).
    const extra = await db('merchant_extra_goods').where({ item_id: item.id, is_active: true }).first('chance_percent');
    if (extra) {
        sources.push({ kind: 'Merchant', from: 'The travelling merchant', detail: `On about ${extra.chance_percent}% of his visits` });
    }
    // What a cook gets when it burns (services/recipes.ts).
    if (Object.values(BURNT_BY_SUBTYPE).some(b => b.toLowerCase() === name.toLowerCase())) {
        sources.push({ kind: 'Cooking', from: 'Burning a dish at the fire', detail: 'Less often as a cook grows more skilled', link: SKILL_PAGE.Cooking });
    }
    // A vast thing sighted from the deck (services/shipLog.ts).
    if (name.toLowerCase() === SIGHTING_ITEM.toLowerCase()) {
        sources.push({ kind: 'Sailing', from: 'A rare sighting on a sea crossing', detail: `Around 1 watch in ${VAST_ONE_IN}`, link: 'systems/travel' });
    }
    // A chest is opened for what it holds (container_types, services/containers.ts).
    if (await db('container_types').where({ item_id: item.id, is_active: true }).first('id')) {
        uses.push({ kind: 'Opening', into: 'Opened for what is inside', detail: 'Coins, and now and then something more' });
    }
    // Geoffrey picks the locks on chests (chest_locks, services/chests.ts).
    for (const l of await db('chest_locks').where({ is_active: true }).where(q => q.whereRaw('LOWER(locked_item) = LOWER(?)', [name]).orWhereRaw('LOWER(unlocked_item) = LOWER(?)', [name])).select('locked_item', 'unlocked_item', 'fee')) {
        if (String(l.locked_item).toLowerCase() === name.toLowerCase()) {
            uses.push({ kind: 'Locksmith', into: l.unlocked_item, detail: `Geoffrey picks the lock for ${l.fee} gold` });
        } else {
            sources.push({ kind: 'Locksmith', from: `Geoffrey picking the lock on ${withArticleWord(l.locked_item)}`, detail: `${l.fee} gold` });
        }
    }

    // A tutor's daily task keeps what it asks for (services/dailies.ts).
    for (const t of await db('daily_tasks').where({ is_active: true }).whereRaw('LOWER(item_name) = LOWER(?)', [name]).select('npc_name', 'quantity')) {
        uses.push({ kind: 'Daily task', into: `${t.npc_name}'s daily task, some days`, detail: `${t.quantity} at a time, kept by ${t.npc_name}` });
    }

    // A quest that asks for something keeps it (a 'give' objective, routes/quests.ts).
    const gives = await db('quest_objectives as o').join('quests as q', 'q.id', 'o.quest_id')
        .where({ 'o.type': 'give', 'q.is_active': true }).whereRaw('LOWER(o.target_item) = LOWER(?)', [name])
        .select('q.name', 'q.npc_name', 'o.required_amount');
    for (const g of gives) {
        uses.push({ kind: 'Quest', into: g.name, detail: `${g.npc_name ? `${g.npc_name} keeps` : 'Handed over:'} ${g.required_amount}`, link: 'reference/quests' });
    }

    // A named foe's drop, met only on its quest (services/combatFights.ts rollQuestFoe).
    // The quest is named, never the creature: drops are the Bestiary's to tell.
    const foeDrops = await db('quest_foes as f').join('quests as q', 'q.id', 'f.quest_id')
        .where({ 'f.is_active': true }).whereRaw('LOWER(f.drop_item_name) = LOWER(?)', [name]).select('q.name', 'q.npc_name');
    for (const f of foeDrops) {
        sources.push({ kind: 'Quest', from: f.name, where: f.npc_name || undefined, detail: 'Found on the way', link: 'reference/quests' });
    }

    // Errands carry things from one NPC to another (services/errands.ts).
    for (const e of await db('errands').where({ is_active: true }).select('name', 'legs')) {
        const legs = (typeof e.legs === 'string' ? JSON.parse(e.legs) : e.legs) as { from: string; to: string; item: string }[];
        for (const leg of legs ?? []) {
            if (String(leg.item).toLowerCase() !== name.toLowerCase()) continue;
            sources.push({ kind: 'Errand', from: e.name, where: leg.from, detail: `Handed to you to carry to ${leg.to}` });
            uses.push({ kind: 'Errand', into: e.name, detail: `Delivered to ${leg.to}` });
        }
    }

    // Everything decided in code rather than in a table, and the road finds
    // (rows now, read through their cache, which codeSources lists).
    await loadRoadFinds();
    sources.push(...codeSources(name));
    uses.push(...codeUses(name));
    uses.push(...await toolUses(item, name));

    // Some recipes exist twice: once as a row in `recipes` and once as a
    // constant in a service. Both are real and both are read, so an Ambren Saw
    // listed its forging twice.
    //
    // The two copies agree on the ingredients and the level and disagree on
    // everything cosmetic: the row is named "Ambren Saw" and carries a station,
    // the constant is keyed "ambren_saw" and carries none. So the ingredient
    // list is the signature, and it is the only part worth matching on.
    //
    // Keying on kind and location as well would be wrong in the other
    // direction: the two Granite Rocks at Grundagr and Origrund have identical
    // details and are genuinely two different places to mine, so they must both
    // survive. That is why the recipe rule only applies to entries that list
    // ingredients at all.
    const recipeSeen = new Set<string>();
    const exactSeen = new Set<string>();

    // The two paths word the same recipe differently. A row in `recipes` says
    // "Level 1 · needs 1"; the constant says "Forging ambren_pickaxe · level 1
    // · needs 1". Keying on the wording therefore matched neither, which is why
    // the duplicates survived two attempts at this.
    //
    // They agree on every number, because the numbers are the recipe: the level
    // it takes and the quantities it moves. So the key is the digits, in order,
    // and the prose around them is ignored.
    const numbersIn = (text: string): string => (text.match(/\d+/g) || []).join(',');

    function dedupe<T extends { kind: string; from?: string; into?: string; detail?: string; where?: string; inputs?: { name: string; qty: number }[] }>(
        list: T[],
    ): T[] {
        return list.filter((e) => {
            const detail = (e.detail || '').toLowerCase();
            // A recipe's ingredients are data now (inputs), not "From ..." text.
            const ingredients = (e.inputs || []).map((i) => `${i.qty} ${i.name}`).join(' ');

            // Anything quoting ingredients or a quantity is a recipe, and two
            // recipes are the same when they make the same thing out of the
            // same amounts at the same level.
            if (e.inputs?.length || detail.includes('from ') || detail.includes('needs ')) {
                const key = `${e.kind}|${e.into ?? ''}|${numbersIn(`${detail} ${ingredients}`)}`.toLowerCase();
                if (recipeSeen.has(key)) return false;
                recipeSeen.add(key);
                return true;
            }

            // Everything else only collapses on an exact repeat, so the two
            // Granite Rocks at Grundagr and Origrund both survive: identical
            // details, genuinely different places to mine.
            const key = `${e.kind}|${e.from ?? e.into ?? ''}|${detail}|${e.where ?? ''}`.toLowerCase();
            if (exactSeen.has(key)) return false;
            exactSeen.add(key);
            return true;
        });
    }

    // The kiln is how Charc is made: first, ahead of anything else (forum, 2026-11-30).
    const finalSources = [...kilnSources(name), ...dedupe(sources)];
    recipeSeen.clear();
    exactSeen.clear();
    const finalUses = dedupe(uses);

    // Which entries open a page: those naming a real item or spell, and
    // "Learning <spell>", which opens the spell's page.
    const learning = (into: string) => (into.startsWith('Learning ') ? into.slice('Learning '.length) : null);
    const named = [...new Set(finalUses.flatMap((u) => [u.into, learning(u.into)].filter((x): x is string => !!x)))];
    const pages = new Set<string>(named.length
        ? [
            ...(await db('items').whereIn('name', named).pluck('name')),
            ...(await db('spells').whereIn('name', named).where('is_active', true).pluck('name')),
        ]
        : []);
    for (const u of finalUses) {
        if (pages.has(u.into)) u.page = u.into;
        else if (learning(u.into) && pages.has(learning(u.into)!)) u.page = learning(u.into)!;
    }

    // Creatures that carry it: distinct creatures, not drop rows, since one
    // creature can carry an item at several spots (combat:<key>@<spot>).
    const carrierKeys = await db('drop_table_entries')
        .where('item_id', item.id).where('is_active', true)
        .where('source_key', 'like', 'combat:%')
        .pluck('source_key');
    const keys = [...new Set(carrierKeys.map((k: string) => k.slice('combat:'.length).split('@')[0]))];
    const carriers = keys.length
        ? Number((await db('creatures').whereIn('key', keys).where('is_active', true).count<{ n: string }[]>('id as n'))[0]?.n ?? 0)
        : 0;

    return {
        name,
        description: item.description || null,
        type: item.type,
        subtype: item.subtype || null,
        quality: item.quality || null,
        tier: item.tier ?? null,
        slot: item.slot || null,
        levelRequired: item.level_required ?? null,
        // stackable is not exposed: everything in Talaran stacks, so the row
        // only ever read "Yes" and took up space saying nothing.
        value: item.value ?? null,
        sources: finalSources,
        uses: finalUses,
        mends: isFightFood(item) ? Number(item.heal_amount) : null,
        provision: item.buff_effect
            ? { effect: item.buff_effect, skill: item.buff_skill ?? null, magnitude: Number(item.buff_magnitude ?? 0), seconds: Number(item.buff_seconds ?? 0), also: provisionSeconds(item) }
            : null,
        fromCreature: carriers > 0,
        creatureCount: carriers,
        purpose: purposeOf(item),
    };
}

const FORM_WORDS: Record<Form, string> = {
    dual: 'a pair, one in each hand',
    onehand: 'one hand, with room for a shield',
    twohand: 'both hands',
};

const round1 = (n: number) => Math.round(n * 10) / 10;

/** How often a fraction of a point comes off: "about one blow in 4". */
function absorbWords(points: number): string {
    if (points >= 1) return `about ${round1(points)} off every blow that lands on you`;
    if (points <= 0) return 'nothing worth counting';
    return `a point off about one blow in ${Math.max(2, Math.round(1 / points))} that lands on you`;
}

/** A recipe's base time, short: "40 s", "2 min", "1 min 30 s". */
function benchTimeWords(seconds: number): string {
    const m = Math.floor(seconds / 60), sec = Math.round(seconds % 60);
    if (!m) return `${sec} s`;
    return sec ? `${m} min ${sec} s` : `${m} min`;
}

/** What an item does when worn in a fight, eaten, or worn for its Talar. */
function purposeOf(item: any): ItemPurpose[] {
    const out: ItemPurpose[] = [];
    const aim = Number(item.aim) || 0;
    const power = Number(item.power) || 0;
    const armour = Number(item.armour) || 0;
    const form = item.weapon_form as Form | null;
    const gate = Number(item.level_required) > 1 ? gateSkill(item) : null;
    const needs = gate ? ` Wearing it needs ${gate} ${item.level_required}.` : '';
    const lowHit = COMBAT.BAND_LOW, highHit = COMBAT.BAND_HIGH;

    if (form && FORMS[form]) {
        const type = item.damage_type ? String(item.damage_type) : 'plain';
        out.push({
            kind: 'Wielded',
            text: `Held in ${FORM_WORDS[form]}: ${type} blows, one every ${FORMS[form].swingSeconds} seconds. Aim ${aim}, power ${power}.`,
            explain: `Power is the top of what a blow can do: your largest hit is the weapon's power and a little more for your Melee. `
                + `A blow that lands does between ${lowHit} and ${highHit} in a hundred of that. `
                + `Aim is set against the creature's defense: every ${COMBAT.HIT_DIVISOR} points of aim above it lands one more blow in a hundred, `
                + `and moves each blow a point in a hundred nearer your largest hit. A creature weak to ${type} takes ${Math.round((STANCE_MULTIPLIER.weak - 1) * 100)} in a hundred more from it, and one that resists it ${Math.round((1 - STANCE_MULTIPLIER.resistant) * 100)} less.${needs}`,
        });
    } else if (aim || power) {
        const parts: string[] = [];
        if (power) parts.push(`power +${power}`);
        if (aim) parts.push(`aim +${aim}`);
        const said: string[] = [];
        if (power) said.push(`+${power} power raises your largest hit by ${power}, so a blow that lands does about ${round1(power * (lowHit + highHit) / 200)} more on average, whatever weapon you hold`);
        if (aim) said.push(`+${aim} aim lands about ${round1(aim / COMBAT.HIT_DIVISOR)} more blows in a hundred, and each a touch harder`);
        out.push({
            kind: 'Worn in a fight',
            text: `${parts.join(', ').replace(/^./, (c) => c.toUpperCase())}, added to the weapon in your hand.`,
            explain: `${said.join('; ').replace(/^./, (c) => c.toUpperCase())}.${needs}`,
        });
    }

    if (armour) {
        out.push({
            kind: 'Armor',
            text: `Armor ${armour}.`,
            explain: `Armor does two things. It counts toward your defense, so every ${COMBAT.HIT_DIVISOR} points of it is one blow in a hundred `
                + `that misses you, and those that land land lighter. And it takes damage off what does land: this piece alone takes ${absorbWords(absorption(armour))}. `
                + `Every piece you wear adds to both.${form ? '' : needs}`,
        });
    }

    if (item.jewelry_aid && isJewelryAid(item.jewelry_aid)) {
        out.push({
            kind: 'Worn',
            text: `${aidWords(item.jewelry_aid, Number(item.tier) || 1).replace(/^./, (c: string) => c.toUpperCase())}.`,
            explain: 'It draws a little Talar from you each time it helps, and does nothing once your Talar runs dry.',
        });
    }

    // A piece of the sailor's set (services/sailorSet.ts): what it does is
    // shortening a sea journey, said here as the Wayfaring page says it
    // (forum, 2026-12-06: its page said nothing at all).
    if (item.subtype === SET_SUBTYPE) {
        const pct = Number(item.sea_speed_pct) || 0;
        out.push({
            kind: 'Worn at sea',
            text: `Every sea journey goes ${round1(pct)}% faster while you wear it.`,
            explain: `Each piece of the sailor's set you wear takes its own share off, and wearing a piece in every slot but your mount takes ${FULL_SET_BONUS_PCT}% more. `
                + 'Each sea journey wears one piece you have on, picked at random.',
        });
    }

    // Coin (forum, 2026-12-06: "Gold is also listed as an end of itself").
    if (item.subtype === 'currency') {
        out.push({
            kind: 'Spent',
            text: 'Buys goods from merchants and players, pays for the ferry, fees, and hired work, and can be traded.',
        });
    }

    if (isFightFood(item)) {
        out.push({
            kind: 'Eaten',
            text: `Mends ${Number(item.heal_amount)} health.`,
            explain: 'Eat it in a fight or out of one. Health never comes back by itself, so food is the only way to mend.',
        });
    }

    if (item.buff_effect) {
        const where = item.buff_skill || 'every skill';
        const n = Number(item.buff_magnitude) || 0;
        const mins = Math.round((Number(item.buff_seconds) || 0) / 60);
        const lasts = mins >= 60 && mins % 60 === 0 ? `${mins / 60} hour${mins === 60 ? '' : 's'}` : `${mins} minutes`;
        const effect = item.buff_effect === 'timer' ? `work at ${where} goes ${n}% faster`
            : item.buff_effect === 'rare' ? `rare finds at ${where} come ${n}% more often`
            : item.buff_effect === 'double' ? `each action at ${where} has a ${n}% chance to yield twice`
            : item.buff_effect === 'travel' ? `journeys go ${n}% faster`
            : `it helps at ${where}`;
        // Its second effects (lib/provisionSeconds.ts), said after the first.
        const also = provisionSeconds(item);
        out.push({
            kind: 'Provision',
            text: `Eaten before work: ${effect}, for ${lasts}.${also.length ? ` ${also.map(a => `${a}.`).join(' ')}` : ''}`,
            explain: `One provision works at a time. It is no food for a fight: it mends nothing.`,
        });
    }

    return out;
}


/** A skill's page in the manual, by its name ("Hunting" -> skills/hunting). */
const skillPage = (skill: string) => `skills/${skill.toLowerCase().replace(/ /g, '-')}`;

/**
 * What a tool is for (forum, 2026-12-03: every pickaxe, tongs, and cauldron
 * page said it was "an end in itself", and only the Ambren Arrow said it was
 * shot). Read from the rules that use them, never a list of its own: a hand
 * tool from HAND_TOOLS_BY_ACTION (services/toolWear.ts) in the manual's own
 * words for each action, a carried one from CARRIED_TOOLS, a bench tool from
 * the slots that take it (workstation_slot_types), and any arrow.
 */
async function toolUses(item: any, name: string): Promise<ItemUse[]> {
    const out: ItemUse[] = [];
    const seen = new Set<string>();
    const add = (u: ItemUse) => {
        const key = `${u.kind}|${u.into}`;
        if (!seen.has(key)) { seen.add(key); out.push(u); }
    };
    const sub = item.subtype ? String(item.subtype) : null;
    if (sub) {
        for (const [action, spec] of Object.entries(HAND_TOOLS_BY_ACTION)) {
            const subs = Array.isArray(spec.tools) ? spec.tools : (spec.can ?? []);
            if (!subs.includes(sub)) continue;
            add({
                kind: spec.skill,
                into: TOOL_ACTION_WORDS[action] ?? spec.skill,
                detail: spec.optional ? 'Held in hand, it makes the work go quicker' : 'Held in hand while you work',
                link: skillPage(spec.skill),
            });
        }
        for (const [skill, list] of Object.entries(CARRIED_TOOLS)) {
            for (const [s, use] of list) {
                if (s !== sub) continue;
                const skillName = skill.charAt(0).toUpperCase() + skill.slice(1);
                add({ kind: skillName, into: use, detail: 'Carried in your pack', link: skillPage(skillName) });
            }
        }
        if (sub === 'arrow' && name.toLowerCase() !== HUNT_AMMO.toLowerCase()) {
            add({ kind: 'Hunting', into: 'Every shot taken', detail: 'One spent per shot, and often recovered afterwards', link: 'skills/hunting' });
        }
    }
    const slots = await db('workstation_slot_types').select('station_type', 'label', 'accepts_subtype', 'accepts_names');
    for (const slot of slots) {
        let named: string[] = [];
        try { const v = JSON.parse(String(slot.accepts_names ?? '[]')); named = Array.isArray(v) ? v.map(String) : []; } catch { named = []; }
        const fits = (sub && slot.accepts_subtype === sub) || named.some((n) => n.toLowerCase() === name.toLowerCase());
        if (!fits) continue;
        add({
            kind: 'Bench tool',
            into: `The ${String(slot.label).toLowerCase()} of a ${stationWord(slot.station_type)}`,
            detail: 'Fitted to your own bench; the recipes that call for it need it there',
        });
    }
    return out;
}

/**
 * A recipe's wildcard ingredient as a page of its own (forum, 2026-12-03:
 * "Any Cooked Fish" linked to nothing). Every item of the kind, in the order a
 * recipe spends them: wildcardStacks in services/recipes.ts takes the least
 * healing first, then the lowest tier, so a stew eats the plainest fish and
 * leaves the best. That order is restated here as a query; change one, change
 * both. Its uses are the recipes that ask for the kind.
 */
export async function buildKindPage(label: string): Promise<ItemPage | null> {
    const recipes = await db('recipes').where('is_active', true).select('name', 'skill', 'required_level', 'output_item_name', 'inputs');
    let subtype: string | null = null;
    let shown = label;
    const uses: ItemUse[] = [];
    for (const r of recipes) {
        const want = asArray(r.inputs).find((i: any) => i.subtype && String(i.label ?? '').toLowerCase() === label.toLowerCase());
        if (!want) continue;
        subtype = String(want.subtype);
        shown = String(want.label);
        uses.push({
            kind: r.skill,
            into: r.output_item_name,
            detail: `Level ${r.required_level} · needs ${want.qty ?? 1}`,
            link: SKILL_PAGE[r.skill],
        });
    }
    if (!subtype) return null;
    const members = await db('items').where({ subtype, is_active: true })
        .orderBy([{ column: 'heal_amount', order: 'asc' }, { column: 'tier', order: 'asc' }, { column: 'name', order: 'asc' }])
        .select('name', 'tier', 'heal_amount');
    return {
        name: shown,
        description: 'Any one of these will do. A recipe takes the plainest first, the one that heals least and then the lowest tier, so your best are kept back.',
        type: 'kind',
        subtype,
        quality: null,
        tier: null,
        slot: null,
        levelRequired: null,
        value: null,
        sources: [],
        uses,
        mends: null,
        provision: null,
        fromCreature: false,
        creatureCount: 0,
        purpose: [],
        members: members.map((m: any) => ({
            name: m.name,
            tier: m.tier ?? null,
            heals: m.heal_amount !== null && m.heal_amount !== undefined ? Number(m.heal_amount) : null,
        })),
    };
}
