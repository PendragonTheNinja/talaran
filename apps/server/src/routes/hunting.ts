import { Router, Response } from 'express'
import { liveIsletFind } from '../services/isletFinds'
import db from '../db'
import { requireAuth, AuthRequest } from '../middleware/auth'
import { botCheckGate } from '../services/botCheck'
import { canHunt, calculateHuntTimer, bestArrow, arrowCatchShift } from '../services/hunting'
import { levelFromXp } from '../services/xp'
import { logger } from '../lib/logger';

const router = Router()

// List huntable animals at the player's current location
router.get('/animals', requireAuth, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId
    try {
        const player = await db('players').where({ id: playerId }).first()
        const rows: any[] = await db('huntable_animals')
            .where({ location_id: player.current_location_id, is_active: true })
            .orderBy('required_level')
        // On an islet, a game trail brings its animal here while it has hunts
        // left, as the location payload says (routes/location.ts). Without
        // this the Hunting Grounds opened on an empty list (forum, 2026-12-02);
        // starting the hunt already accepted the trail (canHunt).
        const trail = await liveIsletFind(playerId)
        if (trail?.kind === 'trail' && trail.target_id && !rows.some((a: any) => a.id === trail.target_id)) {
            const animal = await db('huntable_animals').where({ id: trail.target_id, is_active: true }).first()
            if (animal) rows.push({ ...animal, islet_remaining: trail.remaining })
        }
        // A warning where the best arrow carried is too weak (services/hunting.ts).
        const arrow = await bestArrow(db, playerId)
        const animals = rows.map((a: any) => ({
            ...a,
            arrowWarning: arrow && arrowCatchShift(arrow.tier, a.required_level) < 0 ? a.weak_arrow_warning ?? null : null,
        }))
        res.json({ animals })
    } catch (err) {
        logger.error('Hunt animals error: ' + err)
        res.status(500).json({ error: 'Server error' })
    }
})

router.post('/start', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
    const playerId = req.player!.playerId
    const { animalId } = req.body
    try {
        const existing = await db('player_actions').where({ player_id: playerId }).first()
        if (existing) {
            res.status(409).json({ error: 'You are already performing an action' })
            return
        }

        const { allowed, reason, bowTier } = await canHunt(playerId, animalId)
        if (!allowed) {
            res.status(403).json({ error: reason })
            return
        }

        const animal = await db('huntable_animals').where({ id: animalId }).first()
        const huntingSkill = await db('skills').where({ name: 'Hunting' }).first()
        const playerSkill = await db('player_skills')
            .where({ player_id: playerId, skill_id: huntingSkill.id }).first()
        const playerLevel = levelFromXp(playerSkill?.xp ? parseInt(playerSkill.xp) : 0)

        const timerSeconds = calculateHuntTimer(animal.base_timer, animal.min_timer, playerLevel, animal.required_level, bowTier ?? 1)
        const now = new Date()
        const completesAt = new Date(now.getTime() + timerSeconds * 1000)

        await db('player_actions').insert({
            player_id: playerId,
            action_type: 'hunting',
            resource_node_id: null,
            action_data: String(animalId),     // which animal we're hunting
            location_id: animal.location_id,
            started_at: now,
            completes_at: completesAt,
            auto_restart: true,
            last_timer_seconds: timerSeconds,
            last_bot_check: now,
            bot_check_pending: false,
        })

        logger.info(`Player ${playerId} started hunting ${animal.name} (id ${animalId})`)
        res.json({ message: 'Hunt started', timerSeconds, completesAt })
    } catch (err) {
        logger.error('Hunt start error: ' + err)
        res.status(500).json({ error: 'Server error' })
    }
})

export default router