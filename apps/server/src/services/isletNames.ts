import db from '../db';
import { logger } from '../lib/logger';
import { SERVER_ERROR } from '../lib/serviceResult';
import { afterCommit } from '../lib/afterCommit';
import { namesRefusal } from './wordFilter';
import { announceServer } from './records';
import { onPollClosed, openGamePollWithin } from './crierPolls';

// ── Naming the islets (Nathan, 2026-11-22; ballots 2026-11-30) ──────────────
//
// Up to NAMES_PER_BALLOT players who land on an unnamed islet may each put a
// name to the Harbor Council, while they stand there and are not sailing off.
// One name a player an islet (islet_name_proposals_one_each). Staff screen
// each (admin panel, Islet Names): turned down frees the place for the next to
// land; approved puts it on the ballot. When the third stands approved, the
// Town Crier puts all three to every player as a poll (services/crierPolls.ts,
// openGamePollWithin), open BALLOT_DAYS. When it closes the most votes win, a
// tie going to the name put forward first, and the islet carries it for good:
// one ballot an islet, ever (crier_polls_one_islet_ballot).
//
// The chosen name sits beside locations.name (`given_name` wherever an islet
// is shown) and never replaces it: migrations and code find islets by their
// standing names. The 1.0 wipe clears these tables and sets alpha ballots loose
// from their islets (scripts/wipe1_0.ts), and 1.0's players name them afresh.

export const NAMES_PER_BALLOT = 3;
export const BALLOT_DAYS = 3;

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five'];
const word = (n: number) => WORDS[n] ?? String(n);
const Word = (n: number) => { const w = word(n); return w.charAt(0).toUpperCase() + w.slice(1); };
export const NAME_MIN = 3;
export const NAME_MAX = 32;
export const NOTE_MAX = 300;
export const COUNCIL = 'the Harbor Council';

class NameAbort extends Error {
    constructor(message: string, public status = 400) { super(message); }
}

type Refused = { ok: false; error: string; status: number };
function refuse(err: unknown, context: string): Refused {
    if (err instanceof NameAbort) return { ok: false, error: err.message, status: err.status };
    if ((err as { code?: string })?.code === '23505') return { ok: false, error: 'A name for this islet is already before the council.', status: 409 };
    logger.error(`islet names ${context}: ${err}`);
    return { ok: false, error: SERVER_ERROR, status: 500 };
}

// ── Names on show ───────────────────────────────────────────────────────────

let cache: { at: number; names: Map<number, string> } | null = null;
const CACHE_MS = 60_000;

/** Every chosen islet name, by location id. Cached a minute; a decision clears it. */
export async function givenIsletNames(): Promise<Map<number, string>> {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache.names;
    const rows = await db('islet_names').whereNotNull('name').select('location_id', 'name');
    cache = { at: Date.now(), names: new Map(rows.map((r: any) => [Number(r.location_id), String(r.name)])) };
    return cache.names;
}

/** The name an islet is shown by: its chosen one, or null for its standing name. */
export async function givenNameOf(locationId: number | null | undefined): Promise<string | null> {
    if (!locationId) return null;
    return (await givenIsletNames()).get(Number(locationId)) ?? null;
}

// ── The right to name ───────────────────────────────────────────────────────

/** Is the player standing on this islet, and not sailing away from it? */
async function standsOn(x: any, playerId: number, locationId: number): Promise<boolean> {
    const p = await x('players').where({ id: playerId, current_location_id: locationId }).first('id');
    if (!p) return false;
    return !(await x('player_actions').where({ player_id: playerId, action_type: 'traveling' }).first('id'));
}

/** Where an islet's naming stands, for everyone. */
async function islandOfNaming(x: any, locationId: number) {
    const named = await x('islet_names').where({ location_id: locationId }).first('name');
    const ballot = await x('crier_polls').where({ islet_location_id: locationId }).first('id', 'closes_at', 'closed_at');
    const standing = Number((await x('islet_name_proposals').where({ location_id: locationId })
        .whereIn('status', ['pending', 'approved']).count('id as n').first())?.n ?? 0);
    return { name: named?.name ?? null as string | null, ballot: ballot ?? null, standing };
}

