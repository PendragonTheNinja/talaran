import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { blockGuests } from '../lib/trust';
import { fileReport, REPORT_REASONS } from '../services/reports';
import { logger } from '../lib/logger';

// Reporting a player (services/reports.ts). Real accounts only: a guest is
// gone in a day and could flood the queue.
const router = Router();

router.get('/reasons', (_req, res: Response) => {
    res.json({ reasons: Object.entries(REPORT_REASONS).map(([key, label]) => ({ key, label })) });
});

router.post('/', requireAuth, blockGuests, async (req: AuthRequest, res: Response) => {
    try {
        const targetId = Math.floor(Number(req.body?.targetId));
        if (!Number.isFinite(targetId) || targetId <= 0) { res.status(400).json({ error: 'Which player?' }); return; }
        const result = await fileReport(req.player!.playerId, targetId, String(req.body?.reason ?? ''), String(req.body?.note ?? ''));
        if (!result.ok) { res.status(result.status).json({ error: result.error }); return; }
        res.json({ success: true, message: result.message });
    } catch (err) {
        logger.error(`Report route error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
