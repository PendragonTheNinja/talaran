import { Router, Response } from 'express';
import db from '../db';
import { logger } from '../lib/logger';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { LIQUIDS, openUnits } from '../services/liquids';
import { chargedNameFor, cutGradeOf } from '../lib/gemGrades';
import { openableItemIds, startOpening } from '../services/containers';
import { botCheckGate } from '../services/botCheck';
import { provisionSeconds } from '../lib/provisionSeconds';
import { lockedItemIds, setItemLock } from '../services/itemLocks';
import { offerTip, tipOffered } from '../services/tips';

const router = Router();

router.get('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;

  try {
    const inventory = await db('player_inventory')
      .join('items', 'player_inventory.item_id', 'items.id')
      .where({ 'player_inventory.player_id': playerId })
      .select(
  'player_inventory.id',
  'player_inventory.quantity',
  'items.id as item_id',
  'items.name',
  'items.type',
  'items.subtype',
  'items.quality',
  'items.tier',
  // For the pack's Value sort (lib/itemSort.ts).
  'items.value',
  'items.slot',
  'items.level_required',
  'items.description',
  // So the tooltip can say what a provision actually does. Read live rather
  // than written into the description, which would go stale the moment a
  // magnitude is tuned in the admin panel.
  'items.buff_effect',
  'items.buff_skill',
  'items.buff_magnitude',
  'items.buff_seconds',
  // A provision's second effects (lib/provisionSeconds.ts), worded below.
  'items.buff_bonus',
  'items.buff_bonus_magnitude',
  // Food that mends (docs/combat-spec.md §10), eaten from the pack too.
  'items.heal_amount',
  // Light a charged gem holds, so tapping one can say how much before it is
  // taken in (LeftPanel's confirmation).
  'items.talar'
);

    // What can be opened (services/containers.ts), so the pack can offer it.
    const openable = await openableItemIds();
    // Locked items (services/itemLocks.ts): the pack shows a padlock.
    const locked = await lockedItemIds(playerId);
    for (const row of inventory as any[]) {
      row.opens = openable.has(Number(row.item_id));
      row.locked = locked.has(Number(row.item_id));
      // A provision's second effects, in words; the raw columns stay here.
      if (row.buff_effect) row.buff_also = provisionSeconds(row);
      delete row.buff_bonus; delete row.buff_bonus_magnitude;
    }

        // The open container has no player_inventory row — it is a bucket in use, not
    // a bucket held. It rides along as a synthetic tile so the pack shows the
    // whole picture, and because it has no row it cannot be stored, traded or
    // dropped: the "partials don't travel" rule enforces itself.
    const openContainers = [];
    for (const def of Object.values(LIQUIDS)) {
      const units = await openUnits(playerId, def.liquid);
      if (units > 0) {
        openContainers.push({
          id: `open-${def.liquid}`,
          synthetic: true,
          quantity: units,
          capacity: def.per,
          item_id: null,
          name: `${def.empty} (open)`,
          iconName: def.sealed,
          type: 'material',
          subtype: 'liquid_open',
          quality: null,
          tier: 1,
          slot: null,
          level_required: 1,
          description: `An opened bucket with ${units} of ${def.per} measures of ${def.liquid.toLowerCase()} left. It stays with you until it is emptied or filled.`,
        });
      }
    }

    // Gems part-filled at a rift have left the pack the same way
    // (services/talar.ts), so each rides along as a pinned tile too: one per
    // kind, since a player may set one stone down and take up another.
    const openGems = await db('player_talar_open_gem as o')
      .join('items as i', 'i.id', 'o.item_id')
      .where('o.player_id', playerId)
      .orderBy([{ column: 'i.tier' }, { column: 'i.talar' }])
      .select('i.id as item_id', 'i.name', 'i.subtype', 'i.quality', 'i.tier', 'i.talar', 'o.filled_hundredths');
    for (const openGem of openGems) {
      const filled = Math.floor(Number(openGem.filled_hundredths) / 100);
      openContainers.push({
        id: `open-gem-${openGem.item_id}`,
        synthetic: true,
        quantity: filled,
        capacity: Number(openGem.talar),
        item_id: null,
        name: `${openGem.name} (filling)`,
        iconName: openGem.name,
        // What it becomes when full, so the tile can fill toward it (FillingGem.tsx).
        fillIconName: chargedNameFor(openGem.name, Math.max(0, cutGradeOf(openGem.quality))),
        type: 'gem',
        subtype: openGem.subtype,
        quality: openGem.quality,
        tier: openGem.tier,
        slot: null,
        level_required: 1,
        description: `A ${openGem.name.toLowerCase()} taking in light: ${filled} of ${openGem.talar} Talar so far. It stays in your hand until it is full.`,
      });
    }

    // A locked chest in the pack: who opens locks (services/tips.ts).
    if (!tipOffered(playerId, 'locked_chest')) {
      const names = inventory.map((i: any) => i.name);
      if (names.length && await db('chest_locks').whereIn('locked_item', names).where({ is_active: true }).first()) {
        void offerTip(playerId, 'locked_chest');
      }
    }
    res.json({ inventory, openContainers });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/inventory/lock  { itemId, locked } - guard an item against a slip
// (services/itemLocks.ts): no dropping it, no selling it to a merchant.
router.post('/lock', requireAuth, async (req: AuthRequest, res: Response) => {
  const itemId = Math.floor(Number(req.body?.itemId));
  if (!Number.isFinite(itemId) || itemId <= 0) { res.status(400).json({ error: 'Invalid item.' }); return; }
  try {
    const r = await setItemLock(req.player!.playerId, itemId, req.body?.locked !== false);
    if (!r.ok) { res.status(400).json({ error: r.error }); return; }
    res.json({ ok: true, locked: req.body?.locked !== false });
  } catch (err) {
    logger.error(`Item lock error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/inventory/open  { itemId } - open a stack, one at a time (services/containers.ts)
router.post('/open', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
  try {
    const started = await startOpening(req.player!.playerId, req.body?.itemId);
    if (!started.ok) { res.status(started.status).json({ error: started.error }); return; }
    res.json(started);
  } catch (err) {
    logger.error(`Start opening error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

export default router;