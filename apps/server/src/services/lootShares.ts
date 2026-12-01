import db from '../db';
import { getLootLog, LootLogSource } from './lootLog';

// A loot log source shared to chat (Nathan, 2026-12-01; migration
// 20261202120000). The chat send route (routes/chat.ts) takes a `lootShare`
// naming one of the sender's own sources, and this freezes that source as it
// stands now. The card other players open is read from the frozen copy, never
// from the sender's live log, so clearing it afterwards changes nothing, and
// the client never sends what was earned: only which source.

/** One share of the same source a minute, so a log cannot flood a channel. */
export const LOOT_SHARE_COOLDOWN_SECONDS = 60;

/** The channels a loot log can be shared to (never a whisper). */
export const LOOT_SHARE_CHANNELS = ['world', 'region', 'guild', 'trade', 'help'];

export class LootShareRefusal extends Error {}

export interface LootShareCard {
    id: number;
    playerName: string | null;
    source: string;
    actions: number;
    totalValue: number | null;
    items: LootLogSource['items'];
    xp: LootLogSource['xp'];
    firstAt: string;
    lastAt: string;
    sharedAt: string;
}

/** The chat line's text: the source's head as the log draws it. */
export function lootShareTitle(s: { source: string; totalValue: number | null; actions: number }): string {
    const worth = s.totalValue !== null ? ` · ${s.totalValue.toLocaleString('en-US')}g` : '';
    return `${s.source}${worth} · ×${s.actions.toLocaleString('en-US')}`;
}

/**
 * Freeze one of the player's sources for sharing. Refuses a source that is not
 * in their log, and a second share of the same source within the cooldown; the
 * player row is locked so two taps at once make one share, not two.
 */
export async function shareLootSource(playerId: number, source: string): Promise<{ id: number; title: string }> {
    const live = (await getLootLog(playerId)).sources.find((s) => s.source === source);
    if (!live) throw new LootShareRefusal('That is no longer in your loot log.');
    if (live.items.length === 0 && live.xp.length === 0) throw new LootShareRefusal('There is nothing in that one to show yet.');

    return await db.transaction(async (trx) => {
        await trx('players').where({ id: playerId }).forNoKeyUpdate().first('id');
        const recent = await trx('loot_shares')
            .where({ player_id: playerId, source })
            .where('created_at', '>', trx.raw(`now() - interval '${LOOT_SHARE_COOLDOWN_SECONDS} seconds'`))
            .first('id');
        if (recent) throw new LootShareRefusal('You shared that a moment ago. Give it a minute.');
        const data = {
            actions: live.actions, totalValue: live.totalValue,
            items: live.items, xp: live.xp, firstAt: live.firstAt, lastAt: live.lastAt,
        };
        const [row] = await trx('loot_shares')
            .insert({ player_id: playerId, source, data: JSON.stringify(data) })
            .returning('id');
        return { id: Number(row.id ?? row), title: lootShareTitle(live) };
    });
}

/** A shared card, for anyone who opens it from chat. The name is the sharer's current one. */
export async function getLootShare(id: number): Promise<LootShareCard | null> {
    const row = await db('loot_shares as s').leftJoin('players as p', 'p.id', 's.player_id')
        .where('s.id', id).first('s.id', 's.source', 's.data', 's.created_at', 'p.username');
    if (!row) return null;
    const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    return {
        id: row.id,
        playerName: row.username ?? null,
        source: row.source,
        actions: Number(data.actions) || 0,
        totalValue: data.totalValue ?? null,
        items: data.items ?? [],
        xp: data.xp ?? [],
        firstAt: data.firstAt,
        lastAt: data.lastAt,
        sharedAt: new Date(row.created_at).toISOString(),
    };
}
