import type { Knex } from 'knex'
import db from '../db'
import { logger } from '../lib/logger'
import { afterCommit } from '../lib/afterCommit'
import { pushToPlayer } from '../lib/realtime'
import { passwordMatches } from '../lib/credentials'
import { endSessions, forgetSession } from '../lib/sessions'
import { SERVER_ERROR } from '../lib/serviceResult'
import { sendEmail, accountDeletionEmail } from '../lib/email'
import { membershipOf, rankOf, setRole, leaderRoleFor } from './guildRanks'
import { clearAvatar } from './avatars'
import { raiseAlert } from './staffAlerts'

/**
 * A player deleting their own account (Nathan, 2026-12-05; Google Play's
 * account deletion policy, apps/android/README.md).
 *
 * Asking (Settings > Account) locks the account at once: every session ends,
 * work stops, trades are cancelled, and it cannot be signed into. Nothing is
 * removed yet. For DELETION_GRACE_DAYS staff may restore it as it was, for a
 * player who writes in from the account's own email address (the request email
 * goes there; restoreAccount, Admin > player). When the days run out, the sweep
 * removes the person and keeps the character:
 *
 * Kept: skills, items, kills, highscores, museum gifts, and Taler and payment
 * history (rule 12), under the name Departed-<id>; lines they wrote in chat,
 * messages, and the forum, under that name; moderation and staff records.
 * Removed: email, password, avatar, connection, session, behavior and input
 * logs, household, push subscriptions, journal notes, past names, friends,
 * ignores, and their own inbox. Shops close; guild membership ends.
 *
 * Google's policy says a frozen or deactivated account is not a deleted one, so
 * the removal is not optional: the lock is only the waiting period.
 *
 * It asks a lot first: the password (guests have none), the character's name
 * typed out, a tick, and a last yes in the client. A guild's head hands it on
 * first, as when leaving one; staff accounts are closed by an admin.
 */

export const DELETION_GRACE_DAYS = 30
const SWEEP_MS = 10 * 60 * 1000

/** What a deleted account is called. No chosen name may start so (DEPARTED_PREFIX in lib/credentials.ts). */
export function departedName(playerId: number): string {
    return `Departed-${playerId}`
}

/** "January 4, 2027": the day a pending deletion happens, as players are told it. */
export function deletionDay(at: Date): string {
    return at.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

class Refusal extends Error {}

export type DeletionResult = { ok: true; deleteAfter: string } | { ok: false; error: string }

/** The player asks: checked, then locked with the clock started. */
export async function requestAccountDeletion(
    playerId: number,
    input: { password?: unknown; confirmName?: unknown; understood?: unknown },
): Promise<DeletionResult> {
    try {
        return await db.transaction(async (trx) => {
            const p = await trx('players').where({ id: playerId }).forNoKeyUpdate()
                .first('id', 'username', 'email', 'password_hash', 'is_admin', 'is_mod', 'deleted_at', 'delete_after')
            if (!p) throw new Refusal('Account not found.')
            if (p.deleted_at || p.delete_after) throw new Refusal('This account is already set to be deleted.')
            if (p.is_admin || p.is_mod) throw new Refusal('A staff account is closed by an admin, not from here.')
            if (input.understood !== true) throw new Refusal('Tick the box to say you understand.')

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

            const deleteAfter = new Date(Date.now() + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000)
            await trx('players').where({ id: playerId }).update({ delete_after: deleteAfter })
            await stopPlayWithin(trx, playerId)

            afterCommit(trx, () => {
                logger.info(`Account deletion asked for: player ${playerId} (${p.username}), on ${deleteAfter.toISOString()}`)
                raiseAlert('account_deleted', `ask:${playerId}:${deleteAfter.getTime()}`,
                    `${p.username} asked to delete their account. It is locked, and goes on ${deletionDay(deleteAfter)} unless restored.`,
                    { playerId })
                if (p.email) {
                    const mail = accountDeletionEmail(p.username, deletionDay(deleteAfter))
                    sendEmail({ to: p.email, ...mail }).catch(err => logger.warn(`deletion email for ${playerId}: ${err}`))
                }
            })
            return { ok: true as const, deleteAfter: deleteAfter.toISOString() }
        })
    } catch (err) {
        if (err instanceof Refusal) return { ok: false, error: err.message }
        logger.error(`requestAccountDeletion error (player ${playerId}): ${err}`)
        return { ok: false, error: SERVER_ERROR }
    }
}

/** Staff put a locked account back as it was, before its days run out. */
export async function restoreAccount(playerId: number): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
        // The one statement is the gate: a sweep that removed it first leaves nothing to restore.
        const n = await db('players').where({ id: playerId }).whereNotNull('delete_after').whereNull('deleted_at')
            .update({ delete_after: null })
        forgetSession(playerId)
        if (n !== 1) {
            const row = await db('players').where({ id: playerId }).first('deleted_at')
            return { ok: false, error: row?.deleted_at ? 'Too late: this account has already been deleted.' : 'This account is not set to be deleted.' }
        }
        return { ok: true }
    } catch (err) {
        logger.error(`restoreAccount error (player ${playerId}): ${err}`)
        return { ok: false, error: SERVER_ERROR }
    }
}

