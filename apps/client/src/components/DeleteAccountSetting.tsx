import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import { askConfirm } from '../lib/confirm'
import ErrorLine from './ErrorLine'
import './SettingsPanel.css'

/**
 * Delete my account (Settings > Account; server services/accountDeletion.ts,
 * Google Play's account deletion policy; Nathan, 2026-12-05).
 *
 * It asks a lot: the password (a guest has none), the character's name typed
 * out, a tick, and then one last yes. The account locks at once; thirty days
 * later what names or traces the person goes and the character's records stay
 * under the name Departed-<id>. Until then staff can restore it for a player
 * who writes in from the account's email address.
 */

interface Me { username: string; is_guest: boolean }

export default function DeleteAccountSetting() {
    const [me, setMe] = useState<Me | null>(null)
    const [open, setOpen] = useState(false)
    const [password, setPassword] = useState('')
    const [typed, setTyped] = useState('')
    const [understood, setUnderstood] = useState(false)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')

    useEffect(() => {
        apiFetch<{ player?: Me } & Partial<Me>>('/api/player/me')
            .then(r => {
                const p = r.player ?? r
                if (p.username) setMe({ username: p.username, is_guest: !!p.is_guest })
            })
            .catch(() => { })
    }, [])

    if (!me) return null

    const nameMatches = typed.trim().toLowerCase() === me.username.toLowerCase()
    const ready = nameMatches && understood && (me.is_guest || password.length > 0) && !busy

    const close = () => {
        setOpen(false); setPassword(''); setTyped(''); setUnderstood(false); setError('')
    }

    const submit = async () => {
        if (!ready) return
        const sure = await askConfirm(
            `${me.username} will be locked the moment you press Delete, and deleted for good in 30 days. To change your mind before then, you will have to write to support@talaran.net from your account's email address.`,
            { title: 'Last chance', confirmLabel: 'Delete', cancelLabel: 'Keep my account' },
        )
        if (!sure) return
        setBusy(true)
        setError('')
        try {
            await apiFetch('/api/settings/delete-account', {
                method: 'POST',
                body: JSON.stringify({ password, confirmName: typed.trim(), understood: true }),
            })
            try {
                localStorage.removeItem('talaran_token')
                localStorage.removeItem('talaran_player')
            } catch { /* private mode: the token is dead on the server anyway */ }
            window.location.href = '/delete-account?done=1'
        } catch (e) {
            setError(e instanceof Error && e.message ? e.message : 'That did not work.')
            setBusy(false)
        }
    }

    return (
        <div className="settings-section delete-account">
            <h4 className="settings-section-title">Delete Account</h4>
            {!open ? (
                <>
                    <p className="settings-hint">
                        Close your account for good. It is locked at once and deleted after 30 days. Your
                        character's records stay in the world under a new name, and everything that says
                        who you are is removed.
                    </p>
                    <button className="btn btn-red" onClick={() => setOpen(true)}>Delete my account</button>
                </>
            ) : (
                <>
                    <p className="settings-hint delete-account-warning">
                        Your account is locked the moment you confirm: you are signed out everywhere and
                        cannot sign in to {me.username} again. In 30 days it is deleted for good. Until
                        then, writing to support@talaran.net from your account's email address is the only
                        way back.
                    </p>
                    <ul className="delete-account-list">
                        <li><strong>Removed:</strong> your email, password, and avatar; your friends and ignore list; the devices and addresses you played from; your inbox and private notes; your past names.</li>
                        <li><strong>Kept:</strong> your character's skills, items, and records, renamed Departed, and what you wrote in chat and the forum under that name. Talers you hold are lost.</li>
                    </ul>

                    {!me.is_guest && (
                        <div className="settings-field">
                            <label className="muted-text">Your password</label>
                            <input
                                className="chat-input"
                                type="password"
                                autoComplete="current-password"
                                value={password}
                                onChange={e => setPassword(e.target.value)}
                                placeholder="Password"
                            />
                        </div>
                    )}
                    <div className="settings-field">
                        <label className="muted-text">Type <strong>{me.username}</strong> to confirm</label>
                        <input
                            className="chat-input"
                            value={typed}
                            onChange={e => setTyped(e.target.value)}
                            placeholder={me.username}
                            autoComplete="off"
                            spellCheck={false}
                        />
                    </div>
                    <label className="delete-account-tick">
                        <input type="checkbox" checked={understood} onChange={e => setUnderstood(e.target.checked)} />
                        <span>I understand my account will be deleted for good.</span>
                    </label>

                    <ErrorLine message={error} className="guild-error" />
                    <div className="delete-account-actions">
                        <button className="btn" onClick={close} disabled={busy}>Cancel</button>
                        <button className="btn btn-red" onClick={submit} disabled={!ready}>
                            {busy ? 'Deleting…' : 'Delete my account'}
                        </button>
                    </div>
                </>
            )}
        </div>
    )
}
