import { Router, Response } from 'express';
import db from '../db';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { hasPermission } from '../lib/staffPermissions';
import { logger } from '../lib/logger';
import { pushToPlayer, realtimeServer } from '../lib/realtime';
import { logStaffAction, staffActions } from '../services/staffLog';
import { notesFor, addNote, deleteNote, NOTE_MAX } from '../services/staffNotes';
import { openAlerts, handleAlert } from '../services/staffAlerts';
import { reportsList, closeReport } from '../services/reports';
import { setTradeHold } from '../services/tradeHold';
import { censusRisers, holdersOf, removeItems, takeCensus } from '../services/itemCensus';
import { healthReport } from '../services/serverHealth';
import { setStaffOnly, staffOnlyMode, guestCapSetting, setGuestCap, GUEST_CAP_RANGE } from '../services/serverFlags';
import { MAX_ACTIVE_GUESTS } from '../services/guest';
import { sendSystemMessage } from './messages';

/**
 * Admin > Staff, and the staff section of a player's page (Nathan,
 * 2026-11-30): alerts, the staff log, notes, reports, trade holds, item
 * removal, the item census, server health, and staff-only mode. Every change
 * here is also in the staff log (logMutations in index.ts, and explicit rows
 * with the target where it matters).
 */

const router = Router();

type Gate = 'staff' | 'admin' | 'can_view_players' | 'can_ban' | 'can_investigate' | 'reports';

async function allowed(staffId: number, gate: Gate): Promise<boolean> {
    const me = await db('players').where({ id: staffId }).first('is_admin', 'is_mod');
    if (!me) return false;
    if (me.is_admin) return true;
    if (gate === 'admin' || !me.is_mod) return false;
    if (gate === 'staff') return true;
    if (gate === 'reports') return (await hasPermission(staffId, 'can_moderate_chat')) || hasPermission(staffId, 'can_investigate');
    return hasPermission(staffId, gate);
}

function guarded(gate: Gate, handler: (staffId: number, req: AuthRequest, res: Response) => Promise<void>) {
    return async (req: AuthRequest, res: Response) => {
        try {
            const staffId = req.player!.playerId;
            if (!(await allowed(staffId, gate))) { res.status(403).json({ error: 'No permission.' }); return; }
            await handler(staffId, req, res);
        } catch (err) {
            logger.error(`Admin staff route error (${req.path}): ${err}`);
            res.status(500).json({ error: 'Server error' });
        }
    };
}

const whole = (v: unknown) => { const n = Math.floor(Number(Array.isArray(v) ? v[0] : v)); return Number.isFinite(n) && n > 0 ? n : null; };

// ── Alerts ───────────────────────────────────────────────────────────────────
router.get('/alerts', requireAuth, guarded('staff', async (_s, req, res) => {
    res.json({ alerts: await openAlerts({ includeHandled: req.query.all === '1' }) });
}));
router.post('/alerts/:id/handled', requireAuth, guarded('staff', async (staffId, req, res) => {
    const id = whole(req.params.id);
    if (!id) { res.status(400).json({ error: 'Which alert?' }); return; }
    res.json({ success: await handleAlert(id, staffId) });
}));

// ── The staff log ────────────────────────────────────────────────────────────
router.get('/log', requireAuth, guarded('admin', async (_s, req, res) => {
    res.json({ actions: await staffActions({ before: whole(req.query.before) ?? undefined, staffId: whole(req.query.staff) ?? undefined, limit: 100 }) });
}));

// ── One player: notes, their staff log, reports about them, trade hold ──────
router.get('/player/:id', requireAuth, guarded('can_view_players', async (_s, req, res) => {
    const id = whole(req.params.id);
    if (!id) { res.status(400).json({ error: 'Which player?' }); return; }
    const p = await db('players').where({ id }).first('id', 'username', 'trade_hold_at', 'trade_hold_reason');
    if (!p) { res.status(404).json({ error: 'Player not found.' }); return; }
    const [notes, log, reports] = await Promise.all([notesFor(id), staffActions({ targetId: id, limit: 50 }), reportsList({ targetId: id, limit: 50 })]);
    res.json({ tradeHold: p.trade_hold_at ? { since: p.trade_hold_at, reason: p.trade_hold_reason } : null, notes, log, reports, noteMax: NOTE_MAX });
}));

router.post('/notes', requireAuth, guarded('can_view_players', async (staffId, req, res) => {
    const id = whole(req.body?.playerId);
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
    if (!id || !note) { res.status(400).json({ error: 'Write a note.' }); return; }
    await addNote(id, staffId, note);
    res.json({ success: true });
}));
router.post('/notes/:id/delete', requireAuth, guarded('can_view_players', async (staffId, req, res) => {
    const id = whole(req.params.id);
    if (!id) { res.status(400).json({ error: 'Which note?' }); return; }
    const playerId = await deleteNote(id);
    if (playerId) await logStaffAction(staffId, playerId, 'delete_note', { noteId: id });
    res.json({ success: !!playerId });
}));

