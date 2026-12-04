import db from '../db'
import { logger } from '../lib/logger'
import { SERVER_ERROR } from '../lib/serviceResult'
import { nextGameMidnight } from '../lib/gameTime'
import { activeXpForSeconds } from './farming'
import { awardXp, playerSkillLevel } from './xp'
import { HUNDREDTHS, returnTalarWithin, spendTalarWithin, type TalarState } from './talar'
import { churchHere } from './church'
import { loadDurabilityTiers, durabilityRule, type DurabilityRule } from './durability'
import { handToolSkill, loadToolRules, toolRule, type ToolRules } from './toolWear'
import { endFightIfAny } from './combatFights'
import { DEATH_PILE_PRIVATE_MINUTES, announceGroundChange } from './groundItems'
import { afterCommit } from '../lib/afterCommit'
import { pushToPlayer, pushToPlayerAfterCommit, pushToRoom, announcePlayersHere } from '../lib/realtime'
import { farmHead, liftWardsWithin, wardableHead, wardFarmsteadWithin, settleWardsWithin, wardStanding } from './husbandry'
import { moveIntoStorageWithin, moveOutOfStorageWithin, noteSharedMoveWithin, announceSharedChange } from './property'
import { eligibleLocations, eventsChanged } from './worldEvents'
import { announceServer } from './records'
import { takeItemsWithin, notifyInventoryChanged } from './inventory'
import { listWords } from '../lib/listWords'

// Spells (docs/talar-spec.md §5 to §7). A spell is a row (services' nouns);
// what it does is an entry in EFFECTS below (verbs are code).
//
// Common rules, all enforced in castSpell:
//  - Learned by keeping a vigil at a church, from the spell's Talar level
//    (startVigil / resolveVigil below; Nathan, 2026-10-27).
//  - Every spell has its own cooldown per player (player_spells.ready_at),
//    read and written on the player's locked row, so two parallel casts pay
//    once and only one lands.
//  - Paid from the reservoir inside the same transaction as the effect; any
//    refusal after the payment throws, so it rolls back with it.
//  - Instant: a cast never takes the player's one action slot.

export interface SpellRow {
    id: number
    key: string
    name: string
    description: string | null
    talar_level: number
    cost: number
    cooldown_kind: 'timer' | 'daily' | 'per_death'
    cooldown_seconds: number | null
    display_order: number
    vigil_minutes: number
    /** A charged gem given up when the vigil ends. */
    offering_item_name: string | null
    /** A writing found in the world, given up with it; null for the first tier. */
    writ_item_name: string | null
}

/** A refusal from inside the cast. Thrown, never returned (CLAUDE.md §4 rule 3). */
export class SpellAbort extends Error {}

/**
 * Casting XP (§7): the band of the spell's level for W minutes, where W is a
 * tenth of its cooldown held between 2 (spells cast often) and 30 (daily
 * ones). A spell with no clock to its cooldown (Tether) takes the floor.
 */
export function castMinutes(spell: Pick<SpellRow, 'cooldown_kind' | 'cooldown_seconds'>): number {
    // A spell with no clock to its cooldown (Tether) takes the floor.
    if (spell.cooldown_kind !== 'daily' && spell.cooldown_kind !== 'timer') return 2
    const cooldownMinutes = spell.cooldown_kind === 'daily' ? 24 * 60 : Number(spell.cooldown_seconds ?? 0) / 60
    // The 2-minute floor never pays more than a fifth of the cooldown, so a
    // short-cooldown spell (Wearsight, every minute since 2026-12-01) recast
    // the moment it is ready teaches at most a fifth of its band: lighting
    // gems stays the way to train. A cooldown of 10 minutes or more is as before.
    return Math.min(30, Math.max(cooldownMinutes / 10, Math.min(2, cooldownMinutes / 5)))
}

export function castXp(spell: Pick<SpellRow, 'talar_level' | 'cooldown_kind' | 'cooldown_seconds'>): number {
    return activeXpForSeconds(spell.talar_level, castMinutes(spell) * 60)
}

/** When a spell cast at `now` is next ready; null when no clock holds it (per death). */
function nextReady(spell: SpellRow, now: Date): Date | null {
    if (spell.cooldown_kind === 'daily') return nextGameMidnight(now)
    if (spell.cooldown_kind === 'timer') return new Date(now.getTime() + Number(spell.cooldown_seconds ?? 0) * 1000)
    return null
}

export interface CastOutcome {
    message: string
    /** What the client shows beyond the message, spell by spell. */
    detail?: unknown
}

/** One choice in the spellbook: what it says, what it costs, and what is sent back to cast it. */
export interface SpellTarget {
    label: string
    cost: number
    params: Record<string, unknown>
    /** Anything else the spellbook needs to offer this choice (Sending: what is in that store). */
    detail?: unknown
}

interface SpellEffect {
    /**
     * Work that cannot run inside the cast's transaction (settling a fight runs
     * its own). Called only after an unlocked look says the cast would go
     * ahead; the transaction checks everything again.
     */
    prepare?: (playerId: number, spell: SpellRow, params: Record<string, unknown>) => Promise<void>
    /** Choices a cast needs (Daily Step's destinations), for the spellbook to offer. */
    targets?: (playerId: number, spell: SpellRow) => Promise<SpellTarget[]>
    /** Talar this cast costs (may be fractional; charged in hundredths). Throws SpellAbort to refuse. */
    cost: (trx: any, playerId: number, spell: SpellRow, params: Record<string, unknown>) => Promise<number>
    /** Do it, inside the cast's transaction. Throws SpellAbort to refuse; the payment rolls back. */
    cast: (trx: any, playerId: number, spell: SpellRow, params: Record<string, unknown>) => Promise<CastOutcome>
    /**
     * The cast's XP is not paid at the cast: the effect pays it later, for what
     * the spell actually did (Larder Ward: the hours the ward held).
     */
    deferXp?: boolean
    /**
     * The effect sets its own limit, so a cast never starts the spell's
     * cooldown (Larder Ward: one ward at a time). The row's cooldown then only
     * sizes the spell's XP (castMinutes).
     */
    ownLimit?: boolean
}

// ── Wearsight (§6) ───────────────────────────────────────────────────────────
// Reads the wear on gear and tools. Wear is silent everywhere else (Nathan,
// 2026-10-12); this is the one paid exception, and since 2026-11-12 it says it
// in numbers (Nathan): the share of an item's sure uses left, and once those
// are spent, its chance to break on each use where that chance is fixed.
//
// Three looks, each a target in the spellbook:
//   worn      what is worn, for the spell's cost
//   pack      what is carried, plus WEARSIGHT_PIECE_COST for each kind of item
//   benches   the tools in the player's own bench slots, wherever the benches
//             are, plus the same for each tool
// Wear is counted per player per kind of item (player_item_wear), so two
// copies of one make read the same and are one line. The last reading of each
// look is kept on the player's spell row (player_spells.last_reading) and
// shown in the spellbook with when it was taken (forum, 2026-11-05).
//
// Each kind of item is read by the rule that wears it: weapons and armour by
// durability_tiers (services/durability.ts), hand and bench tools by
// tool_durability_tiers (services/toolWear.ts). Tools were read by the combat
// rule until 2026-11-12, so a tier 1 pickaxe read "near its end" with 120 of
// its 300 sure uses left (audit 2026-11-09).

export const WEARSIGHT_PIECE_COST = 1

export type WearLook = 'worn' | 'pack' | 'benches'
const WEAR_LOOKS: WearLook[] = ['worn', 'pack', 'benches']

export interface WearLine {
    name: string
    /** Where it is: a worn slot, 'pack', or a bench ("smithing bench, Talador"). */
    where: string
    /** Sure uses left, as a whole percent of the item's guarantee. */
    pct: number
    /** Its sure uses are spent: any use may now break it. */
    past: boolean
    /** Past its sure uses: the chance in percent that a use breaks it, where that is fixed; null where it rides on the work's timer. */
    breakPct: number | null
    /** A bench tool already broken, making do in its slot. */
    broken?: boolean
}

export interface WearReadingOut { look: WearLook; at: string; lines: WearLine[] }

/** What a reading says of one item, from its uses and its rule. */
export function wearLine(name: string, where: string, uses: number, rule: { guaranteedUses: number; breakChancePct: number | null }): WearLine {
    const g = Math.max(0, rule.guaranteedUses)
    const past = uses >= g
    const pct = g > 0 ? Math.max(0, Math.min(100, Math.floor((100 * (g - uses)) / g))) : 0
    const breakPct = past && rule.breakChancePct !== null ? Math.round(rule.breakChancePct * 100) / 100 : null
    return { name, where, pct, past, breakPct }
}

interface WearableRow { id: number; name: string; tier: number | null; subtype: string | null; weapon_form: string | null; armour: number | null; durability_uses: number | null; durability_break_pct: number | null; durability_life_factor: number | null }
const WEARABLE_COLUMNS = ['id', 'name', 'tier', 'subtype', 'weapon_form', 'armour', 'durability_uses', 'durability_break_pct', 'durability_life_factor']

