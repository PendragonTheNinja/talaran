import { Router, Response } from 'express';
import db from '../db';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { logger } from '../lib/logger';
import { botCheckGate } from '../services/botCheck';
import { computeTravelTime, routeAllowance } from '../services/travel'
import { landGraph, routesFrom, planRoute } from '../services/roads';
import { listWords } from '../lib/listWords';
import { pushToPlayer, announcePlayersHere } from '../lib/realtime';
import { endFightIfAny } from '../services/combatFights';
import { debitGoldWithin } from '../services/gold';
import { crossingSeconds } from '../services/voyages';

/** A refusal inside the journey's transaction: it rolls back, and the player is told why. */
class TravelAbort extends Error {}

const router = Router();

/** The roads still to come on a journey of several (routes /route; services/gameTick.ts walks them). */
export interface RouteRest { rest: number[]; to: number; ridden: boolean }

/**
 * Begin one road, or a crossing: the old action goes, an open trade is
 * cancelled, and the journey starts. Shared by /start and /route. A refusal
 * throws TravelAbort with the player's sentence.
 */
async function startJourney(playerId: number, toLocationId: number, mode: string, route?: RouteRest): Promise<{ message: string; travelTime: number; completesAt: Date; destination: string }> {
  // A fight is settled to this moment first, so walking away is a flee that
  // keeps every swing (services/combatFights.ts). It runs before the player
  // is read: if that last settle kills them they wake in Talador, and the
  // journey must start from there, not from where they fell (audit B7).
  await endFightIfAny(playerId);

  // Get player's current location
  const player = await db('players')
    .where({ id: playerId })
    .select('current_location_id')
    .first();

  if (!player?.current_location_id) throw new TravelAbort('Player has no current location');

  // Verify connection exists
  const connection = await db('location_connections')
    .where({
      from_location_id: player.current_location_id,
      to_location_id: toLocationId,
    })
    .first();

  const reverseConnection = await db('location_connections')
    .where({
      from_location_id: toLocationId,
      to_location_id: player.current_location_id,
      is_bidirectional: true,
    })
    .first();

  if (!connection && !reverseConnection) throw new TravelAbort('No path to that location');

  const activeConnection = connection || reverseConnection;
  const baseTravelTime = activeConnection?.base_travel_time ?? 30;

  // The crossing: a fixed ferry for a fare and no XP, or the player's own
  // boat, which pays Wayfaring at sea's rate. Neither finds anything.
  const sea = activeConnection?.travel_type === 'sea';
  let travelTime: number;
  let mounted = false;
  let cross: 'ferry' | 'boat' | null = null;
  let fare = 0;
  if (sea && mode === 'ferry') {
    if (activeConnection.ferry_fare === null || activeConnection.ferry_fare === undefined) throw new TravelAbort('No ferry runs on this crossing.');
    cross = 'ferry';
    fare = Math.max(0, Number(activeConnection.ferry_fare) || 0);
    travelTime = Number(activeConnection.ferry_seconds) || baseTravelTime;
  } else if (sea) {
    const boat = await crossingSeconds(playerId, mode, baseTravelTime);
    if (!boat.ok) throw new TravelAbort(boat.error ?? 'You cannot sail there.');
    cross = 'boat';
    travelTime = boat.seconds;
  } else {
    ({ travelTime, mounted } = await computeTravelTime(playerId, baseTravelTime));
  }

  const now = new Date();
  const completesAt = new Date(now.getTime() + travelTime * 1000);

  // Leaving is one unit: the old action goes, an open trade is cancelled,
  // and the journey starts, together or not at all. The trade is locked and
  // cancelled only if it is still open: an unlocked, unconditional cancel
  // could land after the other player's accept committed and record a
  // finished trade as cancelled (audit B8). The same job stepIntoWithin in
  // services/spells.ts does for portals.
  const cancelledWith = await db.transaction(async (trx) => {
    await trx('players').where({ id: playerId }).forNoKeyUpdate().first('id');
    // Already aboard this ferry: a second tap is not a second fare. Read with
    // the player row locked, so two taps at once pay once (race:check ferry).
    if (cross === 'ferry') {
      const aboard = await trx('player_actions')
        .where({ player_id: playerId, action_type: 'traveling', location_id: toLocationId })
        .first('action_data');
      if (aboard && String(aboard.action_data ?? '').includes('"cross":"ferry"')) throw new TravelAbort('You are already aboard the ferry.');
    }
    if (fare > 0) {
      const paid = await debitGoldWithin(trx, { playerId, amount: fare, reason: 'ferry_fare', refType: 'location_connection', refId: activeConnection.id });
      if (!paid.ok) throw new TravelAbort(`The ferry costs ${fare} gold, and you have ${paid.balance}.`);
    }
    await trx('player_actions').where({ player_id: playerId }).delete();

    const activeTrade = await trx('trades')
      .where(function () {
        this.where({ player1_id: playerId }).orWhere({ player2_id: playerId })
      })
      .whereIn('status', ['pending', 'active'])
      .forUpdate()
      .first();
    let otherId: number | null = null;
    if (activeTrade) {
      const cancelled = await trx('trades')
        .where({ id: activeTrade.id })
        .whereIn('status', ['pending', 'active'])
        .update({ status: 'cancelled' });
      if (cancelled) otherId = activeTrade.player1_id === playerId ? activeTrade.player2_id : activeTrade.player1_id;
    }

    await trx('player_actions').insert({
      player_id: playerId,
      action_type: 'traveling',
      resource_node_id: null,
      location_id: toLocationId,
      started_at: now,
      completes_at: completesAt,
      last_timer_seconds: travelTime,
      auto_restart: false,
      last_bot_check: now,
      bot_check_pending: false,
      // The road's base time, and whether this journey is ridden. Both are
      // fixed here, at the start, with the speed: arrival pays by them, so
      // putting a mount away on the road cannot buy a rider's speed with a
      // walker's XP and finds (forum, 2026-11-08).
      // A journey of several roads carries the roads still to come
      // (startJourney's `route`; the tick starts each on arrival).
      action_data: JSON.stringify({ base: baseTravelTime, mounted, ...(cross ? { cross } : {}), ...(route ? { route } : {}) }),
    });
    return otherId;
  });
  if (cancelledWith) pushToPlayer(cancelledWith, 'trade_cancelled', { reason: 'The other player left the area.' });

  const toLocation = await db('locations').where({ id: toLocationId }).first();
  // Set off: gone from "Players here" where they stood (players-here leaves
  // out anyone on the road).
  announcePlayersHere(player.current_location_id);

  logger.info(`Player ${playerId} traveling to ${toLocation.name}${cross ? ` (${cross})` : ''}`);
  return {
    message: cross === 'ferry'
      ? `You pay ${fare} gold and board the ferry for ${toLocation.name}.`
      : cross === 'boat' ? `You cast off for ${toLocation.name}.` : `You begin traveling to ${toLocation.name}`,
    travelTime,
    completesAt,
    destination: toLocation.name,
  };

}

