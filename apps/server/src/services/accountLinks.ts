import type { Knex } from 'knex';
import db from '../db';
import { ConnectionSeen, ConnectionKind, ipPrefix } from './connections';

/**
 * One account per person (the Rules, §1; docs/anti-cheat-plan.md step 3;
 * Nathan, 2026-11-30).
 *
 * At the door: a device may make DEVICE_ACCOUNT_LIMIT accounts, a third is
 * refused, unless staff have marked the device's accounts as one known
 * household, whose own limit then applies. The same inbox written another way
 * (Gmail's dots, a +tag) counts as taken, and throwaway inboxes are refused.
 *
 * The device is the browser's own token (client lib/device.ts), so a private
 * window gets past the cap; the links staff read (services/accountLinks.ts
 * linksFor, below) are what catch that.
 */

export const DEVICE_ACCOUNT_LIMIT = 2;

export const DEVICE_FULL =
    `This device already has ${DEVICE_ACCOUNT_LIMIT} Talaran accounts, and Talaran is one account per person. ` +
    'If someone else in your home plays here too, write to support@talaran.net and staff will make room.';
export const NO_DEVICE =
    'Your browser did not send what Talaran needs to make an account. Refresh the page and try again.';
export const THROWAWAY_EMAIL =
    'Use an email address you keep. Throwaway inboxes cannot make an account.';

// ── Email ────────────────────────────────────────────────────────────────────

const GMAIL = new Set(['gmail.com', 'googlemail.com']);

/**
 * One inbox, one spelling: lower case, the +tag dropped, and for Gmail the
 * dots dropped and googlemail.com folded in. "P.endragon+alt@GoogleMail.com"
 * and "pendragon@gmail.com" are one inbox.
 */
export function canonicalEmail(email: string): string {
    const lower = email.trim().toLowerCase();
    const at = lower.lastIndexOf('@');
    if (at < 1) return lower;
    let local = lower.slice(0, at).split('+')[0];
    let domain = lower.slice(at + 1);
    if (GMAIL.has(domain)) { local = local.replace(/\./g, ''); domain = 'gmail.com'; }
    return `${local}@${domain}`;
}

/** The same, in SQL, over a column. Kept beside canonicalEmail; change both together. */
export function canonicalEmailSql(column: string): string {
    const lower = `lower(trim(${column}))`;
    const local = `split_part(split_part(${lower}, '@', 1), '+', 1)`;
    const domain = `split_part(${lower}, '@', 2)`;
    return `(CASE WHEN ${domain} IN ('gmail.com', 'googlemail.com')
        THEN replace(${local}, '.', '') || '@gmail.com'
        ELSE ${local} || '@' || ${domain} END)`;
}

/**
 * Inboxes that last minutes. Not every one there is (new ones appear weekly),
 * just the common ones; staff see the rest as links.
 */
const THROWAWAY_DOMAINS = new Set([
    'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org', 'sharklasers.com', 'grr.la',
    '10minutemail.com', '10minutemail.net', 'temp-mail.org', 'tempmail.com', 'tempmail.net', 'tempmailo.com',
    'yopmail.com', 'yopmail.net', 'trashmail.com', 'trashmail.de', 'getnada.com', 'nada.email', 'dispostable.com',
    'maildrop.cc', 'throwawaymail.com', 'fakeinbox.com', 'mintemail.com', 'mohmal.com', 'emailondeck.com',
    'burnermail.io', 'mailnesia.com', 'mytemp.email', 'tempr.email', 'spamgourmet.com', 'mailcatch.com',
    'tempinbox.com', 'discard.email', 'moakt.com', 'emailfake.com', 'inboxkitten.com', 'mail.tm', 'tmail.ws',
    'tmpmail.org', 'tmpmail.net', 'linshiyouxiang.net', 'byom.de', 'mailpoof.com', 'spambox.us', 'cock.li',
]);

export function isThrowawayEmail(email: string): boolean {
    const domain = email.trim().toLowerCase().split('@')[1] ?? '';
    return THROWAWAY_DOMAINS.has(domain);
}

