import { Router, Request, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth';
import db from '../db';
import { logger } from '../lib/logger';
import { clearCountdown, liveCountdown, setCountdown } from '../services/countdown';

// The countdown bar (services/countdown.ts). Reading it is public, so the
// home page could show it too; setting it is for admins.
const router = Router();

router.get('/', async (_req: Request, res: Response) => {
    try {
        res.json({ countdown: await liveCountdown() });
    } catch (err) {
        logger.error(`Countdown read error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

async function isAdmin(id: number): Promise<boolean> {
    return !!(await db('players').where({ id }).first('is_admin'))?.is_admin;
}

router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const staffId = req.player!.playerId;
        if (!(await isAdmin(staffId))) { res.status(403).json({ error: 'Admins only.' }); return; }
        const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
        const endsAt = new Date(String(req.body?.endsAt ?? ''));
        const showMinutes = Math.floor(Number(req.body?.showMinutes ?? 60));
        if (!message || message.length > 120) { res.status(400).json({ error: 'Write what is coming, up to 120 letters.' }); return; }
        if (!Number.isFinite(endsAt.getTime()) || endsAt.getTime() <= Date.now()) { res.status(400).json({ error: 'Choose a moment in the future.' }); return; }
        if (!Number.isFinite(showMinutes) || showMinutes < 1 || showMinutes > 7 * 24 * 60) { res.status(400).json({ error: 'Show it for 1 minute to 7 days.' }); return; }
        const countdown = await setCountdown(staffId, message, endsAt, showMinutes);
        logger.info(`[countdown] staff ${staffId} set "${message}" for ${endsAt.toISOString()}`);
        res.json({ countdown });
    } catch (err) {
        logger.error(`Countdown set error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/clear', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        if (!(await isAdmin(req.player!.playerId))) { res.status(403).json({ error: 'Admins only.' }); return; }
        await clearCountdown();
        res.json({ success: true });
    } catch (err) {
        logger.error(`Countdown clear error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