router.post('/start', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  const { toLocationId } = req.body;
  // A sea road (docs/sailing-spec.md §4) is crossed by the ferry or in a boat of
  // the player's own: 'ferry', or the boat's key.
  const mode = typeof req.body?.mode === 'string' && req.body.mode ? req.body.mode : 'ferry';

  if (!toLocationId) {
    res.status(400).json({ error: 'toLocationId is required' });
    return;
  }

  try {
    res.json(await startJourney(playerId, toLocationId, mode));
  } catch (err) {
    if (err instanceof TravelAbort) {
      res.status(400).json({ error: err.message });
      return;
    }
    logger.error(`Travel error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── Journeys of several roads (Nathan, 2026-12-03) ──────────────────────────
// Choose any place on the island and the shortest way over land is planned
// (services/roads.ts). Mounted, anywhere; on foot, as many roads as Wayfaring
// allows (services/travel.ts routeAllowance). Each road is an ordinary journey,
// at its own speed, paying its own Wayfaring and rolling its own finds; the
// tick starts the next on arrival (services/gameTick.ts). Stopping leaves the
// player where they had got to. Sea roads are never planned.

/** A rough time for a whole route at this player's speed: the speed is the same on every road. */
async function routeTimer(playerId: number): Promise<(legs: number[]) => number> {
  const a = (await computeTravelTime(playerId, 100_000)).travelTime;
  const b = (await computeTravelTime(playerId, 50_000)).travelTime;
  // A mount with a fixed time (the Admin Horse) takes it on every road.
  if (a === b) return (legs) => legs.length * a;
  const fraction = a / 100_000;
  return (legs) => legs.reduce((n, s) => n + Math.max(1, Math.round(s * fraction)), 0);
}

/** Every place on this island a road reaches, with its way, its time, and whether it is in reach now. */
router.get('/routes', requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  try {
    const player = await db('players').where({ id: playerId }).first('current_location_id');
    const from = Number(player?.current_location_id);
    if (!from) { res.json({ places: [] }); return; }
    const routes = routesFrom(await landGraph(db), from);
    const ids = [...routes.keys()];
    const rows = await db('locations').whereIn('id', [from, ...ids]).select('id', 'name', 'map_pin_x', 'map_pin_y');
    const names = new Map<number, string>(rows.map((l: any) => [Number(l.id), l.name]));
    // Where each place stands on the island's painted map, for its pin (client IslandMap.tsx).
    const pins = new Map<number, { x: number; y: number }>(rows
      .filter((l: any) => l.map_pin_x !== null && l.map_pin_y !== null)
      .map((l: any) => [Number(l.id), { x: Number(l.map_pin_x), y: Number(l.map_pin_y) }]));
    const allowance = await routeAllowance(playerId);
    const timeOf = await routeTimer(playerId);
    const places = ids.map((id) => {
      const r = routes.get(id)!;
      const roads = r.path.length;
      const allowed = allowance.maxRoads === null || roads <= allowance.maxRoads;
      return {
        id,
        name: names.get(id) ?? 'Somewhere',
        roads,
        via: r.path.slice(0, -1).map((p) => names.get(p) ?? '?'),
        seconds: timeOf(r.legs),
        pin: pins.get(id) ?? null,
        allowed,
        reason: allowed ? null
          : `On foot you can take ${allowance.maxRoads} road${allowance.maxRoads === 1 ? '' : 's'} at a stretch; this is ${roads}.`
            + (allowance.nextRung ? ` Wayfaring ${allowance.nextRung} adds another. A mount goes anywhere.` : ' A mount goes anywhere.'),
      };
    }).sort((a, b) => a.seconds - b.seconds || a.name.localeCompare(b.name));
    res.json({ from: names.get(from) ?? null, here: pins.get(from) ?? null, mounted: allowance.mounted, maxRoads: allowance.maxRoads, places });
  } catch (err) {
    logger.error(`Routes error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

/** Set off for a place one or more roads away. */
router.post('/route', requireAuth, botCheckGate, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  const to = Math.floor(Number(req.body?.toLocationId));
  if (!Number.isFinite(to) || to <= 0) { res.status(400).json({ error: 'Where to?' }); return; }
  try {
    const player = await db('players').where({ id: playerId }).first('current_location_id');
    const from = Number(player?.current_location_id);
    if (!from) throw new TravelAbort('Player has no current location');
    if (from === to) throw new TravelAbort('You are already there.');
    const route = await planRoute(db, from, to);
    if (!route) throw new TravelAbort('No road leads there from here.');
    const allowance = await routeAllowance(playerId);
    if (allowance.maxRoads !== null && route.path.length > allowance.maxRoads) {
      throw new TravelAbort(`On foot you can take ${allowance.maxRoads} road${allowance.maxRoads === 1 ? '' : 's'} at a stretch; that is ${route.path.length}.`);
    }
    const [first, ...rest] = route.path;
    const started = await startJourney(playerId, first, 'ferry',
      rest.length ? { rest, to, ridden: allowance.mounted } : undefined);
    if (!rest.length) { res.json(started); return; }
    const names = new Map<number, string>((await db('locations').whereIn('id', route.path).select('id', 'name'))
      .map((l: any) => [Number(l.id), l.name]));
    const final = names.get(to) ?? 'your destination';
    res.json({
      ...started,
      message: `You set off for ${final}, by way of ${listWords(route.path.slice(0, -1).map((p) => names.get(p) ?? '?'))}.`,
      route: { to: final, roads: route.path.length },
    });
  } catch (err) {
    if (err instanceof TravelAbort) {
      res.status(400).json({ error: err.message });
      return;
    }
    logger.error(`Route travel error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get this player's recent travel log (newest first)
router.get('/log', requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  try {
    const entries = await db('travel_log')
      .where({ player_id: playerId })
      .orderBy('created_at', 'desc')
      .limit(50);
    res.json({
      log: entries.map(e => ({
        id: e.id,
        from: e.from_location,
        to: e.to_location,
        skill: e.skill_name,
        events: JSON.parse(e.events),
        timestamp: e.created_at,
      })),
    });
  } catch (err) {
    res.json({ log: [] });
  }
});

export default router;