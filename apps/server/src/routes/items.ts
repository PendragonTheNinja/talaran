import { Router, Response } from 'express';
import db from '../db';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { logger } from '../lib/logger';
import { gateSkill } from '../services/equipGates';
import { aidWords, isJewelryAid } from '../lib/jewelry';
import { isForm } from '../services/combat';
import { FORMS } from '../lib/combatMath';
import { isFightFood } from '../services/combatFights';
import { provisionSeconds } from '../lib/provisionSeconds';

const router = Router();

/**
 * GET /api/items/tooltips - what a hover says about an item, for every item.
 *
 * The inventory's tooltip was the only real one in the game because the
 * inventory's payload was the only one carrying an item's description. Every
 * other surface that shows an item image (ground items, building storage, shop
 * listings, merchant shelves, the trade window) knows a name and a quantity and
 * nothing else, so each fell back to the browser's `title` attribute: a bare
 * name, in the OS font, after a delay nobody can control.
 *
 * Rather than widen five payloads and keep them in step forever, the tooltip
 * fields are served once, for every item, and held by the client for the
 * session. Items are static content: they change when a migration ships, not
 * while someone is playing. A few hundred rows is a single small request, and
 * every surface gets the same tooltip without knowing anything about items.
 */
let cache: { rows: any[]; at: number } | null = null;
const TTL_MS = 5 * 60 * 1000;

router.get('/tooltips', requireAuth, async (_req: AuthRequest, res: Response) => {
    try {
        if (!cache || Date.now() - cache.at > TTL_MS) {
            const rows = await db('items')
                .where({ is_active: true })
                .select(
                    // id too: the shop's "Wanted" picker offers every active
                    // item from this list and posts the order by id.
                    'id',
                    'name',
                    'type',
                    'subtype',
                    'quality',
                    'tier',
                    'slot',
                    'level_required',
                    'description',
                    // Live, not baked into the description, so a magnitude
                    // tuned in the admin panel is reflected at once.
                    'buff_effect',
                    'buff_skill',
                    'buff_magnitude',
                    'buff_seconds',
                    'buff_spares_tools',
                    'buff_bonus',
                    'buff_bonus_magnitude',
                    // Combat gear (docs/combat-spec.md §6, §7).
                    'weapon_form',
                    'damage_type',
                    'aim',
                    'power',
                    'armour',
                    'heal_amount',
                    // Jewelry: what it helps with (docs/talar-spec.md §8).
                    'jewelry_aid',
                );
            // What the client must not work out for itself: the skill a level
            // requirement is checked against (routes/equipment.ts) and a
            // weapon's swing time, which comes from its form.
            for (const row of rows) {
                row.requires_skill = row.level_required > 1 ? gateSkill(row) : null;
                const form: unknown = row.weapon_form;
                row.swing_seconds = isForm(form) ? FORMS[form].swingSeconds : null;
                // How much it mends, by the fight's own rule (buff dishes mend
                // nothing), so a tooltip never promises a heal the game refuses.
                row.mends = isFightFood(row) ? Number(row.heal_amount) : null;
                delete row.heal_amount;
                // What a piece of jewelry does, in words, by the game's own numbers.
                row.aids = isJewelryAid(row.jewelry_aid) ? aidWords(row.jewelry_aid, Number(row.tier) || 1) : null;
                delete row.jewelry_aid;
                // A provision's second effects, in words (lib/provisionSeconds.ts).
                row.buff_also = row.buff_effect ? provisionSeconds(row) : null;
                delete row.buff_spares_tools; delete row.buff_bonus; delete row.buff_bonus_magnitude;
            }
            cache = { rows, at: Date.now() };
        }
        res.json({ items: cache.rows });
    } catch (err) {
        logger.error(`Item tooltips error: ${err}`);
        res.status(500).json({ error: 'Server error' });
    }
});

export default router;
