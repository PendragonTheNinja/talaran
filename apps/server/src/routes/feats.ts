import { Router, Request, Response } from 'express';
import db from '../db';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { logger } from '../lib/logger';
import { listFeats, wearTitle, wearBadge } from '../services/feats';
import { failureStatus } from '../lib/serviceResult';
import { setShowcase, showcaseChoices } from '../services/showcase';

const router = Router();

/**
 * GET /api/feats - the panel.
 *
 * Evaluates on the way through, so opening the panel is itself a checkpoint.
 * A player who has been away for a week sees everything they earned while the
 * evaluator was not looking.
 */
router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        res.json(await listFeats(req.player!.playerId));
    } catch (err) {
        logger.error(`List feats error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

/**
 * GET /api/feats/badges - what each badge is, for the hover on a badge worn in
 * chat, the location list, the forum and profiles (client lib/badges.ts).
 *
 * Public, with no login: badges show on pages a logged-out visitor can read,
 * and answering those with a 401 would send them home (CLAUDE.md §7). Hidden
 * feats are left out, so nothing here gives one away.
 */
router.get('/badges', async (_req: Request, res: Response) => {
    try {
        // Supporter badges and Alpha Pioneer (criterion 'granted') are hidden
        // feats (they never sit on the Feats panel's list of things to earn),
        // but they are worn in the open, so what they are is no secret; without
        // them their hover said only "A feat badge" (Nathan, 2026-11-30).
        const rows = await db('feats')
            .whereNotNull('badge_key').where({ is_active: true })
            .where(q => q.where({ is_hidden: false }).orWhereIn('criterion_kind', ['supporter', 'granted']))
            .select('badge_key as key', 'name', 'title', 'description');
        res.set('Cache-Control', 'public, max-age=300');
        res.json({ badges: rows });
    } catch (err) {
        logger.error(`Badge list error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

/** POST /api/feats/title - wear one, or pass null to wear none. */
router.post('/title', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const raw = req.body?.title;
        const title = raw === null || raw === '' ? null : String(raw);

        const result = await wearTitle(req.player!.playerId, title);
        if (!result.ok) return res.status(failureStatus(result.error)).json({ error: result.error });

        res.json({ success: true, wornTitle: title });
    } catch (err) {
        logger.error(`Wear title error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

/** POST /api/feats/badge - wear one, or pass null to wear none. */
router.post('/badge', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const raw = req.body?.badge;
        const badge = raw === null || raw === '' ? null : String(raw);

        const result = await wearBadge(req.player!.playerId, badge);
        if (!result.ok) return res.status(failureStatus(result.error)).json({ error: result.error });

        res.json({ success: true, wornBadge: badge });
    } catch (err) {
        logger.error(`Wear badge error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

/** GET /api/feats/showcase - what may go in the profile showcase, and what is in it. */
router.get('/showcase', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        res.json(await showcaseChoices(req.player!.playerId));
    } catch (err) {
        logger.error(`Showcase choices error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

/** POST /api/feats/showcase - { kind: 'badges' | 'pets', keys: [...] }, up to six, in order. */
router.post('/showcase', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        const result = await setShowcase(req.player!.playerId, req.body?.kind, req.body?.keys);
        if (!result.ok) return res.status(failureStatus(result.error)).json({ error: result.error });
        res.json({ success: true });
    } catch (err) {
        logger.error(`Set showcase error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
