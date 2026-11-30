import db from '../db';
import { logger } from '../lib/logger';
import { onlinePlayers } from '../lib/realtime';
import { activePlayers } from './idleLogout';

const FLUSH_INTERVAL_MS = 60_000; // credit playtime once a minute

/**
 * Once a minute, stamp last_seen for everyone connected, and credit a minute
 * played to those who are actually here. The stamp is the presence heartbeat
 * (lib/presence.ts): it keeps a connected player's last_seen within a minute
 * of the truth, so if the process dies their offline allowance runs from about
 * when it died.
 *
 * Played means input in the last five minutes or work running
 * (activePlayers, services/idleLogout.ts), not an open tab (2026-11-30). Time
 * played sets the bot check's interval (services/botCheck.ts), so an idle tab
 * must not earn it.
 */
export function startPlaytimeTracking() {
    setInterval(async () => {
        const ids = Array.from(onlinePlayers());
        if (ids.length === 0) return;
        const seconds = Math.round(FLUSH_INTERVAL_MS / 1000);
        try {
            await db('players').whereIn('id', ids).update({ last_seen: db.fn.now() });
            const here = await activePlayers(ids);
            if (here.length > 0) {
                await db('players')
                    .whereIn('id', here)
                    .update({ total_seconds_played: db.raw('total_seconds_played + ?', [seconds]) });
            }
        } catch (err) {
            logger.error(`Playtime flush error: ${err}`);
        }
    }, FLUSH_INTERVAL_MS);
    logger.info('Playtime tracking started');
}