import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import dotenv from 'dotenv';
import { createLogger, format, transports } from 'winston';
import { setRealtimeServer, announcePlayersHere, isOnline } from './lib/realtime';
import authRoutes from './routes/auth';
import actionRoutes from './routes/actions';
import { startGameTick } from './services/gameTick';
import { startPlaytimeTracking } from './services/playtime';
import { startIdleLogout, noteInput } from './services/idleLogout';
import { addMinute } from './services/inputTelemetry';
import { recordConnection, seenFromSocket, startEvidenceKeeping, openSession, closeSession } from './services/connections';
import { startGroundItemSweep } from './services/groundItems';
import { startCrierSweep } from './services/crierPolls';
import { startInventoryNotices } from './lib/inventoryNotify';
import { startPushNotifications } from './services/pushNotify';
import { startAwayTally, noteReturn } from './services/away';
import { startReadyReminders } from './services/readyReminders';
import { startAccountDeletionSweep } from './services/accountDeletion';
import awayRoutes from './routes/away';
import tipRoutes from './routes/tips';
import pushRoutes from './routes/push';
import guildHallRoutes from './routes/guildHall';
import boatRoutes from './routes/boats';
import hireRoutes from './routes/hires';
import voyageRoutes from './routes/voyages';
import { bringHomeIfAway } from './services/voyages';
import { setPageVisibility, forgetSocket } from './lib/pageVisibility';
import { startWorldEventScheduler } from './services/worldEvents';
import eventRoutes from './routes/events';
import chronicleRoutes from './routes/chronicle';
import travelRoutes from './routes/travel';
import equipmentRoutes from './routes/equipment';
import workstationRoutes from './routes/workstations';
import buffRoutes from './routes/buffs';
import featRoutes from './routes/feats';
import itemRoutes from './routes/items';
import recordRoutes from './routes/records';
import miningRoutes from './routes/mining';
import smithingRoutes from './routes/smithing';
import carpentryRoutes from './routes/carpentry';
import hintsRoutes from './routes/hints';
import chatRoutes from './routes/chat';
import db from './db';
import { verifyToken } from './config/jwt';
import { checkSession } from './lib/sessions';
import guildRoutes from './routes/guilds';
import guildForumRoutes from './routes/guildForum';
import messagesRoutes from './routes/messages';
import forumRoutes from './routes/forum';
import newsRoutes from './routes/news';
import manualRoutes from './routes/manual';
import { takeWeeklySnapshot, weekHasSnapshot } from './services/weeklySnapshot';
import { nextGameWeekStart } from './lib/gameTime';
import { pruneChatHistory } from './services/chatRetention';
import highscoresRoutes from './routes/highscores';
import groundItemsRoutes from './routes/groundItems';
import adminRoutes from './routes/admin';
import adminContentRoutes from './routes/adminContent';
import adminManualRoutes from './routes/adminManual';
import adminEventsRoutes from './routes/adminEvents';
import adminChronicleRoutes from './routes/adminChronicle';
import adminCrierRoutes from './routes/adminCrier';
import adminQuestsRoutes from './routes/adminQuests';
import adminIsletNamesRoutes from './routes/adminIsletNames';
import adminAntiCheatRoutes from './routes/adminAntiCheat';
import countdownRoutes from './routes/countdown';
import { startCountdownSweep } from './services/countdown';
import { logMutations } from './services/staffLog';
import { holdGate } from './services/tradeHold';
import { loadServerFlags } from './services/serverFlags';
import { startItemCensus } from './services/itemCensus';
import { startBackupWatch } from './services/backupWatch';
import { liveness } from './services/serverHealth';
import reportRoutes from './routes/reports';
import adminStaffRoutes from './routes/adminStaff';
import crierRoutes from './routes/crier';
import journalRoutes from './routes/journal';
import museumRoutes from './routes/museum';
import talersRoutes from './routes/talers';
import paddleWebhookRoutes from './routes/paddleWebhook';
import storeRoutes from './routes/store';
import talarRoutes from './routes/talar';
import churchRoutes from './routes/church';
import marketplaceRoutes from './routes/marketplace';
import shopRoutes from './routes/shops';
import paletteRoutes from './routes/palettes';
import settingsRoutes from './routes/settings';
import { generalLimit, authLimit, chatReadLimit, forumLimit, guestLimit, registerLimit } from './middleware/rateLimit';
import playerRoutes from './routes/player';
import locationRoutes from './routes/location';
import inventoryRoutes from './routes/inventory';
import tradeRoutes from './routes/trades';
import questRoutes from './routes/quests';
import npcRoutes from './routes/npcs';
import { issueBotCheck, hasPendingBotCheck } from './services/botCheck';
import { markOffline, markOnline, recordSeen, OFFLINE_GRACE_MS } from './lib/presence';
import huntingRoutes from './routes/hunting';
import combatRoutes from './routes/combat';
import foragingRoutes from './routes/foraging';
import farmingRoutes from './routes/farming';
import husbandryRoutes from './routes/husbandry';
import propertyRoutes from './routes/property';
import tallyRoutes from './routes/tally';
import brewingRoutes from './routes/brewing';
import roundRoutes from './routes/rounds';
import recipeRoutes from './routes/recipes';
import tanningRoutes from './routes/tanning';
import trappingRoutes from './routes/trapping';
import fishingRoutes from './routes/fishing';
import lootLogRoutes from './routes/lootLog';
import clientErrorRoutes from './routes/clientErrors';
import ignoreRoutes from './routes/ignores';
import friendRoutes from './routes/friends';
import { AVATAR_DIR, AVATAR_URL_PREFIX } from './services/avatars';
import { fillMissingCases } from './services/museum';
import { caseSilhouette, SILHOUETTE_URL_PREFIX } from './services/museumSilhouettes';