/**
 * May this player put a name to the council for this islet now? Standing there,
 * the islet unnamed and with no ballot, a place among the NAMES_PER_BALLOT free,
 * and no name of theirs already before the council. Read when they land, to say so.
 */
export async function mayNameWithin(x: any, playerId: number, locationId: number): Promise<boolean> {
    if (!(await standsOn(x, playerId, locationId))) return false;
    const n = await islandOfNaming(x, locationId);
    if (n.name || n.ballot || n.standing >= NAMES_PER_BALLOT) return false;
    return !(await x('islet_name_proposals').where({ location_id: locationId, player_id: playerId })
        .whereIn('status', ['pending', 'approved']).first('id'));
}

export interface IsletNaming {
    /** The islet's standing name. */
    islet: string;
    /** The name the vote chose, if any. */
    givenName: string | null;
    namedBy: string | null;
    /**
     * 'named': the vote is done. 'ballot': the names are with every player.
     * 'full': three names stand before the council. 'proposed': this player's
     * name stands (and there is room for others). 'yours': this player may put one.
     */
    status: 'named' | 'ballot' | 'full' | 'proposed' | 'yours';
    /** This player's name before the council or on the ballot, if any. */
    yourName: string | null;
    /** How many names stand (before the council or on the ballot). */
    standing: number;
    namesPerBallot: number;
    /** When the vote closes, if one is open. */
    ballotClosesAt: string | null;
    nameMin: number;
    nameMax: number;
    noteMax: number;
}

/** What the islet the player stands on says about its name; null off an islet. */
export async function namingState(playerId: number): Promise<IsletNaming | null> {
    const here = await db('players as p').join('locations as l', 'l.id', 'p.current_location_id')
        .where('p.id', playerId).first('l.id', 'l.name', 'l.islet_kind');
    if (!here?.islet_kind) return null;
    const locationId = Number(here.id);
    const n = await islandOfNaming(db, locationId);
    const row = await db('islet_names as n').leftJoin('players as p', 'p.id', 'n.named_by_player_id')
        .where('n.location_id', locationId).first('p.username as named_by');
    const mine = await db('islet_name_proposals').where({ location_id: locationId, player_id: playerId })
        .whereIn('status', ['pending', 'approved']).first('name');
    const status: IsletNaming['status'] = n.name ? 'named'
        : n.ballot ? 'ballot'
        : mine ? 'proposed'
        : n.standing >= NAMES_PER_BALLOT ? 'full'
        : (await standsOn(db, playerId, locationId)) ? 'yours' : 'full';
    return {
        islet: here.name,
        givenName: n.name,
        namedBy: n.name ? (row?.named_by ?? null) : null,
        status,
        yourName: mine?.name ?? null,
        standing: n.standing,
        namesPerBallot: NAMES_PER_BALLOT,
        ballotClosesAt: n.ballot && !n.ballot.closed_at && n.ballot.closes_at ? new Date(n.ballot.closes_at).toISOString() : null,
        nameMin: NAME_MIN, nameMax: NAME_MAX, noteMax: NOTE_MAX,
    };
}

