import { Router, Request, Response } from 'express';
import { logger } from '../lib/logger';
import { listRecords } from '../services/records';

const router = Router();

/**
 * GET /api/records - the hall of records.
 *
 * Server-wide and identical for everyone, so it takes no player argument. Who
 * got somewhere first is not a private fact.
 */
router.get('/', async (_req: Request, res: Response) => {
    try {
        // Public, like the highscores (the Records tab is on the public page
        // too); a private find is already listed as "Someone".
        res.set('Cache-Control', 'public, max-age=60');
        res.json(await listRecords());
    } catch (err) {
        logger.error(`List records error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