dotenv.config();

export const logger = createLogger({
  level: 'info',
  format: format.combine(
    format.timestamp(),
    format.colorize(),
    format.printf(({ timestamp, level, message }) => {
      return `[${timestamp}] ${level}: ${message}`;
    })
  ),
  transports: [new transports.Console()],
});

// Who is online now lives in lib/realtime.ts (isOnline / onlinePlayers), so
// asking the question no longer drags a game server into the asker. There is
// deliberately no re-export here: nothing imports one, and a top-level call out
// to another module is what made this file's load order matter in the first
// place.

// Exported, with `server` below, so a script can drive the real app with its
// real middleware order (scripts/raceCheck.ts does). Importing this file never
// starts anything; see the require.main block at the bottom.
export const app = express();
// Capture the raw body alongside parsed JSON — Paddle webhook signatures are
// HMAC'd over the exact bytes received, so verification needs the raw payload.
app.use(express.json({
  verify: (req, _res, buf) => {
    (req as any).rawBody = buf;
  },
}));
app.set('trust proxy', 1);
// Player avatars (services/avatars.ts). Mounted ahead of the API's no-store
// header and rate limit: a forum page shows a dozen at once, and each file's
// name carries its content hash, so it never changes and may be cached for good.
app.use(AVATAR_URL_PREFIX, express.static(AVATAR_DIR, {
  immutable: true,
  maxAge: '365d',
  index: false,
  fallthrough: false,
  setHeaders: (res) => { res.setHeader('X-Content-Type-Options', 'nosniff'); },
}));
// Museum silhouettes (services/museumSilhouettes.ts): the outline in a case a
// player has not filled, at an address that names only the case. Ahead of the
// no-store header and rate limit for the same reason as avatars: an exhibit
// shows dozens at once, and an outline only changes when its art does.
app.get(`${SILHOUETTE_URL_PREFIX}:file`, async (req, res) => {
  const match = /^(\d+)\.png$/.exec(String(req.params.file));
  const png = match ? await caseSilhouette(Number(match[1])) : null;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!png) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.end(png);
});
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  // This server's clock, in ms. Timers are sent as moments on this clock
  // (completesAt), so the client measures how far its own clock is from it
  // (lib/serverClock.ts) and counts down on ours, not the player's.
  res.setHeader('X-Server-Time', String(Date.now()))
  next()
})

