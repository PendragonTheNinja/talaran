import net from 'net';
import type { Request } from 'express';
import type { Socket } from 'socket.io';
import db from '../db';
import { logger } from '../lib/logger';

/**
 * The connection log (docs/anti-cheat-plan.md step 2; Nathan, 2026-11-30).
 * Every login, registration, guest start, claim, and game connection notes
 * the device, address, country, and browser behind it in player_connections,
 * one row per player, device, and address, counted up. Staff read it to find
 * accounts that are one person; nothing acts on it by itself.
 *
 * The address is Cloudflare's CF-Connecting-IP, trusted because the origin
 * answers only Cloudflare (CLAUDE.md §11); the country is CF-IPCountry ("T1"
 * is Tor). The device is a random token the browser keeps (client
 * lib/device.ts), sent as X-Talaran-Device and in the socket handshake; it is
 * the player's to clear, so it is a signal, never proof.
 *
 * Recording never waits and never fails a login: a lost row costs a signal,
 * a thrown error would cost a player their session.
 */

export type ConnectionKind = 'register' | 'login' | 'guest' | 'claim' | 'socket';

export interface ConnectionSeen {
    ip: string | null;
    country: string | null;
    userAgent: string | null;
    device: string;
    /** The network's number, if a Cloudflare Transform Rule sends X-Talaran-ASN (docs/anti-cheat-plan.md step 10). */
    asn?: string | null;
}

/** Only digits; anything else is not Cloudflare's. */
function cleanAsn(raw: string | null): string | null {
    return raw && /^\d{1,10}$/.test(raw) ? raw : null;
}

/** Raw addresses are cleared this long after they were last seen; the prefix stays. */
export const IP_RETENTION_DAYS = 90;

export const DEVICE_HEADER = 'x-talaran-device';
const DEVICE_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

function header(value: string | string[] | undefined): string | null {
    const v = Array.isArray(value) ? value[0] : value;
    return v && v.trim() ? v.trim() : null;
}

/** A device token as the browser sent it, or '' for none or a malformed one. */
export function cleanDevice(raw: unknown): string {
    return typeof raw === 'string' && DEVICE_PATTERN.test(raw) ? raw : '';
}

/** "::ffff:1.2.3.4" is 1.2.3.4. */
function plainIp(ip: string | null): string | null {
    if (!ip) return null;
    const v = ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
    return net.isIP(v) ? v.slice(0, 45) : null;
}

/**
 * The network an address belongs to: IPv4 by /24, IPv6 by /56 (one home's
 * usual allocation, the rate limiter's choice too).
 */
export function ipPrefix(ip: string | null): string | null {
    if (!ip) return null;
    if (net.isIPv4(ip)) return `${ip.split('.').slice(0, 3).join('.')}.0/24`;
    if (!net.isIPv6(ip)) return null;
    const [head, tail = ''] = ip.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]
        .map(g => g.padStart(4, '0').toLowerCase());
    // 56 bits: three whole groups and the high byte of the fourth.
    return `${groups.slice(0, 3).join(':')}:${groups[3].slice(0, 2)}00::/56`;
}

export function seenFromRequest(req: Request): ConnectionSeen {
    return {
        ip: plainIp(header(req.headers['cf-connecting-ip']) ?? req.ip ?? null),
        country: header(req.headers['cf-ipcountry'])?.slice(0, 2).toUpperCase() ?? null,
        userAgent: header(req.headers['user-agent'])?.slice(0, 300) ?? null,
        device: cleanDevice(header(req.headers[DEVICE_HEADER])),
        asn: cleanAsn(header(req.headers['x-talaran-asn'])),
    };
}

export function seenFromSocket(socket: Socket): ConnectionSeen {
    const h = socket.handshake.headers;
    return {
        ip: plainIp(header(h['cf-connecting-ip']) ?? socket.handshake.address ?? null),
        country: header(h['cf-ipcountry'])?.slice(0, 2).toUpperCase() ?? null,
        userAgent: header(h['user-agent'])?.slice(0, 300) ?? null,
        device: cleanDevice(socket.handshake.auth?.device),
        asn: cleanAsn(header(h['x-talaran-asn'])),
    };
}

