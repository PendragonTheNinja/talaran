import type { Knex } from 'knex'
import db from '../db'
import { logger } from '../lib/logger'
import { afterCommit } from '../lib/afterCommit'
import { pushToPlayer } from '../lib/realtime'
import { passwordMatches } from '../lib/credentials'
import { endSessions } from '../lib/sessions'
import { SERVER_ERROR } from '../lib/serviceResult'
import { membershipOf } from './guildRanks'
import { clearAvatar } from './avatars'
import { raiseAlert } from './staffAlerts'

/**
 * A player deleting their own account (Nathan, 2026-12-05; Google Play's
 * account deletion policy, apps/android/README.md).
 *
 * What it is: the person is taken out of the game, the character's records stay.
 * Skills, items, kills, highscores, museum gifts, and Taler and payment history
 * are kept (the payments for the law's sake, rule 12); the account is renamed
 * Departed-<id>, and everything that names or traces the person goes: email,
 * password, avatar, connection and device logs, behaviour logs, push
 * subscriptions, private notes, friends and ignores, past names, and their own
 * inbox. Lines they wrote in chat, messages, and the forum stay under the new
 * name. Moderation and staff records stay (security, disclosed on the
 * /delete-account page).
 *
 * Google's policy says a frozen or deactivated account is not a deleted one,
 * which is why the personal data goes rather than the login merely being shut.
 *
 * It is immediate and cannot be undone, so it asks a lot first: the password
 * (guests have none), the character's name typed out, and a tick that the
 * player understands. A guild's head hands it on first, as when leaving one.
 */

/** What a deleted account is called. No chosen name may start so (DEPARTED_PREFIX in lib/credentials.ts). */
export function departedName(playerId: number): string {
    return `Departed-${playerId}`
}

class Refusal extends Error {}

export type DeletionResult = { ok: true } | { ok: false; error: string }

export async function deleteOwnAccount(
    playerId: number,
    input: { password?: unknown; confirmName?: unknown; understood?: unknown },
): Promise<DeletionResult> {
    let avatarToClear = false
    try {
        await db.transaction(async (trx) => {
            const p = await trx('players').where({ id: playerId }).forNoKeyUpdate()
                .first('id', 'username', 'password_hash', 'is_guest', 'is_admin', 'is_mod', 'deleted_at', 'avatar_url', 'guild_id')
            if (!p) throw new Refusal('Account not found.')
            if (p.deleted_at) throw new Refusal('This account has already been deleted.')
            if (p.is_admin || p.is_mod) throw new Refusal('A staff account is closed by an admin, not from here.')
            if (input.understood !== true) throw new Refusal('Tick the box to say you understand this cannot be undone.')

            const typed = typeof input.confirmName === 'string' ? input.confirmName.trim() : ''
            if (typed.toLowerCase() !== String(p.username).toLowerCase()) {
                throw new Refusal('Type your character\'s name exactly as it is shown.')
            }
            // A guest has no password; the name and the tick are their proof.
            if (p.password_hash && !(await passwordMatches(input.password, p.password_hash))) {
                throw new Refusal('That password is not right.')
            }

            const me = await membershipOf(playerId, trx, true)
            if (me?.isHead) throw new Refusal('You lead a guild. Hand it to someone else, or disband it, first.')

            await scrubWithin(trx, playerId)
            avatarToClear = !!p.avatar_url
            afterCommit(trx, () => {
                logger.info(`Account deleted by its owner: player ${playerId} (was ${p.username})`)
                raiseAlert('account_deleted', String(playerId), `An account was deleted by its owner and is now ${departedName(playerId)}.`, { playerId })
            })
        })
    } catch (err) {
        if (err instanceof Refusal) return { ok: false, error: err.message }
        logger.error(`deleteOwnAccount error (player ${playerId}): ${err}`)
        return { ok: false, error: SERVER_ERROR }
    }
    // Its own transaction, after the account is gone: the file goes with it.
    if (avatarToClear) await clearAvatar(playerId)
    return { ok: true }
}

/** Everything deletion removes, inside the caller's transaction, the player row locked. */
async function scrubWithin(trx: Knex.Transaction, playerId: number): Promise<void> {
    const name = await freeDepartedName(trx, playerId)

    // Work in progress stops (a fight goes with its action, by cascade).
    await trx('player_actions').where({ player_id: playerId }).delete()

    // Open trades end. Nothing moves until both accept, so ending one moves nothing.
    const trades = await trx('trades')
        .where(q => q.where({ player1_id: playerId }).orWhere({ player2_id: playerId }))
        .whereIn('status', ['pending', 'active'])
        .update({ status: 'cancelled' })
        .returning(['player1_id', 'player2_id'])
    for (const t of trades) {
        const other = Number(t.player1_id) === playerId ? Number(t.player2_id) : Number(t.player1_id)
        afterCommit(trx, () => pushToPlayer(other, 'trade_cancelled', { reason: 'The other player has left the game.' }))
    }

    // A shop stops selling and buying; what it holds stays in it.
    const shopProps = trx('player_properties').where({ player_id: playerId, type: 'shop' }).select('id')
    await trx('player_shops').whereIn('property_id', shopProps).update({ is_open: false })

    // Guild membership, and anything waiting on it.
    await trx('guild_members').where({ player_id: playerId }).delete()
    await trx('guild_applications').where({ player_id: playerId }).delete()
    await trx('guild_invites').where({ player_id: playerId }).delete()

    // The people they knew.
    await trx('player_friendships').where({ low_id: playerId }).orWhere({ high_id: playerId }).delete()
    await trx('player_ignores').where({ player_id: playerId }).orWhere({ ignored_id: playerId }).delete()

    // What traces the person: devices, addresses, habits, notes, old names, phone.
    for (const table of [
        'push_subscriptions', 'player_connections', 'player_sessions', 'behaviour_events', 'input_hourly',
        'known_household_members', 'player_journal_notes', 'player_name_changes',
    ]) {
        await trx(table).where({ player_id: playerId }).delete()
    }

    // Their own inbox goes; what they sent others stays, under the new name.
    await trx('messages').where({ recipient_id: playerId }).delete()
    await trx('messages').where({ sender_id: playerId }).update({ sender_name: name })
    await trx('chat_messages').where({ player_id: playerId }).update({ player_name: name })

    await trx('players').where({ id: playerId }).update({
        username: name,
        email: null,
        password_hash: null,
        reset_token: null,
        reset_token_expires: null,
        verify_token: null,
        verify_token_expires: null,
        guild_id: null,
        guild_tag: null,
        guild_role: null,
        deleted_at: trx.fn.now(),
    })

    // Every session ends, and every open tab is put out.
    await endSessions(playerId, trx, { disconnect: true })
}

/** Departed-<id>, unless someone already took it (then a suffix). */
async function freeDepartedName(trx: Knex.Transaction, playerId: number): Promise<string> {
    const base = departedName(playerId)
    for (let n = 0; n < 50; n++) {
        const name = n === 0 ? base : `${base}-${n + 1}`
        const taken = await trx('players').whereRaw('LOWER(username) = LOWER(?)', [name]).whereNot({ id: playerId }).first('id')
        if (!taken) return name
    }
    throw new Error(`No free name for deleted player ${playerId}`)
}