import { logBalanceChecksAtStartup } from './services/balanceChecks';
import { SERVER_ERROR } from './lib/serviceResult';

// Audit finding 5: this reflected whatever origin asked, making every website
// an allowed origin. Mirrors the allow-list the socket server already uses.
const ALLOWED_ORIGINS = [
  'https://talaran.net',
  'https://www.talaran.net',
  'http://localhost:5173',
];

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
  }
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Talaran-Device, X-Talaran-Input');
  res.header('Access-Control-Expose-Headers', 'X-Server-Time');
  if (req.method === 'OPTIONS') {
    res.sendStatus(200);
    return;
  }
  next();
});

export const server = http.createServer(app);

// The socket server had its own origin list containing only localhost, so in
// production it worked purely by accident: apex visitors are same-origin and
// never trigger a CORS check at all. Anyone arriving on www.talaran.net was
// cross-origin, had every socket request blocked, and lost the entire live
// channel: no action completions, no chat, and no bot check prompt. Sharing
// ALLOWED_ORIGINS keeps the two lists from drifting apart again.
export const io = new Server(server, {
  cors: {
    origin: [
      ...ALLOWED_ORIGINS,
      'http://localhost:5174',
      'http://localhost:5175',
      'http://localhost:5176',
    ],
    methods: ['GET', 'POST'],
  },
});

// Hand the server to lib/realtime so services can push without importing this
// file. See the note there: the old `import { io } from '../index'` cycle boots
// a second game server when a CLI script reaches a service that pushes.
setRealtimeServer(io);

// Routes
// Read by an outside uptime monitor (docs/launch-ops.md): 503 when the
// database does not answer or the game tick has stopped (services/serverHealth.ts).
app.get('/health', async (_req, res) => {
  const live = await liveness();
  if (live.ok) res.json({ status: 'ok', game: 'Talaran' });
  else res.status(503).json({ status: 'down', game: 'Talaran', problem: live.problem });
});

// Audit finding 2: Express only applies middleware to routes registered AFTER
// it. This sat below ~30 mounts, leaving them all unthrottled.
app.use('/api', generalLimit);

