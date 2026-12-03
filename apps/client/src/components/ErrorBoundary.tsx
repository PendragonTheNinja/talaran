import { Component, type ErrorInfo, type ReactNode } from 'react'
import { reportClientError } from '../lib/clientErrors'
import './ConfirmModal.css'
import './ErrorBoundary.css'

/**
 * Catches a fault while drawing part of the page, so one bad read blanks that
 * part and not the whole game, and reports it (lib/clientErrors.ts).
 *
 * Three shapes:
 *  - `page`: the last net, around the whole app. Offers a reload.
 *  - `area`: a part of the game screen (the scene, the pack, chat, the side
 *    panel). Says so in place and offers to draw it again; nothing else moves.
 *    The scene restores its running action from the server when drawn again.
 *  - `window`: around the pop-up windows. Shows a small window of its own;
 *    Close shuts every window (`onClose`) and draws again, so the faulty one
 *    is not simply drawn again into the same fault.
 *
 * `resetKey`: when it changes, a caught fault is cleared and the children are
 * drawn afresh (a new location, a new window opened).
 */

interface Props {
    where: string
    variant: 'page' | 'area' | 'window'
    onClose?: () => void
    resetKey?: unknown
    children: ReactNode
}

interface State {
    failed: boolean
    resetKey: unknown
}

export default class ErrorBoundary extends Component<Props, State> {
    state: State = { failed: false, resetKey: this.props.resetKey }

    static getDerivedStateFromError(): Partial<State> {
        return { failed: true }
    }

    static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
        if (props.resetKey !== state.resetKey) return { failed: false, resetKey: props.resetKey }
        return null
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        console.error(`[${this.props.where}]`, error)
        reportClientError(error, this.props.where, info.componentStack)
    }

    private retry = () => this.setState({ failed: false })

    private close = () => {
        this.props.onClose?.()
        this.setState({ failed: false })
    }

    render() {
        if (!this.state.failed) return this.props.children
        const { variant } = this.props

        if (variant === 'page') {
            return (
                <div className="modal-overlay error-boundary-page">
                    <div className="confirm-modal">
                        <h3 className="gold-text confirm-title">Something went wrong</h3>
                        <p className="confirm-message">
                            The page ran into a fault and could not go on. Staff have been told.
                            Your character is safe, and work already started carries on.
                        </p>
                        <div className="confirm-actions">
                            <button className="btn btn-gold" onClick={() => window.location.reload()}>Reload</button>
                        </div>
                    </div>
                </div>
            )
        }

        if (variant === 'window') {
            return (
                <div className="modal-overlay">
                    <div className="confirm-modal" onClick={e => e.stopPropagation()}>
                        <h3 className="gold-text confirm-title">This window ran into a fault</h3>
                        <p className="confirm-message">Staff have been told. Close it and try again, or reload the page.</p>
                        <div className="confirm-actions">
                            <button className="btn btn-gold" onClick={this.close}>Close</button>
                            <button className="btn" onClick={() => window.location.reload()}>Reload</button>
                        </div>
                    </div>
                </div>
            )
        }

        return (
            <div className="error-boundary-area">
                <p className="muted-text">This part of the screen ran into a fault. Staff have been told.</p>
                <div className="confirm-actions">
                    <button className="btn btn-gold" onClick={this.retry}>Try again</button>
                    <button className="btn" onClick={() => window.location.reload()}>Reload</button>
                </div>
            </div>
        )
    }
}
