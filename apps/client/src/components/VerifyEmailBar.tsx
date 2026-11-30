import { useState } from 'react'
import { apiFetch } from '../lib/api'
import './UpdateBar.css'
import './VerifyEmailBar.css'

/**
 * Asks a real account that has not confirmed its email to do so (server
 * lib/trust.ts holds back trading, shops, and the forums until it does). Shown
 * while `/api/player/me` says needs_email_verification; App drops it when the
 * server pushes email_verified. Put away for this visit with the ×.
 */
export default function VerifyEmailBar() {
    const [hidden, setHidden] = useState(false)
    const [note, setNote] = useState('')
    const [busy, setBusy] = useState(false)

    if (hidden) return null

    const resend = async () => {
        setBusy(true)
        try {
            const res = await apiFetch<{ message?: string }>('/api/auth/verify-email/resend', { method: 'POST' })
            setNote(res.message ?? 'A new link is on its way.')
        } catch (err) {
            setNote((err as Error).message || 'That did not send. Try again shortly.')
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="update-bar verify-email-bar" role="status">
            <span className="update-bar-text verify-email-text">
                {note || 'Confirm your email to trade, sell, and post. The link is in your inbox.'}
            </span>
            {!note && (
                <button className="btn btn-gold update-bar-btn" disabled={busy} onClick={resend}>Send again</button>
            )}
            <button className="update-bar-x" onClick={() => setHidden(true)} aria-label="Later">×</button>
        </div>
    )
}
