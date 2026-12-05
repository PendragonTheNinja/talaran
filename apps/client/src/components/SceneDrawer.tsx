import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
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
    // `open` is what the player asked for; `shown` keeps the tray in place
    // while it slides away, so shutting animates as opening does.
    const [open, setOpen] = useState(false)
    const [shown, setShown] = useState(false)
    const mouse = (e: PointerEvent) => e.pointerType === 'mouse'
    // How tall the handle and tray stand, so the bell's list opens just above them.
    const [height, setHeight] = useState(0)
    const bodyRef = useRef<HTMLDivElement>(null)
    const trayRef = useRef<HTMLDivElement>(null)
    const slide = useRef<Animation | null>(null)
    const still = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

    // Leaving shuts it after a moment, so crossing the gap to the bell's list
    // does not; coming back within it keeps it open.
    const leaveTimer = useRef<number | null>(null)
    const stay = () => { if (leaveTimer.current) { clearTimeout(leaveTimer.current); leaveTimer.current = null } }
    useEffect(() => () => { stay(); slide.current?.cancel() }, [])

    const pull = () => {
        stay()
        slide.current?.cancel()
        slide.current = null
        setOpen(true)
        setShown(true)
    }

    // The whole drawer, handle and tray together, slides down by the tray's
    // height; the tray goes only once it is out of sight.
    const shut = () => {
        stay()
        setOpen(false)
        const body = bodyRef.current, tray = trayRef.current
        if (!body || !tray || still()) { setShown(false); return }
        slide.current?.cancel()
        const anim = body.animate(
            [{ transform: 'translateY(0)' }, { transform: `translateY(${tray.offsetHeight}px)` }],
            { duration: 140, easing: 'ease-in', fill: 'forwards' },
        )
        slide.current = anim
        anim.onfinish = () => {
            if (slide.current !== anim) return
            slide.current = null
            setShown(false)
            anim.cancel()
        }
    }

    // Pulled out: rise from where the tray's height would leave it.
    useLayoutEffect(() => {
        if (!open || !shown) return
        const body = bodyRef.current, tray = trayRef.current
        if (!body || !tray) return
        setHeight(body.offsetHeight)
        if (still()) return
        slide.current = body.animate(
            [{ transform: `translateY(${tray.offsetHeight}px)` }, { transform: 'translateY(0)' }],
            { duration: 170, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
        )
    }, [open, shown])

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
                    leaveTimer.current = window.setTimeout(shut, 350)
                }}
            >
                <button
                    type="button"
                    className="scene-drawer-handle"
                    onClick={() => (open ? shut() : pull())}
                    onPointerEnter={e => { if (mouse(e) && !open) pull() }}
                    aria-expanded={open}
                    aria-label={open ? 'Put the tools away' : 'Pull out the log, bell, and bot check'}
                >
                    <span className="scene-drawer-chevron" aria-hidden="true" />
                </button>
                {shown && <div ref={trayRef} className={`scene-drawer-tray ${open ? '' : 'closing'}`}>{children}</div>}
            </div>
        </div>
    )
}
