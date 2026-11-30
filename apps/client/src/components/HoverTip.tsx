import { useEffect, useRef, useState, type ReactNode } from 'react'
import { TooltipShell } from './ItemTooltip'
import './HoverTip.css'

/**
 * A tooltip for the small marks beside a name (a badge, a pet), drawn in the
 * same box as the item and skill tooltips (TooltipShell), in place of the
 * browser's own `title`: that one is plain grey text after a delay, and a
 * phone never shows it at all (Nathan, 2026-11-30, the UI pass).
 *
 *   Mouse   shows on hover and follows the pointer.
 *   Touch   a long press shows it under the mark for a moment. The release
 *           that ends a long press is swallowed, so it does not also open a
 *           profile or start a whisper.
 *
 * The wrapper is `display: contents`, so the mark keeps exactly the layout it
 * had in a chat line or a list. With no tip, the children render bare.
 */

const LONG_PRESS_MS = 450
const TOUCH_SHOW_MS = 2500

export default function HoverTip({ tip, width = 220, children }: { tip: ReactNode | null; width?: number; children: ReactNode }) {
    const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
    const press = useRef<number | null>(null)
    const hide = useRef<number | null>(null)
    const swallowClick = useRef(false)

    useEffect(() => () => {
        if (press.current) window.clearTimeout(press.current)
        if (hide.current) window.clearTimeout(hide.current)
    }, [])

    if (!tip) return <>{children}</>

    const clearPress = () => { if (press.current) { window.clearTimeout(press.current); press.current = null } }

    return (
        <span
            className="hover-tip-anchor"
            onPointerEnter={e => { if (e.pointerType === 'mouse') setPos({ x: e.clientX, y: e.clientY }) }}
            onPointerMove={e => { if (e.pointerType === 'mouse') setPos({ x: e.clientX, y: e.clientY }) }}
            onPointerLeave={e => { if (e.pointerType === 'mouse') setPos(null) }}
            onPointerDown={e => {
                if (e.pointerType === 'mouse') return
                const r = (e.target as Element).getBoundingClientRect()
                clearPress()
                press.current = window.setTimeout(() => {
                    press.current = null
                    swallowClick.current = true
                    setPos({ x: r.left + r.width / 2, y: r.bottom })
                    if (hide.current) window.clearTimeout(hide.current)
                    hide.current = window.setTimeout(() => setPos(null), TOUCH_SHOW_MS)
                }, LONG_PRESS_MS)
            }}
            onPointerUp={clearPress}
            onPointerCancel={clearPress}
            onContextMenu={e => { if (swallowClick.current) e.preventDefault() }}
            onClickCapture={e => {
                if (!swallowClick.current) return
                swallowClick.current = false
                e.preventDefault()
                e.stopPropagation()
            }}
        >
            {children}
            {pos && <TooltipShell x={pos.x} y={pos.y} width={width} height={100}>{tip}</TooltipShell>}
        </span>
    )
}
