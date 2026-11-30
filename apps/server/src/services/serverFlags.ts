import db from '../db';
import { logger } from '../lib/logger';

/**
 * Switches kept across restarts (server_flags), cached in memory: the server
 * is one process, and every request asks.
 *
 * Staff-only mode (Nathan, 2026-11-30): while on, only staff may log in, make
 * accounts, start guests, or hold a session (lib/sessions.ts checkSession, so
 * every request and socket); everyone else is told the message. For the 1.0
 * wipe: switch it on, stop, wipe, start, look around, switch it off. It
 * survives the restart, so nobody walks in between.
 */

export interface StaffOnly { on: boolean; message: string }

export const STAFF_ONLY_DEFAULT_MESSAGE = 'Talaran is closed for a short while. Check back soon.';

let staffOnly: StaffOnly = { on: false, message: STAFF_ONLY_DEFAULT_MESSAGE };

export function staffOnlyMode(): StaffOnly {
    return staffOnly;
}

export async function loadServerFlags(): Promise<void> {
    try {
        const row = await db('server_flags').where({ key: 'staff_only' }).first();
        if (row?.value) staffOnly = { on: !!row.value.on, message: String(row.value.message || STAFF_ONLY_DEFAULT_MESSAGE) };
        if (staffOnly.on) logger.warn('Staff-only mode is ON: only staff can play.');
    } catch (err) {
        logger.error(`Loading server flags failed: ${err}`);
    }
}

export async function setStaffOnly(staffId: number, on: boolean, message?: string): Promise<StaffOnly> {
    const value: StaffOnly = { on, message: (message && message.trim().slice(0, 200)) || STAFF_ONLY_DEFAULT_MESSAGE };
    await db('server_flags')
        .insert({ key: 'staff_only', value: JSON.stringify(value), updated_by: staffId, updated_at: db.fn.now() })
        .onConflict('key').merge();
    staffOnly = value;
    return value;
}
