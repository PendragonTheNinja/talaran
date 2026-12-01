import db from '../db';
import { levelFromXp } from './xp';
import { logger } from '../lib/logger';
import { workingTier } from '../lib/tiers';
import { incrementStats } from './stats';
import { rollSecondaryDrops } from './drops';
import { awardXp } from './xp';
import { pushToAll, pushToPlayer, pushToRoom } from '../lib/realtime';
import { SERVER_ERROR } from '../lib/serviceResult';
import { addItemToInventoryWithin } from './inventory';
import { jewelryAid, noteJewelry } from './jewelry';
import { standsAt } from '../lib/whereabouts';
import { isletFindHere } from './isletFinds';
import { doubleYield, doubledLine } from './buffs';

const VEIN_ANNOUNCE_DELAY = 10 * 60 * 1000;
const DENSE_ORE_START_LEVELS = 15;
const DENSE_ORE_GUARANTEED_LEVELS = 45;
// On an islet vein, dense ore has this chance before the boost even below the
// levels it usually needs (docs/islets-plan.md §4: "dense ore likelier").
const ISLET_DENSE_FLOOR = 0.05;
const MAX_TIER_DIFFERENCE = 3;

/**
 * The data row for mining a vein's ore at its location: its swing timers, level
 * and tool tier, and its XP. Every figure about a vein swing comes from here,
 * as trees and rocks take theirs from their own nodes.
 *
 * Matches the vein's ore. The two lookups this replaces (the start route and
 * the tick) took whichever ore node the location had first, and disagreed on
 * their fallback minimum timer (16 s and 25 s).
 */
export async function veinNode(locationId: number, oreItemId: number): Promise<any | null> {
  const ore = await db('items').where({ id: oreItemId }).select('subtype').first();
  const here = () => db('resource_nodes')
    .where({ location_id: locationId, skill: 'mining' })
    .whereNotNull('ore_subtype');
  const found = (ore?.subtype ? await here().where({ ore_subtype: ore.subtype }).first() : null)
    ?? (await here().first());
  if (found || !ore?.subtype) return found ?? null;
  // An islet has no ore nodes of its own: a vein found there is mined by the
  // same ore's node elsewhere on its island (services/isletFinds.ts).
  return (await db('resource_nodes as n').join('locations as l', 'l.id', 'n.location_id')
    .join('locations as here', 'here.region', 'l.region')
    .where({ 'here.id': locationId, 'n.skill': 'mining', 'n.ore_subtype': ore.subtype })
    .orderBy('n.id').first('n.*')) ?? null;
}

export interface MiningResult {
  success: boolean;
  itemName?: string;
  /** Two when a double-yield provision fired, else one. */
  quantity?: number;
  xpAwarded?: number;
  veinFound?: boolean;
  veinOreName?: string;
  error?: string;
  drops?: { name: string; quantity: number }[];
}

// The mining timer is calculateTimer in services/woodcutting.ts, shared with
// Woodcutting. There used to be a second copy here, calculateMiningTimer,
// identical line for line except that it had no buff step. Provisions were
// added to the shared function and the copy was never updated, so a Mining
// provision did nothing on the first swing at a rock and nothing at all for
// vein mining (audit M1). One function, one place to change it.

export async function canMineHere(
  playerId: number,
  nodeId: number
): Promise<{ allowed: boolean; reason?: string; toolTier?: number }> {
  const node = await db('resource_nodes').where({ id: nodeId }).first();
  if (!node) return { allowed: false, reason: 'Resource node not found' };
  if (!(await standsAt(playerId, node.location_id))) {
    return { allowed: false, reason: 'That rock is not here.' };
  }

  const miningSkill = await db('skills').where({ name: 'Mining' }).first();
  const playerSkill = await db('player_skills')
    .where({ player_id: playerId, skill_id: miningSkill.id })
    .first();
  const playerLevel = playerSkill ? levelFromXp(parseInt(playerSkill.xp)) : 1;

  if (playerLevel < node.required_level) {
    return { allowed: false, reason: `You need Mining level ${node.required_level} to mine here` };
  }

  const equipment = await db('player_equipment').where({ player_id: playerId }).first();
  const equippedPickaxeId = equipment?.mainhand_item_id;

  if (!equippedPickaxeId) {
    return { allowed: false, reason: 'You need a pickaxe equipped to mine here.' };
  }

  const equippedPickaxe = await db('items')
    .where({ id: equippedPickaxeId, subtype: 'pickaxe' })
    .first();

  if (!equippedPickaxe) {
    return { allowed: false, reason: 'You need a pickaxe equipped to mine here.' };
  }

  const tierDifference = node.required_tool_tier - workingTier(equippedPickaxe);
  if (tierDifference > MAX_TIER_DIFFERENCE) {
    return { allowed: false, reason: 'Your pickaxe is not strong enough to mine here' };
  }

  return { allowed: true, toolTier: workingTier(equippedPickaxe) };
}

