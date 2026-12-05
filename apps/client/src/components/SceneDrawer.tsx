import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import './SceneDrawer.css'

/**
 * The scene's drawer (Nathan, 2026-12-05): the log, bell, and bot check
 * buttons, kept in a tray that pulls up from the bottom middle of the scene,
 * so the picture is whole when it is shut. With a mouse, pointing at the
 * handle opens it and moving off the drawer (handle, tray, and the bell's
 * list) shuts it; a click on the handle opens or shuts it too. On a touch
 * screen there is no pointing, so a tap opens and a tap shuts. Players who
 * would rather have the buttons in the corners choose so in Settings > Game
 * Options (lib/sceneButtons.ts).
 *
 * It hangs from the scene's panel (.game-view), not the scene: the scene stops
 * at the panel's padding and clips what passes it, and the tray must reach the
 * frame. The box spans the panel's inside so the bell's list can be as tall as
 * the scene and no taller; only the handle and tray take the pointer.
 */
export default function SceneDrawer({ children }: { children: ReactNode }) {
    const [open, setOpen] = useState(false)
    const mouse = (e: PointerEvent) => e.pointerType === 'mouse'
    // Leaving shuts it after a moment, so crossing the gap to the bell's list
    // does not; coming back within it keeps it open.
    const leaveTimer = useRef<number | null>(null)
    const stay = () => { if (leaveTimer.current) { clearTimeout(leaveTimer.current); leaveTimer.current = null } }
    useEffect(() => stay, [])
    // How tall the handle and tray stand, so the bell's list opens just above them.
    const bodyRef = useRef<HTMLDivElement>(null)
    const [height, setHeight] = useState(0)
    useEffect(() => {
        if (!open || !bodyRef.current) return
        setHeight(bodyRef.current.offsetHeight)
    }, [open])

    return (
        <div className={`scene-drawer ${open ? 'open' : ''}`}
            style={height ? { ['--drawer-height' as string]: `${height}px` } : undefined}>
            <div
                ref={bodyRef}
                className="scene-drawer-body"
                onPointerEnter={stay}
                onPointerLeave={e => {
                    if (!mouse(e)) return
                    stay()
                    leaveTimer.current = window.setTimeout(() => setOpen(false), 350)
                }}
            >
                <button
                    type="button"
                    className="scene-drawer-handle"
                    onClick={() => setOpen(o => !o)}
                    onPointerEnter={e => { if (mouse(e)) setOpen(true) }}
                    aria-expanded={open}
                    aria-label={open ? 'Put the tools away' : 'Pull out the log, bell, and bot check'}
                >
                    <span className="scene-drawer-chevron" aria-hidden="true" />
                </button>
                {open && <div className="scene-drawer-tray">{children}</div>}
            </div>
        </div>
    )
}
