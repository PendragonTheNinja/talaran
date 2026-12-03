import { useSyncExternalStore } from 'react'
import ConfirmModal from './ConfirmModal'
import { subscribeAsks, currentAsk, answerAsk } from '../lib/confirm'
import './ConfirmHost.css'

/** Draws the boxes askConfirm and tellPlayer queue (lib/confirm.ts), one at a time. */
export default function ConfirmHost() {
    const ask = useSyncExternalStore(subscribeAsks, currentAsk)
    if (!ask) return null
    return (
        <div className="confirm-host">
            {ask.kind === 'confirm' ? (
                <ConfirmModal
                    title={ask.title}
                    message={ask.message}
                    confirmLabel={ask.confirmLabel}
                    cancelLabel={ask.cancelLabel}
                    onConfirm={() => answerAsk(true)}
                    onCancel={() => answerAsk(false)}
                />
            ) : (
                <div className="modal-overlay" onClick={() => answerAsk(true)}>
                    <div className="confirm-modal" onClick={e => e.stopPropagation()}>
                        {ask.title && <h3 className="gold-text confirm-title">{ask.title}</h3>}
                        <p className="confirm-message">{ask.message}</p>
                        <div className="confirm-actions">
                            <button className="btn btn-gold" onClick={() => answerAsk(true)}>OK</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
