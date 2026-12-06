import { Router, Response } from 'express';
import { emotesFor } from '../services/cosmetics';
import db from '../db';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { startOfGameDay, nextGameMidnight } from '../lib/gameTime';
import { logger } from '../lib/logger';
import { badgeGlyph } from '../services/feats';
import { petEmoji } from '../services/pets';
import { chatLimit, chatReadLimit } from '../middleware/rateLimit';
import { pushToAll, pushToPlayer, pushToRoom } from '../lib/realtime';
import { cleanPublicText, FilterRefusal, SWEAR_NOTICE } from '../services/wordFilter';
import { isMutedNow } from '../lib/mute';
import { shareLootSource, LootShareRefusal, LOOT_SHARE_CHANNELS } from '../services/lootShares';
import { isIgnoring, ignoredIds, IGNORED_REFUSAL } from '../services/ignores';

// Channels a guest may post in.
const GUEST_CHAT_CHANNELS = ['help'];

const router = Router();

const CHANNEL_TYPES = ['world', 'region', 'guild', 'trade', 'help', 'whisper', 'server']; const MAX_MESSAGE_LENGTH = 500;
const HISTORY_DAYS = 2; // history view: today + yesterday

// The live chat box shows TODAY only and clears at Eastern midnight; the history
// view keeps the full HISTORY_DAYS window, so nothing is lost when the box resets.

// Turn "Forum > Category > Thread Title" breadcrumbs (typed or pasted) into inline
// link tokens the client renders as clickable forum links. Accepts > or › separators.
// The thread title runs from the 2nd separator up to wherever a real thread title matches,
// so it works whether the breadcrumb is the whole message or embedded in a sentence.
async function resolveForumBreadcrumbs(text: string): Promise<string> {
  // Stop players forging link tokens by typing them literally.
  text = text.replace(/\[\[FORUMLINK/gi, '[ [FORUMLINK');

  const m = /Forum\s*[>›]\s*([^>›\n]+?)\s*[>›]\s*(.+)/i.exec(text);
  if (!m) return text;

  const categoryName = m[1].trim();
  const remainder = m[2];                                  // text after the 2nd separator
  const remainderStart = m.index + m[0].length - m[2].length;

  const category = await db('forum_categories')
    .whereRaw('LOWER(name) = ?', [categoryName.toLowerCase()])
    .first();
  if (!category) return text;

  const threads = await db('forum_threads')
    .where({ category_id: category.id, is_deleted: false })
    .orderBy('last_post_at', 'desc');                       // most recent wins on a title tie

  const lower = remainder.toLowerCase();
  let best: any = null;
  for (const t of threads) {
    const title = (t.title || '').trim();
    if (title && lower.startsWith(title.toLowerCase())) {
      if (!best || title.length > best.title.trim().length) best = t;  // longest (most specific) title
    }
  }
  if (!best) return text;

  const titleEnd = remainderStart + best.title.trim().length;
  const display = text.slice(m.index, titleEnd).replace(/\]\]/g, ']');  // the breadcrumb as typed
  const token = `[[FORUMLINK|${best.id}|${display}]]`;
  return text.slice(0, m.index) + token + text.slice(titleEnd);
}

