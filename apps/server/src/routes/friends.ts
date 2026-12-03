import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { blockGuests } from '../lib/trust';
import { listFriends, requestFriend, acceptFriend, endFriendship, friendStatus } from '../services/friends';
import { logger } from '../lib/logger';

// Friends (services/friends.ts): two-way, by request. Real accounts only:
// a guest is gone in a day.
const router = Router();

function idOf(v: unknown): number | null {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n > 0 ? n : null;
}

router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        res.json({ friends: await listFriends(req.player!.playerId) });
    } catch (err) {
        logger.error(`Friends list error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.get('/status/:id', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const id = idOf(req.params.id);
        if (!id) { res.status(400).json({ error: 'Whom?' }); return; }
        res.json({ status: await friendStatus(req.player!.playerId, id) });
    } catch (err) {
        logger.error(`Friend status error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

/** Ask (by id or name), or accept if they asked first. */
router.post('/request', requireAuth, blockGuests, async (req: AuthRequest, res: Response) => {
    try {
        const id = idOf(req.body?.playerId);
        const username = typeof req.body?.username === 'string' ? req.body.username : undefined;
        if (!id && !username?.trim()) { res.status(400).json({ error: 'Whom?' }); return; }
        const r = await requestFriend(req.player!.playerId, { id: id ?? undefined, username });
        if (!r.ok) { res.status(400).json({ error: r.error }); return; }
        res.json(r);
    } catch (err) {
        logger.error(`Friend request error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/accept', requireAuth, blockGuests, async (req: AuthRequest, res: Response) => {
    try {
        const id = idOf(req.body?.playerId);
        if (!id) { res.status(400).json({ error: 'Whom?' }); return; }
        const r = await acceptFriend(req.player!.playerId, id);
        if (!r.ok) { res.status(400).json({ error: r.error }); return; }
        res.json(r);
    } catch (err) {
        logger.error(`Friend accept error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

/** Decline a request, cancel your own, or remove a friend. */
router.delete('/:id', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const id = idOf(req.params.id);
        if (!id) { res.status(400).json({ error: 'Whom?' }); return; }
        await endFriendship(req.player!.playerId, id);
        res.json({ ok: true });
    } catch (err) {
        logger.error(`Friend remove error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
