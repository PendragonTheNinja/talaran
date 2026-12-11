/**
 * The owner's account switch (Nathan, 2026-12-11): his dev account and his
 * player account, and nobody else's, ever.
 *
 * The pair lives in the server's .env as OWNER_ACCOUNT_PAIR=<id>,<id>, never in
 * the database or the repo, so no admin tool or migration can widen it. It is
 * read strictly: exactly two different whole numbers above zero, or the
 * feature is off. A typo turns it off; it never matches by accident.
 *
 * The switch takes nothing from the page but the session: the account asking
 * is whoever is logged in, and the account it switches to is the other half of
 * the pair (POST /api/auth/switch in routes/auth.ts).
 */
import { logger } from './logger';

export function parseAccountPair(raw: string | undefined): [number, number] | null {
    if (raw === undefined || raw.trim() === '') return null;
    const parts = raw.split(',').map(s => s.trim());
    if (parts.length !== 2 || !parts.every(p => /^[1-9][0-9]*$/.test(p))) return null;
    const [a, b] = parts.map(Number);
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a === b) return null;
    return [a, b];
}

let pair: [number, number] | null | undefined;

function ownerPair(): [number, number] | null {
    if (pair === undefined) {
        const raw = process.env.OWNER_ACCOUNT_PAIR;
        pair = parseAccountPair(raw);
        if (raw !== undefined && raw.trim() !== '' && !pair) {
            logger.warn('OWNER_ACCOUNT_PAIR is set but not two different account ids ("1,181"): the account switch is off.');
        }
    }
    return pair;
}

/** The other half of the owner's pair, or null for every account outside it. */
export function pairedAccountFor(playerId: number): number | null {
    const p = ownerPair();
    if (!p || !Number.isSafeInteger(playerId)) return null;
    if (playerId === p[0]) return p[1];
    if (playerId === p[1]) return p[0];
    return null;
}
