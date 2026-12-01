import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getQualityColor } from '../lib/items'
import { itemDetail, loadItemDetails, onItemDetailsLoaded, type ItemDetail } from '../lib/itemDetails'
import './ItemTooltip.css'

/**
 * The item tooltip, for every surface that shows an item.
 *
 * This is the inventory's tooltip, lifted out of LeftPanel so the rest of the
 * game can use it. Everywhere else was falling back to the browser's `title`
 * attribute: a bare name, in the OS font, with a delay and a position nobody
 * can control, and no description, quality colour or buff line. Ground items,
 * building storage, shop listings, merchant shelves and the trade window all
 * showed an item picture and told you almost nothing about it.
 *
 * Fields the caller already has (the inventory has all of them) are used as
 * given; anything missing is filled from the item-details cache, which is why a
 * surface that knows only a name still gets the full tooltip.
 */

/**
 * What a surface can pass. Only the name is required.
 *
 * Deliberately no index signature: one would force every caller's own item
 * interface to declare one too, and the inventory's does not. Extra fields on
 * a caller's object are simply ignored.
 */
export interface TooltipItem {
    name: string
    quality?: string | null
    description?: string | null
    slot?: string | null
    buff_effect?: string | null
    buff_skill?: string | null
    buff_magnitude?: number | null
    buff_seconds?: number | null
    /** A provision's second effects, worded by the server (lib/provisionSeconds.ts). */
    buff_also?: string[] | null
}

/**
 * What a buff does, in the same words the inventory has always used.
 *
 * Timer is a percentage off the action timer, rare is a better chance at a rare
 * find, double is a percentage of actions, travel is a percentage off the road.
 */
function describeBuff(item: TooltipItem | ItemDetail): string {
    const where = item.buff_skill || 'every skill'
    const n = item.buff_magnitude ?? 0
    switch (item.buff_effect) {
        case 'timer': return `${n}% faster at ${where}`
        case 'rare': return `${n}% better rare finds at ${where}`
        case 'double': return `${n}% chance of a double yield at ${where}`
        case 'travel': return `${n}% faster travel`
        default: return `A boon to ${where}`
    }
}

const FORM_WORDS: Record<string, string> = {
    dual: 'A pair, one in each hand',
    onehand: 'One hand, room for a shield',
    twohand: 'Both hands',
}

/**
 * What a piece of combat gear does, from its own row: how it is held, what it
 * hits with and how hard, or the armour it gives. Empty for anything else.
 */
function combatLines(d: ItemDetail | null): string[] {
    if (!d) return []
    const lines: string[] = []
    if (d.weapon_form) {
        const type = d.damage_type ? d.damage_type.charAt(0).toUpperCase() + d.damage_type.slice(1) : ''
        lines.push(`${FORM_WORDS[d.weapon_form] ?? d.weapon_form}. ${type}${d.swing_seconds ? `, every ${d.swing_seconds}s` : ''}`)
        lines.push(`Aim ${d.aim ?? 0}, power ${d.power ?? 0}`)
    } else {
        // A ring or charm worn for a fight adds to the weapon's own numbers.
        if (d.aim) lines.push(`Aim +${d.aim}`)
        if (d.power) lines.push(`Power +${d.power}`)
    }
    if (d.armour) lines.push(`Armour ${d.armour}`)
    if (d.requires_skill && d.level_required && d.level_required > 1) {
        lines.push(`Needs ${d.requires_skill} ${d.level_required}`)
    }
    return lines
}

function fmtBuffTime(seconds: number): string {
    const h = Math.floor(seconds / 3600)
    const m = Math.round((seconds % 3600) / 60)
    if (h > 0 && m > 0) return `${h}h ${m}m`
    if (h > 0) return h === 1 ? 'an hour' : `${h} hours`
    return m === 1 ? 'a minute' : `${m} minutes`
}

/**
 * The floating panel itself: chrome and placement, no content.
 *
 * Two tooltips existed, and they placed themselves differently. The item one
 * clamped to the viewport with hard-coded numbers, so near the right edge it
 * sat under the pointer; the skills one flipped to the other side of the
 * cursor, which is the better behaviour. That one won, and now both use it.
 */
export function TooltipShell({
    x, y, width = 240, height = 150, at, children,
}: {
    x: number
    y: number
    width?: number
    height?: number
    /** Exactly here, top-left, rather than beside the pointer: beside an open item menu. */
    at?: { left: number; top: number }
    children: React.ReactNode
}) {
    const PAD = 14
    const flipX = x + PAD + width > window.innerWidth
    const flipY = y + PAD + height > window.innerHeight
    // Drawn at the top of the page, not where it was asked for: `position:
    // fixed` is measured from the nearest ancestor with a transform, and the
    // scene overlays are centred with one. Inside a fight the tooltip landed
    // off to one side of the overlay, unseen, and pushed a horizontal
    // scrollbar onto it.
    return createPortal(
        <div
            className="item-tooltip"
            style={{
                left: at ? at.left : flipX ? x - width - PAD : x + PAD,
                top: at ? at.top : flipY ? y - height - PAD : y + PAD,
                width,
            }}
        >
            {children}
        </div>,
        document.body,
    )
}

interface ItemTooltipProps {
    x: number
    y: number
    item: TooltipItem
    /**
     * What clicking does HERE. The same item means different things on the
     * ground, in a pack and on a shelf, so the surface supplies this rather
     * than the tooltip guessing.
     */
    hint?: string | null
    /** Pinned beside the item menu (useItemTooltip's placeBeside). */
    at?: { left: number; top: number }
    width?: number
}