export async function canMineVein(
  playerId: number,
  veinId: number
): Promise<{ allowed: boolean; reason?: string }> {
  const vein = await db('ore_veins').where({ id: veinId }).first();
  if (!vein) return { allowed: false, reason: 'Vein not found' };
  if (vein.is_depleted) return { allowed: false, reason: 'This vein has been depleted' };
  // Only a vein the player could see in their list: one they stand beside, and
  // either announced or found by them (getActiveVeins). An unannounced vein is
  // its finder's alone, and its id must not be a way in.
  if (!(await standsAt(playerId, vein.location_id))) return { allowed: false, reason: 'Vein not found' };
  if (!vein.is_announced && Number(vein.discovered_by_player_id) !== playerId) {
    return { allowed: false, reason: 'Vein not found' };
  }

  // Check player has a pickaxe equipped in mainhand
  const equipment = await db('player_equipment').where({ player_id: playerId }).first();
  if (!equipment?.mainhand_item_id) {
    return { allowed: false, reason: 'You need a pickaxe equipped to mine ore veins.' };
  }
  const equippedTool = await db('items').where({ id: equipment.mainhand_item_id }).first();
  if (!equippedTool || equippedTool.subtype !== 'pickaxe') {
    return { allowed: false, reason: 'You need a pickaxe equipped to mine ore veins.' };
  }

  const ore = await db('items').where({ id: vein.ore_item_id }).first();
  const miningSkill = await db('skills').where({ name: 'Mining' }).first();
  const playerSkill = await db('player_skills')
    .where({ player_id: playerId, skill_id: miningSkill.id })
    .first();
  const playerLevel = playerSkill ? levelFromXp(parseInt(playerSkill.xp)) : 1;
  if (playerLevel < ore.level_required) {
    return { allowed: false, reason: `You need Mining level ${ore.level_required} to mine this ore` };
  }
  return { allowed: true };
}

export async function getActiveVeins(
  locationId: number,
  playerId: number
): Promise<any[]> {
  const veins = await db('ore_veins')
    .where({ location_id: locationId, is_depleted: false })
    .join('items', 'ore_veins.ore_item_id', 'items.id')
    .select(
      'ore_veins.*',
      'items.name as ore_name',
      'items.level_required as ore_level_required'
    );

  return veins.filter(vein => {
    if (vein.is_announced) return true;
    if (vein.discovered_by_player_id === playerId) return true;
    return false;
  });
}

export async function processMiningRock(
  playerId: number,
  nodeId: number
): Promise<MiningResult> {
  try {
    const node = await db('resource_nodes').where({ id: nodeId }).first();
    if (!node) return { success: false, error: 'Node not found' };

    const canMine = await canMineHere(playerId, nodeId);
    if (!canMine.allowed) return { success: false, error: canMine.reason };

    const miningSkill = await db('skills').where({ name: 'Mining' }).first();
    const playerSkill = await db('player_skills')
      .where({ player_id: playerId, skill_id: miningSkill.id })
      .first();
    const playerLevel = playerSkill ? levelFromXp(parseInt(playerSkill.xp)) : 1;

    const rockSubtype = rockSubtypeFor(node);

    if (!rockSubtype) {
      logger.warn(`Rock node ${nodeId} ("${node.name}") has no resolvable rock type — awarding nothing.`);
    }

    const rockItem = rockSubtype
      ? await db('items').where({ subtype: rockSubtype, type: 'rock' }).first()
      : null;

    // A double-yield provision may make it two.
    const rockTwice = rockItem ? await doubleYield(playerId, 'Mining') : null;
    // Some rock gives more than one a swing (Underway's granite; migration 20261201210000).
    const rocks = rocksForSwing(node) * (rockTwice ? 2 : 1);
    if (rockItem) {
      // An atomic add (services/inventory.ts): the old read-then-insert let a
      // first rock of a kind collide on the one-stack-per-item rule.
      await db.transaction((trx) => addItemToInventoryWithin(trx, playerId, rockItem.id, rocks));
      if (rockTwice) noteJewelry(db, playerId, doubledLine(rockTwice, rockItem.name));
    }

    await awardXp(playerId, miningSkill.id, node.xp_reward);

    let veinFound = false;
    let veinOreName: string | undefined;

    if (node.vein_discovery_chance) {
      const roll = Math.floor(Math.random() * 1000);
      if (roll < node.vein_discovery_chance) {
        const veinResult = await discoverVein(playerId, nodeId, playerLevel, node.location_id);
        if (veinResult) {
          veinFound = true;
          veinOreName = veinResult.oreName;
        }
      }
    }

    const discoveryKey = `mining_node_${nodeId}`;
    const alreadyDiscovered = await db('player_exploration')
      .where({ player_id: playerId, discovery_type: 'resource_node', discovery_key: discoveryKey })
      .first();

    if (!alreadyDiscovered) {
      // Recorded, not paid: Exploration is not built yet (Nathan, 2026-10-13).
      await db('player_exploration').insert({
        player_id: playerId,
        discovery_type: 'resource_node',
        discovery_key: discoveryKey,
        xp_awarded: 0,
      });
    }

    await incrementStats(playerId, {
      total_rocks_mined: 1,
      total_actions_completed: 1,
    });

    // A node may name its own table (Antura's granite, its own gem odds); else by the rock.
    const dropKey = node.drop_source_key || (rockSubtype ? `mining:rock:${rockSubtype}` : null);
    const drops = dropKey ? await rollSecondaryDrops(playerId, dropKey, 'Mining') : [];

    logger.info(`Player ${playerId} mined ${rockItem?.name || 'rock'} at node ${nodeId}`);
    return {
      success: true,
      itemName: rockItem?.name || 'Rock',
      quantity: rocks,
      xpAwarded: node.xp_reward,
      veinFound,
      veinOreName,
      drops,
    };

  } catch (err) {
    logger.error(`Mining rock error for player ${playerId}: ${err}`);
    return { success: false, error: SERVER_ERROR };
  }
}