interface WearRules {
    gear: Map<number, DurabilityRule>
    tools: ToolRules
    /** Subtypes that fit a bench slot that wears. */
    benchSubtypes: Set<string>
    benchNames: Set<string>
}

async function loadWearRules(conn: any): Promise<WearRules> {
    // One after another: inside a cast this is one transaction's one connection.
    const gear = await loadDurabilityTiers(conn)
    const tools = await loadToolRules(conn)
    const slotTypes = await conn('workstation_slot_types').where({ wears: true }).select('accepts_subtype', 'accepts_names')
    const benchSubtypes = new Set<string>()
    const benchNames = new Set<string>()
    for (const t of slotTypes) {
        if (t.accepts_subtype) benchSubtypes.add(t.accepts_subtype)
        else if (t.accepts_names) {
            try { for (const n of JSON.parse(t.accepts_names)) benchNames.add(String(n)) } catch { /* a slot with bad names accepts nothing */ }
        }
    }
    return { gear, tools, benchSubtypes, benchNames }
}

/** The rule an item wears by, or null when nothing wears it (rings, mounts, a cane). */
function wearRuleFor(item: WearableRow, rules: WearRules): { guaranteedUses: number; breakChancePct: number | null } | null {
    if (item.weapon_form || Number(item.armour) > 0) return durabilityRule(item, rules.gear)
    const handSkill = handToolSkill(item.subtype)
    const bench = (item.subtype && rules.benchSubtypes.has(item.subtype)) || rules.benchNames.has(item.name)
    if (!handSkill && !bench) return null
    const tier = Number(item.tier) || 1
    // A tool's chance past its guarantee comes from the timer of the work it
    // does, so it is fixed only where an item or skill override pins it.
    const fixed = item.durability_break_pct ?? (handSkill ? rules.tools.overrides.get(`${handSkill}:${tier}`) : undefined) ?? null
    const { guaranteedUses } = toolRule(item, handSkill ?? '', 60, rules.tools)
    return { guaranteedUses, breakChancePct: fixed === null ? null : Number(fixed) }
}

async function usesOf(conn: any, playerId: number, ids: number[]): Promise<Map<number, number>> {
    if (!ids.length) return new Map()
    const rows = await conn('player_item_wear').where({ player_id: playerId }).whereIn('item_id', ids).select('item_id', 'uses')
    return new Map(rows.map((w: any) => [Number(w.item_id), Number(w.uses)]))
}

const SLOT_WORDS: Record<string, string> = {
    head: 'head', neck: 'neck', back: 'back', chest: 'chest', mainhand: 'main hand', offhand: 'off hand',
    legs: 'legs', hands: 'hands', feet: 'feet', finger: 'finger', mount: 'mount',
}

/** What is worn and wears, a line each. */
async function readWorn(conn: any, playerId: number, rules: WearRules): Promise<WearLine[]> {
    const worn = await conn('player_equipment').where({ player_id: playerId }).first()
    const slots = Object.entries(worn ?? {})
        .filter(([column, itemId]) => column.endsWith('_item_id') && column !== 'trophy_item_id' && itemId)
        .map(([column, itemId]) => ({ slot: column.slice(0, -'_item_id'.length), itemId: Number(itemId) }))
    if (!slots.length) return []
    const ids = slots.map(s => s.itemId)
    const items = await conn('items').whereIn('id', ids).select(WEARABLE_COLUMNS)
    const uses = await usesOf(conn, playerId, ids)
    const byId = new Map<number, WearableRow>(items.map((i: any) => [Number(i.id), i]))
    const lines: WearLine[] = []
    for (const s of slots) {
        const item = byId.get(s.itemId)
        const rule = item && wearRuleFor(item, rules)
        if (item && rule) lines.push(wearLine(item.name, SLOT_WORDS[s.slot] ?? s.slot, uses.get(s.itemId) ?? 0, rule))
    }
    return lines
}

/** Every kind of item in the pack that wears. */
async function packWearables(conn: any, playerId: number, rules: WearRules): Promise<{ item: WearableRow; rule: NonNullable<ReturnType<typeof wearRuleFor>> }[]> {
    const items: WearableRow[] = await conn('player_inventory as pi').join('items as i', 'i.id', 'pi.item_id')
        .where('pi.player_id', playerId).where('pi.quantity', '>', 0)
        .distinct(WEARABLE_COLUMNS.map(c => `i.${c}`)).orderBy('i.name')
    return items.flatMap(item => {
        const rule = wearRuleFor(item, rules)
        return rule ? [{ item, rule }] : []
    })
}

/** Every tool in the player's own bench slots that wears, with where its bench is. */
async function benchWearables(conn: any, playerId: number, rules: WearRules): Promise<{ item: WearableRow; rule: NonNullable<ReturnType<typeof wearRuleFor>>; where: string; broken: boolean }[]> {
    const slots = await conn('workstation_slots as ws')
        .join('workstations as w', 'w.id', 'ws.workstation_id')
        .join('workstation_slot_types as st', function (this: any) { this.on('st.station_type', 'w.type').andOn('st.slot', 'ws.slot') })
        .leftJoin('locations as l', 'l.id', 'w.location_id')
        .where('w.player_id', playerId).whereNull('w.expires_at').where('st.wears', true)
        .select('ws.item_name', 'ws.broken_at', 'w.type', 'l.name as place')
        .orderBy([{ column: 'l.name' }, { column: 'w.type' }, { column: 'ws.slot' }])
    if (!slots.length) return []
    const items: WearableRow[] = await conn('items').whereIn('name', [...new Set(slots.map((s: any) => s.item_name))]).select(WEARABLE_COLUMNS)
    const byName = new Map(items.map(i => [i.name, i]))
    return slots.flatMap((s: any) => {
        const item = byName.get(s.item_name)
        const rule = item && wearRuleFor(item, rules)
        return item && rule ? [{ item, rule, where: `${s.type} bench, ${s.place ?? 'somewhere'}`, broken: !!s.broken_at }] : []
    })
}

function wearLookOf(params: Record<string, unknown>): WearLook {
    const look = String(params.look ?? 'worn')
    if (!WEAR_LOOKS.includes(look as WearLook)) throw new SpellAbort('Wearsight looks at what you wear, what you carry, or your benches.')
    return look as WearLook
}

/** How many pieces a look reads beyond what is worn, for its price. */
async function wearPieces(conn: any, playerId: number, look: WearLook, rules: WearRules): Promise<number> {
    if (look === 'pack') return (await packWearables(conn, playerId, rules)).length
    if (look === 'benches') return (await benchWearables(conn, playerId, rules)).length
    return 0
}

const wearsight: SpellEffect = {
    targets: async (playerId, spell) => {
        const rules = await loadWearRules(db)
        const [pack, benches] = await Promise.all([
            wearPieces(db, playerId, 'pack', rules),
            wearPieces(db, playerId, 'benches', rules),
        ])
        const base = Number(spell.cost)
        const targets: SpellTarget[] = [{ label: 'What you wear', cost: base, params: { look: 'worn' } }]
        if (pack) targets.push({ label: `What you carry (${pack})`, cost: base + pack * WEARSIGHT_PIECE_COST, params: { look: 'pack' } })
        if (benches) targets.push({ label: `Your bench tools (${benches})`, cost: base + benches * WEARSIGHT_PIECE_COST, params: { look: 'benches' } })
        return targets
    },
    cost: async (trx, playerId, spell, params) => {
        const look = wearLookOf(params)
        const pieces = await wearPieces(trx, playerId, look, await loadWearRules(trx))
        if (look !== 'worn' && pieces === 0) {
            throw new SpellAbort(look === 'pack' ? 'You carry nothing that could wear out.' : 'There is no tool on your benches that could wear out.')
        }
        return Number(spell.cost) + pieces * WEARSIGHT_PIECE_COST
    },
    cast: async (trx, playerId, spell, params) => {
        const look = wearLookOf(params)
        const rules = await loadWearRules(trx)
        let lines: WearLine[]
        let message: string
        if (look === 'pack') {
            const found = await packWearables(trx, playerId, rules)
            const uses = await usesOf(trx, playerId, found.map(f => Number(f.item.id)))
            lines = found.map(f => wearLine(f.item.name, 'pack', uses.get(Number(f.item.id)) ?? 0, f.rule))
            message = 'You turn out your pack and look over every piece in it.'
        } else if (look === 'benches') {
            const found = await benchWearables(trx, playerId, rules)
            const uses = await usesOf(trx, playerId, [...new Set(found.map(f => Number(f.item.id)))])
            lines = found.map(f => f.broken
                ? { name: f.item.name, where: f.where, pct: 0, past: true, breakPct: null, broken: true }
                : wearLine(f.item.name, f.where, uses.get(Number(f.item.id)) ?? 0, f.rule))
            message = 'Your mind goes out to your benches, and you see every tool on them.'
        } else {
            lines = await readWorn(trx, playerId, rules)
            message = lines.length
                ? 'You look over what you are wearing, and see it plainly.'
                : 'You look yourself over. You are wearing nothing that could wear out.'
        }
        const reading: WearReadingOut = { look, at: new Date().toISOString(), lines }
        // Kept per look, beside the others (one jsonb update on the row the cast already holds locked).
        await trx('player_spells').where({ player_id: playerId, spell_id: spell.id })
            .update({ last_reading: trx.raw(`COALESCE(last_reading, '{}'::jsonb) || jsonb_build_object(?::text, ?::jsonb)`, [look, JSON.stringify(reading)]) })
        return { message, detail: reading }
    },
}

