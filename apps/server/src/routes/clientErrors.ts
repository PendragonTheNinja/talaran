import { Router, Response } from 'express';
import crypto from 'crypto';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { clientErrorLimit } from '../middleware/rateLimit';
import { raiseAlert } from '../services/staffAlerts';
import { logger } from '../lib/logger';

// Crash reports from the browser (lib/clientErrors.ts and the error
// boundaries in the client). A crash used to blank the page with nobody told;
// now each one is logged and raised as a staff alert, once a day for each
// distinct crash however many players hit it, so a bad deploy shows up in
// Admin > Staff > Alerts before it shows up on the forum.
//
// Signed-in players only: the public pages have no boundary worth a report,
// and an open route would let anyone fill the alert list.
const router = Router();

function text(v: unknown, max: number): string {
    return typeof v === 'string' ? v.slice(0, max) : '';
}

router.post('/', requireAuth, clientErrorLimit, (req: AuthRequest, res: Response) => {
    const message = text(req.body?.message, 500) || 'Unknown error';
    const stack = text(req.body?.stack, 4000);
    const componentStack = text(req.body?.componentStack, 2000);
    const where = text(req.body?.where, 60) || 'page';
    const path = text(req.body?.path, 200);
    const build = text(req.body?.build, 40);
    const userAgent = text(req.headers['user-agent'], 300);
    const playerId = req.player!.playerId;

    logger.warn(`Client error (player ${playerId}, ${where}, build ${build || '?'}): ${message}`);

    // The same crash is one alert a day: keyed on the message and the first
    // frame of the stack, which survive a rebuild better than line numbers do.
    const firstFrame = stack.split('\n').find(l => /\bat\b|@/.test(l))?.replace(/:\d+:\d+\)?$/, '') ?? '';
    const day = new Date().toISOString().slice(0, 10);
    const hash = crypto.createHash('sha1').update(`${where}|${message}|${firstFrame}`).digest('hex').slice(0, 16);
    raiseAlert('client_error', `${day}:${hash}`, `A page crashed in ${where}: ${message}`, {
        playerId,
        detail: { where, path, build, userAgent, stack, componentStack },
    });

    res.json({ ok: true });
});

export default router;