/**
 * How many rocks one swing gives, rolled once: third_rock_pct gives three, the
 * next second_rock_pct gives two, the rest one. Both 0 on most rock.
 */
export function rocksForSwing(node: { second_rock_pct?: number | null; third_rock_pct?: number | null }, roll = Math.random() * 100): number {
  const third = Number(node.third_rock_pct ?? 0);
  const second = Number(node.second_rock_pct ?? 0);
  if (roll < third) return 3;
  if (roll < third + second) return 2;
  return 1;
}

export async function processMiningVein(
  playerId: number,
  veinId: number
): Promise<MiningResult> {
  try {
    const vein = await db('ore_veins').where({ id: veinId }).first();
    if (!vein || vein.is_depleted) {
      return { success: false, error: 'This vein has been depleted' };
    }

    const canMine = await canMineVein(playerId, veinId);
    if (!canMine.allowed) return { success: false, error: canMine.reason };

    const miningSkill = await db('skills').where({ name: 'Mining' }).first();
    const playerSkill = await db('player_skills')
      .where({ player_id: playerId, skill_id: miningSkill.id })
      .first();
    const playerLevel = playerSkill ? levelFromXp(parseInt(playerSkill.xp)) : 1;

    const ore = await db('items').where({ id: vein.ore_item_id }).first();

    const levelsOver = playerLevel - ore.level_required;
    let isDense = false;

    if (levelsOver >= DENSE_ORE_GUARANTEED_LEVELS) {
      isDense = true;
    } else if (levelsOver >= DENSE_ORE_START_LEVELS) {
      const denseChance = (levelsOver - DENSE_ORE_START_LEVELS) / (DENSE_ORE_GUARANTEED_LEVELS - DENSE_ORE_START_LEVELS);
      isDense = Math.random() < denseChance;
    }

    // An exposed vein on an islet (services/isletFinds.ts): dense ore and gems
    // `boost` times likelier, dense from the first level.
    const islet = await isletFindHere(playerId, 'vein', veinId);
    const boost = islet?.boost ?? 1;
    if (islet && !isDense) {
      const base = levelsOver >= DENSE_ORE_START_LEVELS
        ? (levelsOver - DENSE_ORE_START_LEVELS) / (DENSE_ORE_GUARANTEED_LEVELS - DENSE_ORE_START_LEVELS)
        : ISLET_DENSE_FLOOR;
      isDense = Math.random() < Math.min(1, Math.max(base, ISLET_DENSE_FLOOR) * boost);
    }

    let oreItem = ore;
    if (isDense) {
      const denseOre = await db('items')
        .where({ subtype: ore.subtype, type: 'ore', quality: 'dense' })
        .first();
      if (denseOre) oreItem = denseOre;
    }

    // Take one ore from the vein and give it, as one unit. The count used to be
    // read above and written back as that number minus one, and the ore added
    // with an unlocked read-then-write, so two players on a vein's last ore
    // both got it. Now the vein gives up an ore only while it still has one.
    const oreTwice = await doubleYield(playerId, 'Mining');
    const newRemaining = await db.transaction(async (trx) => {
      const [left] = await trx('ore_veins')
        .where({ id: veinId, is_depleted: false })
        .where('remaining_quantity', '>', 0)
        .update({
          remaining_quantity: trx.raw('remaining_quantity - 1'),
          is_depleted: trx.raw('remaining_quantity - 1 <= 0'),
        })
        .returning('remaining_quantity');
      if (!left) return null;
      // A double-yield provision may make it two; the vein gives up only one.
      await addItemToInventoryWithin(trx, playerId, oreItem.id, oreTwice ? 2 : 1);
      return Number(left.remaining_quantity);
    });
    if (newRemaining !== null && oreTwice) noteJewelry(db, playerId, doubledLine(oreTwice, oreItem.name));
    if (newRemaining === null) return { success: false, error: 'This vein has been depleted' };

    // From the ore node's data, like every other gathering action. This was
    // Math.floor(level * 2.5) + 30, a formula that gave Ambren and Burgh 32 XP
    // a swing where the rate ladder (docs/xp-rebalance.md, ores at x1.3) sets
    // 22, and grew in a straight line where the ladder grows 1.33x per 12
    // levels. A later ore gets its number from the ladder when its node ships.
    const node = await veinNode(vein.location_id, vein.ore_item_id);
    const oreXp = Number(node?.xp_reward ?? 0);
    if (!oreXp) logger.error(`[mining] no XP set for ${ore.name} veins at location ${vein.location_id} (resource_nodes.xp_reward)`);
    await awardXp(playerId, miningSkill.id, oreXp);

    if (newRemaining <= 0) {
      pushToRoom(`location_${vein.location_id}`, 'vein_depleted', {
        veinId,
        oreName: ore.name,
        locationId: vein.location_id,
      });
      logger.info(`Vein ${veinId} (${ore.name}) depleted at location ${vein.location_id}`);
    } else {
      // The count, live, for everyone who can see the vein: the whole location
      // once it is announced, only its finder before (getActiveVeins hides a
      // private vein from everyone else, so its count must not travel either).
      // Sent after the commit, so it never announces an ore a rollback took back.
      const notice = { veinId, remaining: newRemaining };
      if (vein.is_announced) pushToRoom(`location_${vein.location_id}`, 'vein_changed', notice);
      else pushToPlayer(vein.discovered_by_player_id, 'vein_changed', notice);
    }

    const discoveryKey = `mining_ore_${ore.subtype}`;
    const alreadyDiscovered = await db('player_exploration')
      .where({ player_id: playerId, discovery_type: 'ore', discovery_key: discoveryKey })
      .first();

    if (!alreadyDiscovered) {
      // Recorded, not paid: Exploration is not built yet (Nathan, 2026-10-13).
      await db('player_exploration').insert({
        player_id: playerId,
        discovery_type: 'ore',
        discovery_key: discoveryKey,
        xp_awarded: 0,
      });
    }

    await incrementStats(playerId, {
      total_ores_mined: 1,
      total_dense_ores_mined: isDense ? 1 : 0,
      total_actions_completed: 1,
      [`${ore.subtype}_ore_mined`]: 1,
    });

    // Gems turn up in ore as they do in stone (docs/talar-spec.md §2), keyed by
    // the ore's kind so a dense swing rolls the same table as a plain one.
    const drops = await rollSecondaryDrops(playerId, `mining:ore:${ore.subtype}`, 'Mining', boost);

    logger.info(`Player ${playerId} mined ${oreItem.name} from vein ${veinId} (${newRemaining} remaining)`);
    return {
      success: true,
      itemName: oreItem.name,
      quantity: oreTwice ? 2 : 1,
      xpAwarded: oreXp,
      drops,
    };

  } catch (err) {
    logger.error(`Mining vein error for player ${playerId}: ${err}`);
    return { success: false, error: SERVER_ERROR };
  }
}