/** The readings Wearsight last gave this player, newest first. */
export function wearReadingsOf(lastReading: unknown): WearReadingOut[] {
    const raw = (lastReading && typeof lastReading === 'object' ? lastReading : {}) as Record<string, WearReadingOut>
    return WEAR_LOOKS.flatMap(look => raw[look] ? [raw[look]] : [])
        .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
}

// ── Daily Step (§6) ──────────────────────────────────────────────────────────
// One way, alone, to anywhere on this island the player has walked to before
// (player_exploration 'location' rows, plus Talador, where everyone starts).
// Priced by the road it skips: the rate times the shortest way there by road,
// in base seconds. Leaves exactly as starting travel does (routes/travel.ts):
// the fight is settled first (prepare), then the action and any trade end.
// No Wayfaring XP, no finds on the road.

const START_TOWN = 'Talador'

interface StepTarget { locationId: number; name: string; seconds: number }

/** Every place this player could step to from where they stand, with its road time. */
async function stepTargets(conn: any, playerId: number): Promise<{ from: number | null; targets: StepTarget[] }> {
    const player = await conn('players').where({ id: playerId }).select('current_location_id').first()
    const from = player?.current_location_id ? Number(player.current_location_id) : null
    if (!from) return { from, targets: [] }
    const here = await conn('locations').where({ id: from }).select('region').first()
    const island = await conn('locations').where({ region: here?.region ?? null }).select('id', 'name')
    const onIsland = new Map<number, string>(island.map((l: any) => [Number(l.id), l.name]))

    const visited = new Set<number>(
        (await conn('player_exploration').where({ player_id: playerId, discovery_type: 'location' }).pluck('discovery_key'))
            .map((k: string) => Number(String(k).split(':')[1])),
    )
    for (const [id, name] of onIsland) if (name === START_TOWN) visited.add(id)

    // Shortest road time from here to every place on the island (Dijkstra; a
    // few dozen places, so a plain scan for the nearest is plenty).
    const roads = await conn('location_connections').select('from_location_id', 'to_location_id', 'base_travel_time', 'is_bidirectional')
    const next = new Map<number, { to: number; s: number }[]>()
    const link = (a: number, b: number, s: number) => {
        if (!onIsland.has(a) || !onIsland.has(b)) return
        if (!next.has(a)) next.set(a, [])
        next.get(a)!.push({ to: b, s })
    }
    for (const r of roads) {
        const s = Number(r.base_travel_time ?? 30)
        link(Number(r.from_location_id), Number(r.to_location_id), s)
        if (r.is_bidirectional) link(Number(r.to_location_id), Number(r.from_location_id), s)
    }
    const dist = new Map<number, number>([[from, 0]])
    const done = new Set<number>()
    for (;;) {
        let at: number | null = null
        for (const [id, d] of dist) if (!done.has(id) && (at === null || d < dist.get(at)!)) at = id
        if (at === null) break
        done.add(at)
        for (const { to, s } of next.get(at) ?? []) {
            const d = dist.get(at)! + s
            if (d < (dist.get(to) ?? Infinity)) dist.set(to, d)
        }
    }

    const targets = [...visited]
        .filter(id => id !== from && onIsland.has(id) && dist.has(id))
        .map(id => ({ locationId: id, name: onIsland.get(id)!, seconds: dist.get(id)! }))
        .sort((a, b) => a.seconds - b.seconds || a.name.localeCompare(b.name))
    return { from, targets }
}

async function stepTarget(conn: any, playerId: number, params: Record<string, unknown>): Promise<StepTarget> {
    const want = Math.floor(Number(params.locationId))
    if (!Number.isFinite(want) || want <= 0) throw new SpellAbort('Choose where to step to.')
    const target = (await stepTargets(conn, playerId)).targets.find(t => t.locationId === want)
    if (!target) throw new SpellAbort('You can only step to a place on this island you have walked to before.')
    return target
}

/** Talar for a step of `seconds` of road, in whole hundredths. */
function stepCost(spell: SpellRow, seconds: number): number {
    return Math.round(Number(spell.cost) * seconds * HUNDREDTHS) / HUNDREDTHS
}

/**
 * Move a player to another place at once, leaving the way starting travel does
 * (routes/travel.ts): their action ends and any open trade is called off. The
 * fight, if any, must already be settled (endFightIfAny runs its own
 * transaction, so callers do it first); one begun since is refused rather than
 * left mid-swing. Shared by Daily Step and Portal. Returns where they left.
 */
async function stepIntoWithin(trx: any, playerId: number, to: { locationId: number; name: string }): Promise<string> {
    const me = await trx('players').where({ id: playerId }).forNoKeyUpdate().first('current_location_id')
    const left = await trx('locations').where({ id: me?.current_location_id ?? null }).first('name')
    const action = await trx('player_actions').where({ player_id: playerId }).first()
    if (action?.action_type === 'combat') throw new SpellAbort('You cannot step away in the middle of a fight.')
    if (action) await trx('player_actions').where({ id: action.id }).delete()

    const trade = await trx('trades')
        .where(function (this: any) { this.where({ player1_id: playerId }).orWhere({ player2_id: playerId }) })
        .whereIn('status', ['pending', 'active'])
        .forUpdate()
        .first()
    if (trade) {
        await trx('trades').where({ id: trade.id }).update({ status: 'cancelled' })
        const otherId = trade.player1_id === playerId ? trade.player2_id : trade.player1_id
        afterCommit(trx, () => pushToPlayer(otherId, 'trade_cancelled', { reason: 'The other player left the area.' }))
    }

    await trx('players').where({ id: playerId }).update({ current_location_id: to.locationId })
    pushToPlayerAfterCommit(trx, playerId, 'stepped', { locationId: to.locationId, destination: to.name })
    const from = me?.current_location_id
    afterCommit(trx, () => announcePlayersHere(from, to.locationId))
    return left?.name ?? 'where you stood'
}

const dailyStep: SpellEffect = {
    prepare: async (playerId) => { await endFightIfAny(playerId) },
    targets: async (playerId, spell) => (await stepTargets(db, playerId)).targets
        .map(t => ({ label: t.name, cost: stepCost(spell, t.seconds), params: { locationId: t.locationId } })),
    cost: async (trx, playerId, spell, params) => stepCost(spell, (await stepTarget(trx, playerId, params)).seconds),
    cast: async (trx, playerId, _spell, params) => {
        await trx('players').where({ id: playerId }).forNoKeyUpdate().first('id')
        const target = await stepTarget(trx, playerId, params)
        const left = await stepIntoWithin(trx, playerId, target)
        return { message: `You step out of ${left} and into ${target.name}.`, detail: { destination: target.name } }
    },
}

// ── Tether (§6) ──────────────────────────────────────────────────────────────
// A death pile stays private to its owner DEATH_PILE_PRIVATE_MINUTES longer.
// Cast after a fall, it holds the pile already lying there. Cast beforehand it
// is insurance (Nathan, 2026-10-30): player_spells.armed_at is set, and the
// next fall spends it (dropEverythingWithin in services/groundItems.ts). One
// fall at a time: while it waits, or once a pile is held, it is refused, so
// the cooldown is the fall itself and no clock is kept.
// A death pile is told from an ordinary drop by its private window, which is
// set to exactly DEATH_PILE_PRIVATE_MINUTES at the fall (dropEverythingWithin).

const DEATH_WINDOW_SECONDS = DEATH_PILE_PRIVATE_MINUTES * 60

const tether: SpellEffect = {
    cost: async (_trx, _playerId, spell) => Number(spell.cost),
    cast: async (trx, playerId) => {
        const now = new Date()
        const piles = trx('ground_items')
            .where({ dropped_by_player_id: playerId })
            .where('visible_to_all_at', '>', now)
            .whereRaw('visible_to_all_at - dropped_at >= make_interval(secs => ?)', [DEATH_WINDOW_SECONDS])
        const latest: { at: Date | null } | undefined = await piles.clone().max('dropped_at as at').first()
        const pile = latest?.at
            ? await trx('ground_items')
                .where({ dropped_by_player_id: playerId, dropped_at: latest.at })
                .forUpdate()
                .select('id', 'location_id', 'dropped_at', 'visible_to_all_at')
            : []
        const held = pile.some((g: any) =>
            new Date(g.visible_to_all_at).getTime() - new Date(g.dropped_at).getTime() > DEATH_WINDOW_SECONDS * 1000)

        if (!pile.length || held) {
            // Nothing lying unheld: it waits for the next fall. The conditional
            // write is the gate, so two casts cannot both pay for one tether.
            const armed = await trx('player_spells')
                .where({ player_id: playerId })
                .whereNull('armed_at')
                .whereIn('spell_id', trx('spells').where({ key: 'tether' }).select('id'))
                .update({ armed_at: now })
                .returning('spell_id')
            if (!armed.length) throw new SpellAbort('Your Tether already holds. It waits for your next fall.')
            return {
                message: 'You tie a thread to everything you carry. If you fall, what you drop stays yours a quarter of an hour longer.',
                detail: { armed: true },
            }
        }

        await trx('ground_items').whereIn('id', pile.map((g: any) => g.id))
            .update({ visible_to_all_at: trx.raw('visible_to_all_at + make_interval(mins => ?)', [DEATH_PILE_PRIVATE_MINUTES]) })
        const where = Number(pile[0].location_id)
        const place = await trx('locations').where({ id: where }).select('name').first()
        afterCommit(trx, () => announceGroundChange(where))
        return {
            message: `You keep a hold on what you dropped at ${place?.name ?? 'the place you fell'}. It stays yours a quarter of an hour longer.`,
            detail: { stacks: pile.length },
        }
    },
}

