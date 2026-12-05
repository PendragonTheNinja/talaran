import { Router, Response } from 'express';
import db from '../db';
import { nameHistory, revertNameChange } from '../services/nameChange';
import { failureStatus } from '../lib/serviceResult';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { logger } from '../lib/logger';
import { REPEAT_WARNINGS_PER_WEEK } from '../services/wordFilter';
import { staffSetXpWithin } from '../services/xp';
import { addItemToInventoryWithin, notifyInventoryChanged } from '../services/inventory';
import { logStaffAction } from '../services/staffLog';
import { sendSystemMessage } from './messages';
import { creditGold, debitGold } from '../services/gold';
import { adminAdjustTalers } from '../services/talers';
import { runBalanceChecks } from '../services/balanceChecks';
import { onlinePlayers, pushToAll, pushToPlayer, announcePlayersHere } from '../lib/realtime';
import { endSessions, forgetSession } from '../lib/sessions';
import { maskEmail } from '../lib/email';
import { clearAvatar } from '../services/avatars';
import { restoreAccount } from '../services/accountDeletion';
import { hasPermission, STAFF_PERMISSIONS } from '../lib/staffPermissions';

const router = Router();

/**
 * Moderators see a player's email masked (p•••@example.com); only admins see it
 * whole (audit L-10). A moderator needs to know whose account they are looking
 * at, not how to reach its owner; fixing an address for someone locked out is
 * an admin's job.
 */
function emailFor<T extends { email?: string | null }>(viewer: { is_admin?: boolean } | undefined, player: T): T {
    if (viewer?.is_admin || !player.email) return player;
    return { ...player, email: maskEmail(player.email) };
}

// Get online players
/**
 * GET /api/admin/balance/checks - the economy self-checks.
 *
 * `?gold=1` adds the ledger reconciliation, which walks every player's ledger
 * and so is not run just because a tab opened.
 *
 * Gated on can_view_players: it reveals item prices and, with gold, usernames
 * and balances, so it is admin/mod territory rather than open.
 */
