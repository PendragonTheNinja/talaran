import { useState, type ReactNode } from 'react'
import './SceneDrawer.css'

/**
 * The scene's drawer (Nathan, 2026-12-05): the log, bell, and bot check
 * buttons, kept in a tray that pulls up from the bottom middle of the scene,
 * so the picture is whole when it is shut. Pointing at the shut handle opens
 * it, as does a click; only a click shuts it. A click is remembered on this
 * device, a passing pointer is not. Players who would rather have the buttons
 * in the corners choose so in Settings > Game Options (lib/sceneButtons.ts).
 */

const STORAGE_KEY = 'talaran-scene-drawer'

function wasOpen(): boolean {
    try { return localStorage.getItem(STORAGE_KEY) === 'open' } catch { return false }
}

export default function SceneDrawer({ children }: { children: ReactNode }) {
    const [open, setOpen] = useState(wasOpen)

    const toggle = () => {
        const next = !open
        setOpen(next)
        try { localStorage.setItem(STORAGE_KEY, next ? 'open' : 'shut') } catch { /* private mode */ }
    }

    return (
        <div className={`scene-drawer ${open ? 'open' : ''}`}>
            <button
                type="button"
                className="scene-drawer-handle"
                onClick={toggle}
                onMouseEnter={() => { if (!open) setOpen(true) }}
                aria-expanded={open}
                aria-label={open ? 'Put the tools away' : 'Pull out the log, bell, and bot check'}
            >
                <span className="scene-drawer-chevron" aria-hidden="true" />
            </button>
            {open && <div className="scene-drawer-tray">{children}</div>}
        </div>
    )
}