export default function ItemTooltip({ x, y, item, hint, at, width = 220 }: ItemTooltipProps) {
    // Whatever the surface knows, plus whatever the cache knows. The surface
    // wins: a shop listing's own quality is the one being sold.
    const cached = itemDetail(item.name)
    const quality = item.quality ?? cached?.quality ?? null
    const description = item.description ?? cached?.description ?? null
    const buff = item.buff_effect ? item : (cached?.buff_effect ? cached : null)
    const gear = combatLines(cached)

    return (
        <TooltipShell x={x} y={y} width={width} at={at}>
            <p
                className="item-tooltip-name"
                style={{ color: getQualityColor(quality) || 'var(--color-gold-bright)' }}
            >
                {item.name}
            </p>
            {quality && (
                <p className="item-tooltip-quality">
                    {quality.charAt(0).toUpperCase() + quality.slice(1)}
                </p>
            )}
            {description && <p className="item-tooltip-desc">{description}</p>}
            {/* What a provision actually does. The flavour text says "steadies
                the hands", which is the right voice and tells nobody what they
                are eating. */}
            {buff && (
                <p className="item-tooltip-buff">
                    {describeBuff(buff)} for {fmtBuffTime(buff.buff_seconds ?? 0)}
                </p>
            )}
            {buff && (buff.buff_also ?? []).map(a => <p key={a} className="item-tooltip-buff">{a}</p>)}
            {cached?.mends ? <p className="item-tooltip-buff">Mends {cached.mends} health</p> : null}
            {cached?.aids ? <p className="item-tooltip-buff">Draws on your Talar: {cached.aids}</p> : null}
            {gear.length > 0 && (
                <p className="item-tooltip-buff">
                    {gear.map(line => <span key={line} style={{ display: 'block' }}>{line}</span>)}
                </p>
            )}
            {hint && <p className="item-tooltip-hint">{hint}</p>}
        </TooltipShell>
    )
}

/**
 * Attach the tooltip to anything.
 *
 * Returns handlers to spread onto a tile and the tooltip element to drop at the
 * end of the component. The details load is kicked off on first hover rather
 * than on mount, so a surface nobody hovers costs nothing.
 *
 *   const { hoverProps, tooltipEl } = useItemTooltip()
 *   <div {...hoverProps(item, 'Left-click to pick up')} />
 *   {tooltipEl}
 */
export function useItemTooltip() {
    const [state, setState] = useState<{ x: number; y: number; item: TooltipItem; hint?: string | null; at?: { left: number; top: number }; width?: number } | null>(null)
    // The cache arriving mid-hover should fill the tooltip in rather than wait
    // for the pointer to move.
    const [, setGeneration] = useState(0)
    useEffect(() => onItemDetailsLoaded(() => setGeneration(g => g + 1)), [])

    // The element the tooltip belongs to. It closed only on mouse-leave, which
    // a phone never sends: a tapped ground item is picked up and vanishes from
    // under the finger, and its tooltip stayed over everything until the page
    // was refreshed (forum, 2026-11-05). The same could strand one on a desktop
    // when an item went away beneath the pointer.
    const anchorRef = useRef<Element | null>(null)
    // A pin from placeBeside, held for a moment: a phone may open the tooltip
    // only when the long press ends, after the menu is already up.
    const pinRef = useRef<{ at: { left: number; top: number }; width: number; until: number } | null>(null)

    const hoverProps = useCallback((item: TooltipItem | null | undefined, hint?: string | null) => {
        if (!item?.name) return {}
        const show = (e: { clientX: number; clientY: number; currentTarget: EventTarget }) => {
            loadItemDetails()
            anchorRef.current = e.currentTarget as Element
            const pin = pinRef.current && pinRef.current.until > Date.now() ? pinRef.current : null
            setState({ x: e.clientX, y: e.clientY, item, hint, ...(pin ? { at: pin.at, width: pin.width } : {}) })
        }
        return {
            onMouseEnter: show,
            onMouseMove: show,
            onMouseLeave: () => { anchorRef.current = null; setState(null) },
        }
    }, [])

    // While one is showing, close it on a tap or click anywhere but its item,
    // on scrolling, on the pointer leaving its item, and as soon as the item
    // itself is gone.
    const showing = state !== null
    useEffect(() => {
        if (!showing) return
        const hide = () => { anchorRef.current = null; setState(null) }
        const outside = (e: Event) => {
            const a = anchorRef.current
            if (!a || !a.isConnected || !(e.target instanceof Node) || !a.contains(e.target)) hide()
        }
        const tick = setInterval(() => { if (!anchorRef.current?.isConnected) hide() }, 400)
        document.addEventListener('pointerdown', outside, true)
        document.addEventListener('pointermove', outside, true)
        window.addEventListener('scroll', hide, true)
        return () => {
            clearInterval(tick)
            document.removeEventListener('pointerdown', outside, true)
            document.removeEventListener('pointermove', outside, true)
            window.removeEventListener('scroll', hide, true)
        }
    }, [showing])

    const tooltipEl = state
        ? <ItemTooltip x={state.x} y={state.y} item={state.item} hint={state.hint} at={state.at} width={state.width} />
        : null

    /**
     * Pin the showing tooltip at a spot, at a width: beside an item menu, so a
     * long press on a phone, which opens both, shows them side by side
     * (Nathan, 2026-12-01). Nothing happens when no tooltip is showing.
     */
    const placeBeside = useCallback((at: { left: number; top: number }, width: number) => {
        pinRef.current = { at, width, until: Date.now() + 1500 }
        setState(s => (s ? { ...s, at, width } : s))
    }, [])

    return { hoverProps, tooltipEl, hideTooltip: () => setState(null), placeBeside }
}