// ── Larder Ward (§6) ─────────────────────────────────────────────────────────
// Cast at the farmstead over every pen there, for some hours. The ward itself
// is husbandry's (services/husbandry.ts); this is its price: the rate per
// head-hour covered, for the head in the pens when it is cast.

const WARD_HOURS = [4, 8, 12]
const WARD_MAX_HOURS = 12

function wardHours(params: Record<string, unknown>): number {
    const hours = Math.floor(Number(params.hours))
    if (!Number.isFinite(hours) || hours < 1 || hours > WARD_MAX_HOURS) throw new SpellAbort(`A ward holds from 1 to ${WARD_MAX_HOURS} hours.`)
    return hours
}

async function wardHead(conn: any, playerId: number): Promise<number> {
    const r = await wardableHead(playerId, conn)
    if ('error' in r) throw new SpellAbort(r.error)
    return r.head
}

const larderWard: SpellEffect = {
    targets: async (playerId, spell) => {
        const head = await wardHead(db, playerId)
        return WARD_HOURS.map(h => ({
            label: `${h} hours`, cost: Math.round(Number(spell.cost) * head * h * HUNDREDTHS) / HUNDREDTHS, params: { hours: h },
        }))
    },
    cost: async (trx, playerId, spell, params) => {
        const hours = wardHours(params)
        return Math.round(Number(spell.cost) * (await wardHead(trx, playerId)) * hours * HUNDREDTHS) / HUNDREDTHS
    },
    cast: async (trx, playerId, spell, params) => {
        const hours = wardHours(params)
        // One ward at a time (Nathan, 2026-11-12), checked under the player's
        // spell row, which castSpell holds locked and endLarderWard takes
        // first. It was the 12-hour cooldown that kept a second ward out, and
        // ending a ward early cleared that cooldown, so a short ward ended just
        // before it ran out paid nearly a full ward's XP and could be cast
        // again at once (forum, 2026-11-12; audit 2026-11-09).
        const holding = await trx('larder_wards').where({ player_id: playerId }).where('ends_at', '>', new Date()).first('ends_at')
        if (holding) {
            const mins = Math.max(1, Math.ceil((new Date(holding.ends_at).getTime() - Date.now()) / 60000))
            const left = mins < 60 ? `${mins} more minute${mins === 1 ? '' : 's'}` : `${Math.ceil(mins / 60)} more hour${Math.ceil(mins / 60) === 1 ? '' : 's'}`
            throw new SpellAbort(`A ward already holds over your pens for ${left}. Lift it first, or let it run.`)
        }
        const r = await wardFarmsteadWithin(trx, playerId, hours)
        if ('error' in r) throw new SpellAbort(r.error)
        // The last ward's XP first, if it ran its course unpaid: this row is
        // about to be replaced.
        await settleWardXpWithin(trx, playerId)
        // What this ward cost and covers, so the spellbook can show it holding
        // and it can be ended early for the hours not used (endLarderWard).
        // Its XP is paid for the hours it holds, never at the cast (deferXp).
        const now = new Date()
        const record = {
            player_id: playerId, head: r.head, hours,
            paid_hundredths: Math.round(Number(spell.cost) * r.head * hours * HUNDREDTHS),
            starts_at: now, ends_at: new Date(now.getTime() + hours * 3600 * 1000),
            // A full ward's XP for a full 12 hours, a share of it for fewer: it
            // was the whole amount for any length, so a 4-hour ward taught as
            // much as a 12-hour one.
            xp_due: Math.round(castXp(spell) * hours / WARD_MAX_HOURS), xp_settled_at: null,
        }
        await trx('larder_wards').insert(record).onConflict('player_id').merge(record)
        const fed = r.toppedUp ? ` ${r.toppedUp === 1 ? 'One empty trough fills' : `${r.toppedUp} empty troughs fill`} from your homestead storage.` : ''
        // The pens' chosen feeds may not last the ward (services/husbandry.ts wardFeedWarning).
        const warn = r.warning ? ` ${r.warning}` : ''
        return {
            message: `You walk the pens and set the ward. ${r.pens === 1 ? 'The pen is' : `All ${r.pens} pens are`} looked after for the next ${hours} hours.${fed} What it teaches you comes as it holds.${warn}`,
            detail: r,
        }
    },
    deferXp: true,
    ownLimit: true,
}

/**
 * Pay a Larder Ward's XP (forum, 2026-11-03). In full once the ward has run its
 * course; with `endedAt`, only for the share of its hours it held. Once: the
 * row is claimed by a conditional update on xp_settled_at, so two reads at
 * once cannot both pay. Returns the XP paid.
 */
async function settleWardXpWithin(trx: any, playerId: number, endedAt?: number): Promise<number> {
    const now = Date.now()
    const q = trx('larder_wards').where({ player_id: playerId }).whereNull('xp_settled_at')
    if (endedAt === undefined) q.where('ends_at', '<=', new Date(now))
    const [row] = await q.update({ xp_settled_at: new Date(now) }).returning(['xp_due', 'starts_at', 'ends_at'])
    if (!row || !(Number(row.xp_due) > 0)) return 0
    const start = new Date(row.starts_at).getTime()
    const end = new Date(row.ends_at).getTime()
    const held = endedAt === undefined ? 1 : Math.max(0, Math.min(1, (endedAt - start) / Math.max(1, end - start)))
    const xp = Math.floor(Number(row.xp_due) * held)
    if (xp > 0) await awardXp(playerId, 'Talar', xp, trx)
    return xp
}

/** A finished ward's XP, if still unpaid; for reads that come by (the spellbook). Never throws. */
export async function settleWardXp(playerId: number): Promise<number> {
    try {
        return await db.transaction(trx => settleWardXpWithin(trx, playerId))
    } catch (err) {
        logger.warn(`[spells] larder ward XP for player ${playerId} failed: ${err}`)
        return 0
    }
}

// ── Sending (§6) ─────────────────────────────────────────────────────────────
// One stack between the pack and a store of the player's OWN, anywhere on the
// island they stand on. Own storage only, so it never stands in for a trade.
// The move is the storage route's own (moveIntoStorageWithin and
// moveOutOfStorageWithin in services/property.ts): locked, relative, all or
// nothing, and a full store refuses rather than destroys. A farmstead's Larder
// Ward is settled first, as at the chest. It runs inside the cast, so a
// refused move throws and the Talar comes back with it.

const PROPERTY_WORD: Record<string, string> = { farmstead: 'Farmstead', shop: 'Shop', homestead: 'Homestead' }

/** The player's properties on the island they stand on. */
async function ownStoresHere(conn: any, playerId: number): Promise<any[]> {
    const here = await conn('players as p').join('locations as l', 'l.id', 'p.current_location_id')
        .where('p.id', playerId).first('l.region')
    return conn('player_properties as pp').join('locations as l', 'l.id', 'pp.location_id')
        .where('pp.player_id', playerId).where('l.region', here?.region ?? null)
        .orderBy('pp.id')
        .select('pp.id', 'pp.type', 'pp.storage_slots', 'l.name as location')
}

async function sendingStore(conn: any, playerId: number, params: Record<string, unknown>): Promise<any> {
    const id = Math.floor(Number(params.propertyId))
    const store = (await ownStoresHere(conn, playerId)).find(p => Number(p.id) === id)
    if (!store) throw new SpellAbort('You can only send to storage of your own on this island.')
    return store
}