/** "the  grey   rock" → "the grey rock"; refused unless letters, spaces, apostrophes, and hyphens. */
export function cleanIsletName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
    const name = String(raw ?? '').normalize('NFC').replace(/[’‘]/g, '\'').replace(/\s+/g, ' ').trim();
    if (name.length < NAME_MIN || name.length > NAME_MAX) return { ok: false, error: `A name runs ${NAME_MIN} to ${NAME_MAX} letters.` };
    if (!/^[\p{L}][\p{L}' -]*$/u.test(name)) return { ok: false, error: 'A name is letters, spaces, apostrophes, and hyphens, and starts with a letter.' };
    if (/['-]{2}| [ '-]|['-] /.test(name)) return { ok: false, error: 'That name has its marks in odd places.' };
    return { ok: true, name };
}

/** Put a name to the council: one a player an islet, while they stand there, up to three an islet. */
export async function proposeName(playerId: number, rawName: unknown, rawNote: unknown): Promise<{ ok: true; message: string } | Refused> {
    try {
        const cleaned = cleanIsletName(rawName);
        if (!cleaned.ok) throw new NameAbort(cleaned.error);
        const name = cleaned.name;
        const note = String(rawNote ?? '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) || null;
        const refused = await namesRefusal(name);
        if (refused) throw new NameAbort(refused);
        if (note && (await namesRefusal(note))) throw new NameAbort('The council will not read that.');
        // No two places with one name: a standing name, a chosen one, or one before the council.
        const clash = await db('locations').whereRaw('LOWER(name) = LOWER(?)', [name]).first('id')
            ?? await db('islet_names').whereRaw('LOWER(name) = LOWER(?)', [name]).first('location_id')
            ?? await db('islet_name_proposals').whereIn('status', ['pending', 'approved']).whereRaw('LOWER(name) = LOWER(?)', [name]).first('id');
        if (clash) throw new NameAbort('Somewhere already has that name, or may soon.');

        return await db.transaction(async (trx) => {
            const here = await trx('players as p').join('locations as l', 'l.id', 'p.current_location_id')
                .where('p.id', playerId).first('l.id', 'l.name', 'l.islet_kind');
            if (!here?.islet_kind) throw new NameAbort('You can only name an islet you stand on.');
            const locationId = Number(here.id);
            if (!(await standsOn(trx, playerId, locationId))) throw new NameAbort('You are already sailing away.');
            // The islet's row, locked: every name put for it waits its turn here,
            // so three never become four.
            await trx('islet_names').insert({ location_id: locationId }).onConflict('location_id').ignore();
            await trx('islet_names').where({ location_id: locationId }).forUpdate().first('location_id');
            const n = await islandOfNaming(trx, locationId);
            if (n.name) throw new NameAbort(`This islet already has a name: ${n.name}.`);
            if (n.ballot) throw new NameAbort('The names for this islet are with the Town Crier. Every player may vote.');
            if (await trx('islet_name_proposals').where({ location_id: locationId, player_id: playerId }).whereIn('status', ['pending', 'approved']).first('id')) {
                throw new NameAbort('Your name for this islet is already before the council.');
            }
            if (n.standing >= NAMES_PER_BALLOT) throw new NameAbort(`${Word(NAMES_PER_BALLOT)} names for this islet are already before the council.`);
            // The insert is the last gate: one name a player an islet (islet_name_proposals_one_each).
            await trx('islet_name_proposals').insert({ location_id: locationId, player_id: playerId, name, note });
            const left = NAMES_PER_BALLOT - n.standing - 1;
            return {
                ok: true as const,
                message: `You put "${name}" to ${COUNCIL}. ${left > 0
                    ? `When ${left === 1 ? 'one more sailor puts a name' : `${word(left)} more sailors put names`} and the council lets them stand, every player will vote.`
                    : `If the council lets all ${word(NAMES_PER_BALLOT)} stand, every player will vote.`}`,
            };
        });
    } catch (err) {
        return refuse(err, 'propose');
    }
}

// ── Word back ───────────────────────────────────────────────────────────────

export interface NameNews { id: number; islet: string; name: string; status: 'approved' | 'rejected' | 'chosen' | 'lost'; reason: string | null }

/** Word on this player's names they have not yet been shown: on the ballot, turned down, won, or lost. */
export async function nameNews(playerId: number): Promise<NameNews[]> {
    const rows = await db('islet_name_proposals as n').join('locations as l', 'l.id', 'n.location_id')
        .where('n.player_id', playerId).whereIn('n.status', ['approved', 'rejected', 'chosen', 'lost']).whereNull('n.seen_at')
        .orderBy('n.decided_at').select('n.id', 'l.name as islet', 'n.name', 'n.status', 'n.reason');
    return rows.map((r: any) => ({ id: Number(r.id), islet: r.islet, name: r.name, status: r.status, reason: r.reason ?? null }));
}

export async function markNewsSeen(playerId: number): Promise<void> {
    await db('islet_name_proposals').where({ player_id: playerId }).whereIn('status', ['approved', 'rejected', 'chosen', 'lost']).whereNull('seen_at')
        .update({ seen_at: db.fn.now() });
}

// ── The council's side (staff) ──────────────────────────────────────────────

export async function proposalsForStaff() {
    const rows = await db('islet_name_proposals as n').join('locations as l', 'l.id', 'n.location_id')
        .join('players as p', 'p.id', 'n.player_id').leftJoin('players as d', 'd.id', 'n.decided_by')
        .orderByRaw(`CASE WHEN n.status = 'pending' THEN 0 ELSE 1 END`).orderBy('n.created_at', 'desc').limit(200)
        .select('n.id', 'n.name', 'n.note', 'n.status', 'n.reason', 'n.created_at', 'n.decided_at',
            'l.name as islet', 'l.region as island', 'p.username as player', 'd.username as decided_by');
    const named = await db('islet_names as n').join('locations as l', 'l.id', 'n.location_id')
        .leftJoin('players as p', 'p.id', 'n.named_by_player_id').whereNotNull('n.name')
        .orderBy('l.region').orderBy('l.id').select('l.name as islet', 'l.region as island', 'n.name', 'p.username as named_by', 'n.named_at');
    // Votes still open, with their names.
    const ballots = await db('crier_polls as c').join('locations as l', 'l.id', 'c.islet_location_id')
        .leftJoin('islet_names as n', 'n.location_id', 'c.islet_location_id').whereNull('n.name')
        .select('c.id', 'c.closes_at', 'c.closed_at', 'l.name as islet', 'l.region as island');
    return { proposals: rows, named, ballots, namesPerBallot: NAMES_PER_BALLOT };
}

/** The Town Crier's ballot for an islet's three names, inside the decision's transaction. */
async function openBallotWithin(trx: any, locationId: number): Promise<void> {
    const islet = await trx('locations').where({ id: locationId }).first('name', 'region');
    const names = await trx('islet_name_proposals').where({ location_id: locationId, status: 'approved' }).orderBy('id').pluck('name');
    const closes = new Date(Date.now() + BALLOT_DAYS * 24 * 3600 * 1000);
    await openGamePollWithin(trx, {
        title: `Name an islet off ${islet?.region ?? 'the coast'}`,
        intro: `${Word(NAMES_PER_BALLOT)} sailors put a name to ${COUNCIL} for the islet charted as ${islet?.name ?? 'unnamed'}, and the council let all three stand. Choose the one the charts carry for good. The vote closes in ${word(BALLOT_DAYS)} days.`,
        questions: [{ kind: 'single', prompt: `What should ${islet?.name ?? 'this islet'} be called?`, options: names.map((label: string) => ({ label })) }],
        opensAt: 'now',
        closesAt: closes.toISOString(),
    }, { islet_location_id: locationId });
    afterCommit(trx, async () => {
        await announceServer(`${Word(NAMES_PER_BALLOT)} names for an islet off ${islet?.region ?? 'the coast'} are before ${COUNCIL}. The Town Crier has the ballot, and every voice counts. The vote closes in ${word(BALLOT_DAYS)} days.`);
    });
}

/**
 * Let a name stand (on the ballot) or turn it down. Completion is the gate: only
 * a waiting name can be decided, once. The islet's row is locked first, so the
 * third approval opens exactly one ballot.
 */
export async function decideName(staffId: number, proposalId: number, approve: boolean, rawReason: unknown): Promise<{ ok: true; message: string } | Refused> {
    try {
        const id = Math.floor(Number(proposalId));
        if (!Number.isFinite(id) || id <= 0) throw new NameAbort('No such name.');
        const reason = String(rawReason ?? '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) || null;
        const target = await db('islet_name_proposals').where({ id }).first('location_id');
        if (!target) throw new NameAbort('No such name.');
        return await db.transaction(async (trx) => {
            await trx('islet_names').insert({ location_id: target.location_id }).onConflict('location_id').ignore();
            await trx('islet_names').where({ location_id: target.location_id }).forUpdate().first('location_id');
            const flipped = await trx('islet_name_proposals').where({ id, status: 'pending' })
                .update({ status: approve ? 'approved' : 'rejected', decided_by: staffId, decided_at: trx.fn.now(), reason, seen_at: null })
                .returning(['location_id', 'player_id', 'name']);
            if (!flipped.length) throw new NameAbort('That name has already been decided.', 409);
            const p = flipped[0];
            const islet = await trx('locations').where({ id: p.location_id }).first('name');
            if (!approve) return { ok: true as const, message: `"${p.name}" turned down; the next to land on ${islet?.name} may put a name.` };
            const approved = Number((await trx('islet_name_proposals').where({ location_id: p.location_id, status: 'approved' }).count('id as n').first())?.n ?? 0);
            const hasBallot = await trx('crier_polls').where({ islet_location_id: p.location_id }).first('id');
            if (approved >= NAMES_PER_BALLOT && !hasBallot) {
                await openBallotWithin(trx, Number(p.location_id));
                return { ok: true as const, message: `"${p.name}" stands. ${islet?.name} has its ${word(NAMES_PER_BALLOT)} names, and the Town Crier has opened the vote.` };
            }
            return { ok: true as const, message: `"${p.name}" stands for ${islet?.name}: ${approved} of ${NAMES_PER_BALLOT}.` };
        });
    } catch (err) {
        return refuse(err, 'decide');
    }
}

// ── The vote's end ──────────────────────────────────────────────────────────

/**
 * Settle a closed ballot: the most votes win, a tie going to the name put
 * forward first, and the islet carries it for good. Idempotent: the islet's
 * name is written only where it has none (completion is the gate), so the sweep
 * may call this as often as it likes.
 */
export async function settleBallot(pollId: number): Promise<void> {
    await db.transaction(async (trx) => {
        const poll = await trx('crier_polls').where({ id: pollId }).whereNotNull('islet_location_id').first('islet_location_id');
        if (!poll) return;
        const locationId = Number(poll.islet_location_id);
        await trx('islet_names').insert({ location_id: locationId }).onConflict('location_id').ignore();
        const row = await trx('islet_names').where({ location_id: locationId }).forUpdate().first('name');
        if (row?.name) return;
        const proposals = await trx('islet_name_proposals').where({ location_id: locationId, status: 'approved' }).orderBy('id').select('id', 'name', 'player_id');
        if (!proposals.length) return;
        const counts = await trx('crier_poll_options as o').join('crier_poll_questions as q', 'q.id', 'o.question_id')
            .leftJoin('crier_poll_answers as a', function (this: any) { this.on('a.option_id', '=', 'o.id'); })
            .where('q.poll_id', pollId).groupBy('o.id', 'o.label').select('o.label', trx.raw('count(a.id)::int as n'));
        const votes = new Map<string, number>(counts.map((c: any) => [String(c.label).toLowerCase(), Number(c.n)]));
        // Most votes; a tie to the earliest name put forward (proposals are in id order).
        let winner = proposals[0];
        for (const p of proposals) if ((votes.get(p.name.toLowerCase()) ?? 0) > (votes.get(winner.name.toLowerCase()) ?? 0)) winner = p;
        const named = await trx('islet_names').where({ location_id: locationId }).whereNull('name')
            .update({ name: winner.name, named_by_player_id: winner.player_id, named_at: trx.fn.now(), holder_player_id: null, held_since: null });
        if (named !== 1) return;
        await trx('islet_name_proposals').where({ id: winner.id }).update({ status: 'chosen', seen_at: null });
        await trx('islet_name_proposals').where({ location_id: locationId, status: 'approved' }).whereNot({ id: winner.id }).update({ status: 'lost', seen_at: null });
        const islet = await trx('locations').where({ id: locationId }).first('name');
        const who = await trx('players').where({ id: winner.player_id }).first('username');
        const total = [...votes.values()].reduce((a, b) => a + b, 0);
        afterCommit(trx, async () => {
            cache = null;
            await announceServer(`The vote is in. ${COUNCIL.charAt(0).toUpperCase()}${COUNCIL.slice(1)} has written a new name on the charts: ${islet?.name ?? 'an islet'} is now ${winner.name}, as ${who?.username ?? 'a sailor'} put it to them, with ${votes.get(winner.name.toLowerCase()) ?? 0} of ${total} votes.`);
        });
    });
}

/** Closed ballots whose islet has no name yet, for the Crier's sweep to settle. */
async function unsettledBallots(): Promise<number[]> {
    const rows = await db('crier_polls as c').leftJoin('islet_names as n', 'n.location_id', 'c.islet_location_id')
        .whereNotNull('c.islet_location_id').whereNull('n.name')
        .where((q: any) => q.whereNotNull('c.closed_at').orWhere('c.closes_at', '<=', db.fn.now()))
        .pluck('c.id');
    return rows.map(Number);
}

onPollClosed({ owns: (poll) => !!poll?.islet_location_id, settle: settleBallot, pending: unsettledBallots });