// Guest creation gets its own, tighter budget before the shared auth limit.
app.use('/api/auth/guest', guestLimit);
app.use(['/api/auth/register', '/api/auth/upgrade'], registerLimit);
app.use('/api/auth', authLimit, authRoutes);
// chatLimit and chatReadLimit existed but were never applied. They are applied
// per route inside routes/chat.ts, NOT here: mounting the 30-per-minute send
// limit across the whole router also counted every history GET against it, and
// ChatPanel fetches seven of those on each mount. A couple of reloads inside a
// minute was enough to make chat refuse to send, which read as a bug in chat
// rather than as a rate limit doing its job.
app.use('/api/chat', chatRoutes);
app.use('/api/forum', forumLimit, forumRoutes);
app.use('/api/actions', actionRoutes);
app.use('/api/player', playerRoutes);
app.use('/api/location', locationRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/travel', travelRoutes);
app.use('/api/equipment', equipmentRoutes);
app.use('/api/workstations', workstationRoutes);
app.use('/api/buffs', buffRoutes);
app.use('/api/feats', featRoutes);
app.use('/api/items', itemRoutes);
app.use('/api/records', recordRoutes);
app.use('/api/mining', miningRoutes);
app.use('/api/smithing', smithingRoutes);
app.use('/api/carpentry', carpentryRoutes);
app.use('/api/hints', hintsRoutes);
// Mounted before /api/guilds so a :param route cannot swallow /forum.
app.use('/api/guilds/forum', guildForumRoutes);
app.use('/api/guilds', guildRoutes);
app.use('/api/messages', messagesRoutes);
app.use('/api/news', newsRoutes);
// Public: the manual must render for logged-out visitors.
app.use('/api/manual', manualRoutes);
app.use('/api/highscores', highscoresRoutes);
app.use('/api/ground-items', holdGate(/^\/drop$/), groundItemsRoutes);
app.use('/api/admin/content', logMutations('content'), adminContentRoutes);
app.use('/api/admin/manual', logMutations('manual'), adminManualRoutes);
app.use('/api/admin/events', logMutations('events'), adminEventsRoutes);
app.use('/api/admin/chronicle', logMutations('chronicle'), adminChronicleRoutes);
app.use('/api/admin/crier', logMutations('polls'), adminCrierRoutes);
app.use('/api/admin/quests', logMutations('quests'), adminQuestsRoutes);
app.use('/api/admin/islet-names', logMutations('islet_names'), adminIsletNamesRoutes);
app.use('/api/admin/anticheat', logMutations('anticheat'), adminAntiCheatRoutes);
app.use('/api/countdown', logMutations('countdown'), countdownRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/client-errors', clientErrorRoutes);
app.use('/api/ignores', ignoreRoutes);
app.use('/api/friends', friendRoutes);
app.use('/api/away', awayRoutes);
app.use('/api/tips', tipRoutes);
app.use('/api/admin/staff', logMutations('staff'), adminStaffRoutes);
app.use('/api/crier', crierRoutes);
app.use('/api/journal', journalRoutes);
app.use('/api/museum', museumRoutes);
app.use('/api/talers', talersRoutes);
app.use('/api/paddle', paddleWebhookRoutes);
app.use('/api/store', holdGate(/^\/gift$/), storeRoutes);
app.use('/api/talar', talarRoutes);
app.use('/api/church', churchRoutes);
app.use('/api/marketplace', marketplaceRoutes);
app.use('/api/shops', holdGate(), shopRoutes);
app.use('/api/palettes', paletteRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/guild-hall', holdGate(), guildHallRoutes);
app.use('/api/boats', boatRoutes);
app.use('/api/hires', holdGate(), hireRoutes);
app.use('/api/voyages', voyageRoutes);
app.use('/api/trades', holdGate(), tradeRoutes);
app.use('/api/quests', questRoutes);
app.use('/api/npcs', npcRoutes);
app.use('/api/hunting', huntingRoutes);
app.use('/api/combat', combatRoutes);
app.use('/api/foraging', foragingRoutes);
app.use('/api/farming', farmingRoutes);
app.use('/api/husbandry', husbandryRoutes);
app.use('/api/property', propertyRoutes);
app.use('/api/tally', tallyRoutes);
app.use('/api/brewing', brewingRoutes);
app.use('/api/rounds', roundRoutes);
app.use('/api/recipes', recipeRoutes);
app.use('/api/tanning', tanningRoutes);
app.use('/api/trapping', trappingRoutes);
app.use('/api/fishing', fishingRoutes);
app.use('/api/loot-log', lootLogRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/chronicle', chronicleRoutes);

// The last word on any error a route did not answer itself (audit §15, found
// item 3). Express 5 forwards a rejected async handler here; without this its
// default handler answered with an HTML page, which the client cannot read (the
// player saw "Request failed: 500") and which carries a stack trace wherever
// NODE_ENV is not "production". Errors Express marks as the client's (a body
// that is not JSON, or too large) keep their 4xx; everything else is logged and
// answered as a server error.
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  const status = Number(err?.status ?? err?.statusCode);
  if (status >= 400 && status < 500) {
    res.status(status).json({ error: status === 413 ? 'Request too large' : 'Bad request' });
    return;
  }
  logger.error(`Unhandled error on ${req.method} ${req.originalUrl}: ${err?.stack ?? err}`);
  res.status(500).json({ error: SERVER_ERROR });
});

// Socket.io.
//
// Identity is established ONCE here, from the JWT in the handshake, and never
// from anything the client says afterwards. Previously `join` took a player id
// straight from the client, so any browser console could join any player's room
// and receive their private messages, trade offers, quest rewards, vein
// discoveries, and their guild's chat.
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token || typeof token !== 'string') {
    return next(new Error('unauthorized'));
  }

  let payload;
  try {
    payload = verifyToken(token);
  } catch {
    return next(new Error('unauthorized'));
  }
  if (!payload?.playerId) return next(new Error('unauthorized'));

  // The same check every HTTP request gets (audit H1). A banned player, or a
  // session ended by a password reset, used to keep a live socket and keep
  // receiving pushes; the ban's force_logout emit only worked on a client that
  // chose to honour it.
  checkSession(payload)
    .then((verdict) => {
      if (!verdict.ok) return next(new Error('unauthorized'));
      socket.data.playerId = payload.playerId;   // authoritative
      next();
    })
    .catch(() => next(new Error('unauthorized')));
});