/** Whether another account already holds this inbox, however it is spelled. */
export async function inboxTaken(x: Knex | Knex.Transaction, email: string, exceptPlayerId?: number): Promise<boolean> {
    const q = x('players').whereRaw(`${canonicalEmailSql('email')} = ?`, [canonicalEmail(email)]).whereNotNull('email');
    if (exceptPlayerId) q.whereNot({ id: exceptPlayerId });
    return !!(await q.first('id'));
}

// ── The device cap ───────────────────────────────────────────────────────────

/**
 * Inside the transaction that makes the account: may this device make one
 * more? Takes a lock on the device first, so two sign-ups at once from one
 * device are counted one after the other, then records the new account on the
 * device in the same transaction (recordRegistrationWithin), so the next one
 * sees it. Returns a refusal, or null.
 */
export async function deviceRefusalWithin(trx: Knex.Transaction, device: string, exceptPlayerId?: number): Promise<string | null> {
    if (!device) return NO_DEVICE;
    await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`device:${device}`]);
    const rows: { player_id: number; household_id: number | null; max_accounts: number | null }[] = await trx('player_connections as c')
        .join('players as p', 'p.id', 'c.player_id')
        .leftJoin('known_household_members as m', 'm.player_id', 'c.player_id')
        .leftJoin('known_households as h', 'h.id', 'm.household_id')
        .where({ 'c.device_id': device, 'c.registered_here': true, 'p.is_guest': false })
        .modify(q => { if (exceptPlayerId) q.whereNot('c.player_id', exceptPlayerId); })
        .distinct('c.player_id', 'm.household_id', 'h.max_accounts');
    if (rows.length < DEVICE_ACCOUNT_LIMIT) return null;
    // A known household: every account already made here is in the same one.
    const households = new Set(rows.map(r => r.household_id));
    if (households.size === 1 && rows[0].household_id !== null && rows.length < Number(rows[0].max_accounts)) return null;
    return DEVICE_FULL;
}

/** The account was made here, written in the same transaction as the account. */
export async function recordRegistrationWithin(trx: Knex.Transaction, playerId: number, seen: ConnectionSeen, kind: ConnectionKind): Promise<void> {
    await trx.raw(`
        INSERT INTO player_connections (player_id, device_id, ip, ip_prefix, country, user_agent, asn, registered_here)
        VALUES (?, ?, ?, ?, ?, ?, ?, true)
        ON CONFLICT (player_id, device_id, ip) WHERE ip IS NOT NULL DO UPDATE SET
            times = player_connections.times + 1, last_seen = now(), registered_here = true`,
        [playerId, seen.device, seen.ip ?? 'unknown', ipPrefix(seen.ip), seen.country, seen.userAgent, seen.asn ?? null]);
    void kind;
}

// ── Links (step 4): which accounts look like one person ─────────────────────

export type LinkKind = 'device' | 'email' | 'address' | 'network';

/** How much each kind of link says, strongest first. */
export const LINK_STRENGTH: Record<LinkKind, 'strong' | 'medium' | 'weak'> = {
    device: 'strong',     // the same browser's own token
    email: 'strong',      // the same inbox spelled another way
    address: 'medium',    // the same IP: a home, but also a campus or a phone network
    network: 'weak',      // the same /24 or /56: neighbors, often
};

export interface PlayerLink {
    playerId: number;
    username: string;
    isGuest: boolean;
    banned: boolean;
    kinds: LinkKind[];
    /** Shared devices, addresses, or networks, as counts. */
    shared: Partial<Record<LinkKind, number>>;
    household: boolean;
    /** Minutes both were connected at once from one device or address (tabs count separately). */
    minutesAtOnce: number;
    flow: WealthFlow;
}

export interface WealthFlow {
    /** Gold and items (at value) this player gave the other, and received. */
    given: number;
    received: number;
    talersGiven: number;
    talersReceived: number;
    trades: number;
    shopDeals: number;
    pickups: number;
}

const emptyFlow = (): WealthFlow => ({ given: 0, received: 0, talersGiven: 0, talersReceived: 0, trades: 0, shopDeals: 0, pickups: 0 });

