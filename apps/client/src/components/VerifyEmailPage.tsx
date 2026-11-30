import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import './ResetPasswordPage.css'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000'

/**
 * Landing page for the emailed link: /verify-email?token=... It spends the
 * token on arrival (server services/emailVerification.ts). Public: the link
 * may be opened on a device that has never logged in.
 */
export default function VerifyEmailPage() {
    const [params] = useSearchParams()
    const token = params.get('token') || ''
    const [state, setState] = useState<'working' | 'done' | 'failed'>(token ? 'working' : 'failed')
    const [error, setError] = useState(token ? '' : 'This link is missing its token. Use the link from your email.')
    // Once: a strict-mode double mount must not spend the token twice and
    // then report the second try as a used link.
    const sent = useRef(false)

    useEffect(() => {
        if (!token || sent.current) return
        sent.current = true
        fetch(`${API_URL}/api/auth/verify-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token }),
        })
            .then(async res => {
                const data = await res.json().catch(() => ({}))
                if (res.ok) setState('done')
                else { setState('failed'); setError(data.error || 'This link did not work.') }
            })
            .catch(() => { setState('failed'); setError('Could not connect to the server. Please try again.') })
    }, [token])

    const home = localStorage.getItem('talaran_token') ? '/game' : '/'

    return (
        <div className="reset-page">
            <div className="reset-card">
                <Link to="/" className="reset-home gold-text">← Talaran</Link>
                <h1>Confirm Email</h1>
                {state === 'working' && <p className="reset-hint">Confirming your email…</p>}
                {state === 'done' && (
                    <>
                        <p className="reset-success">Your email is confirmed. Trading, shops, and the forums are open to you.</p>
                        <Link to={home} className="reset-submit" style={{ display: 'block', textAlign: 'center', textDecoration: 'none' }}>
                            Back to Talaran
                        </Link>
                    </>
                )}
                {state === 'failed' && <p className="reset-error">{error}</p>}
            </div>
        </div>
    )
}
