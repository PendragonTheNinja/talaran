// Each player's last finished-action result, kept in memory for a few minutes
// (Nathan, 2026-12-02). A phone that put the game in the background misses the
// action_complete push and sat on a bar at zero with no result card; its timer
// watchdog asks GET /api/actions/last-result and replays the card it missed.
// Memory is enough: the server is one process, and a restart loses only a card.

const KEEP_MS = 10 * 60_000;
const last = new Map<number, { at: number; payload: unknown }>();

/** Remember a completion as it is pushed; the payload carries its own `completedAt`. */
export function rememberCompletion(playerId: number, at: number, payload: unknown): void {
    last.set(playerId, { at, payload });
}

/** The player's last completion, if it is recent. */
export function lastCompletion(playerId: number): { at: number; payload: unknown } | null {
    const c = last.get(playerId);
    if (!c) return null;
    if (Date.now() - c.at > KEEP_MS) { last.delete(playerId); return null; }
    return c;
}
