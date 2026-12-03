import db from '../db';
import { logger } from '../lib/logger';
import { SERVER_ERROR } from '../lib/serviceResult';
import { exhibitFor } from '../lib/museumPlacement';
import { takeItemsWithin, notifyInventoryChanged } from './inventory';
import { announceMuseumFirst } from './records';
import { evaluateFeats } from './feats';
import { pushToPlayer } from '../lib/realtime';
import { silhouetteUrl } from './museumSilhouettes';
import { noteDeed } from './chronicle';

// Island Museums (docs/WORLD-EVENTS-AND-MUSEUMS.md, Part 2).
//
// Everyone fills their own collection; the plaque on each case names who gave
// one first. Donating takes one of the item from the pack for good: the museum
// is a sink. Every item found on an island belongs in that island's museum,
// and a new item places itself the first time anyone finds it
// (placeNewItem, called from recordItemFirst).

export interface MuseumCase {
    caseId: number
    /**
     * What the case holds, sent only once the player has given one or carries
     * one: an unfilled case shows no name (Nathan, 2026-10-12), and sending it
     * anyway let anyone read it from the response or the icon's address.
     */
    itemId: number | null
    name: string | null
    /** The outline to draw while the case is unfilled (services/museumSilhouettes.ts). */
    silhouette: string | null
    donated: boolean
    /** How many the player carries, so the panel can offer to donate. */
    held: number
    firstDonor: string | null
    /** This player gave the first one: their mark on the case. */
    yourFirst: boolean
    firstDonatedAt: string | null
}

export interface MuseumExhibit {
    id: number
    name: string
    description: string | null
    cases: MuseumCase[]
    /** Islanders who have filled every case here. */
    completedBy: number
}

/**
 * Each case's plaque: its earliest donation. Donations to one case are made
 * under that case's row lock, so ids order them and the first is unique.
 */
function firstDonations() {
    return db('museum_donations').distinctOn('case_id').orderBy([{ column: 'case_id' }, { column: 'id' }])
        .select('case_id', 'player_id', 'donated_at');
}

/**
 * Every item a museum takes (it has a case), its museum, and whether this
 * player has given it: the Manual's item index marks what is given and can
 * list only what is not (Bubbleman, forum 2026-11-30). Names only: the index
 * already lists every item by name, so this tells nothing the museum hides.
 */
export async function museumLedger(playerId: number): Promise<{ item: string; museum: string; given: boolean }[]> {
    const rows = await db('museum_cases as c')
        .join('items as i', 'i.id', 'c.item_id')
        .join('museum_exhibits as e', 'e.id', 'c.exhibit_id')
        .join('museums as m', 'm.id', 'e.museum_id')
        .leftJoin('museum_donations as d', function () {
            this.on('d.case_id', '=', 'c.id').andOn('d.player_id', '=', db.raw('?', [playerId]));
        })
        .where('i.is_active', true)
        .select('i.name as item', 'm.name as museum', db.raw('(d.id IS NOT NULL) as given'));
    return rows.map((r: any) => ({ item: r.item, museum: r.museum, given: !!r.given }));
}

/** The museum whose building the player stands in, if any. */
export async function museumHere(playerId: number): Promise<{ id: number; name: string } | null> {
    const player = await db('players').where({ id: playerId }).select('current_location_id').first();
    if (!player?.current_location_id) return null;
    return (await db('museums').where({ location_id: player.current_location_id }).select('id', 'name').first()) ?? null;
}