// Get chat history for a channel
router.get('/history/:channel', chatReadLimit, requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  const channel = Array.isArray(req.params.channel) ? req.params.channel[0] : req.params.channel;

  if (!CHANNEL_TYPES.includes(channel)) {
    res.status(400).json({ error: 'Invalid channel' });
    return;
  }

  try {
    const player = await db('players').where({ id: playerId }).first();
    // Today only. Yesterday's chat remains readable in the history view.
    const cutoff = startOfGameDay();

    // Badges are joined in rather than stored on the message, so history shows
    // what a player wears NOW. Storing it would freeze whatever they had on the
    // day they typed, and chat_messages has no column for it anyway.
    let query = db('chat_messages as cm')
      .leftJoin('players as p', 'p.id', 'cm.player_id')
      .leftJoin('feats as bf', 'bf.badge_key', 'p.worn_badge')
      .where('cm.channel', channel)
      .where('cm.sent_at', '>=', cutoff)
      // The NEWEST 200, put back in order below. Ascending with a limit kept
      // the day's first 200, so on a busy day a refresh showed chat up to
      // mid-afternoon and nothing after (2026-10-17).
      .orderBy('cm.sent_at', 'desc')
      .orderBy('cm.id', 'desc')
      .limit(200)
      .select('cm.*', 'p.worn_badge as badgeKey', 'bf.badge as badge');

    if (channel === 'region') {
      const location = await db('locations').where({ id: player.current_location_id }).first();
      const region = location?.region || 'Unknown';
      query = query.where('cm.region', region);
    }

  if (channel === 'guild') {
      if (!player.guild_id) {
        res.json({ messages: [], resetAt: nextGameMidnight().toISOString() })
        return
      }
      query = query.where('cm.guild_id', player.guild_id);
    }

    if (channel === 'whisper') {
      query = query.where('cm.player_id', playerId);
    }

    const messages = (await query).reverse();

    // Badges are resolved at read time from whoever sent the line, not stored
    // on it. A stored badge would freeze whatever the player wore that day, and
    // chat_messages has no column for one anyway. One lookup per distinct
    // sender, not per message.
    // By the sender's id, not the name on the line: a name changed since
    // (services/nameChange.ts) would otherwise lose its badge on old lines.
    // A whisper RECEIVED is filed under its reader (player_id is whose history
    // it is) with the sender only as a name, so its sender is found by that
    // name; by player_id every reply wore the reader's own badge (forum,
    // The_Bubbleman, 2026-12-04). A whisper sent starts "→ " and is the reader's.
    const received = (m: any) => m.channel === 'whisper' && !String(m.message ?? '').startsWith('→ ');
    const senders = [...new Set(messages.filter((m: any) => !received(m)).map((m: any) => m.player_id).filter(Boolean))];
    const senderNames = [...new Set(messages.filter(received).map((m: any) => String(m.player_name ?? '').toLowerCase()).filter(Boolean))];
    const worn = senders.length || senderNames.length
        ? await db('players as p')
            .leftJoin('feats as bf', 'bf.badge_key', 'p.worn_badge')
            // The worn pet beside the badge (services/pets.ts), and its emoji until its sprite exists.
            .leftJoin('pets as pt', 'pt.key', 'p.worn_pet')
            .where(q => {
              q.whereIn('p.id', senders.length ? senders : [-1]);
              if (senderNames.length) q.orWhereRaw('LOWER(p.username) = ANY(?)', [senderNames]);
            })
            .select('p.id', 'p.username', 'p.worn_badge as badgeKey', 'bf.badge as badge', 'p.name_color as nameColor',
              'p.worn_pet as petKey', 'pt.emoji as petEmoji')
        : [];
    const byId = new Map(worn.map((w: any) => [Number(w.id), w]));
    const byName = new Map(worn.map((w: any) => [String(w.username).toLowerCase(), w]));
    for (const m of messages as any[]) {
        const w = received(m) ? byName.get(String(m.player_name ?? '').toLowerCase()) : byId.get(Number(m.player_id));
        m.badgeKey = w?.badgeKey ?? null;
        m.badge = w?.badge ?? null;
        m.nameColor = w?.nameColor ?? null;
        m.petKey = w?.petKey ?? null;
        m.petEmoji = w?.petEmoji ?? null;
    }

    res.json({ messages, resetAt: nextGameMidnight().toISOString() });
  } catch (err) {
    logger.error(`Chat history error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

/**
 * The full read window, for the history view.
 *
 * Named /archive rather than /history because GET /history/:channel already
 * exists and is the LIVE chat box: it returns today only and resets at Eastern
 * midnight. This one spans HISTORY_DAYS and is what the history panel reads.
 *
 * The live chat box caps at 200 messages, so a busy day scrolls out of reach
 * within the window players are supposed to be able to see. This returns
 * everything inside HISTORY_DAYS, paged backwards from newest.
 *
 * Deliberately the same visibility rules as GET /: region is resolved from where
 * you are standing, guild from your membership, whispers to you only. History is
 * a longer look at your own chat, not a wider one.
 */
router.get('/archive', chatReadLimit, requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  const channel = String(req.query.channel || 'world');
  const before = req.query.before ? new Date(String(req.query.before)) : null;
  const PAGE = 300;

  try {
    const player = await db('players').where({ id: playerId }).first();
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - HISTORY_DAYS);

    let query = db('chat_messages')
      .where('channel', channel)
      .where('sent_at', '>=', cutoff)
      .orderBy('sent_at', 'desc')
      .limit(PAGE + 1);            // one extra to detect another page

    if (before && !isNaN(before.getTime())) {
      query = query.where('sent_at', '<', before);
    }

    if (channel === 'region') {
      const location = await db('locations').where({ id: player.current_location_id }).first();
      query = query.where('region', location?.region || 'Unknown');
    }

    if (channel === 'guild') {
      if (!player.guild_id) {
        res.json({ messages: [], hasMore: false });
        return;
      }
      query = query.where('guild_id', player.guild_id);
    }

    if (channel === 'whisper') {
      query = query.where('player_id', playerId);
    } else {
      // Not the lines of anyone this reader ignores (services/ignores.ts).
      // Server lines have no player, and NOT IN would drop them too.
      const ignored = await ignoredIds(playerId);
      if (ignored.length) query = query.where((q) => q.whereNull('player_id').orWhereNotIn('player_id', ignored));
    }

    const rows = await query;
    const hasMore = rows.length > PAGE;
    const page = hasMore ? rows.slice(0, PAGE) : rows;

    // Fetched newest-first for the limit to mean the right thing; returned
    // oldest-first so the client can render it in reading order.
    res.json({ messages: page.reverse(), hasMore });
  } catch (err) {
    logger.error(`Chat history error: ${err}`);
    res.status(500).json({ error: 'Server error' });
  }
});

// Send a chat message
router.post('/send', chatLimit, requireAuth, async (req: AuthRequest, res: Response) => {
  const playerId = req.player!.playerId;
  const { channel } = req.body;
  // A non-string here used to reach .trim() and 500.
  let message: string = typeof req.body.message === 'string' ? req.body.message : '';

  // A loot log source shared to the channel (services/lootShares.ts): the
  // client names the source, and the server builds the line and its card from
  // the sender's own log. It goes through every rule below like any line.
  const lootShare: string | null = typeof req.body.lootShare === 'string' ? req.body.lootShare : null;
  if (req.body.lootShare !== undefined && (lootShare === null || !lootShare.trim())) {
    res.status(400).json({ error: 'Choose something from your loot log to share.' });
    return;
  }
  if (lootShare !== null) {
    if (!LOOT_SHARE_CHANNELS.includes(channel)) {
      res.status(400).json({ error: 'A loot log is shared to World, Region, Guild, Trade, or Help.' });
      return;
    }
    // Stands in for the text until the share is made, so the checks below see a line.
    message = lootShare.slice(0, MAX_MESSAGE_LENGTH);
  }

  // An emote: "/me waves" reads in chat as "Pendragon waves", in italics
  // (ChatMessageLine.tsx). Stored as "/me <action>", normalised here, so
  // history, moderation and the logs show it as typed, with no new column.
  const emote = lootShare === null ? /^\s*\/me(?:\s+([\s\S]*))?$/i.exec(message) : null;
  if (emote) {
    const action = (emote[1] ?? '').trim();
    if (!action) {
      res.status(400).json({ error: 'Say what you do after /me, as in: /me waves.' });
      return;
    }
    message = `/me ${action}`;
  }

  if (!message || message.trim().length === 0) {
    res.status(400).json({ error: 'Message cannot be empty' });
    return;
  }

  if (message.length > MAX_MESSAGE_LENGTH) {
    res.status(400).json({ error: `Message too long (max ${MAX_MESSAGE_LENGTH} characters)` });
    return;
  }

  // What kind of message this IS, decided before any rule is applied to it.
  //
  // A whisper is recognised by its content (`name@message`), not by the channel
  // it arrives on. The guest and mute rules used to be applied to the `channel`
  // field and the whisper parsed afterwards, so a guest could whisper anyone by
  // posting on Help, and a muted guild member by posting on Guild (audit M7).
  // A whisper is its own channel, and every rule below judges that one.
  //
  // Names may hold single spaces and hyphens (cleanUsername), so the name is
  // everything before the first @. A one-word name is a whisper whether or not
  // anyone has it, so a typo is told "not found"; a name with a space or a
  // hyphen ("Old Tom@hello") is a whisper only when that player exists, so an
  // ordinary line such as "selling oak@5g each" still posts where it was sent.
  // Matched case-insensitively: usernames are unique regardless of case.
  const at = /^([A-Za-z0-9 _-]{1,32})@([\s\S]+)$/.exec(message);
  let whisperMatch: { typedName: string; body: string; target: any } | null = null;
  if (at && at[1] === at[1].trim() && lootShare === null) {
    const target = await db('players').whereRaw('LOWER(username) = LOWER(?)', [at[1]]).first();
    if (target || /^\w+$/.test(at[1])) whisperMatch = { typedName: at[1], body: at[2], target };
  }
  const effectiveChannel: string = whisperMatch ? 'whisper' : channel;

  // Guests get Help, and nothing that broadcasts to the whole island. Silencing
  // a trial player entirely makes the game feel dead, and Help is exactly where
  // someone on their first hour belongs anyway. Reading every channel stays
  // open: watching the world talk is a large part of what sells the game.
  // Whispers are closed to guests too: a throwaway account that can message any
  // player privately is the easiest harassment tool there is.
  const guestRow = await db('players')
    .select('is_guest')
    .where({ id: playerId })
    .first();
  if (guestRow?.is_guest && !GUEST_CHAT_CHANNELS.includes(effectiveChannel)) {
    res.status(403).json({
      error: 'Guests can only post in Help. Claim your character to talk everywhere.',
      reason: 'guest',
    });
    return;
  }

  if (effectiveChannel === 'guild') {
    const playerCheck = await db('players').where({ id: playerId }).first();
    if (!playerCheck.guild_id) {
      res.status(400).json({ error: 'You must be in a guild to use guild chat.' });
      return;
    }
  }

  try {
    const player = await db('players').where({ id: playerId }).first();
    // A mute still leaves guild chat open, and nothing else: in particular
    // not a whisper that happens to have been posted on the guild channel.
    if (effectiveChannel !== 'guild' && await isMutedNow(player)) {
      res.status(403).json({ error: 'You are muted and cannot send chat messages.' });
      return;
    }
    const location = await db('locations').where({ id: player.current_location_id }).first();
    const region = location?.region || 'Unknown';

    // Whisper syntax (playername@message), matched and looked up once, above.
    if (whisperMatch) {
      const typedName = whisperMatch.typedName;
      const whisperMessage = whisperMatch.body.trim();
      const targetPlayer = whisperMatch.target;

      if (!targetPlayer) {
        res.status(404).json({ error: `Player "${typedName}" not found` });
        return;
      }

      // Ignored by them (services/ignores.ts): nothing is stored or sent.
      if (await isIgnoring(targetPlayer.id, playerId)) {
        res.status(400).json({ error: IGNORED_REFUSAL.whisper });
        return;
      }

      // Use the stored spelling from here on, so the whisper is labelled and
      // filed under the player's real name rather than however it was typed.
      const targetName = targetPlayer.username;

      const now = new Date();
      const timestamp = now.toTimeString().slice(0, 5);

      // Emotes the sender owns (services/cosmetics.ts), fixed on the line.
      const whisperEmotes = await emotesFor(playerId, whisperMessage);
      // The sender's badge, name color, and pet, as a public line carries them,
      // so a live whisper looks as it will after a reload.
      const whisperData = {
        type: 'whisper',
        from: player.username,
        badgeKey: player.worn_badge || null,
        badge: await badgeGlyph(player.worn_badge || null),
        nameColor: player.name_color || null,
        petKey: player.worn_pet || null,
        petEmoji: player.worn_pet ? (await petEmoji()).get(player.worn_pet) ?? null : null,
        to: targetName,
        message: whisperMessage,
        emotes: whisperEmotes,
        timestamp,
        sentAt: now.toISOString(),
        guildTag: null, // will add later
      };

      const [sentRow] = await db('chat_messages').insert({
        player_id: playerId,
        channel: 'whisper',
        region: null,
        guild_id: null,
        message: `→ ${targetName}: ${whisperMessage}`,
        player_name: player.username,
        guild_tag: player.guild_tag || null,
        emotes: whisperEmotes,
        sent_at: now,
      }).returning('id');

      // Also save received whisper for the target
      const [receivedRow] = await db('chat_messages').insert({
        player_id: targetPlayer.id,
        channel: 'whisper',
        region: null,
        guild_id: null,
        message: whisperMessage,
        player_name: player.username,
        guild_tag: player.guild_tag || null,
        emotes: whisperEmotes,
        sent_at: now,
      }).returning('id');

      // Each side gets its own row's id, the id its history holds, so the chat
      // box knows a reloaded line is the one it already shows (a made-up id
      // showed every whisper twice after a reload, forum 2026-11-08).
      pushToPlayer(targetPlayer.id, 'whisper', { ...whisperData, id: receivedRow.id });
      pushToPlayer(playerId, 'whisper_sent', { ...whisperData, id: sentRow.id });

      // Who it went to, so the chat box can keep "Name@" for the next line.
      res.json({ success: true, whisperTo: targetName });
      return;
    }

    const now = new Date();
    const timestamp = now.toTimeString().slice(0, 5);
    // The language filter (services/wordFilter.ts): every public channel, not
    // guild chat (whispers returned above). Run on what was typed, before forum
    // links are expanded, so their markup is never touched. A slur is refused
    // and flagged; swears become silly words and the sender is told.
    let typed = message.trim();
    let notice: string | null = null;
    // A loot share's line is the server's own words, so the filter has nothing to judge.
    let lootShareId: number | null = null;
    if (lootShare !== null) {
      try {
        const share = await shareLootSource(playerId, lootShare);
        lootShareId = share.id;
        typed = share.title;
      } catch (err) {
        if (err instanceof LootShareRefusal) { res.status(400).json({ error: err.message }); return; }
        throw err;
      }
    }
    if (channel !== 'guild' && lootShare === null) {
      try {
        const cleaned = await cleanPublicText(playerId, `chat:${channel}`, typed);
        typed = cleaned.text;
        if (cleaned.changed) notice = SWEAR_NOTICE;
      } catch (err) {
        if (err instanceof FilterRefusal) { res.status(400).json({ error: err.message }); return; }
        throw err;
      }
    }
    const processedMessage = lootShare !== null ? typed : await resolveForumBreadcrumbs(typed);
    // Emotes the sender owns (services/cosmetics.ts), fixed on the line when sent.
    const emotes = lootShare !== null ? null : await emotesFor(playerId, typed);

    const chatMessage = await db('chat_messages').insert({
      player_id: playerId,
      channel,
      region: channel === 'region' ? region : null,
      guild_id: player.guild_id || null,
      message: processedMessage,
      player_name: player.username,
      guild_tag: player.guild_tag || null,
      emotes,
      loot_share_id: lootShareId,
      // No badge columns here. chat_messages has none, and adding them to the
      // insert made every send fail with "Server error". The badge rides on the
      // EMITTED payload below instead, resolved fresh each time, which is also
      // correct: a stored badge would freeze whatever you wore that day.
      sent_at: now,
    }).returning('*');

    const messageData = {
      id: chatMessage[0].id,
      channel,
      // Who sent it, so a chat box can hide a player its reader ignores
      // (services/ignores.ts). By id, which survives a name change.
      playerId,
      playerName: player.username,
      guildTag: player.guild_tag || null,
      badgeKey: player.worn_badge || null,
      badge: await badgeGlyph(player.worn_badge || null),
      // A supporter's name color (services/store.ts NAME_COLORS), or none.
      nameColor: player.name_color || null,
      // The worn pet beside the badge (services/pets.ts).
      petKey: player.worn_pet || null,
      petEmoji: player.worn_pet ? (await petEmoji()).get(player.worn_pet) ?? null : null,
      message: processedMessage,
      emotes,
      // A shared loot log's card (GET /api/loot-log/shares/:id).
      lootShareId,
      timestamp,
      sentAt: now.toISOString(),
      region: channel === 'region' ? region : null,
    };

    // Emit to appropriate room
    if (channel === 'world' || channel === 'trade' || channel === 'help') {
      pushToAll(`chat_${channel}`, messageData);
    } else if (channel === 'region') {
      pushToRoom(`region_${region.replace(/ /g, '_')}`, 'chat_region', messageData);
      pushToPlayer(playerId, 'chat_region', messageData);
    } else if (channel === 'guild') {
      if (!player.guild_id) {
        res.status(400).json({ error: 'You must be in a guild to use guild chat.' });
        return;
      }
      pushToRoom(`guild_${player.guild_id}`, 'chat_guild', messageData);
    }

    logger.info(`[${channel}] ${player.username}: ${message.trim()}`);
    res.json({ success: true, message: messageData, notice });
  } catch (err) {
    logger.error(`Chat send error: ${err}`);
    console.error('Chat send full error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

export default router;