const sending: SpellEffect = {
    targets: async (playerId, spell) => {
        const stores = await ownStoresHere(db, playerId)
        if (!stores.length) throw new SpellAbort('You have no storage of your own on this island to send to.')
        const out: SpellTarget[] = []
        for (const p of stores) {
            const items = await db('property_storage as ps').join('items as i', 'i.id', 'ps.item_id')
                .where('ps.property_id', p.id).where('ps.quantity', '>', 0).orderBy('i.name')
                .select('i.id as itemId', 'i.name', 'ps.quantity')
            out.push({
                label: `${PROPERTY_WORD[p.type] ?? 'Storage'}, ${p.location}`,
                cost: Number(spell.cost),
                params: { propertyId: Number(p.id) },
                detail: { slots: Number(p.storage_slots ?? 50), used: items.length, items },
            })
        }
        return out
    },
    cost: async (trx, playerId, spell, params) => {
        await sendingStore(trx, playerId, params)
        return Number(spell.cost)
    },
    cast: async (trx, playerId, _spell, params) => {
        const store = await sendingStore(trx, playerId, params)
        const itemId = Math.floor(Number(params.itemId))
        const quantity = Math.floor(Number(params.quantity ?? Infinity))
        if (!Number.isFinite(itemId) || itemId <= 0) throw new SpellAbort('Choose what to send.')
        if (!(quantity > 0)) throw new SpellAbort('Choose how many to send.')
        const fetch = params.direction === 'fetch'
        if (params.direction !== 'store' && !fetch) throw new SpellAbort('Choose whether to send it away or fetch it back.')

        if (store.type === 'farmstead') await settleWardsWithin(trx, playerId)
        const moved = fetch
            ? await moveOutOfStorageWithin(trx, playerId, store, itemId, quantity)
            : await moveIntoStorageWithin(trx, playerId, store, itemId, quantity)
        if (!moved.ok) throw new SpellAbort(moved.error)
        // A shared store keeps a ledger of both keyholders' moves (services/propertyPartners.ts).
        await noteSharedMoveWithin(trx, store.id, playerId, itemId, fetch ? -moved.quantity : moved.quantity)
        afterCommit(trx, () => { notifyInventoryChanged(playerId); void announceSharedChange(store.id, playerId) })
        const where = `${(PROPERTY_WORD[store.type] ?? 'storage').toLowerCase()} at ${store.location}`
        return {
            message: fetch
                ? `${moved.quantity} ${moved.name} come to your hand from your ${where}.`
                : `${moved.quantity} ${moved.name} leave your pack for your ${where}.`,
            detail: { itemId, quantity: moved.quantity, direction: params.direction },
        }
    },
}

// ── Kindle (§6) ──────────────────────────────────────────────────────────────
// A small skill event where the caster stands, on the world-events machinery
// (applyEventBonus in services/worldEvents.ts, inside awardXp). A smaller pool
// than a scheduled event, and nobody draws more than a quarter of it, so it
// takes four people to empty. Any skill but the three of combat, from what can
// be done at that spot (skillLocations in services/worldEvents.ts, the one
// answer to "where is this work done", shared with scheduled events; Nathan,
// 2026-12-04, widened from gathering alone). One per place. It may be lit over a scheduled event for the same
// skill, and the two stack: +25% and +25% make +50% (Nathan, 2026-11-12).
//
// Sized up on 2026-11-12 (forum; Nathan): it was 80 actions over 45 minutes,
// 20 to a person, for 200 Talar, beside 1,000 to 1,500 over four to six hours
// for a common event, so a caster alone drew some 300 XP from it.
// Whoever lit it earns Talar XP for every boosted action by someone else
// (payKindler): the reward is for bringing people together.

/** Never kindled: fighting (Nathan, 2026-12-04). Every other skill may be, where its work is done. */
const KINDLE_NEVER_TYPE = 'combat'
const KINDLE_POOL = 400
const KINDLE_SHARE = 100
const KINDLE_MINUTES = 180
const KINDLE_MULTIPLIER = 1.25
/** Talar XP to the kindler per boosted action by someone else: this many seconds of the spell's band. */
const KINDLE_REWARD_SECONDS = 30

/** The skills, all but combat's, whose work can be done where this player stands. */
async function kindleSkillsHere(conn: any, playerId: number): Promise<{ locationId: number; place: string; skills: string[] }> {
    const here = await conn('players as p').join('locations as l', 'l.id', 'p.current_location_id')
        .where('p.id', playerId).first('l.id', 'l.name')
    if (!here) throw new SpellAbort('You are nowhere the light can be kindled.')
    const candidates: string[] = (await conn('skills').whereNot('type', KINDLE_NEVER_TYPE).orderBy('name').pluck('name'))
    const skills: string[] = []
    for (const skill of candidates) {
        if ((await eligibleLocations({ skill, location_ids: null })).includes(Number(here.id))) skills.push(skill)
    }
    if (!skills.length) throw new SpellAbort(`There is no work at ${here.name} the light can kindle.`)
    return { locationId: Number(here.id), place: here.name, skills }
}

const kindle: SpellEffect = {
    targets: async (playerId, spell) => {
        const { skills } = await kindleSkillsHere(db, playerId)
        return skills.map(skill => ({ label: skill, cost: Number(spell.cost), params: { skill } }))
    },
    cost: async (_trx, _playerId, spell) => Number(spell.cost),
    cast: async (trx, playerId, _spell, params) => {
        const { locationId, place, skills } = await kindleSkillsHere(trx, playerId)
        const skill = skills.find(k => k.toLowerCase() === String(params.skill ?? '').toLowerCase())
        if (!skill) throw new SpellAbort(`Choose the work to kindle: ${skills.join(', ')}.`)

        // The place locked, so two people kindling it at once light it once.
        await trx('locations').where({ id: locationId }).forNoKeyUpdate().first('id')
        const burning = await trx('world_events')
            .where({ location_id: locationId, kind: 'skill' })
            .whereNull('ended_at').where('ends_at', '>', trx.fn.now())
            .whereNotNull('kindled_by')
            .first('skill')
        if (burning) throw new SpellAbort(`The light is already kindled at ${place}.`)
        const over = await trx('world_events')
            .where({ location_id: locationId, kind: 'skill' })
            .whereNull('ended_at').where('ends_at', '>', trx.fn.now()).where('pool_left', '>', 0)
            .whereRaw('LOWER(skill) = ?', [skill.toLowerCase()])
            .first('name')

        const me = await trx('players').where({ id: playerId }).first('username')
        const announcement = `${me?.username ?? 'Someone'} has kindled the light at ${place}. ${skill} goes further there for a while, for anyone who comes.`
        await trx('world_events').insert({
            type_id: null, name: 'Kindled Light', kind: 'skill', skill,
            location_id: locationId, xp_multiplier: KINDLE_MULTIPLIER,
            pool_total: KINDLE_POOL, pool_left: KINDLE_POOL, per_player_cap: KINDLE_SHARE,
            ends_at: new Date(Date.now() + KINDLE_MINUTES * 60_000),
            started_by: playerId, kindled_by: playerId, announcement,
        })
        afterCommit(trx, () => {
            eventsChanged()
                .then(() => announceServer(announcement))
                .catch(err => logger.error(`[spells] kindle announce failed: ${err}`))
        })
        const hours = KINDLE_MINUTES / 60
        const stacked = over ? ` It burns on top of the ${over.name}, and the two together carry ${skill} further still.` : ''
        return {
            message: `The ground at ${place} warms under your hands. ${skill} here goes further for ${hours === Math.round(hours) ? `${hours} hours` : `${KINDLE_MINUTES} minutes`}, ${KINDLE_SHARE} actions to a person.${stacked} Bring people.`,
            detail: { skill, place },
        }
    },
}

/**
 * Talar XP for a kindler, for `uses` boosted actions by others at their light
 * (services/worldEvents.ts). Each one pays; the kindler is told in their log
 * when someone new starts working by it, not at every action, which would be
 * up to eighty lines a light.
 */
export async function payKindler(
    kindlerId: number,
    uses: number,
    newcomer: { playerId: number; locationId: number; skill: string } | null,
): Promise<void> {
    const spell: SpellRow | undefined = await db('spells').where({ key: 'kindle' }).first()
    if (!spell || uses < 1) return
    const each = activeXpForSeconds(spell.talar_level, KINDLE_REWARD_SECONDS)
    // Paid for other people's work, not an action of the caster's: never raised by an event.
    await awardXp(kindlerId, 'Talar', each * uses, db, { eventBonus: false })
    if (newcomer) {
        const [who, place] = await Promise.all([
            db('players').where({ id: newcomer.playerId }).first('username'),
            db('locations').where({ id: newcomer.locationId }).first('name'),
        ])
        pushToPlayer(kindlerId, 'talar_reward', {
            message: `${who?.username ?? 'Someone'} is working ${newcomer.skill} by your light at ${place?.name ?? 'your Kindle'}. You earn ${each} Talar experience for each action of theirs it helps.`,
        })
    }
}

// ── Portal (§6) ──────────────────────────────────────────────────────────────
// A doorway between where the caster stands and anywhere on this island they
// have walked to (Daily Step's places and roads). It works both ways: open for
// a few minutes to anyone at either end, who steps through at once to the
// other, leaving the way travel does (Nathan, 2026-10-30).
// Priced on the road it skips. The caster is paid a little for each other
// person who goes through, up to five. A row in `portals` with its closing
// time; anything past it is ignored on read.

const PORTAL_RATE = 0.25
const PORTAL_MINUTES = 5
/** One minute more for every this many levels above the spell's. */
const PORTAL_LEVELS_PER_MINUTE = 4
const PORTAL_REWARD_SECONDS = 120
const PORTAL_PAID_RIDERS = 5

