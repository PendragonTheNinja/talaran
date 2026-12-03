import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { addIgnore, listIgnores, removeIgnore } from '../services/ignores';
import { logger } from '../lib/logger';

// The ignore list (services/ignores.ts): Settings > Chat lists it, a player's
// profile adds and removes one.
const router = Router();

router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        res.json({ ignored: await listIgnores(req.player!.playerId) });
    } catch (err) {
        logger.error(`Ignore list error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const id = Math.floor(Number(req.body?.playerId));
        const username = typeof req.body?.username === 'string' ? req.body.username : undefined;
        if (!(Number.isFinite(id) && id > 0) && !username?.trim()) { res.status(400).json({ error: 'Whom?' }); return; }
        const r = await addIgnore(req.player!.playerId, { id: Number.isFinite(id) && id > 0 ? id : undefined, username });
        if (!r.ok) { res.status(400).json({ error: r.error }); return; }
        res.json({ ok: true, player: r.player });
    } catch (err) {
        logger.error(`Ignore add error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.delete('/:id', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const id = Math.floor(Number(req.params.id));
        if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ error: 'Whom?' }); return; }
        await removeIgnore(req.player!.playerId, id);
        res.json({ ok: true });
    } catch (err) {
        logger.error(`Ignore remove error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