/** Every account linked to this one, strongest first, with time at once and value moved. */
export async function linksFor(playerId: number): Promise<PlayerLink[]> {
    const rows: { other: number; kind: LinkKind; n: string }[] = (await db.raw(`
        SELECT b.player_id AS other, 'device' AS kind, count(DISTINCT a.device_id) AS n
          FROM player_connections a JOIN player_connections b ON b.device_id = a.device_id AND b.player_id <> a.player_id
         WHERE a.player_id = :id AND a.device_id <> '' GROUP BY b.player_id
        UNION ALL
        SELECT b.player_id, 'address', count(DISTINCT a.ip)
          FROM player_connections a JOIN player_connections b ON b.ip = a.ip AND b.player_id <> a.player_id
         WHERE a.player_id = :id AND a.ip IS NOT NULL AND a.ip <> 'unknown' GROUP BY b.player_id
        UNION ALL
        SELECT b.player_id, 'network', count(DISTINCT a.ip_prefix)
          FROM player_connections a JOIN player_connections b ON b.ip_prefix = a.ip_prefix AND b.player_id <> a.player_id
         WHERE a.player_id = :id AND a.ip_prefix IS NOT NULL GROUP BY b.player_id
        UNION ALL
        SELECT b.id, 'email', 1
          FROM players a JOIN players b ON b.id <> a.id AND b.email IS NOT NULL
               AND ${canonicalEmailSql('b.email')} = ${canonicalEmailSql('a.email')}
         WHERE a.id = :id AND a.email IS NOT NULL`, { id: playerId })).rows;
    if (rows.length === 0) return [];

    const byOther = new Map<number, Partial<Record<LinkKind, number>>>();
    for (const r of rows) {
        const shared = byOther.get(Number(r.other)) ?? {};
        shared[r.kind] = Number(r.n);
        byOther.set(Number(r.other), shared);
    }
    const ids = [...byOther.keys()];
    const [players, household, atOnce, flows] = await Promise.all([
        db('players').whereIn('id', ids).select('id', 'username', 'is_guest', 'is_banned', 'banned_until'),
        householdOf(playerId),
        minutesAtOnce(playerId, ids),
        wealthBetween(playerId, ids),
    ]);
    const kindsOrder: LinkKind[] = ['device', 'email', 'address', 'network'];
    const links: PlayerLink[] = players.map((p: any) => {
        const shared = byOther.get(p.id)!;
        return {
            playerId: p.id,
            username: p.username,
            isGuest: !!p.is_guest,
            banned: !!p.is_banned || (!!p.banned_until && new Date(p.banned_until) > new Date()),
            kinds: kindsOrder.filter(k => shared[k]),
            shared,
            household: household?.members.some(m => m.playerId === p.id) ?? false,
            minutesAtOnce: atOnce.get(p.id) ?? 0,
            flow: flows.get(p.id) ?? emptyFlow(),
        };
    });
    // Strongest first: strong kinds, then time at once, then value moved.
    const score = (l: PlayerLink) =>
        (l.kinds.includes('device') || l.kinds.includes('email') ? 1e9 : 0)
        + (l.kinds.includes('address') ? 1e8 : 0)
        + l.minutesAtOnce * 1000 + l.flow.given + l.flow.received;
    return links.sort((a, b) => score(b) - score(a));
}

/**
 * Minutes this player was connected at the same time as each of the others,
 * from one device or one address (step 5). Each tab is its own session, so
 * two tabs at once count twice: a rough figure, for reading, not for rules.
 */
export async function minutesAtOnce(playerId: number, others: number[]): Promise<Map<number, number>> {
    if (others.length === 0) return new Map();
    const rows: { other: number; minutes: string }[] = (await db.raw(`
        SELECT s2.player_id AS other,
               sum(extract(epoch FROM least(coalesce(s1.ended_at, now()), coalesce(s2.ended_at, now()))
                                     - greatest(s1.started_at, s2.started_at))) / 60 AS minutes
          FROM player_sessions s1
          JOIN player_sessions s2
            ON s2.player_id = ANY(:others)
           AND ((s1.device_id <> '' AND s2.device_id = s1.device_id) OR (s1.ip IS NOT NULL AND s2.ip = s1.ip))
           AND s2.started_at < coalesce(s1.ended_at, now())
           AND s1.started_at < coalesce(s2.ended_at, now())
         WHERE s1.player_id = :id
         GROUP BY s2.player_id`, { id: playerId, others })).rows;
    return new Map(rows.map(r => [Number(r.other), Math.round(Number(r.minutes))]));
}