function portalCost(spell: SpellRow, seconds: number): number {
    return Math.round((Number(spell.cost) + PORTAL_RATE * seconds) * HUNDREDTHS) / HUNDREDTHS
}

const portal: SpellEffect = {
    targets: async (playerId, spell) => (await stepTargets(db, playerId)).targets
        .map(t => ({ label: t.name, cost: portalCost(spell, t.seconds), params: { locationId: t.locationId } })),
    cost: async (trx, playerId, spell, params) => portalCost(spell, (await stepTarget(trx, playerId, params)).seconds),
    cast: async (trx, playerId, spell, params) => {
        const me = await trx('players').where({ id: playerId }).forNoKeyUpdate().first('current_location_id')
        const target = await stepTarget(trx, playerId, params)
        const level = await playerSkillLevel(playerId, 'Talar')
        const minutes = PORTAL_MINUTES + Math.floor(Math.max(0, level - spell.talar_level) / PORTAL_LEVELS_PER_MINUTE)
        const from = Number(me.current_location_id)
        // Doorways long closed are only history: cleared here rather than by a timer.
        await trx('portals').where('closes_at', '<', new Date(Date.now() - 24 * 3600_000)).delete()
        await trx('portals').insert({
            caster_id: playerId, from_location_id: from, to_location_id: target.locationId,
            closes_at: new Date(Date.now() + minutes * 60_000),
        })
        afterCommit(trx, () => {
            pushToRoom(`location_${from}`, 'portals_changed', { locationId: from })
            pushToRoom(`location_${target.locationId}`, 'portals_changed', { locationId: target.locationId })
        })
        return {
            message: `A doorway opens beside you onto ${target.name}. It will hold for ${minutes} minutes, both ways, for anyone at either end.`,
            detail: { destination: target.name, minutes },
        }
    },
}

export interface PortalView { id: number; destination: string; caster: string; closesAt: string; mine: boolean }

/** The doorways open where this player stands, at either end; each leads to its other end. */
export async function portalsHere(playerId: number): Promise<PortalView[]> {
    const me = await db('players').where({ id: playerId }).first('current_location_id')
    if (!me?.current_location_id) return []
    const here = Number(me.current_location_id)
    const rows = await db('portals as p')
        .join('locations as lf', 'lf.id', 'p.from_location_id')
        .join('locations as lt', 'lt.id', 'p.to_location_id')
        .join('players as c', 'c.id', 'p.caster_id')
        .where(q => q.where('p.from_location_id', here).orWhere('p.to_location_id', here))
        .where('p.closes_at', '>', db.fn.now())
        .orderBy('p.closes_at')
        .select('p.id', 'p.from_location_id', 'lf.name as from_name', 'lt.name as to_name', 'c.username as caster', 'p.closes_at', 'p.caster_id')
    return rows.map((r: any) => ({
        id: r.id, destination: Number(r.from_location_id) === here ? r.to_name : r.from_name, caster: r.caster,
        closesAt: new Date(r.closes_at).toISOString(), mine: Number(r.caster_id) === playerId,
    }))
}

/** Step through an open doorway where the player stands. */
export async function stepThroughPortal(playerId: number, portalId: number): Promise<{ success: true; message: string } | { success: false; error: string }> {
    try {
        const id = Math.floor(Number(portalId))
        if (!Number.isFinite(id) || id <= 0) return { success: false, error: 'There is no such doorway.' }
        // A fight is settled first, as travel does; it runs its own transaction.
        await endFightIfAny(playerId)

        const out = await db.transaction(async trx => {
            const me = await trx('players').where({ id: playerId }).forNoKeyUpdate().first('current_location_id')
            const door = await trx('portals as p')
                .join('locations as lf', 'lf.id', 'p.from_location_id')
                .join('locations as lt', 'lt.id', 'p.to_location_id')
                .where('p.id', id).first('p.id', 'p.caster_id', 'p.from_location_id', 'p.to_location_id', 'p.closes_at', 'lf.name as from_name', 'lt.name as to_name')
            if (!door || new Date(door.closes_at).getTime() <= Date.now()) throw new SpellAbort('The doorway has closed.')
            // Either end leads to the other.
            const here = Number(me?.current_location_id)
            const fromEnd = Number(door.from_location_id), toEnd = Number(door.to_location_id)
            if (here !== fromEnd && here !== toEnd) throw new SpellAbort('That doorway is not here.')
            const there = here === fromEnd
                ? { locationId: toEnd, name: door.to_name as string }
                : { locationId: fromEnd, name: door.from_name as string }

            const left = await stepIntoWithin(trx, playerId, there)

            // Paid once a rider, whichever way and however often they go, for up
            // to five riders who are not the caster.
            const casterId = Number(door.caster_id)
            const added = await trx('portal_riders').insert({ portal_id: door.id, player_id: playerId })
                .onConflict(['portal_id', 'player_id']).ignore().returning('player_id')
            if (added.length && casterId !== playerId) {
                const others = await trx('portal_riders').where({ portal_id: door.id }).whereNot({ player_id: casterId }).count('* as c').first()
                if (Number(others?.c ?? 0) <= PORTAL_PAID_RIDERS) {
                    afterCommit(trx, () => {
                        payPortalCaster(casterId, playerId, there.name).catch(err => logger.error(`[spells] portal reward failed: ${err}`))
                    })
                }
            }
            return { left, destination: there.name, from: here }
        })
        logger.info(`[spells] player ${playerId} stepped through portal ${id}`)
        return { success: true, message: `You step through the doorway, out of ${out.left} and into ${out.destination}.` }
    } catch (err) {
        if (err instanceof SpellAbort) return { success: false, error: err.message }
        logger.error(`stepThroughPortal error (player ${playerId}, portal ${portalId}): ${err}`)
        return { success: false, error: SERVER_ERROR }
    }
}

async function payPortalCaster(casterId: number, riderId: number, destination: string): Promise<void> {
    const spell: SpellRow | undefined = await db('spells').where({ key: 'portal' }).first()
    if (!spell) return
    const xp = activeXpForSeconds(spell.talar_level, PORTAL_REWARD_SECONDS)
    // Paid for someone else's journey, not an action of the caster's: never raised by an event.
    await awardXp(casterId, 'Talar', xp, db, { eventBonus: false })
    const who = await db('players').where({ id: riderId }).first('username')
    pushToPlayer(casterId, 'talar_reward', {
        message: `${who?.username ?? 'Someone'} stepped through your doorway into ${destination}. +${xp} Talar experience.`,
    })
}

const EFFECTS: Record<string, SpellEffect> = {
    wearsight,
    daily_step: dailyStep,
    tether,
    larder_ward: larderWard,
    sending,
    kindle,
    portal,
}

/** What a spell offers to cast at (Daily Step's destinations), or null for a spell that needs no choice. */
export async function spellTargets(playerId: number, key: string): Promise<{ success: true; targets: SpellTarget[] | null } | { success: false; error: string }> {
    try {
        const spell: SpellRow | undefined = await db('spells').where({ key: String(key), is_active: true }).first()
        const effect = spell ? EFFECTS[spell.key] : undefined
        if (!spell || !effect) return { success: false, error: 'There is no such working.' }
        return { success: true, targets: effect.targets ? await effect.targets(playerId, spell) : null }
    } catch (err) {
        if (err instanceof SpellAbort) return { success: false, error: err.message }
        logger.error(`spellTargets error (player ${playerId}, ${key}): ${err}`)
        return { success: false, error: SERVER_ERROR }
    }
}

// ── Words for a spell's price and wait (the Manual; services/manualQueries.ts) ──
// Spells priced by what they cover keep their rates in the code above, so the
// words are said here, beside them, and nowhere else.

export function spellCostWords(spell: Pick<SpellRow, 'key' | 'cost'>): string {
    const cost = Number(spell.cost)
    switch (spell.key) {
        case 'daily_step': return `${cost} Talar per second of road skipped`
        case 'larder_ward': return `${cost} Talar a head an hour`
        case 'portal': return `${cost} Talar and ${PORTAL_RATE} more per second of road`
        case 'wearsight': return `${cost} Talar for what you wear; ${WEARSIGHT_PIECE_COST} more a piece for your pack or your benches`
        default: return `${cost} Talar`
    }
}

/**
 * What a spell does, in numbers, for the spellbook card and the Manual's spell
 * page, for spells whose effect has numbers of its own; null for the rest. The
 * numbers live beside the effect above, so they are said here and nowhere
 * else (forum, 2026-11-05: Kindle's 80 actions and 45 minutes were written
 * nowhere a player could read them).
 */
