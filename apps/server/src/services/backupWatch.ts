import fs from 'fs';
import path from 'path';
import { logger } from '../lib/logger';
import { raiseAlert } from './staffAlerts';

/**
 * A warning when backups stop (audit 2026-11-09, O1 step 5; Nathan,
 * 2026-11-30). The nightly backup (ops/backup/talaran-backup.sh) writes the
 * time it last finished into the game's folder; the server reads it at boot
 * and every six hours, and raises a staff alert (once a day) when it is older
 * than BACKUP_STALE_HOURS, missing, or unreadable. A backup that stops is
 * otherwise silent, and the 1.0 wipe refuses to run without a fresh one.
 *
 * Production only (NODE_ENV=production, as ecosystem.config.cjs sets it): a
 * development machine has no backups to watch.
 */

export const BACKUP_STALE_HOURS = 48;
const CHECK_EVERY_MS = 6 * 60 * 60_000;

export function backupStampFile(): string {
    return process.env.BACKUP_STAMP_FILE || path.resolve(__dirname, '../../backup-last-success');
}

/** When the last backup finished, or why that is unknown. */
export function lastBackup(): { at: Date | null; problem: string | null } {
    try {
        const text = fs.readFileSync(backupStampFile(), 'utf8').trim();
        const at = new Date(text);
        if (!Number.isFinite(at.getTime())) return { at: null, problem: `the stamp file holds "${text.slice(0, 40)}", not a time` };
        return { at, problem: null };
    } catch (err: any) {
        return { at: null, problem: err?.code === 'ENOENT' ? 'no backup has written its stamp file yet' : `the stamp file cannot be read (${err?.code ?? err})` };
    }
}

function check(): void {
    const { at, problem } = lastBackup();
    const day = new Date().toISOString().slice(0, 10);
    if (problem) {
        raiseAlert('backup', day, `Backups may have stopped: ${problem} (${backupStampFile()}).`);
        return;
    }
    const hours = (Date.now() - at!.getTime()) / 3_600_000;
    if (hours > BACKUP_STALE_HOURS) {
        raiseAlert('backup', day, `The last backup finished ${Math.floor(hours)} hours ago (${at!.toISOString()}). Check /var/log/talaran-backup.log on the box.`);
    }
}

export function startBackupWatch(): void {
    if (process.env.NODE_ENV !== 'production') return;
    setTimeout(check, 5 * 60_000);   // after boot settles
    setInterval(check, CHECK_EVERY_MS);
    logger.info('Backup watch started');
}
