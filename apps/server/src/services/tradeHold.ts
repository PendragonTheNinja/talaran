import type { Request, Response, NextFunction } from 'express';
import db from '../db';
import { verifyToken } from '../config/jwt';

/**
 * Trade hold (Nathan, 2026-11-30): a step short of a ban. The account plays
 * as usual (gathering, crafting, fighting, chat) but may not move anything to
 * another player while staff look into it: no trades, no player shops, no
 * drops, no gifts, no guild storehouse, no hiring or paying hands. Set and
 * lifted on the player's admin page; both are in the staff log.
 *
 * Mounted in front of those routers in index.ts (holdGate). It reads the
 * player from the token itself, because the router's own requireAuth runs
 * after it; a bad token is let through, to be refused there.
 */

export const TRADE_HOLD_REFUSAL =
    'Your account is on a trade hold while staff look into something. You can still play, but you cannot trade, sell, drop, or give items or gold. Write to support@talaran.net with any questions.';

export async function isOnHold(playerId: number): Promise<boolean> {
    const row = await db('players').where({ id: playerId }).first('trade_hold_at');
    return !!row?.trade_hold_at;
}

/**
 * Refuse non-GET requests from a held account. `only` narrows it to some
 * paths under the mount (the ground's drop, the store's gift).
 */
export function holdGate(only?: RegExp) {
    return async (req: Request, res: Response, next: NextFunction) => {
        if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') { next(); return; }
        if (only && !only.test(req.path)) { next(); return; }
        const auth = req.headers.authorization;
        if (!auth?.startsWith('Bearer ')) { next(); return; }
        let playerId: number | undefined;
        try { playerId = verifyToken(auth.slice(7)).playerId; } catch { next(); return; }
        try {
            if (playerId && await isOnHold(playerId)) {
                res.status(403).json({ error: TRADE_HOLD_REFUSAL, reason: 'trade_hold' });
                return;
            }
        } catch {
            // Fail closed, as the trust gate does: value must not move on a hiccup.
            res.status(503).json({ error: 'Could not check your account. Try again shortly.' });
            return;
        }
        next();
    };
}

export async function setTradeHold(playerId: number, on: boolean, reason: string | null): Promise<void> {
    await db('players').where({ id: playerId }).update(on
        ? { trade_hold_at: db.fn.now(), trade_hold_reason: reason?.slice(0, 300) ?? null }
        : { trade_hold_at: null, trade_hold_reason: null });
}