export function spellTermsWords(spell: Pick<SpellRow, 'key'>): string | null {
    if (spell.key === 'kindle') {
        return `${KINDLE_POOL} boosted actions of the one skill you choose (any but Melee, Defense, and Constitution, from what the place offers) over ${KINDLE_MINUTES / 60} hours, at most ${KINDLE_SHARE} for any one person, each worth ${Math.round((KINDLE_MULTIPLIER - 1) * 100)}% more XP. `
            + `It may be lit over an event for the same work, and the two add together. You earn Talar XP for every boosted action by someone else.`
    }
    if (spell.key === 'larder_ward') {
        const hours = listWords(WARD_HOURS.map(String), 'or')
        return `Holds ${hours} hours. Lift it early and the Talar of the hours left comes back. One ward at a time.`
    }
    if (spell.key === 'wearsight') return `Shows the share of each piece's sure uses left, and its chance to break each use once those are spent.`
    return null
}

export function spellCooldownWords(spell: Pick<SpellRow, 'key' | 'cooldown_kind' | 'cooldown_seconds'>): string {
    if (EFFECTS[spell.key]?.ownLimit) return spell.key === 'larder_ward' ? 'one ward at a time' : 'one at a time'
    if (spell.cooldown_kind === 'daily') return 'once a day'
    if (spell.cooldown_kind === 'per_death') return 'one fall at a time'
    const m = Math.round(Number(spell.cooldown_seconds ?? 0) / 60)
    return m >= 60 ? `every ${m / 60 === Math.round(m / 60) ? m / 60 : (m / 60).toFixed(1)} h` : `every ${m} min`
}

/** Only spells that do something are listed anywhere. */
export function spellIsLive(key: string): boolean {
    return !!EFFECTS[key]
}

// ── Reading ──────────────────────────────────────────────────────────────────

export interface SpellView {
    key: string
    name: string
    description: string | null
    level: number
    /** Base cost in Talar; for a rate (Daily Step, Larder Ward) the rate. */
    cost: number
    cooldownKind: string
    cooldownSeconds: number | null
    learned: boolean
    canLearn: boolean
    /** ISO time it is next ready, or null when ready now. */
    readyAt: string | null
    /** Cast ahead and waiting to take effect (Tether, until the next fall). */
    armed: boolean
    /** No cooldown: the spell sets its own limit (Larder Ward, one ward at a time). */
    ownLimit: boolean
    /** What it does, in numbers (spellTermsWords); null when it has none of its own. */
    terms: string | null
    xp: number
    vigilMinutes: number
    offering: string | null
    writ: string | null
    /** Whether the pack holds the offering and the writ right now. */
    hasOffering: boolean
    hasWrit: boolean
    /** Larder Ward only: the ward that holds now, and the head it would cover if cast now. */
    ward?: { endsAt: string; head: number; paid: number } | null
    farmHead?: number
    /** Larder Ward only: standing at the farmstead (where it is cast), its town, and when the last ward ran out. */
    wardAtFarm?: boolean
    wardTown?: string
    wardLastEndedAt?: string | null
    /** Wearsight only: the last reading of each look, newest first. */
    readings?: WearReadingOut[]
}

/** Every spell, as this player stands with it. Only spells whose effect exists are offered. */
export async function listSpells(playerId: number): Promise<{ spells: SpellView[]; atChurch: boolean }> {
    // A ward that has run its course pays its XP when the spellbook is next opened.
    await settleWardXp(playerId)
    const [rows, learned, level, church, carried] = await Promise.all([
        db('spells').where({ is_active: true }).orderBy([{ column: 'talar_level' }, { column: 'display_order' }]),
        db('player_spells').where({ player_id: playerId }).select('spell_id', 'ready_at', 'armed_at', 'last_reading'),
        playerSkillLevel(playerId, 'Talar'),
        churchHere(playerId),
        db('player_inventory as pi').join('items as i', 'i.id', 'pi.item_id')
            .where('pi.player_id', playerId).where('pi.quantity', '>', 0).pluck('i.name'),
    ])
    const inPack = new Set<string>(carried)
    const mine = new Map(learned.map((l: any) => [Number(l.spell_id), l]))
    // Larder Ward: the head it would cover now, and any ward that holds.
    const [wardRow, head, standing] = await Promise.all([
        db('larder_wards').where({ player_id: playerId }).where('ends_at', '>', new Date()).first(),
        farmHead(playerId),
        wardStanding(playerId),
    ])
    const now = Date.now()
    return {
        atChurch: !!church,
        spells: rows.filter((s: SpellRow) => EFFECTS[s.key]).map((s: SpellRow) => {
            const own: any = mine.get(s.id)
            const ready = own?.ready_at ? new Date(own.ready_at) : null
            return {
                key: s.key, name: s.name, description: s.description, level: s.talar_level,
                cost: Number(s.cost), cooldownKind: s.cooldown_kind, cooldownSeconds: s.cooldown_seconds,
                learned: !!own, canLearn: level >= s.talar_level,
                readyAt: ready && ready.getTime() > now && !EFFECTS[s.key]?.ownLimit ? ready.toISOString() : null,
                armed: !!own?.armed_at,
                ownLimit: !!EFFECTS[s.key]?.ownLimit,
                terms: spellTermsWords(s),
                xp: castXp(s),
                vigilMinutes: Number(s.vigil_minutes),
                offering: s.offering_item_name, writ: s.writ_item_name,
                hasOffering: !s.offering_item_name || inPack.has(s.offering_item_name),
                hasWrit: !s.writ_item_name || inPack.has(s.writ_item_name),
                ...(s.key === 'wearsight' ? { readings: wearReadingsOf(own?.last_reading) } : {}),
                ...(s.key === 'larder_ward' ? {
                    farmHead: head,
                    wardAtFarm: standing.atFarm,
                    wardTown: standing.town,
                    wardLastEndedAt: wardRow ? null : standing.lastEndedAt,
                    ward: wardRow ? {
                        endsAt: new Date(wardRow.ends_at).toISOString(),
                        head: Number(wardRow.head),
                        paid: Number(wardRow.paid_hundredths) / HUNDREDTHS,
                    } : null,
                } : {}),
            }
        }),
    }
}

// ── Ending a Larder Ward early ───────────────────────────────────────────────
// A ward is paid for up front (rate x head x hours), so it never drains while
// it holds. Ending it early gives back the share of that price for the hours
// not used, and the spell is ready to cast again at once (forum, 2026-11-02).
// From anywhere: lifting a ward needs no walk to the pens.

export async function endLarderWard(playerId: number): Promise<
    | { success: true; message: string; refunded: number; talar: TalarState; xpAwarded: number }
    | { success: false; error: string }
> {
    try {
        const spell = await db('spells').where({ key: 'larder_ward' }).first()
        if (!spell) return { success: false, error: 'No such spell.' }
        const out = await db.transaction(async trx => {
            // The spell row first, as a cast takes it, so ending and casting queue.
            const own = await trx('player_spells').where({ player_id: playerId, spell_id: spell.id }).forUpdate().first()
            if (!own) throw new SpellAbort(`You have not learned ${spell.name}.`)
            const ward = await trx('larder_wards').where({ player_id: playerId }).forUpdate().first()
            const now = Date.now()
            if (!ward || new Date(ward.ends_at).getTime() <= now) throw new SpellAbort('No ward holds over your pens.')
            await liftWardsWithin(trx, playerId, now)
            // XP for the hours it held, and no more (forum, 2026-11-03).
            const xpPaid = await settleWardXpWithin(trx, playerId, now)
            const total = new Date(ward.ends_at).getTime() - new Date(ward.starts_at).getTime()
            const left = new Date(ward.ends_at).getTime() - now
            const refund = Math.round(Number(ward.paid_hundredths) * Math.max(0, Math.min(1, left / Math.max(1, total))))
            const back = await returnTalarWithin(trx, playerId, refund)
            await trx('larder_wards').where({ player_id: playerId }).delete()
            await trx('player_spells').where({ player_id: playerId, spell_id: spell.id }).update({ ready_at: null })
            return { ...back, xpPaid }
        })
        const amount = (n: number) => (n / HUNDREDTHS).toLocaleString(undefined, { maximumFractionDigits: 2 })
        const lost = out.lost > 0 ? ` You had room for only ${amount(out.returned)}; the rest is lost.` : ''
        return {
            success: true,
            refunded: out.returned / HUNDREDTHS,
            talar: out.state,
            xpAwarded: out.xpPaid,
            message: (out.returned + out.lost > 0
                ? `You lift the ward. The Talar of the hours it had left, ${amount(out.returned + out.lost)}, comes back to you.${lost}`
                : 'You lift the ward.')
                + (out.xpPaid > 0 ? ` The hours it held taught you ${out.xpPaid} Talar XP.` : ''),
        }
    } catch (err) {
        if (err instanceof SpellAbort) return { success: false, error: err.message }
        logger.error(`endLarderWard error (player ${playerId}): ${err}`)
        return { success: false, error: SERVER_ERROR }
    }
}

// ── Learning: the vigil ──────────────────────────────────────────────────────
// A timed action at a church ('spell_vigil', resolved by the tick). Nothing is
// taken at the start: the offering and the writ are given up when the vigil
// ends, in one transaction with the learning, so leaving early costs nothing
// and nothing can be spent twice. The vigil pays the spell's band for its
// minutes, like any timed work.

