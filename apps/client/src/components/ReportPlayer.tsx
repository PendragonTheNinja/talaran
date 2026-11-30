import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import ErrorLine from './ErrorLine'
import './ConfirmModal.css'
import './ReportPlayer.css'

/**
 * Report a player to staff (server services/reports.ts), from their profile.
 * The server attaches their recent public chat itself; the reporter picks a
 * reason and may add a note.
 */
export default function ReportPlayer({ targetId, username, onClose }: { targetId: number; username: string; onClose: () => void }) {
    const [reasons, setReasons] = useState<{ key: string; label: string }[]>([])
    const [reason, setReason] = useState('')
    const [note, setNote] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [done, setDone] = useState('')

    useEffect(() => {
        apiFetch<{ reasons: { key: string; label: string }[] }>('/api/reports/reasons').then(d => setReasons(d.reasons)).catch(() => setError('Could not load the reasons.'))
    }, [])

    const send = async () => {
        setBusy(true); setError('')
        try {
            const r = await apiFetch<{ message: string }>('/api/reports', { method: 'POST', body: JSON.stringify({ targetId, reason, note }) })
            setDone(r.message)
        } catch (e) {
            setError((e as Error).message || 'That did not send.')
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="modal-overlay report-overlay" onClick={onClose}>
            <div className="confirm-modal confirm-modal-detailed report-modal" onClick={e => e.stopPropagation()}>
                <h3 className="gold-text confirm-title">Report {username}</h3>
                {done ? (
                    <>
                        <p className="confirm-message">{done}</p>
                        <div className="confirm-actions"><button className="btn btn-gold" onClick={onClose}>Close</button></div>
                    </>
                ) : (
                    <>
                        <p className="confirm-message">Tell staff what is wrong. Their recent public chat is sent with it.</p>
                        <div className="report-reasons">
                            {reasons.map(r => (
                                <label key={r.key} className="report-reason">
                                    <input type="radio" name="report-reason" checked={reason === r.key} onChange={() => setReason(r.key)} />
                                    <span>{r.label}</span>
                                </label>
                            ))}
                        </div>
                        <textarea className="chat-input report-note" rows={3} maxLength={1000} value={note}
                            onChange={e => setNote(e.target.value)} placeholder="What happened? (optional)" />
                        <ErrorLine message={error} className="report-error" />
                        <div className="confirm-actions">
                            <button className="btn btn-red" disabled={!reason || busy} onClick={send}>Send report</button>
                            <button className="btn" onClick={onClose}>Cancel</button>
                        </div>
                    </>
                )}
            </div>
        </div>
    )
}
