import { useState } from 'react'
import { apiFetch } from '../lib/api'
import { disconnectSocket } from '../lib/socket'
import { tellPlayer } from '../lib/confirm'

/**
 * The owner's account switch (server lib/accountPair.ts, POST /api/auth/switch;
 * Nathan, 2026-12-11). Drawn only when /api/player/me names the other account
 * of the pair, which it does for those two accounts alone.
 *
 * The page is reloaded whole after the swap: the socket, the pack, the running
 * action, and every cached panel belong to the account it was opened as, and a
 * page that kept any of them would show one account's pushes over the other's.
 */
export default function AccountSwitchButton({ to }: { to: { id: number; username: string } }) {
    const [busy, setBusy] = useState(false)

    const doSwitch = async () => {
        if (busy) return
        setBusy(true)
        try {
            const r = await apiFetch<{ token?: string; player?: { id: number; username: string; email: string | null }; error?: string }>(
                '/api/auth/switch', { method: 'POST' },
            )
            if (!r.token || !r.player) throw new Error(r.error || 'The switch did not go through.')
            disconnectSocket()
            localStorage.setItem('talaran_token', r.token)
            localStorage.setItem('talaran_player', JSON.stringify(r.player))
            window.location.assign('/game')
        } catch (e) {
            setBusy(false)
            void tellPlayer(e instanceof Error ? e.message : 'The switch did not go through.')
        }
    }

    return (
        <button className="btn btn-gold settings-logout" onClick={doSwitch} disabled={busy}>
            {busy ? 'Switching…' : `Switch to ${to.username}`}
        </button>
    )
}
