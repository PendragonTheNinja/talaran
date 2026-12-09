import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { PAGE_TIPS, dismissTip, offerTip, pendingTips, setTipsOn, tipsOn, type TipKey } from '../services/tips';
import { logger } from '../lib/logger';

// One-time tips (services/tips.ts): what waits to be shown, putting one away,
// the on/off switch, and the few moments only the page can see.
const router = Router();

router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const playerId = req.player!.playerId;
        res.json({ on: await tipsOn(playerId), tips: await pendingTips(playerId) });
    } catch (err) {
        logger.error(`Tips error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/seen', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const key = typeof req.body?.key === 'string' ? req.body.key.slice(0, 40) : '';
        if (!key) { res.status(400).json({ error: 'Which tip?' }); return; }
        await dismissTip(req.player!.playerId, key);
        res.json({ ok: true });
    } catch (err) {
        logger.error(`Tip dismiss error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/switch', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        await setTipsOn(req.player!.playerId, req.body?.on !== false);
        res.json({ ok: true });
    } catch (err) {
        logger.error(`Tip switch error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// A moment only the page sees (standing idle): only keys in PAGE_TIPS.
router.post('/offer', requireAuth, async (req: AuthRequest, res: Response) => {
    const key = req.body?.key as TipKey;
    if (!PAGE_TIPS.includes(key)) { res.status(400).json({ error: 'Not a tip the page may ask for.' }); return; }
    await offerTip(req.player!.playerId, key);
    res.json({ ok: true });
});

export default router;