// Put each player in their own room for targeted messages
io.on('connection', (socket) => {
  logger.info(`Socket connected: ${socket.id}`);
  // Every game connection, by device and address (services/connections.ts).
  if (socket.data.playerId) {
    const seen = seenFromSocket(socket);
    recordConnection(socket.data.playerId, seen, 'socket');
    // Its start and end, for "playing at once" (services/accountLinks.ts).
    void openSession(socket.data.playerId, seen).then((id) => {
      if (socket.connected) socket.data.sessionId = id;
      else closeSession(id);
    });
  }
  // When this tab last had a waiting bot check sent to it (see page_visibility).
  let lastVisibleResend = 0;

  // Put this socket in the rooms of the place the player stands, leaving any
  // others (audit M6: the server reads the place, never the client). Called
  // when the page asks after arriving somewhere, AND when the socket joins:
  // on a fresh page the game loads its location before the socket exists, so
  // its request went nowhere and the player sat in no location room until
  // their first journey, hearing none of the place's pushes (ground items,
  // portals, "Players here"; forum, 2026-11-04).
  const joinLocationRooms = async () => {
    const playerId: number = socket.data.playerId;
    if (!playerId) return;

    try {
      const player = await db('players').where({ id: playerId }).select('current_location_id').first();
      const locationId = player?.current_location_id;

      let leftLocation: number | null = null;
      socket.rooms.forEach(room => {
        if (room.startsWith('location_') || room.startsWith('region_')) {
          if (room.startsWith('location_')) leftLocation = Number(room.slice('location_'.length));
          socket.leave(room);
        }
      });
      if (!locationId) return;

      socket.join(`location_${locationId}`);
      // Arrived (by road, portal or respawn; the client re-joins after each),
      // or came online: the place left and the place reached both update
      // their "Players here". A re-join where they already were sends nothing.
      if (leftLocation !== locationId) announcePlayersHere(leftLocation, locationId);
      const location = await db('locations').where({ id: locationId }).first();
      if (location?.region) {
        socket.join(`region_${location.region.replace(/ /g, '_')}`);
      }
    } catch (err) {
      logger.error(`Location join error: ${err}`);
    }
  };

  // The client still emits 'join', but its argument is ignored: the id comes
  // from the verified handshake. No client change is needed.
  socket.on('join', async () => {
    const playerId: number = socket.data.playerId;
    if (!playerId) return;

    socket.join(`player_${playerId}`);
    // Counts as on screen until the page says otherwise (lib/pageVisibility.ts).
    setPageVisibility(socket.id, playerId, true);
    markOnline(playerId);   // second presence signal; see lib/presence.ts
    // Staff hear staff alerts at once (services/staffAlerts.ts).
    db('players').where({ id: playerId }).first('is_admin', 'is_mod')
      .then((p) => { if (p?.is_admin || p?.is_mod) socket.join('staff'); })
      .catch(() => { /* alerts still wait in the admin panel */ });
    noteInput(playerId);    // opening the game is input (services/idleLogout.ts)
    // Back: what the work brought in while away is shown now, and the next absence starts afresh (services/away.ts).
    noteReturn(playerId).catch(() => { /* the note waits; it is shown on the next return */ });
    // Away on an islet past the grace: home to port before last_seen is
    // stamped (services/voyages.ts; nobody is stranded).
    await bringHomeIfAway(playerId, OFFLINE_GRACE_MS);
    void recordSeen(playerId);
    logger.info(`Player ${playerId} joined their socket room`);

    // Into the rooms of where they stand, which also tells the people there
    // they have come online.
    await joinLocationRooms();

    // Re-send bot check if one is still outstanding for this player.
    try {
      const player = await db('players').where({ id: playerId }).first();
      if (player && player.bot_check_answer !== null) {
        lastVisibleResend = Date.now();   // the visibility report just behind this needn't send it again
        await issueBotCheck(playerId);
        logger.info(`Re-sent bot check to reconnecting player ${playerId}`);
      }
    } catch (err) {
      logger.error(`Bot check reconnect error: ${err}`);
    }

    // Join guild room if in a guild
    try {
      const player = await db('players').where({ id: playerId }).select('guild_id').first();
      if (player?.guild_id) {
        socket.join(`guild_${player.guild_id}`);
      }
    } catch (err) {
      logger.error(`Guild room join error: ${err}`);
    }
  });

  // A page coming back on screen asks whether its socket still reaches us.
  // A phone often hands back a socket that looks open and is dead, and
  // socket.io takes up to a minute to notice, so chat sat frozen
  // (lib/socket.ts on the client reconnects when this goes unanswered).
  // A click, a key, or a scroll on the page, at most every 20 seconds
  // (client lib/socket.ts). Keeps the player out of the idle logout.
  socket.on('activity', () => {
    if (socket.data.playerId) noteInput(socket.data.playerId);
  });

  // The page's click and key timing, one summary a minute (services/inputTelemetry.ts).
  // At most one every 20 seconds a tab; anything faster is not the page's own timer.
  let lastTelemetry = 0;
  socket.on('telemetry', (summary: unknown) => {
    if (!socket.data.playerId || Date.now() - lastTelemetry < 20_000) return;
    lastTelemetry = Date.now();
    addMinute(socket.data.playerId, summary);
  });

  socket.on('alive', (ack: unknown) => {
    if (typeof ack === 'function') ack(true);
  });

  // The page reports whether it is on screen, so push notifications go only to
  // a player who is not looking (services/pushNotify.ts).
  // Coming back to the game shows a waiting bot check straight away. A phone
  // that put the browser away often keeps (or quietly restores) its socket, so
  // the reconnect re-send above never fires and the check stayed hidden until
  // the player started something (Nathan, 2026-11-02). Throttled per tab.
  socket.on('page_visibility', async (visible: unknown) => {
    const playerId: number = socket.data.playerId;
    if (!playerId) return;
    setPageVisibility(socket.id, playerId, visible === true);
    if (visible !== true || Date.now() - lastVisibleResend < 10_000) return;
    lastVisibleResend = Date.now();
    try {
      const player = await db('players').where({ id: playerId }).first('bot_check_answer');
      if (player && hasPendingBotCheck(player)) await issueBotCheck(playerId);
    } catch (err) {
      logger.warn(`bot check re-send on return failed for player ${playerId}: ${err}`);
    }
  });

  socket.on('disconnect', async () => {
    forgetSocket(socket.id);
    closeSession(socket.data.sessionId);
    if (!socket.data.playerId) return;
    // Stamp the departure: players.last_seen starts the offline allowance. See
    // lib/presence.ts. The cancellation itself happens at resolution time, not
    // here, so a reconnect inside the allowance costs them nothing. Stamping
    // when another tab is still open is harmless; they were seen now.
    markOffline(socket.data.playerId);
    await recordSeen(socket.data.playerId);

    // Their last tab closed: they leave the "Players here" list where they stood.
    if (!isOnline(socket.data.playerId)) {
      try {
        const p = await db('players').where({ id: socket.data.playerId }).first('current_location_id');
        announcePlayersHere(p?.current_location_id);
      } catch (err) {
        logger.warn(`players-here on disconnect failed: ${err}`);
      }
    }

    // Cancel any active trades
    try {
      const trade = await db('trades')
        .where(function () {
          this.where({ player1_id: socket.data.playerId }).orWhere({ player2_id: socket.data.playerId })
        })
        .whereIn('status', ['pending', 'active'])
        .first();

      if (trade) {
        await db('trades').where({ id: trade.id }).update({ status: 'cancelled' });
        const otherId = trade.player1_id === socket.data.playerId ? trade.player2_id : trade.player1_id;
        io.to(`player_${otherId}`).emit('trade_cancelled', { reason: 'The other player disconnected.' });
      }
    } catch (err) {
      logger.error(`Trade disconnect cleanup error: ${err}`);
    }
  });

  // The argument is ignored (audit M6). This joined whatever location id the
  // client sent, and that location's region, so anyone could sit in any room
  // and read another island's region chat and every "Players here" push. The
  // client emits this after arriving somewhere, by which point travel has
  // already written the new location, so the server reads where the player
  // actually is. The old client keeps sending an id; it simply no longer
  // decides anything.
  socket.on('join_location', () => { void joinLocationRooms(); });
});

