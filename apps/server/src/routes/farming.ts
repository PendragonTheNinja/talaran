import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { botCheckGate } from '../services/botCheck';
import { logger } from '../lib/logger';
import { getFarmState, startEstablish, startUpgrade, startBuildPlot, startTill, startSow, startHarvest, startUproot, startManure, startTend, startHarvestAll, startTillAll, startSowAll } from '../services/farming';
import { failureStatus } from '../lib/serviceResult';

const router = Router();

// Current player's farm (or the build offer if they have no farmstead yet).
router.get('/state', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
        res.json(await getFarmState(req.player!.playerId));
    } catch (err) {
        logger.error(`Farm state error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

// All of these begin a TIMED action; the game tick resolves it.
router.post('/establish', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const r = await startEstablish(req.player!.playerId, req.body?.tier ?? 1);
    if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
    res.json({ message: 'Construction begun', timerSeconds: r.timerSeconds });
});

router.post('/upgrade', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const r = await startUpgrade(req.player!.playerId);
    if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
    res.json({ message: 'Construction begun', timerSeconds: r.timerSeconds });
});

router.post('/build-plot', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const r = await startBuildPlot(req.player!.playerId);
    if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
    res.json({ message: 'Fencing begun', timerSeconds: r.timerSeconds });
});

router.post('/till', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const r = await startTill(req.player!.playerId, req.body.plotId);
    if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
    res.json({ message: 'Tilling', timerSeconds: r.timerSeconds });
});

router.post('/sow', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const { plotId, cropId, seedCount } = req.body;
    const r = await startSow(req.player!.playerId, plotId, cropId, seedCount);
    if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
    res.json({ message: 'Sowing', timerSeconds: r.timerSeconds });
});

router.post('/harvest', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const r = await startHarvest(req.player!.playerId, req.body.plotId);
    if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
    res.json({ message: 'Harvesting', timerSeconds: r.timerSeconds });
});

router.post('/uproot', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    try {
        const r = await startUproot(req.player!.playerId, req.body.plotId);
        if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
        res.json({ message: 'Uprooting', timerSeconds: r.timerSeconds });
    } catch (err: any) {
        if (err?.code === '23505') { res.status(409).json({ error: 'You are already performing an action' }); return; }
        logger.error(`Uproot error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/manure', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const r = await startManure(req.player!.playerId, req.body.plotId);
    if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
    res.json({ message: 'Spreading manure', timerSeconds: r.timerSeconds });
});

router.post('/tend', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const r = await startTend(req.player!.playerId);
    if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
    res.json({ message: 'Tending', timerSeconds: r.timerSeconds });
});

// Every ripe field at once, from HARVEST_ALL_MIN_PLOTS fields up.
router.post('/harvest-all', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const r = await startHarvestAll(req.player!.playerId);
    if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
    res.json({ message: 'Bringing in the harvest', timerSeconds: r.timerSeconds });
});

// Every untilled field, and every tilled one with the same seed (Nathan,
// 2026-12-03): chains of single tills and sows, one field a step.
router.post('/till-all', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    try {
        const r = await startTillAll(req.player!.playerId);
        if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
        res.json({ message: 'Tilling the fields', timerSeconds: r.timerSeconds });
    } catch (err: any) {
        if (err?.code === '23505') { res.status(409).json({ error: 'You are already performing an action' }); return; }
        logger.error(`Till all error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

router.post('/sow-all', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    try {
        const cropId = Math.floor(Number(req.body?.cropId));
        const seedCount = Math.floor(Number(req.body?.seedCount));
        if (!Number.isFinite(cropId) || cropId <= 0 || !Number.isFinite(seedCount) || seedCount <= 0) {
            res.status(400).json({ error: 'Choose a crop and how many seeds a field.' }); return;
        }
        const r = await startSowAll(req.player!.playerId, cropId, seedCount);
        if (!r.ok) { res.status(failureStatus(r.error)).json({ error: r.error }); return; }
        res.json({ message: 'Sowing the fields', timerSeconds: r.timerSeconds });
    } catch (err: any) {
        if (err?.code === '23505') { res.status(409).json({ error: 'You are already performing an action' }); return; }
        logger.error(`Sow all error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
