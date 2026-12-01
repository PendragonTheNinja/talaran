import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { apiFetch } from '../lib/api'
import { LootCardGrid, type LootEntry } from './LootLog'
import { fmtAmount } from '../lib/lootAmount'
import UiIcon from './UiIcon'
import './LogPanel.css'
import './LootShareChip.css'

/**
 * A loot log shared to chat (Nathan, 2026-12-01; server services/lootShares.ts).
 * The line shows the source's title as a chip; hovering it on a computer, or
 * tapping it on a phone, opens the same card the sharer sees in their own log,
 * read-only. The card is the frozen copy made when it was shared.
 */

interface Card {
    id: number
    playerName: string | null
    source: string
    actions: number
    totalValue: number | null
    items: LootEntry[]
    xp: LootEntry[]
}

// Shared cards never change, so each is fetched once a page.
const cache = new Map<number, Promise<Card>>()
function loadCard(id: number): Promise<Card> {
    let p = cache.get(id)
    if (!p) {
        p = apiFetch<Card>(`/api/loot-log/shares/${id}`)
        p.catch(() => cache.delete(id))
        cache.set(id, p)
    }
    return p
}

const CARD_WIDTH = 300

export default function LootShareChip({ id, title, color }: { id: number; title: string; color?: string }) {
    const chip = useRef<HTMLButtonElement>(null)
    const pop = useRef<HTMLDivElement>(null)
    const [open, setOpen] = useState<null | 'hover' | 'pinned'>(null)
    const [card, setCard] = useState<Card | null>(null)
    const [error, setError] = useState('')
    const [at, setAt] = useState<{ left: number; top?: number; bottom?: number }>({ left: 0 })
    const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

    useEffect(() => {
        if (!open || card) return
        loadCard(id).then(setCard).catch(err => setError(err instanceof Error ? err.message : 'Could not open that.'))
    }, [open, card, id])

    // Pinned (tapped or clicked): a tap anywhere else puts it away.
    useEffect(() => {
        if (open !== 'pinned') return
        const away = (e: PointerEvent) => {
            const t = e.target as Node
            if (!chip.current?.contains(t) && !pop.current?.contains(t)) setOpen(null)
        }
        document.addEventListener('pointerdown', away)
        return () => document.removeEventListener('pointerdown', away)
    }, [open])

    // Beside the chip, kept on the screen: above it when there is room, as
    // chat sits at the bottom of the page, else below.
    function place() {
        const r = chip.current?.getBoundingClientRect()
        if (!r) return
        const width = Math.min(CARD_WIDTH, window.innerWidth - 16)
        const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
        setAt(r.top > window.innerHeight / 2 ? { left, bottom: window.innerHeight - r.top + 6 } : { left, top: r.bottom + 6 })
    }

    const hoverable = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches
    const enter = () => {
        if (leaveTimer.current) clearTimeout(leaveTimer.current)
        if (!hoverable() || open === 'pinned') return
        place()
        setOpen('hover')
    }
    // A moment's grace, so the pointer can cross the gap onto the card.
    const leave = () => {
        if (open !== 'hover') return
        leaveTimer.current = setTimeout(() => setOpen(o => (o === 'hover' ? null : o)), 200)
    }
    const click = () => {
        if (open === 'pinned') { setOpen(null); return }
        place()
        setOpen('pinned')
    }

    return (
        <>
            <button
                ref={chip}
                type="button"
                className="loot-share-chip"
                style={color ? { color, borderColor: color } : undefined}
                onMouseEnter={enter}
                onMouseLeave={leave}
                onClick={click}
                aria-expanded={!!open}
            >
                <UiIcon name="loot" fallback="🎒" className="loot-share-chip-icon" />
                {title}
            </button>
            {open && createPortal(
                <div
                    ref={pop}
                    className="loot-share-card"
                    style={{ left: at.left, top: at.top, bottom: at.bottom, width: Math.min(CARD_WIDTH, window.innerWidth - 16) }}
                    onMouseEnter={() => { if (leaveTimer.current) clearTimeout(leaveTimer.current) }}
                    onMouseLeave={leave}
                    role="dialog"
                    aria-label={title}
                >
                    {error ? <p className="loot-empty">{error}</p> : !card ? <p className="loot-empty">Opening…</p> : (
                        <>
                            <div className="loot-share-card-head">
                                <span className="loot-source-name">{card.source}</span>
                                {card.totalValue !== null && <span className="loot-source-value">{card.totalValue.toLocaleString()}g</span>}
                                <span className="loot-source-actions">×{fmtAmount(card.actions)}</span>
                            </div>
                            {card.playerName && <div className="loot-share-card-by">Shared by {card.playerName}</div>}
                            <LootCardGrid items={card.items} xp={card.xp} />
                        </>
                    )}
                </div>,
                document.body,
            )}
        </>
    )
}