/**
 * Which rock a rock node gives: its ore_subtype, or else the stone in its name.
 * Null when neither says, and the swing then gives nothing. Shared with
 * anything asking what a place yields (services/travellingMerchant.ts).
 */
export function rockSubtypeFor(node: { name: string; ore_subtype?: string | null }): string | null {
  const nm = node.name.toLowerCase();
  return node.ore_subtype
    || (nm.includes('granite') ? 'granite'
      : nm.includes('limestone') ? 'limestone'
        : nm.includes('sandstone') ? 'sandstone'
          : nm.includes('marble') ? 'marble'
            : nm.includes('basalt') ? 'basalt'
              : null);
}

/**
 * The ores a vein at this location can be: the plain ore item of every mining
 * node's ore_subtype here. Granite has no ore item, so it never yields itself.
 */
export async function veinOresAt(locationId: number): Promise<any[]> {
  const oreNodes = await db('resource_nodes')
    .where({ location_id: locationId, skill: 'mining' })
    .whereNotNull('ore_subtype')
    .select('ore_subtype');
  if (oreNodes.length === 0) return [];
  return db('items')
    .where({ type: 'ore' })
    .whereNull('quality')
    .whereIn('subtype', oreNodes.map((n: any) => n.ore_subtype))
    .orderBy('level_required', 'asc');
}

