import db from '../db'
import { logger } from '../lib/logger'
import { pushToAll } from '../lib/realtime'
import { badgeGlyph } from './feats'
import { petEmoji } from './pets'

/**
 * A newcomer's arrival in world chat (Nathan, 2026-12-11): one quiet line, an
 * emote in the player's own name ("/me ...", drawn in italics by
 * ChatMessageLine.tsx), never a [SERVER] line. Said once: when a registered
 * player first puts the welcome screen away (routes/player.ts welcome-seen,
 * whose conditional update is the gate), or when a guest claims their
 * character (routes/auth.ts), since a guest is not announced while a guest.
 * Never awaited by the caller's response, and a failure only logs.
 */

export const ARRIVAL_LINE = '/me has arrived in Talaran.'

export async function announceArrival(playerId: number): Promise<void> {
    try {
        const player = await db('players').where({ id: playerId })
            .first('username', 'is_guest', 'guild_id', 'guild_tag', 'worn_badge', 'name_color', 'worn_pet')
        if (!player || player.is_guest) return
        const now = new Date()
        const [row] = await db('chat_messages').insert({
            player_id: playerId,
            channel: 'world',
            region: null,
            guild_id: player.guild_id || null,
            message: ARRIVAL_LINE,
            player_name: player.username,
            guild_tag: player.guild_tag || null,
            sent_at: now,
        }).returning('id')
        // The same shape as a line a player sends (routes/chat.ts), so the chat
        // box draws it as any other emote, badge and all.
        pushToAll('chat_world', {
            id: row.id,
            channel: 'world',
            playerId,
            playerName: player.username,
            guildTag: player.guild_tag || null,
            badgeKey: player.worn_badge || null,
            badge: await badgeGlyph(player.worn_badge || null),
            nameColor: player.name_color || null,
            petKey: player.worn_pet || null,
            petEmoji: player.worn_pet ? (await petEmoji()).get(player.worn_pet) ?? null : null,
            message: ARRIVAL_LINE,
            emotes: null,
            lootShareId: null,
            timestamp: now.toTimeString().slice(0, 5),
            sentAt: now.toISOString(),
            region: null,
        })
    } catch (err) {
        logger.warn(`[arrivals] announcing player ${playerId} failed: ${err}`)
    }
}