/**
 * Value moved between this player and each of the others (step 5): completed
 * trades, deals with the other's shop, drops the other picked up, and Talers
 * gifted. Items count at items.value; gold at face. A deal that is fair both
 * ways shows as much given as received; a feeder account shows one way.
 */
export async function wealthBetween(playerId: number, others: number[]): Promise<Map<number, WealthFlow>> {
    const out = new Map<number, WealthFlow>(others.map(id => [id, emptyFlow()]));
    if (others.length === 0) return out;
    const p = { id: playerId, others };

    // Trades: what each side put in.
    const trades: { other: number; from_me: boolean; value: string; trades: string }[] = (await db.raw(`
        WITH t AS (
            SELECT id, CASE WHEN player1_id = :id THEN player2_id ELSE player1_id END AS other
              FROM trades
             WHERE status = 'completed'
               AND ((player1_id = :id AND player2_id = ANY(:others)) OR (player2_id = :id AND player1_id = ANY(:others)))
        ), moved AS (
            SELECT t.id, t.other, o.player_id = :id AS from_me, (o.quantity * coalesce(i.value, 0))::bigint AS value
              FROM t JOIN trade_offers o ON o.trade_id = t.id JOIN items i ON i.id = o.item_id
            UNION ALL
            SELECT t.id, t.other, g.player_id = :id, g.gold_amount::bigint
              FROM t JOIN trade_gold g ON g.trade_id = t.id
        )
        SELECT other, from_me, sum(value) AS value, count(DISTINCT id) AS trades FROM moved GROUP BY other, from_me`, p)).rows;
    for (const r of trades) {
        const f = out.get(Number(r.other))!;
        if (r.from_me) f.given += Number(r.value); else f.received += Number(r.value);
        f.trades = Math.max(f.trades, Number(r.trades));
    }

    // Shop deals between the two: a sale sends goods to the buyer and gold to
    // the shop; a purchase (a buy order filled) the other way.
    const shop: { owner: number; buyer: number; direction: string; goods: string; gold: string; n: string }[] = (await db.raw(`
        SELECT pp.player_id AS owner, st.counterparty_player_id AS buyer, st.direction,
               sum(st.quantity * coalesce(i.value, 0)) AS goods, sum(st.gross) AS gold, count(*) AS n
          FROM shop_transactions st
          JOIN player_shops s ON s.id = st.shop_id
          JOIN player_properties pp ON pp.id = s.property_id
          JOIN items i ON i.id = st.item_id
         WHERE (pp.player_id = :id AND st.counterparty_player_id = ANY(:others))
            OR (st.counterparty_player_id = :id AND pp.player_id = ANY(:others))
         GROUP BY pp.player_id, st.counterparty_player_id, st.direction`, p)).rows;
    for (const r of shop) {
        const iOwn = Number(r.owner) === playerId;
        const f = out.get(iOwn ? Number(r.buyer) : Number(r.owner))!;
        const goodsToCounterparty = r.direction === 'sale';
        // From the shop owner's side: a sale gives goods and receives gold.
        const ownerGives = goodsToCounterparty ? Number(r.goods) : Number(r.gold);
        const ownerGets = goodsToCounterparty ? Number(r.gold) : Number(r.goods);
        if (iOwn) { f.given += ownerGives; f.received += ownerGets; } else { f.given += ownerGets; f.received += ownerGives; }
        f.shopDeals += Number(r.n);
    }

    // Drops picked up by the other.
    const picks: { dropped_by: number; picked_by: number; value: string; n: string }[] = (await db.raw(`
        SELECT g.dropped_by, g.picked_by, sum(g.quantity * coalesce(i.value, 0)) AS value, count(*) AS n
          FROM ground_pickups g JOIN items i ON i.id = g.item_id
         WHERE (g.dropped_by = :id AND g.picked_by = ANY(:others)) OR (g.picked_by = :id AND g.dropped_by = ANY(:others))
         GROUP BY g.dropped_by, g.picked_by`, p)).rows;
    for (const r of picks) {
        const mine = Number(r.dropped_by) === playerId;
        const f = out.get(mine ? Number(r.picked_by) : Number(r.dropped_by))!;
        if (mine) f.given += Number(r.value); else f.received += Number(r.value);
        f.pickups += Number(r.n);
    }

    // Talers gifted from the store.
    const gifts: { from_player_id: number; to_player_id: number; talers: string }[] = await db('store_gifts')
        .where(q => q.where('from_player_id', playerId).whereIn('to_player_id', others))
        .orWhere(q => q.where('to_player_id', playerId).whereIn('from_player_id', others))
        .groupBy('from_player_id', 'to_player_id')
        .select('from_player_id', 'to_player_id', db.raw('sum(talers) as talers'));
    for (const r of gifts) {
        const mine = Number(r.from_player_id) === playerId;
        const f = out.get(mine ? Number(r.to_player_id) : Number(r.from_player_id))!;
        if (mine) f.talersGiven += Number(r.talers); else f.talersReceived += Number(r.talers);
    }
    return out;
}