/** Note a connection. Never awaited by callers; never throws. */
export function recordConnection(playerId: number, seen: ConnectionSeen, kind: ConnectionKind): void {
    const registered = kind === 'register' || kind === 'guest' || kind === 'claim';
    db.raw(`
        INSERT INTO player_connections (player_id, device_id, ip, ip_prefix, country, user_agent, asn, registered_here)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (player_id, device_id, ip) WHERE ip IS NOT NULL DO UPDATE SET
            times = player_connections.times + 1,
            last_seen = now(),
            country = COALESCE(EXCLUDED.country, player_connections.country),
            user_agent = COALESCE(EXCLUDED.user_agent, player_connections.user_agent),
            asn = COALESCE(EXCLUDED.asn, player_connections.asn),
            registered_here = player_connections.registered_here OR EXCLUDED.registered_here`,
        [playerId, seen.device, seen.ip ?? 'unknown', ipPrefix(seen.ip), seen.country, seen.userAgent, seen.asn ?? null, registered],
    ).catch((err: unknown) => logger.warn(`connection log failed for player ${playerId} (${kind}): ${err}`));
}

// ── Sessions: each game connection's start and end (step 5) ────────────────

/**
 * A game connection opened: one row, closed when it disconnects. Two
 * accounts' sessions overlapping on one device or address is "playing at
 * once" (services/accountLinks.ts). Returns the row's id for the close, or
 * null if the write failed (a lost session costs a signal, nothing more).
 */
export async function openSession(playerId: number, seen: ConnectionSeen): Promise<number | null> {
    try {
        const [row] = await db('player_sessions')
            .insert({ player_id: playerId, device_id: seen.device, ip: seen.ip })
            .returning('id');
        return Number(row.id ?? row);
    } catch (err) {
        logger.warn(`session open failed for player ${playerId}: ${err}`);
        return null;
    }
}

export function closeSession(sessionId: number | null | undefined): void {
    if (!sessionId) return;
    db('player_sessions').where({ id: sessionId }).whereNull('ended_at').update({ ended_at: db.fn.now() })
        .catch((err: unknown) => logger.warn(`session close failed (${sessionId}): ${err}`));
}

/**
 * How long each kind of evidence is kept (docs/anti-cheat-plan.md). Raw
 * addresses are cleared rather than deleted, so the device and prefix stay.
 */
export const EVIDENCE_DAYS = {
    player_sessions: 90,
    behaviour_events: 30,
    input_hourly: 180,
    ground_pickups: 90,
} as const;

const EVIDENCE_TIME_COLUMN: Record<keyof typeof EVIDENCE_DAYS, string> = {
    player_sessions: 'started_at',
    behaviour_events: 'at',
    input_hourly: 'hour',
    ground_pickups: 'picked_at',
};

/**
 * At boot, close every session the last process left open, at the player's
 * last_seen (the minute heartbeat; lib/presence.ts); then hourly, clear raw
 * addresses past their time and drop old evidence. Driven by the rows' own
 * times, so a restart loses nothing.
 */
export function startEvidenceKeeping(): void {
    void db.raw(`
        UPDATE player_sessions s SET ended_at = GREATEST(s.started_at, COALESCE(p.last_seen, s.started_at))
        FROM players p WHERE p.id = s.player_id AND s.ended_at IS NULL`)
        .catch((err: unknown) => logger.error(`Closing old sessions failed: ${err}`));
    const sweep = async () => {
        try {
            const cleared = await db('player_connections')
                .whereNotNull('ip')
                .where('last_seen', '<', db.raw(`now() - interval '${IP_RETENTION_DAYS} days'`))
                .update({ ip: null });
            if (cleared) logger.info(`Connection log: cleared ${cleared} addresses past ${IP_RETENTION_DAYS} days`);
            for (const [table, days] of Object.entries(EVIDENCE_DAYS) as [keyof typeof EVIDENCE_DAYS, number][]) {
                await db(table).where(EVIDENCE_TIME_COLUMN[table], '<', db.raw(`now() - interval '${days} days'`)).delete();
            }
        } catch (err) {
            logger.error(`Evidence retention error: ${err}`);
        }
    };
    void sweep();
    setInterval(sweep, 60 * 60_000);
}
