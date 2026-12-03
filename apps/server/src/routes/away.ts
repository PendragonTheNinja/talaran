import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { awayNote, dismissAway } from '../services/away';
import { logger } from '../lib/logger';

// While you were away (services/away.ts): the note waiting for a player who
// comes back, and putting it away.
const router = Router();

router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        res.json({ note: await awayNote(req.player!.playerId) });
    } catch (err) {
        logger.error(`Away note error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.delete('/', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        await dismissAway(req.player!.playerId);
        res.json({ ok: true });
    } catch (err) {
        logger.error(`Away dismiss error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