/** What is wrong with keeping this vigil now, or null. Read-only; the resolve checks again under lock. */
async function vigilProblem(conn: any, playerId: number, spell: SpellRow): Promise<string | null> {
    if (!(await churchHere(playerId))) return 'Spells are taught in a church.'
    if ((await playerSkillLevel(playerId, 'Talar')) < spell.talar_level) {
        return `You need Talar level ${spell.talar_level} to learn ${spell.name}.`
    }
    if (await conn('player_spells').where({ player_id: playerId, spell_id: spell.id }).first()) return `You already know ${spell.name}.`
    for (const name of [spell.offering_item_name, spell.writ_item_name]) {
        if (!name) continue
        const held = await conn('player_inventory as pi').join('items as i', 'i.id', 'pi.item_id')
            .where('pi.player_id', playerId).where('i.name', name).where('pi.quantity', '>', 0).first()
        if (!held) return `To learn ${spell.name} you must bring ${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name}.`
    }
    return null
}

async function learnableSpell(key: string): Promise<SpellRow | undefined> {
    const spell: SpellRow | undefined = await db('spells').where({ key: String(key), is_active: true }).first()
    return spell && EFFECTS[spell.key] ? spell : undefined
}

export async function startVigil(playerId: number, key: string): Promise<{ ok: true; timerSeconds: number; spell: string } | { ok: false; error: string; status: number }> {
    try {
        const spell = await learnableSpell(key)
        if (!spell) return { ok: false, status: 400, error: 'There is no such working to learn.' }
        const problem = await vigilProblem(db, playerId, spell)
        if (problem) return { ok: false, status: 400, error: problem }

        const seconds = Math.max(60, Number(spell.vigil_minutes) * 60)
        const player = await db('players').where({ id: playerId }).first('current_location_id')
        const now = new Date()
        await db('player_actions').insert({
            player_id: playerId,
            action_type: 'spell_vigil',
            action_data: spell.key,
            location_id: player?.current_location_id ?? null,
            started_at: now,
            completes_at: new Date(now.getTime() + seconds * 1000),
            auto_restart: false,
            last_timer_seconds: seconds,
            last_bot_check: now,
            bot_check_pending: false,
        })
        return { ok: true, timerSeconds: seconds, spell: spell.name }
    } catch (err: any) {
        // The unique index on player_actions.player_id is the real guard (CLAUDE.md §9).
        if (err?.code === '23505') return { ok: false, status: 409, error: 'You are already performing an action' }
        logger.error(`startVigil error (player ${playerId}, ${key}): ${err}`)
        return { ok: false, status: 500, error: SERVER_ERROR }
    }
}

export interface VigilResult {
    success: boolean
    error?: string
    xpAwarded?: number
    skillName?: string
    message?: string
}

/** The end of a vigil, for the tick: give up the offering and the writ, learn the spell, pay the vigil. */
export async function resolveVigil(playerId: number, key: string | null): Promise<VigilResult> {
    try {
        const spell = await learnableSpell(String(key ?? ''))
        if (!spell) return { success: false, error: 'There is no such working to learn.' }
        if (!(await churchHere(playerId))) return { success: false, error: 'You left the church before the vigil was done.' }

        const xp = await db.transaction(async trx => {
            await trx('players').where({ id: playerId }).forNoKeyUpdate().first('id')
            // On the transaction (rule 18; audit B6): the plain connection here
            // borrowed a second pool connection while this one held the player.
            if ((await playerSkillLevel(playerId, 'Talar', trx)) < spell.talar_level) {
                throw new SpellAbort(`You need Talar level ${spell.talar_level} to learn ${spell.name}.`)
            }
            // Completion is the gate: only the request that adds the row goes on.
            const added = await trx('player_spells').insert({ player_id: playerId, spell_id: spell.id })
                .onConflict(['player_id', 'spell_id']).ignore().returning('spell_id')
            if (!added.length) throw new SpellAbort(`You already know ${spell.name}.`)

            const giving = [spell.offering_item_name, spell.writ_item_name]
                .filter((n): n is string => !!n).map(name => ({ name, quantity: 1 }))
            if (giving.length) {
                const taken = await takeItemsWithin(trx, playerId, giving)
                if (!taken.ok) throw new SpellAbort(`You no longer have what ${spell.name} asks of you. The vigil is wasted.`)
            }

            const paid = activeXpForSeconds(spell.talar_level, Number(spell.vigil_minutes) * 60)
            await awardXp(playerId, 'Talar', paid, trx)
            return paid
        })

        notifyInventoryChanged(playerId)
        logger.info(`[spells] player ${playerId} learned ${spell.key}`)
        const gave = [spell.offering_item_name, spell.writ_item_name].filter(Boolean).join(' and the ')
        return {
            success: true, xpAwarded: xp, skillName: 'Talar',
            message: `The vigil ends${gave ? ` and the ${gave} ${spell.writ_item_name ? 'are' : 'is'} spent` : ''}. You know ${spell.name} now, and will not forget it.`,
        }
    } catch (err) {
        if (err instanceof SpellAbort) return { success: false, error: err.message }
        logger.error(`resolveVigil error (player ${playerId}, ${key}): ${err}`)
        return { success: false, error: SERVER_ERROR }
    }
}

// ── Casting ──────────────────────────────────────────────────────────────────

export async function castSpell(
    playerId: number,
    key: string,
    params: Record<string, unknown> = {},
): Promise<
    | { success: true; spell: string; message: string; detail?: unknown; talar: TalarState; xpAwarded: number; readyAt: string | null }
    | { success: false; error: string }
> {
    try {
        const spell: SpellRow | undefined = await db('spells').where({ key: String(key), is_active: true }).first()
        const effect = spell ? EFFECTS[spell.key] : undefined
        if (!spell || !effect) return { success: false, error: 'There is no such working.' }

        // A look before the transaction, for spells with work that cannot run
        // inside it (prepare): only go ahead with that work if the cast would.
        if (effect.prepare) {
            const own = await db('player_spells').where({ player_id: playerId, spell_id: spell.id }).first()
            if (own && !(own.ready_at && new Date(own.ready_at).getTime() > Date.now())) {
                const cost = await effect.cost(db, playerId, spell, params).catch(() => null)
                const res = await db('player_talar').where({ player_id: playerId }).first('hundredths')
                if (cost !== null && Number(res?.hundredths ?? 0) >= Math.round(cost * HUNDREDTHS)) await effect.prepare(playerId, spell, params)
            }
        }

        const now = new Date()
        const out = await db.transaction(async trx => {
            // The player row first, the order a fight settles in (action, fight,
            // player, then Talar and stats). A cast used to lock player_talar and
            // then player_stats while a Keeper's Band kill locked them the other
            // way round, so the two could deadlock (audit 2026-11-09, B5).
            // forNoKeyUpdate, as everywhere the player row is locked for this.
            await trx('players').where({ id: playerId }).forNoKeyUpdate().first('id')
            // The player's own row for this spell, locked: the cooldown is read
            // and written under it, so parallel casts land one at a time.
            const own = await trx('player_spells').where({ player_id: playerId, spell_id: spell.id }).forUpdate().first()
            if (!own) throw new SpellAbort(`You have not learned ${spell.name}.`)
            // A spell with its own limit has no cooldown to wait on, whatever an
            // older cast left in ready_at.
            if (!effect.ownLimit && own.ready_at && new Date(own.ready_at).getTime() > now.getTime()) {
                const mins = Math.ceil((new Date(own.ready_at).getTime() - now.getTime()) / 60000)
                const wait = mins < 60 ? `${mins} more minute${mins === 1 ? '' : 's'}`
                    : `${Math.ceil(mins / 60)} more hour${Math.ceil(mins / 60) === 1 ? '' : 's'}`
                throw new SpellAbort(`${spell.name} will not answer again for ${wait}.`)
            }

            const cost = await effect.cost(trx, playerId, spell, params)
            const talar = await spendTalarWithin(trx, playerId, Math.round(cost * HUNDREDTHS))
            if (!talar) throw new SpellAbort(`${spell.name} takes ${Math.ceil(cost)} Talar, and you do not have it in you.`)

            const outcome = await effect.cast(trx, playerId, spell, params)

            const ready = effect.ownLimit ? null : nextReady(spell, now)
            await trx('player_spells').where({ player_id: playerId, spell_id: spell.id })
                .update({ ready_at: ready, last_cast_at: now })

            const xp = effect.deferXp ? 0 : castXp(spell)
            if (xp > 0) await awardXp(playerId, 'Talar', xp, trx)
            return { outcome, talar, xp, ready }
        })

        logger.info(`[spells] player ${playerId} cast ${spell.key}`)
        return {
            success: true, spell: spell.name, message: out.outcome.message, detail: out.outcome.detail,
            talar: out.talar, xpAwarded: out.xp, readyAt: out.ready ? out.ready.toISOString() : null,
        }
    } catch (err) {
        if (err instanceof SpellAbort) return { success: false, error: err.message }
        logger.error(`castSpell error (player ${playerId}, ${key}): ${err}`)
        return { success: false, error: SERVER_ERROR }
    }
}
