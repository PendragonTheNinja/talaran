import { useEffect, useState } from 'react'
import { IDLE_SIGNED_OUT_EVENT, resumeFromIdle } from '../lib/socket'
import './ConfirmModal.css'
import './IdleReturn.css'

/**
 * Shown when the server signs the player out for being idle (thirty minutes
 * with no input and no work running; server services/idleLogout.ts). The page
 * stays where it was, the socket stays closed, and one click reopens it. No
 * password: this is presence, not security.
 */
export default function IdleReturn({ onReturn }: { onReturn: () => void }) {
    const [away, setAway] = useState(false)

    useEffect(() => {
        const onIdle = () => setAway(true)
        window.addEventListener(IDLE_SIGNED_OUT_EVENT, onIdle)
        return () => window.removeEventListener(IDLE_SIGNED_OUT_EVENT, onIdle)
    }, [])

    if (!away) return null

    const back = () => {
        setAway(false)
        resumeFromIdle()
        onReturn()
    }

    return (
        <div className="modal-overlay idle-return-overlay">
            <div className="confirm-modal" role="dialog" aria-modal="true">
                <h3 className="gold-text confirm-title">Welcome back</h3>
                <p className="confirm-message">
                    You were idle for 30 minutes, so you were signed out of the world. Nothing was lost.
                </p>
                <div className="confirm-actions">
                    <button className="btn btn-gold" autoFocus onClick={back}>I'm back</button>
                </div>
            </div>
        </div>
    )
}