// ── Possible multis (step 4): every linked group, ranked ─────────────────────

export interface MultiGroup {
    members: { playerId: number; username: string; isGuest: boolean; banned: boolean; createdAt: string }[];
    kinds: LinkKind[];
    /** Value moved between members, both ways added. */
    moved: number;
}

/**
 * Accounts joined by a device, an inbox, or an address, grouped (a shares a
 * device with b, b an address with c: one group). Known households are left
 * out. Networks alone are too weak to group by.
 */
export async function possibleMultis(): Promise<MultiGroup[]> {
    const edges: { x: number; y: number; kind: LinkKind }[] = (await db.raw(`
        SELECT DISTINCT a.player_id AS x, b.player_id AS y, 'device' AS kind
          FROM player_connections a JOIN player_connections b ON b.device_id = a.device_id AND b.player_id > a.player_id
         WHERE a.device_id <> ''
        UNION
        SELECT DISTINCT a.player_id, b.player_id, 'address'
          FROM player_connections a JOIN player_connections b ON b.ip = a.ip AND b.player_id > a.player_id
         WHERE a.ip IS NOT NULL AND a.ip <> 'unknown'
        UNION
        SELECT a.id, b.id, 'email'
          FROM players a JOIN players b ON b.id > a.id
               AND ${canonicalEmailSql('b.email')} = ${canonicalEmailSql('a.email')}
         WHERE a.email IS NOT NULL AND b.email IS NOT NULL`)).rows;
    if (edges.length === 0) return [];

    const homes: { player_id: number; household_id: number }[] = await db('known_household_members').select('player_id', 'household_id');
    const homeOf = new Map(homes.map(h => [Number(h.player_id), Number(h.household_id)]));
    const parent = new Map<number, number>();
    const find = (a: number): number => { const p = parent.get(a) ?? a; if (p === a) return a; const r = find(p); parent.set(a, r); return r; };
    const kindsOf = new Map<number, Set<LinkKind>>();
    for (const e of edges) {
        const x = Number(e.x), y = Number(e.y);
        if (homeOf.has(x) && homeOf.get(x) === homeOf.get(y)) continue;
        parent.set(find(x), find(y));
        if (!parent.has(x)) parent.set(x, x);
        if (!parent.has(y)) parent.set(y, y);
    }
    for (const e of edges) {
        const x = Number(e.x), y = Number(e.y);
        if (homeOf.has(x) && homeOf.get(x) === homeOf.get(y)) continue;
        const root = find(x);
        const set = kindsOf.get(root) ?? new Set<LinkKind>();
        set.add(e.kind);
        kindsOf.set(root, set);
    }
    const groups = new Map<number, number[]>();
    for (const id of parent.keys()) {
        const root = find(id);
        if (!kindsOf.has(root)) continue;
        groups.set(root, [...(groups.get(root) ?? []), id]);
    }
    const ids = [...groups.values()].flat();
    const players = new Map((await db('players').whereIn('id', ids)
        .select('id', 'username', 'is_guest', 'is_banned', 'banned_until', 'created_at')).map((p: any) => [p.id, p]));

    const out: MultiGroup[] = [];
    for (const [root, memberIds] of groups) {
        if (memberIds.length < 2) continue;
        let moved = 0;
        if (memberIds.length <= 12) {
            for (const id of memberIds) {
                const flows = await wealthBetween(id, memberIds.filter(o => o > id));
                for (const f of flows.values()) moved += f.given + f.received;
            }
        }
        out.push({
            members: memberIds.map(id => {
                const p: any = players.get(id);
                return {
                    playerId: id, username: p?.username ?? `#${id}`, isGuest: !!p?.is_guest,
                    banned: !!p?.is_banned || (!!p?.banned_until && new Date(p.banned_until) > new Date()),
                    createdAt: p?.created_at,
                };
            }),
            kinds: (['device', 'email', 'address'] as LinkKind[]).filter(k => kindsOf.get(root)!.has(k)),
            moved,
        });
    }
    const weight = (g: MultiGroup) => (g.kinds.includes('device') || g.kinds.includes('email') ? 1e12 : 0) + g.moved * 10 + g.members.length;
    return out.sort((a, b) => weight(b) - weight(a));
}