// ── Reports ──────────────────────────────────────────────────────────────────
router.get('/reports', requireAuth, guarded('reports', async (_s, req, res) => {
    res.json({ reports: await reportsList({ status: req.query.status === 'closed' ? 'closed' : 'open' }) });
}));
router.post('/reports/:id/close', requireAuth, guarded('reports', async (staffId, req, res) => {
    const id = whole(req.params.id);
    if (!id) { res.status(400).json({ error: 'Which report?' }); return; }
    res.json({ success: await closeReport(staffId, id, String(req.body?.outcome ?? '')) });
}));

// ── Trade hold ───────────────────────────────────────────────────────────────
router.post('/trade-hold', requireAuth, guarded('can_ban', async (staffId, req, res) => {
    const id = whole(req.body?.playerId);
    if (!id) { res.status(400).json({ error: 'Which player?' }); return; }
    const on = req.body?.on === true;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    await setTradeHold(id, on, reason || null);
    await logStaffAction(staffId, id, on ? 'trade_hold' : 'lift_trade_hold', { reason: reason || null });
    if (on) {
        // Any trade window open now closes; the gate refuses the rest.
        await db('trades').where(q => q.where({ player1_id: id }).orWhere({ player2_id: id }))
            .whereIn('status', ['pending', 'active']).update({ status: 'cancelled' });
        pushToPlayer(id, 'trade_cancelled', { reason: 'The trade was cancelled.' });
    }
    res.json({ success: true });
}));

// ── Items: who holds one, take some back, the census ─────────────────────────
router.get('/census', requireAuth, guarded('can_investigate', async (_s, _req, res) => {
    res.json(await censusRisers());
}));
router.post('/census/now', requireAuth, guarded('admin', async (_s, _req, res) => {
    res.json({ taken: await takeCensus() });
}));
router.get('/items/:id/holders', requireAuth, guarded('can_investigate', async (_s, req, res) => {
    const id = whole(req.params.id);
    if (!id) { res.status(400).json({ error: 'Which item?' }); return; }
    const item = await db('items').where({ id }).first('id', 'name', 'value');
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }
    res.json({ item, holders: await holdersOf(id) });
}));
router.post('/remove-items', requireAuth, guarded('admin', async (staffId, req, res) => {
    const playerId = whole(req.body?.playerId);
    const itemId = whole(req.body?.itemId);
    const quantity = whole(req.body?.quantity);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!playerId || !itemId || !quantity) { res.status(400).json({ error: 'Choose a player, an item, and how many.' }); return; }
    if (!reason) { res.status(400).json({ error: 'Say why: it goes in the staff log.' }); return; }
    const item = await db('items').where({ id: itemId }).first('name');
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }
    const result = await removeItems(staffId, playerId, itemId, quantity, reason);
    if (result.removed > 0 && req.body?.tellThem === true) {
        await sendSystemMessage(playerId, 'Items Taken Back',
            `A member of staff took back ${result.removed.toLocaleString()} ${item.name} from your account.\n\nReason: ${reason}`);
    }
    res.json({ ...result, message: result.removed > 0
        ? `Took ${result.removed.toLocaleString()} ${item.name} (${result.fromPack} from the pack, ${result.fromStorage} from storage).`
        : `They hold no ${item.name} in their pack or storage.` });
}));

// ── Health and staff-only mode ───────────────────────────────────────────────
router.get('/health', requireAuth, guarded('admin', async (_s, _req, res) => {
    res.json(await healthReport());
}));
router.get('/staff-only', requireAuth, guarded('admin', async (_s, _req, res) => {
    const guests = await db('players').where({ is_guest: true }).where('guest_expires_at', '>', new Date()).count<{ n: string }[]>('* as n');
    res.json({ ...staffOnlyMode(), guestCap: guestCapSetting() ?? MAX_ACTIVE_GUESTS, guestCapDefault: MAX_ACTIVE_GUESTS, guestsNow: Number(guests[0].n), guestCapRange: GUEST_CAP_RANGE });
}));

// How many guest trials may run at once (services/serverFlags.ts). null puts the code's default back.
router.post('/guest-cap', requireAuth, guarded('admin', async (staffId, req, res) => {
    const raw = req.body?.cap;
    const cap = raw === null ? null : Math.floor(Number(raw));
    if (cap !== null && !Number.isFinite(cap)) { res.status(400).json({ error: 'Give a number.' }); return; }
    const set = await setGuestCap(staffId, cap);
    await logStaffAction(staffId, null, 'guest_cap', { cap: set ?? MAX_ACTIVE_GUESTS });
    res.json({ guestCap: set ?? MAX_ACTIVE_GUESTS });
}));
router.post('/staff-only', requireAuth, guarded('admin', async (staffId, req, res) => {
    const on = req.body?.on === true;
    const state = await setStaffOnly(staffId, on, typeof req.body?.message === 'string' ? req.body.message : undefined);
    if (on) {
        // Everyone connected who is not staff is told, then let go.
        const staffIds = new Set((await db('players').where('is_admin', true).orWhere('is_mod', true).select('id')).map((p: any) => p.id));
        const sockets = await realtimeServer()?.fetchSockets() ?? [];
        for (const s of sockets) {
            const id = s.data?.playerId;
            if (!id || staffIds.has(id)) continue;
            s.emit('staff_only', { message: state.message });
            s.disconnect();
        }
    }
    await logStaffAction(staffId, null, on ? 'staff_only_on' : 'staff_only_off', { message: state.message });
    res.json(state);
}));

export default router;