/** A museum as one player sees it: every case, theirs filled in, and the island's progress. */
export async function museumState(playerId: number, museumId: number) {
    const museum = await db('museums as m').leftJoin('locations as l', 'l.id', 'm.location_id')
        .where('m.id', museumId).select('m.id', 'm.name', 'm.island', 'l.name as town').first();
    if (!museum) return null;

    const exhibits = await db('museum_exhibits').where({ museum_id: museumId }).orderBy([{ column: 'display_order' }, { column: 'id' }]);
    const cases = await db('museum_cases as c')
        .join('museum_exhibits as e', 'e.id', 'c.exhibit_id')
        .join('items as i', 'i.id', 'c.item_id')
        .leftJoin(firstDonations().as('f'), 'f.case_id', 'c.id')
        .leftJoin('players as p', 'p.id', 'f.player_id')
        .leftJoin('museum_donations as d', function () {
            this.on('d.case_id', 'c.id').andOn('d.player_id', db.raw('?', [playerId]));
        })
        .leftJoin('player_inventory as inv', function () {
            this.on('inv.item_id', 'c.item_id').andOn('inv.player_id', db.raw('?', [playerId]));
        })
        .where('e.museum_id', museumId)
        // An item switched off is not on show, and counts toward nothing,
        // until it is switched back on (its donations are kept).
        .where('i.is_active', true)
        .orderBy([{ column: 'c.display_order' }, { column: 'i.name' }])
        .select('c.id', 'c.exhibit_id', 'c.item_id', 'i.name', 'd.id as donation_id', 'inv.quantity as held',
            'p.username as first_donor', 'f.player_id as first_donor_id', 'f.donated_at as first_donated_at');

    // Islanders who have filled each exhibit: players whose donations there
    // number the exhibit's cases. Active items only, on both sides.
    const completed = await db.raw(`
        SELECT e.id AS exhibit_id, count(*)::int AS players
        FROM museum_exhibits e
        JOIN (
            SELECT c.exhibit_id, d.player_id, count(*) AS n
            FROM museum_donations d
            JOIN museum_cases c ON c.id = d.case_id
            JOIN items i ON i.id = c.item_id AND i.is_active
            GROUP BY c.exhibit_id, d.player_id
        ) given ON given.exhibit_id = e.id
        WHERE e.museum_id = ?
          AND given.n = (SELECT count(*) FROM museum_cases c2 JOIN items i2 ON i2.id = c2.item_id AND i2.is_active
                         WHERE c2.exhibit_id = e.id)
        GROUP BY e.id`, [museumId]);
    const completedBy = new Map<number, number>(completed.rows.map((r: any) => [r.exhibit_id, r.players]));

    const shaped: MuseumExhibit[] = exhibits.map((e: any) => ({
        id: e.id,
        name: e.name,
        description: e.description,
        completedBy: completedBy.get(e.id) ?? 0,
        cases: cases.filter((c: any) => c.exhibit_id === e.id).map((c: any) => {
            const donated = c.donation_id !== null;
            const held = Number(c.held ?? 0);
            const known = donated || held > 0;
            return {
                caseId: c.id, itemId: known ? c.item_id : null, name: known ? c.name : null,
                silhouette: donated ? null : silhouetteUrl(c.id),
                donated,
                held,
                firstDonor: c.first_donor ?? null,
                yourFirst: c.first_donor_id === playerId,
                firstDonatedAt: c.first_donated_at ?? null,
            };
        }),
    })).filter((e: MuseumExhibit) => e.cases.length > 0);

    const total = shaped.reduce((n, e) => n + e.cases.length, 0);
    const given = shaped.reduce((n, e) => n + e.cases.filter((c) => c.donated).length, 0);
    const firsts = shaped.reduce((n, e) => n + e.cases.filter((c) => c.yourFirst).length, 0);
    return { id: museum.id, name: museum.name, island: museum.island, town: museum.town, total, given, firsts, exhibits: shaped };
}

/** A refusal inside the donation: thrown so it rolls back, answered in words. */
class DonateAbort extends Error {}

/**
 * Give one of an item to its case. One transaction: the case row locked (so
 * exactly one donor is ever first), the donation recorded once per player,
 * and the item taken from the pack. Presence is checked here.
 */
export async function donate(playerId: number, caseIdRaw: unknown): Promise<
    { ok: true; name: string; first: boolean; museum: string } | { error: string }
> {
    const caseId = Math.floor(Number(caseIdRaw));
    if (!Number.isFinite(caseId) || caseId <= 0) return { error: 'There is no such case.' };
    try {
        const result = await db.transaction(async (trx) => {
            const theCase = await trx('museum_cases').where({ id: caseId }).forUpdate().first();
            if (!theCase) throw new DonateAbort('There is no such case.');
            const museum = await trx('museum_exhibits as e').join('museums as m', 'm.id', 'e.museum_id')
                .where('e.id', theCase.exhibit_id).select('m.id', 'm.name', 'm.location_id').first();
            const player = await trx('players').where({ id: playerId }).select('current_location_id').first();
            if (!museum || !player || player.current_location_id !== museum.location_id) {
                throw new DonateAbort(`You must be at the ${museum?.name ?? 'museum'} to give to it.`);
            }
            const item = await trx('items').where({ id: theCase.item_id }).select('name', 'is_active').first();
            if (!item?.is_active) throw new DonateAbort('That case is not on show.');

            // Under the case's lock: nobody else can be giving to it right now.
            const first = !(await trx('museum_donations').where({ case_id: caseId }).first());
            const [given] = await trx('museum_donations')
                .insert({ player_id: playerId, case_id: caseId })
                .onConflict(['player_id', 'case_id']).ignore()
                .returning('id');
            if (!given) throw new DonateAbort(`You have already given ${item.name} to the museum.`);

            const taken = await takeItemsWithin(trx, playerId, [{ name: item.name, quantity: 1 }]);
            if (!taken.ok) throw new DonateAbort(`You have no ${item.name} to give.`);

            // The Chronicle (services/chronicle.ts), noted after this commits:
            // the first of an item given, and the gift that fills the last
            // empty case of an exhibit.
            if (first) {
                noteDeed(trx, { kind: 'museum_first_give', playerId, subject: item.name, data: { item: item.name, museum: museum.name } });
                const empty = await trx('museum_cases as c')
                    .leftJoin('museum_donations as d', 'd.case_id', 'c.id')
                    .where('c.exhibit_id', theCase.exhibit_id).whereNull('d.id')
                    .first('c.id');
                if (!empty) {
                    const exhibit = await trx('museum_exhibits').where({ id: theCase.exhibit_id }).first('name');
                    noteDeed(trx, { kind: 'exhibit_complete', playerId, subject: exhibit?.name ?? null, data: { exhibit: exhibit?.name ?? null, museum: museum.name, item: item.name } });
                }
            }

            return { name: item.name as string, first, museum: museum.name as string };
        });
        notifyInventoryChanged(playerId);
        if (result.first) await announceMuseumFirst(playerId, result.name, result.museum);
        // The last case filled is the moment a museum feat is earned, so feats
        // are checked here rather than waiting for the next level up.
        for (const feat of await evaluateFeats(playerId)) pushToPlayer(playerId, 'feat_earned', feat);
        return { ok: true, ...result };
    } catch (err) {
        if (err instanceof DonateAbort) return { error: err.message };
        logger.error(`[museum] donate failed for player ${playerId}, case ${caseId}: ${err}`);
        return { error: SERVER_ERROR };
    }
}

