import { useEffect, useState } from 'react'
import { onSocket } from '../lib/socket'
import './ConfirmModal.css'
import './IdleReturn.css'

/**
 * Shown when staff close the game to players for a while (server
 * services/serverFlags.ts, staff-only mode): pushed over the socket as it
 * happens, or met on the next request (lib/api.ts). One button tries again.
 */
export default function StaffOnlyNotice() {
    const [message, setMessage] = useState<string | null>(null)

    useEffect(() => {
        const onClosed = (e: Event) => setMessage((e as CustomEvent<{ message: string }>).detail?.message ?? '')
        window.addEventListener('talaran:staff-only', onClosed)
        const off = onSocket('staff_only', ((d: { message: string }) => setMessage(d?.message ?? '')) as never)
        return () => { window.removeEventListener('talaran:staff-only', onClosed); off() }
    }, [])

    if (message === null) return null
    return (
        <div className="modal-overlay idle-return-overlay">
            <div className="confirm-modal" role="dialog" aria-modal="true">
                <h3 className="gold-text confirm-title">Closed for a while</h3>
                <p className="confirm-message">{message || 'Talaran is closed for a short while. Check back soon.'}</p>
                <div className="confirm-actions">
                    <button className="btn btn-gold" onClick={() => window.location.reload()}>Try again</button>
                </div>
            </div>
        </div>
    )
}