router.get('/balance/checks', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    try {
        if (!await hasPermission(playerId, 'can_view_players')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }
        const includeGold = req.query.gold === '1' || req.query.gold === 'true';
        res.json(await runBalanceChecks(includeGold));
    } catch (err) {
        logger.error(`Balance checks error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.get('/players/online', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    try {
        if (!await hasPermission(playerId, 'can_view_players')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }

        const players = await db('players')
            .whereIn('players.id', [...onlinePlayers()])
            .join('locations', 'players.current_location_id', 'locations.id')
            .select(
                'players.id',
                'players.username',
                'players.is_admin',
                'players.is_mod',
                'players.is_banned',
                'players.is_chat_muted',
                'players.strike_count',
                'locations.name as location_name',
            );

        res.json({ players });
    } catch (err) {
        logger.error(`Admin online players error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Search players
router.get('/players/search', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    const { q } = req.query;
    try {
        if (!await hasPermission(playerId, 'can_view_players')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }

        const viewer = await db('players').where({ id: playerId }).select('is_admin').first();
        const players = await db('players')
            .where('username', 'ilike', `%${q}%`)
            .leftJoin('locations', 'players.current_location_id', 'locations.id')
            .select(
                'players.id',
                'players.username',
                'players.email',
                'players.is_admin',
                'players.is_mod',
                'players.is_banned',
                'players.is_chat_muted',
                'players.chat_muted_until',
                'players.is_forum_banned',
                'players.forum_banned_until',
                'players.banned_until',
                'players.ban_reason',
                'players.strike_count',
                'players.created_at',
                'players.last_login',
                'locations.name as location_name',
            )
            .limit(20);

        res.json({ players: players.map((p: any) => emailFor(viewer, p)) });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Get player details
router.get('/players/:id', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    const targetId = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
    try {
        if (!await hasPermission(playerId, 'can_view_players')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }

        const player = await db('players')
            .where({ 'players.id': targetId })
            .leftJoin('locations', 'players.current_location_id', 'locations.id')
            .select(
                'players.id',
                'players.username',
                'players.email',
                'players.is_admin',
                'players.is_mod',
                'players.is_banned',
                'players.is_chat_muted',
                'players.chat_muted_until',
                'players.is_forum_banned',
                'players.forum_banned_until',
                'players.banned_until',
                'players.ban_reason',
                'players.strike_count',
                'players.created_at',
                'players.last_login',
                'players.avatar_url',
                'players.avatar_blocked',
                'players.delete_after',
                'players.deleted_at',
                'locations.name as location_name',
            )
            .first();

        if (!player) {
            res.status(404).json({ error: 'Player not found.' });
            return;
        }
        const viewer = await db('players').where({ id: playerId }).select('is_admin').first();
        Object.assign(player, emailFor(viewer, player));

        const warnings = await db('warnings')
            .where({ player_id: targetId })
            .join('players as staff', 'warnings.issued_by', 'staff.id')
            .select('warnings.*', 'staff.username as issued_by_name')
            .orderBy('warnings.created_at', 'desc');

        const mutes = await db('mutes')
            .where({ player_id: targetId, is_active: true })
            .join('players as staff', 'mutes.issued_by', 'staff.id')
            .select('mutes.*', 'staff.username as issued_by_name')
            .orderBy('mutes.created_at', 'desc');

        const modPerms = await db('mod_permissions').where({ player_id: targetId }).first();

        // The language filter's automatic warnings (services/wordFilter.ts),
        // only for staff who moderate chat: what was typed is in them.
        let filterWarnings: { recent: any[]; week: number; total: number } | null = null;
        if (await hasPermission(playerId, 'can_moderate_chat')) {
            const weekAgo = new Date(Date.now() - 7 * 86400_000);
            const [recent, week, total] = await Promise.all([
                db('filter_warnings').where({ player_id: targetId }).orderBy('created_at', 'desc').limit(25)
                    .select('id', 'place', 'text', 'matched', 'created_at'),
                db('filter_warnings').where({ player_id: targetId }).where('created_at', '>=', weekAgo).count({ n: '*' }).first(),
                db('filter_warnings').where({ player_id: targetId }).count({ n: '*' }).first(),
            ]);
            filterWarnings = { recent, week: Number(week?.n ?? 0), total: Number(total?.n ?? 0) };
        }

        // Every name this player has gone by (services/nameChange.ts).
        const nameChanges = await nameHistory(targetId);

        res.json({ player, warnings, mutes, modPerms, filterWarnings, nameChanges });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Send server announcement
router.post('/announce', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    const { message } = req.body;
    try {
        const player = await db('players').where({ id: playerId }).first();
        if (!player.is_admin && !player.is_mod) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }

        if (!message?.trim()) {
            res.status(400).json({ error: 'Message required.' });
            return;
        }

        const now = new Date();
        const timestamp = now.toTimeString().slice(0, 5);

        // Persist so it survives refreshes (loaded via /api/chat/history/server).
        const [row] = await db('chat_messages').insert({
            player_id: playerId,
            channel: 'server',
            message: message.trim(),
            player_name: '[SERVER]',
            guild_tag: null,
            region: null,
            guild_id: null,
            sent_at: now,
        }).returning('id');
        // The row's own id, so a history reload never shows the line twice.
        const announcementData = {
            id: row.id,
            sentAt: now.toISOString(),
            channel: 'server',
            playerName: '[SERVER]',
            guildTag: null,
            message: message.trim(),
            timestamp,
            isAnnouncement: true,
        }

        pushToAll('chat_world', announcementData);
        // Also emit as a banner
        pushToAll('server_announcement', { message: message.trim() });

        await logStaffAction(playerId, null, 'announce', { message: message.trim() });
        logger.info(`Server announcement by ${player.username}: ${message.trim()}`);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Warn a player
router.post('/warn', requireAuth, async (req: AuthRequest, res: Response) => {
    const staffId = req.player!.playerId;
    const { targetId, reason, type } = req.body; // type: 'chat' or 'formal'
    try {
        if (!await hasPermission(staffId, 'can_send_messages')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }

        const target = await db('players').where({ id: targetId }).first();
        if (!target) {
            res.status(404).json({ error: 'Player not found.' });
            return;
        }

        const staff = await db('players').where({ id: staffId }).first();

        // Increment strike count
        await db('players').where({ id: targetId }).increment('strike_count', 1);
        const updatedTarget = await db('players').where({ id: targetId }).first();
        const strikeNumber = updatedTarget.strike_count;

        // Record warning
        await db('warnings').insert({
            player_id: targetId,
            issued_by: staffId,
            reason: reason?.trim() || 'No reason given.',
            type: type || 'formal',
            strike_number: strikeNumber,
        });

        if (type === 'chat') {
            // Send red warning in chat visible only to target
            pushToPlayer(targetId, 'chat_warning', {
                message: `⚠ Warning from staff: ${reason?.trim() || 'No reason given.'} (Strike ${strikeNumber})`,
            });
        } else {
            // Send formal inbox message
            await sendSystemMessage(
                targetId,
                `Official Warning — Strike ${strikeNumber}`,
                `You have received an official warning from the Talaran moderation team.\n\nReason: ${reason?.trim() || 'No reason given.'}\n\nThis is strike ${strikeNumber} on your account. Continued violations may result in a mute or ban.`
            );
        }

        await logStaffAction(staff.id, target.id, 'warn', { strike: strikeNumber, reason: reason ?? null });
        logger.info(`${staff.username} warned ${target.username} (strike ${strikeNumber}): ${reason}`);
        res.json({ success: true, strikeNumber });
    } catch (err) {
        logger.error(`Warn error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// List all locations (for admin teleport dropdowns)
router.get('/locations', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    try {
        const player = await db('players').where({ id: playerId }).first();
        if (!player.is_admin && !player.is_mod) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }
        const locations = await db('locations')
            .select('id', 'name', 'region')
            .orderBy(['region', 'name']);
        res.json({ locations });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Teleport a player to a location
router.post('/teleport', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    const { targetId, locationId } = req.body;
    try {
        const staff = await db('players').where({ id: playerId }).first();
        if (!staff.is_admin) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }
        const target = await db('players').where({ id: targetId }).first();
        if (!target) {
            res.status(404).json({ error: 'Player not found.' });
            return;
        }
        const location = await db('locations').where({ id: locationId }).first();
        if (!location) {
            res.status(404).json({ error: 'Location not found.' });
            return;
        }

        // Stop any in-progress action/travel, then move them.
        await db('player_actions').where({ player_id: targetId }).delete();
        await db('players').where({ id: targetId }).update({ current_location_id: locationId });
        announcePlayersHere(target.current_location_id, locationId);

        // Tell their client to reload into the new location.
        pushToPlayer(targetId, 'force_refresh');

        await logStaffAction(staff.id, target.id, 'teleport', { to: location.name });
        logger.info(`${staff.username} teleported ${target.username} to ${location.name}`);
        res.json({ success: true, message: `Moved ${target.username} to ${location.name}.` });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// List all items (for the admin add-item tool)
router.get('/items', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    try {
        const staff = await db('players').where({ id: playerId }).first();
        if (!staff.is_admin) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }
        const items = await db('items').select('id', 'name', 'type').orderBy('name');
        res.json({ items });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Add an item to a player's inventory
router.post('/give-item', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    const { targetId, itemId, quantity } = req.body;
    try {
        const staff = await db('players').where({ id: playerId }).first();
        if (!staff.is_admin) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }
        const qty = parseInt(quantity);
        if (!qty || qty < 1) {
            res.status(400).json({ error: 'Quantity must be at least 1.' });
            return;
        }
        const target = await db('players').where({ id: targetId }).first();
        if (!target) { res.status(404).json({ error: 'Player not found.' }); return; }
        const item = await db('items').where({ id: itemId }).first();
        if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }

        // One atomic upsert (CLAUDE.md §4 rule 13), logged in the same transaction.
        await db.transaction(async (trx) => {
            await addItemToInventoryWithin(trx, target.id, item.id, qty);
            await logStaffAction(playerId, target.id, 'give_item', { item: item.name, quantity: qty }, trx);
        });
        notifyInventoryChanged(target.id);

        logger.info(`${staff.username} gave ${qty}x ${item.name} to ${target.username}`);
        res.json({ success: true, message: `Gave ${qty}× ${item.name} to ${target.username}.` });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Skills list, for the grant-XP picker
router.get('/skills', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    try {
        const staff = await db('players').where({ id: playerId }).first();
        if (!staff.is_admin) { res.status(403).json({ error: 'No permission.' }); return; }
        const skills = await db('skills').select('id', 'name', 'is_implemented').orderBy('display_order');
        res.json({ skills });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Grant XP to a player, or set a skill straight to a level (testing aid).
//   mode 'add'      → adds `amount` XP (may be negative, floored at 0)
//   mode 'setLevel' → sets the skill's XP to exactly the start of level `amount`
router.post('/grant-xp', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    const { targetId, skillId, amount, mode } = req.body;
    try {
        const staff = await db('players').where({ id: playerId }).first();
        if (!staff.is_admin) { res.status(403).json({ error: 'No permission.' }); return; }

        const value = parseInt(amount);
        if (Number.isNaN(value)) { res.status(400).json({ error: 'Amount must be a number.' }); return; }

        const target = await db('players').where({ id: targetId }).first();
        if (!target) { res.status(404).json({ error: 'Player not found.' }); return; }
        const skill = await db('skills').where({ id: skillId }).first();
        if (!skill) { res.status(404).json({ error: 'Skill not found.' }); return; }

        if (mode === 'setLevel' && (value < 1 || value > 100)) { res.status(400).json({ error: 'Level must be between 1 and 100.' }); return; }

        // Through the XP module (services/xp.ts staffSetXpWithin), not a bare
        // write: up is a staff grant through awardXp, down is relative and
        // locked, and the staff log commits with it.
        const { xp: newXp, level: newLevel } = await db.transaction(async (trx) => {
            const result = await staffSetXpWithin(trx, target.id, skill.id, mode === 'setLevel' ? 'setLevel' : 'add', value);
            await logStaffAction(playerId, target.id, 'grant_xp', { skill: skill.name, mode: mode === 'setLevel' ? 'setLevel' : 'add', value, xp: result.xp, level: result.level }, trx);
            return result;
        });
        logger.info(`${staff.username} set ${target.username}'s ${skill.name} to ${newXp} xp (level ${newLevel})`);
        res.json({
            success: true,
            message: `${target.username}'s ${skill.name} is now level ${newLevel} (${newXp.toLocaleString()} xp).`,
        });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Grant or revoke currency. One endpoint for both, because they are the same
// decision with a different unit, and two near-identical endpoints would drift.
//
// A negative amount revokes. Neither balance may go below zero, so a revoke
// larger than the balance is refused rather than clamped: silently taking less
// than asked is worse than saying it cannot be done.
router.post('/grant-currency', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId;
    const { targetId, currency, amount } = req.body as { targetId: number; currency: string; amount: unknown };
    try {
        const staff = await db('players').where({ id: playerId }).first();
        if (!staff?.is_admin) { res.status(403).json({ error: 'No permission.' }); return; }

        if (currency !== 'gold' && currency !== 'talers') {
            res.status(400).json({ error: 'Currency must be gold or talers.' });
            return;
        }

        const value = Math.floor(Number(amount));
        if (!Number.isFinite(value) || value === 0) {
            res.status(400).json({ error: 'Amount must be a non-zero whole number.' });
            return;
        }

        const target = await db('players').where({ id: targetId }).first();
        if (!target) { res.status(404).json({ error: 'Player not found.' }); return; }

        const label = currency === 'gold' ? 'gold' : 'Talers';
        const verb = value > 0 ? 'granted' : 'revoked';
        let balance: number;

        if (currency === 'gold') {
            if (value > 0) {
                balance = await creditGold({
                    playerId: targetId, amount: value,
                    reason: 'admin_grant', refType: 'admin', refId: playerId,
                });
            } else {
                const result = await debitGold({
                    playerId: targetId, amount: -value,
                    reason: 'admin_grant', refType: 'admin', refId: playerId,
                });
                if (!result.ok) {
                    res.status(400).json({ error: `${target.username} only has ${result.balance.toLocaleString()} gold.` });
                    return;
                }
                balance = result.balance;
            }
        } else {
            const result = await adminAdjustTalers({
                playerId: targetId, amount: value,
                reason: `admin_grant by ${staff.username}`,
            });
            if (!result.ok) {
                res.status(400).json({ error: `${target.username} only has ${result.balance.toLocaleString()} Talers.` });
                return;
            }
            balance = result.balance;
        }

        await logStaffAction(staff.id, target.id, value > 0 ? 'grant_currency' : 'take_currency', { currency, amount: value, balance });
        logger.info(`${staff.username} ${verb} ${Math.abs(value)} ${label} ${value > 0 ? 'to' : 'from'} ${target.username}`);
        res.json({
            success: true,
            message: `${verb} ${Math.abs(value).toLocaleString()} ${label} ${value > 0 ? 'to' : 'from'} ${target.username}. They now have ${balance.toLocaleString()}.`,
        });
    } catch (err) {
        logger.error(`Grant currency error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

function formatDuration(minutes: number): string {
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`
    const hours = Math.floor(minutes / 60)
    const remaining = minutes % 60
    if (remaining === 0) return `${hours} hour${hours === 1 ? '' : 's'}`
    return `${hours} hour${hours === 1 ? '' : 's'} and ${remaining} minute${remaining === 1 ? '' : 's'}`
}

function formatHours(hours: number): string {
    if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'}`
    const days = Math.floor(hours / 24)
    const remaining = hours % 24
    if (remaining === 0) return `${days} day${days === 1 ? '' : 's'}`
    return `${days} day${days === 1 ? '' : 's'} and ${remaining} hour${remaining === 1 ? '' : 's'}`
}

// Mute a player
router.post('/mute', requireAuth, async (req: AuthRequest, res: Response) => {
    const staffId = req.player!.playerId;
    const { targetId, type, reason, durationHours } = req.body;
    try {
        if (!await hasPermission(staffId, 'can_moderate_chat')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }

        const target = await db('players').where({ id: targetId }).first();
        if (!target) {
            res.status(404).json({ error: 'Player not found.' });
            return;
        }

        const staff = await db('players').where({ id: staffId }).first();
        const now = new Date();
        const expiresAt = durationHours
            ? new Date(now.getTime() + durationHours * 60 * 1000) // minutes
            : null;

        await db('mutes').insert({
            player_id: targetId,
            issued_by: staffId,
            type,
            reason: reason?.trim() || null,
            expires_at: expiresAt,
            is_active: true,
        });

        if (type === 'chat') {
            await db('players').where({ id: targetId }).update({
                is_chat_muted: true,
                chat_muted_until: expiresAt,
            });
            pushToPlayer(targetId, 'chat_muted', {
                message: durationHours
                    ? `You have been muted in chat for ${formatDuration(durationHours)}. Reason: ${reason || 'No reason given.'}`
                    : `You have been permanently muted in chat. Reason: ${reason || 'No reason given.'}`,
            });
        } else if (type === 'forum') {
            await db('players').where({ id: targetId }).update({
                is_forum_banned: true,
                forum_banned_until: expiresAt,
            });
            pushToPlayer(targetId, 'chat_muted', {
                message: durationHours
                    ? `You have been banned from the forum for ${formatDuration(durationHours)}. Reason: ${reason || 'No reason given.'}`
                    : `You have been permanently banned from the forum. Reason: ${reason || 'No reason given.'}`,
            });
        }

        await sendSystemMessage(
            targetId,
            `Account ${type === 'chat' ? 'Chat Mute' : 'Forum Ban'}`,
            `Your account has received a ${type === 'chat' ? 'chat mute' : 'forum ban'}.\n\nReason: ${reason || 'No reason given.'}\n\nDuration: ${durationHours ? formatDuration(durationHours) : 'Permanent'}`
        );

        await logStaffAction(staff.id, target.id, type === 'chat' ? 'chat_mute' : 'forum_ban', { hours: durationHours ?? null, reason: reason ?? null });
        logger.info(`${staff.username} muted ${target.username} (${type}, ${formatDuration(durationHours)} || 'permanent'}h): ${reason}`);
        res.json({ success: true });
    } catch (err) {
        logger.error(`Mute error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Ban a player
router.post('/ban', requireAuth, async (req: AuthRequest, res: Response) => {
    const staffId = req.player!.playerId;
    const { targetId, reason, durationHours } = req.body;
    try {
        const staff = await db('players').where({ id: staffId }).first();
        if (!staff.is_admin && !await hasPermission(staffId, 'can_ban')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }

        const target = await db('players').where({ id: targetId }).first();
        if (!target) {
            res.status(404).json({ error: 'Player not found.' });
            return;
        }

        if (target.is_admin) {
            res.status(403).json({ error: 'Cannot ban an admin.' });
            return;
        }

        const now = new Date();
        const bannedUntil = durationHours
            ? new Date(now.getTime() + durationHours * 60 * 60 * 1000)
            : null;

        await db('players').where({ id: targetId }).update({
            is_banned: !durationHours,
            banned_until: bannedUntil,
            ban_reason: reason?.trim() || null,
        });

        // Ends every session and drops every socket, now (audit H1). The
        // force_logout emit below stays for its message, but it is no longer
        // what enforces the ban: it only ever reached a client that chose to
        // honour it.
        await endSessions(targetId, db, { disconnect: true });

        await db('mutes').insert({
            player_id: targetId,
            issued_by: staffId,
            type: 'account',
            reason: reason?.trim() || null,
            expires_at: bannedUntil,
            is_active: true,
        });

        // Disconnect the player
        pushToPlayer(targetId, 'force_logout', {
            message: durationHours
                ? `You have been banned for ${formatHours(durationHours)}. Reason: ${reason || 'No reason given.'}`
                : `You have been permanently banned. Reason: ${reason || 'No reason given.'}`,
        });

        await logStaffAction(staff.id, target.id, 'ban', { hours: durationHours ?? null, reason: reason ?? null });
        logger.info(`${staff.username} banned ${target.username} (${formatHours(durationHours) || 'permanent'}h): ${reason}`);
        res.json({ success: true });
    } catch (err) {
        logger.error(`Ban error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// A player's picture (services/avatars.ts). `action`: 'clear' removes it,
// 'block' removes it and stops them choosing another, 'unblock' lets them
// again. Chat moderators can do it: a picture is public, like a chat line.
router.post('/avatar', requireAuth, async (req: AuthRequest, res: Response) => {
    const staffId = req.player!.playerId;
    const targetId = Math.floor(Number(req.body?.targetId));
    const action = String(req.body?.action ?? '');
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    try {
        if (!await hasPermission(staffId, 'can_moderate_chat')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }
        if (!Number.isFinite(targetId) || targetId <= 0 || !['clear', 'block', 'unblock'].includes(action)) {
            res.status(400).json({ error: 'Bad request.' });
            return;
        }
        const target = await db('players').where({ id: targetId }).select('username').first();
        if (!target) {
            res.status(404).json({ error: 'Player not found.' });
            return;
        }

        if (action === 'unblock') {
            await db('players').where({ id: targetId }).update({ avatar_blocked: false });
        } else {
            const result = await clearAvatar(targetId, action === 'block' ? { block: true } : {});
            if (!result.ok) {
                res.status(500).json({ error: result.error });
                return;
            }
            await sendSystemMessage(
                targetId,
                'Your Picture Was Removed',
                `A member of staff removed your picture.\n\nReason: ${reason || 'No reason given.'}`
                + (action === 'block' ? '\n\nYou cannot choose a new one for now.' : '\n\nYou may choose another in Settings.'),
            );
        }

        const staff = await db('players').where({ id: staffId }).select('username').first();
        await logStaffAction(staffId, Number(targetId), `avatar_${action}`, { reason: reason ?? null });
        logger.info(`${staff?.username} avatar ${action} on ${target.username}: ${reason || 'no reason'}`);
        res.json({ success: true });
    } catch (err) {
        logger.error(`Admin avatar error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Unban/unmute a player
router.post('/unban', requireAuth, async (req: AuthRequest, res: Response) => {
    const staffId = req.player!.playerId;
    const { targetId, type } = req.body; // type: chat, forum, account
    try {
        const staff = await db('players').where({ id: staffId }).first();
        if (!staff.is_admin && !await hasPermission(staffId, 'can_ban')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }

        await db('mutes').where({ player_id: targetId, type, is_active: true }).update({ is_active: false });

        if (type === 'chat') {
            await db('players').where({ id: targetId }).update({ is_chat_muted: false, chat_muted_until: null });
        } else if (type === 'forum') {
            await db('players').where({ id: targetId }).update({ is_forum_banned: false, forum_banned_until: null });
        } else if (type === 'account') {
            await db('players').where({ id: targetId }).update({ is_banned: false, banned_until: null, ban_reason: null });
            // The session check caches the ban for up to thirty seconds.
            forgetSession(targetId);
        }

        await logStaffAction(staff.id, Number(targetId), `lift_${type}`, {});
        logger.info(`${staff.username} unbanned ${targetId} (${type})`);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Restore an account waiting to be deleted (services/accountDeletion.ts), for
// a player who wrote in from the account's own email address. Same permission
// as lifting a ban.
router.post('/restore-account', requireAuth, async (req: AuthRequest, res: Response) => {
    const staffId = req.player!.playerId;
    const targetId = Math.floor(Number(req.body?.targetId));
    try {
        const staff = await db('players').where({ id: staffId }).first('id', 'username', 'is_admin');
        if (!staff?.is_admin && !await hasPermission(staffId, 'can_ban')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }
        if (!Number.isFinite(targetId) || targetId <= 0) {
            res.status(400).json({ error: 'Bad request.' });
            return;
        }
        const result = await restoreAccount(targetId);
        if (!result.ok) {
            res.status(failureStatus(result.error)).json({ error: result.error });
            return;
        }
        await logStaffAction(staffId, targetId, 'restore_account', {});
        logger.info(`${staff.username} restored account ${targetId} from deletion`);
        res.json({ success: true });
    } catch (err) {
        logger.error(`restore-account error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Put a player's last name change back (services/nameChange.ts), for a name
// that should not have passed or a player passing for someone else.
router.post('/name-revert', requireAuth, async (req: AuthRequest, res: Response) => {
    const staffId = req.player!.playerId;
    const targetId = Math.floor(Number(req.body?.targetId));
    try {
        if (!await hasPermission(staffId, 'can_moderate_chat')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }
        if (!Number.isFinite(targetId) || targetId <= 0) {
            res.status(400).json({ error: 'Bad request.' });
            return;
        }
        const result = await revertNameChange(staffId, targetId);
        if (!result.ok) {
            res.status(failureStatus(result.error)).json({ error: result.error });
            return;
        }
        await logStaffAction(staffId, targetId, 'name_revert', { name: result.name });
        res.json({ success: true, name: result.name });
    } catch (err) {
        logger.error(`name-revert error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Update mod permissions
router.post('/mod-permissions', requireAuth, async (req: AuthRequest, res: Response) => {
    const staffId = req.player!.playerId;
    const { targetId, permissions } = req.body;
    try {
        const staff = await db('players').where({ id: staffId }).first();
        if (!staff.is_admin) {
            res.status(403).json({ error: 'Admins only.' });
            return;
        }

        const target = await db('players').where({ id: targetId }).first();
        if (!target) {
            res.status(404).json({ error: 'Player not found.' });
            return;
        }

        // Only the permission columns, each a true or false: the body used to be
        // spread into the row as sent.
        const given = (permissions && typeof permissions === 'object' ? permissions : {}) as Record<string, unknown>;
        const chosen = Object.fromEntries(STAFF_PERMISSIONS.map(k => [k, given[k] === true]));
        // Set is_mod if any permissions are granted
        const anyPermission = Object.values(chosen).some(v => v === true);
        await db('players').where({ id: targetId }).update({ is_mod: anyPermission });

        await db('mod_permissions')
            .insert({ player_id: targetId, ...chosen })
            .onConflict(['player_id'])
            .merge();

        await logStaffAction(staff.id, target.id, 'mod_permissions', chosen);
        logger.info(`${staff.username} updated mod permissions for ${target.username}`);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// Send system message to player
router.post('/message', requireAuth, async (req: AuthRequest, res: Response) => {
    const staffId = req.player!.playerId;
    const { targetId, subject, body } = req.body;
    try {
        if (!await hasPermission(staffId, 'can_send_messages')) {
            res.status(403).json({ error: 'No permission.' });
            return;
        }

        await sendSystemMessage(targetId, subject, body);
        await logStaffAction(staffId, Number(targetId) || null, 'message', { subject: String(subject ?? '').slice(0, 200) });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

// ── The language filter's flags (services/wordFilter.ts) ─────────────────────
// Slurs the filter stopped, for staff who moderate chat. Reviewing one only
// marks it seen: what happens to the player is staff judgement (Nathan, 2026-11-07).

router.get('/filter-flags', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        if (!await hasPermission(req.player!.playerId, 'can_moderate_chat')) { res.status(403).json({ error: 'No permission.' }); return; }
        const flags = await db('filter_flags as f').join('players as p', 'p.id', 'f.player_id')
            .whereNull('f.reviewed_at').orderBy('f.created_at', 'desc').limit(50)
            .select('f.id', 'f.player_id', 'p.username', 'f.place', 'f.text', 'f.matched', 'f.created_at');
        res.json({ flags });
    } catch (err) {
        logger.error(`Filter flags error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Players the filter warned often this week (filter_warnings), most first.
router.get('/filter-warnings/repeat', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        if (!await hasPermission(req.player!.playerId, 'can_moderate_chat')) { res.status(403).json({ error: 'No permission.' }); return; }
        const weekAgo = new Date(Date.now() - 7 * 86400_000);
        const rows = await db('filter_warnings as w').join('players as p', 'p.id', 'w.player_id')
            .where('w.created_at', '>=', weekAgo)
            .groupBy('w.player_id', 'p.username')
            .havingRaw('count(*) >= ?', [REPEAT_WARNINGS_PER_WEEK])
            .orderByRaw('count(*) desc').limit(50)
            .select<{ player_id: number; username: string; n: string; last_at: string }[]>('w.player_id', 'p.username', db.raw('count(*) as n'), db.raw('max(w.created_at) as last_at'));
        res.json({ threshold: REPEAT_WARNINGS_PER_WEEK, players: rows.map(r => ({ playerId: r.player_id, username: r.username, count: Number(r.n), lastAt: r.last_at })) });
    } catch (err) {
        logger.error(`Filter warnings error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/filter-flags/:id/review', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const staffId = req.player!.playerId;
        if (!await hasPermission(staffId, 'can_moderate_chat')) { res.status(403).json({ error: 'No permission.' }); return; }
        const id = Math.floor(Number(req.params.id));
        const [flag] = await db('filter_flags').where({ id }).whereNull('reviewed_at').update({ reviewed_at: db.fn.now(), reviewed_by: staffId }).returning('player_id');
        if (flag) await logStaffAction(staffId, Number(flag.player_id), 'review_slur_flag', { flagId: id });
        res.json({ success: true });
    } catch (err) {
        logger.error(`Filter flag review error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;