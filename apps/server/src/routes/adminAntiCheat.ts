import { Router, Response } from 'express';
import db from '../db';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { hasPermission } from '../lib/staffPermissions';
import { logger } from '../lib/logger';
import {
    linksFor, possibleMultis, householdOf, joinHousehold, leaveHousehold, setHouseholdLimit, LINK_STRENGTH, DEVICE_ACCOUNT_LIMIT,
} from '../services/accountLinks';
import { behaviourSummaries, watchList, WATCH_DAYS, FLAG_RULES } from '../services/watchList';
import { botCheckProgress } from '../services/botCheck';

/**
 * Staff's anti-cheat views (docs/anti-cheat-plan.md; Nathan, 2026-11-30),
 * under /api/admin/anticheat, for admins and moderators with can_investigate.
 * They read addresses and devices, so every request is logged by who asked.
 * Nothing here punishes anyone: bans stay in the Players tab, by hand.
 */

const router = Router();

async function investigator(req: AuthRequest, res: Response): Promise<number | null> {
    const staffId = req.player!.playerId;
    if (!(await hasPermission(staffId, 'can_investigate'))) {
        res.status(403).json({ error: 'No permission.' });
        return null;
    }
    return staffId;
}

const idParam = (v: unknown) => {
    const n = Math.floor(Number(Array.isArray(v) ? v[0] : v));
    return Number.isFinite(n) && n > 0 ? n : null;
};

// One account: where it connects from, who it is linked to, how it behaves.
router.get('/player/:id', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const staffId = await investigator(req, res);
        if (!staffId) return;
        const id = idParam(req.params.id);
        if (!id) { res.status(400).json({ error: 'Which player?' }); return; }
        const player = await db('players').where({ id }).first('id', 'username', 'total_seconds_played', 'bot_check_pinned');
        if (!player) { res.status(404).json({ error: 'Player not found.' }); return; }
        const [connections, links, household, summaries] = await Promise.all([
            db('player_connections').where({ player_id: id }).orderBy('last_seen', 'desc').limit(60)
                .select('device_id', 'ip', 'ip_prefix', 'country', 'asn', 'user_agent', 'registered_here', 'times', 'first_seen', 'last_seen'),
            linksFor(id),
            householdOf(id),
            behaviourSummaries(id),
        ]);
        logger.info(`[anticheat] staff ${staffId} viewed player ${id}`);
        res.json({
            player: { id: player.id, username: player.username },
            botCheck: { ...botCheckProgress(player.total_seconds_played, player.bot_check_pinned === true), pinned: player.bot_check_pinned === true },
            connections, links, household,
            behaviour: summaries.get(id) ?? null,
            linkStrength: LINK_STRENGTH,
            watchDays: WATCH_DAYS,
        });
    } catch (err) {
        logger.error(`Anti-cheat player view error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Every group of linked accounts, strongest first.
router.get('/multis', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const staffId = await investigator(req, res);
        if (!staffId) return;
        res.json({ groups: await possibleMultis(), deviceLimit: DEVICE_ACCOUNT_LIMIT });
    } catch (err) {
        logger.error(`Anti-cheat multis error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Every account with a flag this week.
router.get('/watch', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const staffId = await investigator(req, res);
        if (!staffId) return;
        res.json({ players: await watchList(), days: WATCH_DAYS, rules: FLAG_RULES });
    } catch (err) {
        logger.error(`Anti-cheat watch list error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Two accounts are one home: they stop being grouped as multis, and their
// devices may hold the household's own number of accounts.
router.post('/household', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const staffId = await investigator(req, res);
        if (!staffId) return;
        const a = idParam(req.body?.playerId);
        const b = idParam(req.body?.otherId);
        if (!a || !b || a === b) { res.status(400).json({ error: 'Choose two different accounts.' }); return; }
        const found = await db('players').whereIn('id', [a, b]).count<{ n: string }[]>('* as n');
        if (Number(found[0].n) !== 2) { res.status(404).json({ error: 'Player not found.' }); return; }
        const household = await joinHousehold(staffId, a, b, typeof req.body?.note === 'string' ? req.body.note : '');
        logger.info(`[anticheat] staff ${staffId} put players ${a} and ${b} in household ${household.id}`);
        res.json({ household });
    } catch (err) {
        logger.error(`Household join error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/household/leave', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const staffId = await investigator(req, res);
        if (!staffId) return;
        const id = idParam(req.body?.playerId);
        if (!id) { res.status(400).json({ error: 'Which player?' }); return; }
        await leaveHousehold(id);
        logger.info(`[anticheat] staff ${staffId} took player ${id} out of their household`);
        res.json({ success: true });
    } catch (err) {
        logger.error(`Household leave error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/household/:id', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const staffId = await investigator(req, res);
        if (!staffId) return;
        const id = idParam(req.params.id);
        if (!id) { res.status(400).json({ error: 'Which household?' }); return; }
        try {
            await setHouseholdLimit(id, req.body?.maxAccounts, typeof req.body?.note === 'string' ? req.body.note : undefined);
        } catch (e) {
            res.status(400).json({ error: (e as Error).message });
            return;
        }
        logger.info(`[anticheat] staff ${staffId} set household ${id} to ${req.body?.maxAccounts} accounts`);
        res.json({ success: true });
    } catch (err) {
        logger.error(`Household limit error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// Hold an account at the base bot-check wait while staff look into it.
router.post('/pin', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const staffId = await investigator(req, res);
        if (!staffId) return;
        const id = idParam(req.body?.playerId);
        if (!id) { res.status(400).json({ error: 'Which player?' }); return; }
        const pinned = req.body?.pinned === true;
        await db('players').where({ id }).update({ bot_check_pinned: pinned });
        logger.info(`[anticheat] staff ${staffId} ${pinned ? 'pinned' : 'unpinned'} player ${id}'s bot check`);
        res.json({ success: true, pinned });
    } catch (err) {
        logger.error(`Bot check pin error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
