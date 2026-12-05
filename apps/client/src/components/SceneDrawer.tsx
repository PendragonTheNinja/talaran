import { useEffect, useState, type ReactNode } from 'react'
import { bellMode, onBellMode, type BellMode } from '../lib/bell'
import './SceneDrawer.css'

/**
 * The scene's drawer (Nathan, 2026-12-05): the log, bell, and bot check
 * buttons, kept in a tray that pulls up from the bottom middle of the scene,
 * so the picture is whole when it is shut. Floating in the corners, and then
 * resting small there, both looked cheap. Open or shut is remembered on this
 * device. The bell's state still shows while it is shut: the handle carries a
 * small bell, amber for once and green for every time, as the bell itself does.
 */

const STORAGE_KEY = 'talaran-scene-drawer'

function wasOpen(): boolean {
    try { return localStorage.getItem(STORAGE_KEY) === 'open' } catch { return false }
}

export default function SceneDrawer({ children }: { children: ReactNode }) {
    const [open, setOpen] = useState(wasOpen)
    const [bell, setBell] = useState<BellMode>(bellMode)
    useEffect(() => onBellMode(setBell), [])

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
                aria-expanded={open}
                aria-label={open ? 'Put the tools away' : 'Pull out the log, bell, and bot check'}
            >
                <span className="scene-drawer-chevron" aria-hidden="true" />
                {!open && bell !== 'off' && (
                    <img className={`scene-drawer-bell bell-${bell}`} src="/images/ui/icons/bell.png" alt="" aria-hidden="true" draggable={false} />
                )}
            </button>
            {open && <div className="scene-drawer-tray">{children}</div>}
        </div>
    )
}