// ── Known households (step 3) ────────────────────────────────────────────────

export interface Household {
    id: number;
    note: string;
    maxAccounts: number;
    members: { playerId: number; username: string }[];
}

export async function householdOf(playerId: number): Promise<Household | null> {
    const m = await db('known_household_members').where({ player_id: playerId }).first('household_id');
    if (!m) return null;
    return householdById(Number(m.household_id));
}

export async function householdById(id: number): Promise<Household | null> {
    const h = await db('known_households').where({ id }).first();
    if (!h) return null;
    const members = await db('known_household_members as m').join('players as p', 'p.id', 'm.player_id')
        .where('m.household_id', id).orderBy('p.username').select('p.id', 'p.username');
    return { id: h.id, note: h.note, maxAccounts: h.max_accounts, members: members.map((p: any) => ({ playerId: p.id, username: p.username })) };
}

/**
 * Put two accounts in one household: joins the household either is already
 * in (merging two if both are), or starts one. Staff only (the route checks).
 */
export async function joinHousehold(staffId: number, a: number, b: number, note: string): Promise<Household> {
    if (a === b) throw new Error('Choose two different accounts.');
    return db.transaction(async trx => {
        await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', ['households']);
        const found = await trx('known_household_members').whereIn('player_id', [a, b]).select('player_id', 'household_id');
        let id: number;
        const homes = [...new Set(found.map((f: any) => Number(f.household_id)))];
        if (homes.length === 0) {
            const [row] = await trx('known_households').insert({ note: note.slice(0, 500), created_by: staffId }).returning('id');
            id = Number(row.id ?? row);
        } else {
            id = homes[0];
            if (homes.length > 1) {
                await trx('known_household_members').whereIn('household_id', homes.slice(1)).update({ household_id: id });
                await trx('known_households').whereIn('id', homes.slice(1)).delete();
            }
            if (note.trim()) await trx('known_households').where({ id }).update({ note: note.slice(0, 500) });
        }
        await trx('known_household_members').insert([a, b].map(player_id => ({ household_id: id, player_id }))).onConflict('player_id').ignore();
        return id;
    }).then(id => householdById(id) as Promise<Household>);
}

export async function leaveHousehold(playerId: number): Promise<void> {
    await db.transaction(async trx => {
        const m = await trx('known_household_members').where({ player_id: playerId }).first('household_id');
        if (!m) return;
        await trx('known_household_members').where({ player_id: playerId }).delete();
        const left = await trx('known_household_members').where({ household_id: m.household_id }).count<{ n: string }[]>('* as n');
        if (Number(left[0].n) < 2) await trx('known_households').where({ id: m.household_id }).delete();
    });
}

export async function setHouseholdLimit(id: number, maxAccounts: number, note?: string): Promise<void> {
    const n = Math.floor(Number(maxAccounts));
    if (!Number.isFinite(n) || n < DEVICE_ACCOUNT_LIMIT || n > 12) throw new Error(`Choose ${DEVICE_ACCOUNT_LIMIT} to 12 accounts.`);
    await db('known_households').where({ id }).update({ max_accounts: n, ...(note !== undefined ? { note: String(note).slice(0, 500) } : {}) });
}