async function discoverVein(
  playerId: number,
  nodeId: number,
  playerLevel: number,
  locationId: number
): Promise<{ oreName: string } | null> {
  try {
    const node = await db('resource_nodes').where({ id: nodeId }).first();

    const eligibleOres = await veinOresAt(locationId);

    if (eligibleOres.length === 0) return null;

    const ore = eligibleOres[Math.floor(Math.random() * eligibleOres.length)];
    return await openVein(playerId, locationId, ore, node.min_vein_quantity, node.max_vein_quantity);
  } catch (err) {
    logger.error(`Vein discovery error: ${err}`);
    return null;
  }
}

/**
 * Open a vein of `ore` at a location, found by `playerId`, sized min..max.
 * Refused (null) if one of that ore is already open there: one open vein per
 * ore per location. Private to the finder for the announce delay, as always.
 *
 * Shared by a Granite find (discoverVein, sized by the node it was found on)
 * and a Knocker kill (services/combatFights.ts, sized by the creature row), so
 * there is one way a vein comes into the world.
 */
export async function openVein(
  playerId: number,
  locationId: number,
  ore: { id: number; name: string },
  minQuantity: number,
  maxQuantity: number,
): Promise<{ oreName: string } | null> {
  try {
    const existingVein = await db('ore_veins')
      .where({ location_id: locationId, is_depleted: false, ore_item_id: ore.id })
      .first();

    if (existingVein) return null;

    let quantity = Math.floor(Math.random() * (maxQuantity - minQuantity + 1)) + minQuantity;
    // A Prospector's Ring (docs/talar-spec.md §8): the vein runs larger, the
    // fraction of an ore kept by chance so the average is exact.
    const ring = await jewelryAid(db, playerId, 'vein');
    if (ring) {
      const larger = Math.floor(quantity * (1 + ring.strength) + Math.random());
      if (larger > quantity) noteJewelry(db, playerId, `Your ${ring.name} led you to ${larger - quantity} more ${ore.name} in the seam.`);
      quantity = larger;
    }
    const now = new Date();
    const announceAt = new Date(now.getTime() + VEIN_ANNOUNCE_DELAY);

    await db('ore_veins').insert({
      location_id: locationId,
      ore_item_id: ore.id,
      total_quantity: quantity,
      remaining_quantity: quantity,
      discovered_by_player_id: playerId,
      discovered_at: now,
      announced_at: announceAt,
      is_announced: false,
      is_dense: false,
      is_depleted: false,
    });

    await incrementStats(playerId, { veins_discovered: 1 });

    pushToPlayer(playerId, 'vein_discovered', {
      oreName: ore.name,
      quantity,
      privateWindow: VEIN_ANNOUNCE_DELAY / 1000 / 60,
    });

    logger.info(`Player ${playerId} discovered ${ore.name} vein (${quantity} ore) at location ${locationId}`);
    return { oreName: ore.name };

  } catch (err) {
    logger.error(`Vein discovery error: ${err}`);
    return null;
  }
}

export async function checkVeinAnnouncements(): Promise<void> {
  const now = new Date();

  const unannounced = await db('ore_veins')
    .where({ is_announced: false, is_depleted: false })
    .where('announced_at', '<=', now);

  for (const vein of unannounced) {
    await db('ore_veins').where({ id: vein.id }).update({ is_announced: true });

    const ore = await db('items').where({ id: vein.ore_item_id }).first();
    const location = await db('locations').where({ id: vein.location_id }).first();

    pushToRoom(`location_${vein.location_id}`, 'vein_announced', {
      veinId: vein.id,
      oreName: ore.name,
      remainingQuantity: vein.remaining_quantity,
      locationName: location.name,
    });

    pushToAll('region_event', {
      message: `A ${ore.name} vein has been discovered at ${location.name}!`,
      type: 'mining',
    });

    logger.info(`Vein ${vein.id} (${ore.name}) announced at ${location.name}`);
  }
}