// ── Boot ────────────────────────────────────────────────────────────────────
//
// Everything below runs only when this file IS the program. It used to run on
// import, which meant anything reaching in for a constant, a type or `io`
// started a second server: the tick began, the schedulers armed, and port 3000
// was claimed. scripts/auditItemCoverage.ts hit exactly that, and any future
// script or test would have too.
//
// require.main is the module Node was started with, so this is true under
// `node dist/index.js` and `ts-node src/index.ts`, and false on every import.
if (require.main === module) {
  // Last line of defence (audit L-9). Node 22 ends the process on an unhandled
  // promise rejection, so one forgotten .catch on a fire-and-forget promise
  // could take the game down; log it and keep serving instead. An uncaught
  // EXCEPTION leaves the process in an unknown state: log it and exit, and pm2
  // starts a clean one.
  process.on('unhandledRejection', (reason) => {
    logger.error(`Unhandled promise rejection: ${reason instanceof Error ? reason.stack : reason}`);
  });
  process.on('uncaughtException', (err) => {
    logger.error(`Uncaught exception, exiting for pm2 to restart: ${err.stack ?? err}`);
    process.exit(1);
  });

  // Economy self-checks, once, at boot. A tab is only as good as somebody
  // remembering to open it; this way a deploy that leaves items unmapped or a
  // shelf mis-stocked says so in the pm2 log. Never throws, never blocks boot.
  // Inside this block because it reads the database: it used to run on every
  // import of this file, so any script that imported `io` ran it too.
  void logBalanceChecksAtStartup();

  // Every obtainable item gets its museum case, so new content (and anything
  // values:derive just priced) shows its empty silhouette. Adds only what is
  // missing; never throws.
  void fillMissingCases();

  // Start the game tick
  startGameTick(io);
  startPlaytimeTracking();
  startIdleLogout();
  startEvidenceKeeping();
  startCountdownSweep();
  startGroundItemSweep();
  startCrierSweep();
  startWorldEventScheduler();
  // Every committed pack change refreshes that player's pack (migration 20261102130000).
  startInventoryNotices();
  startPushNotifications();
  startAwayTally();
  startReadyReminders();
  startAccountDeletionSweep();

  startItemCensus();
  startBackupWatch();

  // Staff-only mode is read before the doors open (services/serverFlags.ts):
  // switched on before a restart, it must hold from the first request.
  const PORT = process.env.PORT || 3000;
  void loadServerFlags().finally(() => {
    server.listen(PORT, () => {
      logger.info(`Talaran server running on port ${PORT}`);
    });
  });

  // Take weekly snapshot on startup if not taken this week
  weekHasSnapshot()
    .then(has => { if (!has) takeWeeklySnapshot(); })
    .catch(err => logger.error(`Weekly snapshot check failed at boot: ${err}`));

  // Then at every Monday midnight on the game clock, worked out afresh each
  // time: a fixed seven-day timer drifted by an hour across a clock change.
  (function scheduleSnapshot() {
    setTimeout(() => {
      takeWeeklySnapshot();
      scheduleSnapshot();
    }, Math.max(60_000, nextGameWeekStart().getTime() - Date.now()));
  })();

  // Audit finding 7: chat_messages was never pruned. Daily, and once shortly
  // after boot so the first large backlog clears without waiting a day.
  setTimeout(function scheduleChatPrune() {
    pruneChatHistory();
    setTimeout(scheduleChatPrune, 24 * 60 * 60 * 1000);
  }, 60 * 1000);
}