/** Remove the person from every account whose days have run out. */
export async function sweepDueDeletions(): Promise<number> {
    const due: number[] = await db('players').whereNotNull('delete_after').whereNull('deleted_at')
        .where('delete_after', '<=', db.fn.now()).orderBy('delete_after').limit(50).pluck('id')
    let done = 0
    for (const id of due) {
        if (await finishDeletion(id)) done++
    }
    return done
}

export function startAccountDeletionSweep(): void {
    let running = false
    const run = () => {
        if (running) return
        running = true
        sweepDueDeletions()
            .then(n => { if (n) logger.info(`Account deletions carried out: ${n}`) })
            .catch(err => logger.warn(`account deletion sweep: ${err}`))
            .finally(() => { running = false })
    }
    setInterval(run, SWEEP_MS)
    run()
    logger.info('Account deletion sweep started')
}

/** One account's removal, under its row lock; false when it was restored meanwhile. */
async function finishDeletion(playerId: number): Promise<boolean> {
    let hadAvatar = false
    const done = await db.transaction(async (trx) => {
        const p = await trx('players').where({ id: playerId }).forNoKeyUpdate().first('id', 'username', 'avatar_url', 'delete_after', 'deleted_at')
        if (!p || p.deleted_at || !p.delete_after || new Date(p.delete_after).getTime() > Date.now()) return false
        hadAvatar = !!p.avatar_url
        await stopPlayWithin(trx, playerId)
        await scrubWithin(trx, playerId)
        afterCommit(trx, () => {
            logger.info(`Account deleted: player ${playerId} is now ${departedName(playerId)}`)
            raiseAlert('account_deleted', `done:${playerId}`, `A deleted account's personal data was removed. It is now ${departedName(playerId)}.`, { playerId })
        })
        return true
    })
    // Its own transaction, after the account is gone: the file goes with it.
    if (done && hadAvatar) await clearAvatar(playerId)
    return done
}

/** The lock: work stops, trades end, and every session and open tab is put out. */
async function stopPlayWithin(trx: Knex.Transaction, playerId: number): Promise<void> {
    // A fight goes with its action, by cascade.
    await trx('player_actions').where({ player_id: playerId }).delete()

    // Nothing moves until both accept, so ending a trade moves nothing.
    const trades = await trx('trades')
        .where(q => q.where({ player1_id: playerId }).orWhere({ player2_id: playerId }))
        .whereIn('status', ['pending', 'active'])
        .update({ status: 'cancelled' })
        .returning(['player1_id', 'player2_id'])
    for (const t of trades) {
        const other = Number(t.player1_id) === playerId ? Number(t.player2_id) : Number(t.player1_id)
        afterCommit(trx, () => pushToPlayer(other, 'trade_cancelled', { reason: 'The other player has left the game.' }))
    }

    await endSessions(playerId, trx, { disconnect: true })
}

/** Everything the removal takes, inside the caller's transaction, the player row locked. */
async function scrubWithin(trx: Knex.Transaction, playerId: number): Promise<void> {
    const name = await freeDepartedName(trx, playerId)

    // A shop stops selling and buying; what it holds stays in it.
    const shopProps = trx('player_properties').where({ player_id: playerId, type: 'shop' }).select('id')
    await trx('player_shops').whereIn('property_id', shopProps).update({ is_open: false })

    // Guild: a head (made so while the account waited) hands on to the senior member left.
    const guild = await trx('guilds').where({ leader_id: playerId }).forUpdate().first()
    if (guild) {
        const members = await trx('guild_members').where({ guild_id: guild.id }).whereNot({ player_id: playerId }).select('player_id', 'role', 'joined_at')
        members.sort((a: any, b: any) => rankOf(b.role) - rankOf(a.role) || new Date(a.joined_at).getTime() - new Date(b.joined_at).getTime())
        const next = members[0]
        if (next) {
            await trx('guilds').where({ id: guild.id }).update({ leader_id: next.player_id })
            await setRole(trx, guild.id, Number(next.player_id), leaderRoleFor(guild, Number(next.player_id)))
        }
    }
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
