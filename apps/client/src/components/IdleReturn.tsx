import { useEffect, useState } from 'react'
import { IDLE_SIGNED_OUT_EVENT, IDLE_RESUMED_EVENT, BOT_CHECK_SHOWN_EVENT, isBotCheckShown, isIdleSignedOut, resumeFromIdle } from '../lib/socket'
import './ConfirmModal.css'
import './IdleReturn.css'

/**
 * Shown when the server signs the player out for being idle (thirty minutes
 * with no input and no work running; server services/idleLogout.ts). The page
 * stays where it was, the socket stays closed, and one click reopens it. No
 * password: this is presence, not security.
 *
 * If the bot check is already on screen, this stays out of the way: the check
 * says the player was signed out, and answering it brings them back (GameView).
 * Either way back, the page's data is reloaded here (IDLE_RESUMED_EVENT).
 */
export default function IdleReturn({ onReturn }: { onReturn: () => void }) {
    const [away, setAway] = useState(false)

    useEffect(() => {
        const onIdle = () => { if (!isBotCheckShown()) setAway(true) }
        // One window, whichever arrives first (forum, 2026-12-04: a background
        // tab heard the sign-out before the check, and showed this alone). The
        // check arriving takes over: it says the player was signed out, and
        // answering brings them back. The check going away while still signed
        // out (a layout switch remounts it) brings this back.
        const onShown = () => {
            if (isBotCheckShown()) setAway(false)
            else if (isIdleSignedOut()) setAway(true)
        }
        const onResumed = () => { setAway(false); onReturn() }
        window.addEventListener(IDLE_SIGNED_OUT_EVENT, onIdle)
        window.addEventListener(BOT_CHECK_SHOWN_EVENT, onShown)
        window.addEventListener(IDLE_RESUMED_EVENT, onResumed)
        return () => {
            window.removeEventListener(IDLE_SIGNED_OUT_EVENT, onIdle)
            window.removeEventListener(BOT_CHECK_SHOWN_EVENT, onShown)
            window.removeEventListener(IDLE_RESUMED_EVENT, onResumed)
        }
    }, [onReturn])

    if (!away) return null

    const back = () => resumeFromIdle()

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