/**
 * Give every obtainable item a case, as the museum's first fill did
 * (migration 20260930040000): active, priced (an item with no price has no way
 * to be had), not gold, and claimed by an exhibit. Items added after that fill
 * only got a case when someone first found them, so whole sets (the Ambren
 * arms and armour) were missing their empty silhouettes. Run at startup, after
 * a deploy's `values:derive` has priced anything new; it adds only what is
 * missing, at the end of each exhibit, and never moves a case or touches a
 * donation.
 *
 * Each item goes to its own island's museum (items.island, set by the
 * migration that adds it; null is Taiar's, the first museum). An item whose
 * island has no museum yet waits.
 */
export async function fillMissingCases(): Promise<number> {
    try {
        const museums = await db('museums').orderBy([{ column: 'display_order' }, { column: 'id' }]).select('id', 'name', 'island');
        if (!museums.length) return 0;
        const first = museums[0];
        const exhibitsOf = new Map<number, any[]>();
        for (const m of museums) exhibitsOf.set(m.id, await db('museum_exhibits').where({ museum_id: m.id }));
        const items = await db('items as i')
            .leftJoin('museum_cases as c', 'c.item_id', 'i.id')
            .whereNull('c.id')
            .where('i.is_active', true).where('i.value', '>', 0).whereNot('i.name', 'Gold')
            // Too rare to ask a completionist for (items.museum_exempt: the Four-Leaf Clover).
            .where((q) => q.whereNull('i.museum_exempt').orWhere('i.museum_exempt', false))
            .orderBy([{ column: 'i.tier' }, { column: 'i.name' }])
            .select('i.id', 'i.name', 'i.type', 'i.subtype', 'i.island');
        let added = 0;
        for (const item of items) {
            const museum = item.island ? museums.find(m => m.island === item.island) : first;
            if (!museum) continue;
            const exhibitId = exhibitFor(item, exhibitsOf.get(museum.id) ?? []);
            if (exhibitId === null) continue;
            const [{ max }] = await db('museum_cases').where({ exhibit_id: exhibitId }).max('display_order as max');
            const inserted = await db('museum_cases')
                .insert({ exhibit_id: exhibitId, item_id: item.id, display_order: Number(max ?? -1) + 1 })
                .onConflict('item_id').ignore()
                .returning('id');
            added += inserted.length;
        }
        if (added) logger.info(`[museum] ${added} missing case(s) added`);
        return added;
    } catch (err) {
        logger.error(`[museum] filling missing cases failed: ${err}`);
        return 0;
    }
}

/**
 * A new item found for the first time anywhere is added to the museum of the
 * island it was found on, on the exhibit its kind belongs to, at the end.
 * Nothing happens if it already has a case (in any museum), is gold or
 * inactive, came only from a quest, or the island has no museum yet.
 */
export async function placeNewItem(itemId: number, playerId: number, source?: string | null): Promise<void> {
    try {
        if (source === 'quest') return;
        const item = await db('items').where({ id: itemId }).first();
        if (!item || !item.is_active || item.name === 'Gold' || item.museum_exempt) return;
        if (await db('museum_cases').where({ item_id: itemId }).first()) return;
        // The item's own island first (items.island); else where it was found.
        const where = await db('players as p').join('locations as l', 'l.id', 'p.current_location_id')
            .where('p.id', playerId).select('l.region').first();
        const island = item.island ?? where?.region ?? null;
        const museum = island ? await db('museums').where({ island }).first() : null;
        if (!museum) return;
        const exhibits = await db('museum_exhibits').where({ museum_id: museum.id });
        const exhibitId = exhibitFor(item, exhibits);
        if (exhibitId === null) return;
        const [{ max }] = await db('museum_cases').where({ exhibit_id: exhibitId }).max('display_order as max');
        await db('museum_cases')
            .insert({ exhibit_id: exhibitId, item_id: itemId, display_order: Number(max ?? -1) + 1 })
            .onConflict('item_id').ignore();
        logger.info(`[museum] ${item.name} placed in ${museum.name}`);
    } catch (err) {
        // Bookkeeping, like the firsts it rides on: never let it break an award.
        logger.error(`[museum] placing item ${itemId} failed: ${err}`);
    }
}
