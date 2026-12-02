import { useState, useEffect } from 'react'
import { getCreatureImage, getItemIcon } from '../lib/items'
import { apiFetch } from '../lib/api'
import './HuntingMenu.css'
import { backdropClose } from '../lib/backdrop'
import ErrorLine from './ErrorLine'

interface HuntableAnimal {
    id: number
    name: string
    required_level: number
    /** Said when the best arrow carried is too weak for this animal (server routes/hunting.ts). */
    arrowWarning?: string | null
    /** On an islet: hunts left on the game trail that brought it (server routes/hunting.ts). */
    islet_remaining?: number
}

interface PlayerTrap {
    id: number
    trapName: string
    sprung: boolean
    placedAt: string
    /** What it was baited with. Never what it is likely to catch. */
    bait: string | null
}

interface TrapType {
    id: number
    name: string
    itemName: string
    requiredLevel: number
    inInventory: number
}

interface TraplineData {
    traps: PlayerTrap[]
    huntingLevel: number
    slots: { used: number; max: number }
    trapTypes: TrapType[]
    /** Re-bait after a catch, from the pouch (server player_settings.trap_rebait). */
    rebait?: boolean
}

interface CollectResult {
    species?: string
    flavorText?: string | null
    xpAwarded?: number
    drops?: { itemName: string; quantity: number; notable: boolean }[]
    broke?: boolean
    scavenged?: boolean
    /** Bait this catch ate. The snare is bare afterwards, unless re-baited. */
    baitUsed?: string | null
    /** Fresh bait went on from the pouch after the catch. */
    rebaited?: boolean
    /** Asked to re-bait, but the pouch had none of that bait left. */
    rebaitShort?: boolean
    baitKeptBy?: string
}

interface HuntingMenuProps {
    onClose: () => void
    onStartHunt: (animalId: number) => void
    playerHuntingLevel: number
    /** Fires when traps change, so the location sidebar's "caught!" count refreshes */
    onTrapsChanged?: () => void
}

function timeSince(iso: string): string {
    const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000))
    if (mins < 60) return `${mins}m ago`
    const hrs = Math.floor(mins / 60)
    return `${hrs}h ${mins % 60}m ago`
}

interface TrapBaitData {
    baits: Array<{ category: string; held: number }>
    convertible: Array<{ itemName: string; quantity: number; category: string; baitValue: number }>
}

/** Same names the fishing panel uses, so one pouch reads one way everywhere. */
const BAIT_LABELS: Record<string, string> = {
    grain: 'Grain',
    cheese: 'Cheese',
    egg: 'Egg',
    spawn: 'Spawn',
    meat: 'Meat',
}

/**
 * The picture of what the snare caught.
 *
 * Most targets have a portrait in the bestiary. Two do not: a Nesting Hen and a
 * Wild Sow are caught for what they are carrying, and the thing worth showing is
 * the Chick or the Piglet rather than the mother. Both exist as item art.
 *
 * So the portrait is tried first, and the notable drop stands in when there is
 * none. A target added later with no portrait shows whatever it yielded instead
 * of quietly showing nothing, which is what happened here.
 */
function RevealImage({ species, fallbackItem }: { species: string; fallbackItem?: string }) {
    const portrait = getCreatureImage(species)
    const [src, setSrc] = useState(portrait)
    const [hidden, setHidden] = useState(false)

    // A new catch resets the attempt, or the previous failure would stick.
    useEffect(() => {
        setSrc(portrait)
        setHidden(false)
    }, [portrait])

    if (hidden) return null

    return (
        <img
            className="trapline-reveal-img"
            src={src}
            alt={species}
            onError={() => {
                const item = fallbackItem && getItemIcon(fallbackItem)
                if (item && src !== item) setSrc(item)
                else setHidden(true)
            }}
        />
    )
}

export default function HuntingMenu({ onClose, onStartHunt, playerHuntingLevel, onTrapsChanged }: HuntingMenuProps) {
    const [tab, setTab] = useState<'hunting' | 'trapping'>('hunting')
    const [animals, setAnimals] = useState<HuntableAnimal[]>([])
    const [trapline, setTrapline] = useState<TraplineData | null>(null)
    const [reveal, setReveal] = useState<CollectResult | null>(null)
    const [trapError, setTrapError] = useState('')
    // A word from the server after placing, when there is more to say than "placed" (a kept bait).
    const [trapNote, setTrapNote] = useState('')
    const [baitData, setBaitData] = useState<TrapBaitData | null>(null)
    const [chosenBait, setChosenBait] = useState('')
    const [convertItem, setConvertItem] = useState('')
    const [convertQty, setConvertQty] = useState(1)
    const [baitNotice, setBaitNotice] = useState('')
    const [busy, setBusy] = useState(false)

    useEffect(() => {
        apiFetch<{ animals: HuntableAnimal[] }>('/api/hunting/animals')
            .then(data => setAnimals(data.animals || []))
            .catch(() => setAnimals([]))
    }, [])

    const loadTrapline = () => {
        apiFetch<TraplineData>('/api/trapping/traps')
            .then(data => { setTrapline(data); onTrapsChanged?.() })
            .catch(() => setTrapline(null))
        apiFetch<TrapBaitData>('/api/trapping/bait')
            .then(setBaitData)
            .catch(() => setBaitData(null))
    }

    /* Breaking down bait is the same pouch fishing fills, so this posts to the
       same endpoint. A second implementation would be a second thing to keep
       in step. */
    const doConvert = async () => {
        if (!convertItem) return
        setBaitNotice('')
        try {
            const res = await apiFetch<{ category: string; added: number }>('/api/fishing/bait/convert', {
                method: 'POST',
                body: JSON.stringify({ itemName: convertItem, quantity: convertQty }),
            })
            setBaitNotice(`${res.added} ${BAIT_LABELS[res.category] ?? res.category} bait added to your pouch.`)
            loadTrapline()
        } catch (err: any) {
            setBaitNotice(err?.message || 'That could not be turned into bait.')
        }
    }

    useEffect(() => {
        if (tab === 'trapping') loadTrapline()
    }, [tab])

    const doPlace = async (trapTypeId: number) => {
        if (busy) return
        setBusy(true); setTrapError(''); setTrapNote('')
        try {
            const res = await apiFetch<{ message?: string }>('/api/trapping/place', {
                method: 'POST',
                body: JSON.stringify({ trapTypeId, bait: chosenBait || null }),
            })
            if (res.message && res.message !== 'Trap placed.') setTrapNote(res.message)
            loadTrapline()
        } catch (err: any) {
            setTrapError(err.message || 'Could not place the trap.')
        } finally { setBusy(false) }
    }

    const doCollect = async (trapId: number) => {
        if (busy) return
        setBusy(true); setTrapError('')
        try {
            const result = await apiFetch<CollectResult>('/api/trapping/collect', { method: 'POST', body: JSON.stringify({ trapId }) })
            setReveal(result)
            loadTrapline()
        } catch (err: any) {
            setTrapError(err.message || 'Could not check the trap.')
        } finally { setBusy(false) }
    }

    // Bait a bare snare where it stands, with the bait chosen below.
    const doBait = async (trapId: number) => {
        if (busy || !chosenBait) return
        setBusy(true); setTrapError('')
        try {
            const res = await apiFetch<{ message?: string }>('/api/trapping/bait-trap', { method: 'POST', body: JSON.stringify({ trapId, bait: chosenBait }) })
            if (res.message && res.message !== 'Baited.') setBaitNotice(res.message)
            loadTrapline()
        } catch (err: unknown) {
            setTrapError((err as { message?: string }).message || 'Could not bait the snare.')
        } finally { setBusy(false) }
    }

    // Re-bait after a catch: one setting for the whole line.
    const setRebait = async (on: boolean) => {
        setTrapline(t => t ? { ...t, rebait: on } : t)
        try {
            await apiFetch('/api/trapping/rebait', { method: 'POST', body: JSON.stringify({ on }) })
        } catch (err: unknown) {
            setTrapline(t => t ? { ...t, rebait: !on } : t)
            setTrapError((err as { message?: string }).message || 'That setting could not be saved.')
        }
    }

    const doDismantle = async (trapId: number) => {
        if (busy) return
        setBusy(true); setTrapError('')
        try {
            await apiFetch('/api/trapping/dismantle', { method: 'POST', body: JSON.stringify({ trapId }) })
            loadTrapline()
        } catch (err: any) {
            setTrapError(err.message || 'Could not dismantle the trap.')
        } finally { setBusy(false) }
    }

    const renderTrapping = () => {
        if (reveal) {
            return (
                <div className="trapline-reveal">
                    {reveal.species && (
                        <RevealImage
                            species={reveal.species}
                            fallbackItem={reveal.drops?.find(d => d.notable)?.itemName}
                        />
                    )}
                    <p className="trapline-reveal-title gold-text">Your snare caught a {reveal.species}!</p>
                    {reveal.flavorText && (
                        <p className="trapline-reveal-flavor">{reveal.flavorText}</p>
                    )}
                    {reveal.scavenged && (
                        <p className="trapline-reveal-scavenged">Scavengers got here first — the meat is gone.</p>
                    )}
                    {reveal.drops && reveal.drops.map((d, i) => (
                        d.notable ? (
                            <p key={i} className="last-result-drop">
                                <span className="drop-sparkle">✦</span> You found {d.quantity > 1 ? `${d.quantity}× ` : ''}<span className="drop-name">{d.itemName}</span>!
                            </p>
                        ) : (
                            <p key={i} className="trapline-reveal-drop">
                                You gained {d.quantity > 1 ? `${d.quantity}× ` : ''}{d.itemName}.
                            </p>
                        )
                    ))}
                    <p className="trapline-reveal-xp">+{reveal.xpAwarded} Hunting experience</p>
                    {/* Said plainly, because a snare that silently stopped being
                        baited would look like the bait had failed. */}
                    {reveal.baitUsed && !reveal.broke && (
                        <p className="trapline-reveal-bait">
                            {reveal.rebaited
                                ? `The ${(BAIT_LABELS[reveal.baitUsed] ?? reveal.baitUsed).toLowerCase()} bait is gone, and fresh bait goes on.${reveal.baitKeptBy ? ` Your ${reveal.baitKeptBy} kept it in your pouch.` : ''}`
                                : reveal.rebaitShort
                                    ? `The ${(BAIT_LABELS[reveal.baitUsed] ?? reveal.baitUsed).toLowerCase()} bait is gone, and you have none left to put on. The snare is set bare.`
                                    : `The ${(BAIT_LABELS[reveal.baitUsed] ?? reveal.baitUsed).toLowerCase()} bait is gone. Bait it again to aim the next one.`}
                        </p>
                    )}
                    {reveal.broke && (
                        <p className="trapline-reveal-broke">Your snare broke.</p>
                    )}
                    <button className="trap-btn" onClick={() => setReveal(null)}>Back to trapline</button>
                </div>
            )
        }

        if (!trapline) return <p className="hunting-empty">Checking your trapline…</p>
        if (trapline.trapTypes.length === 0) return <p className="hunting-empty">There is nothing to trap here.</p>

        const minLevel = Math.min(...trapline.trapTypes.map(t => t.requiredLevel))
        if (trapline.huntingLevel < minLevel) {
            return <p className="hunting-empty">Trapping requires Hunting level {minLevel}.</p>
        }

        const slotsFull = trapline.slots.used >= trapline.slots.max

        return (
            <div className="trapline">
                <div className="trapline-header">
                    <span>Traps set: {trapline.slots.used}/{trapline.slots.max}</span>
                    <label className="trapline-rebait">
                        <input type="checkbox" checked={!!trapline.rebait} onChange={e => setRebait(e.target.checked)} />
                        Re-bait after a catch
                    </label>
                </div>

                {trapline.traps.length === 0 && (
                    <p className="hunting-empty">No traps set here. Quiet woods, for now.</p>
                )}

                {trapline.traps.map(trap => (
                    <div key={trap.id} className={`trap-card ${trap.sprung ? 'sprung' : ''}`}>
                        <div className="trap-card-info">
                            <span className="trap-card-name">
                                {trap.trapName}
                                {trap.bait && (
                                    <span className="trap-card-bait">
                                        {BAIT_LABELS[trap.bait] ?? trap.bait}
                                    </span>
                                )}
                            </span>
                            <span className="trap-card-state">
                                {trap.sprung ? "Something's caught!" : `Set · ${timeSince(trap.placedAt)}`}
                            </span>
                        </div>
                        {trap.sprung ? (
                            <button className="trap-btn trap-btn-check" disabled={busy} onClick={() => doCollect(trap.id)}>
                                Check trap
                            </button>
                        ) : (
                            <div className="trap-card-actions">
                                {!trap.bait && chosenBait && (
                                    <button className="trap-btn" disabled={busy} onClick={() => doBait(trap.id)}>
                                        Add {(BAIT_LABELS[chosenBait] ?? chosenBait).toLowerCase()} bait
                                    </button>
                                )}
                                <button className="trap-btn" disabled={busy} onClick={() => doDismantle(trap.id)}>
                                    Dismantle
                                </button>
                            </div>
                        )}
                    </div>
                ))}

                {/* Bait. A snare picks from a weighted table, so without this a
                    player who wants Chicks can only wait: Nesting Hen is about
                    8% of catches. Baiting makes it 41%. */}
                {baitData && baitData.baits.length > 0 && (
                    <div className="trap-bait">
                        <p className="trap-bait-head">Bait the next snare, or a bare one</p>
                        <div className="trap-bait-row">
                            <button
                                className={`trap-bait-chip${chosenBait === '' ? ' is-active' : ''}`}
                                onClick={() => setChosenBait('')}
                            >
                                None
                            </button>
                            {baitData.baits.map(b => (
                                <button
                                    key={b.category}
                                    className={`trap-bait-chip${chosenBait === b.category ? ' is-active' : ''}`}
                                    disabled={b.held < 1}
                                    title={b.held < 1
                                        ? `No ${(BAIT_LABELS[b.category] ?? b.category).toLowerCase()} bait. Break something down below.`
                                        : 'One is spent when the snare is set, and is not returned.'}
                                    onClick={() => setChosenBait(b.category)}
                                >
                                    {BAIT_LABELS[b.category] ?? b.category}
                                    <span className="trap-bait-count">{b.held}</span>
                                </button>
                            ))}
                        </div>

                        {baitData.convertible.length > 0 ? (
                            <div className="trap-bait-convert">
                                <select value={convertItem} onChange={e => setConvertItem(e.target.value)}>
                                    <option value="">Break something down…</option>
                                    {baitData.convertible.map(c => (
                                        <option key={c.itemName} value={c.itemName}>
                                            {c.itemName} ({c.quantity}) → {c.baitValue} {BAIT_LABELS[c.category] ?? c.category}
                                        </option>
                                    ))}
                                </select>
                                <input
                                    type="number"
                                    min={1}
                                    value={convertQty}
                                    onChange={e => setConvertQty(Math.max(1, parseInt(e.target.value) || 1))}
                                />
                                <button className="trap-btn" disabled={!convertItem} onClick={doConvert}>
                                    Break down
                                </button>
                            </div>
                        ) : (
                            <p className="muted-text trap-bait-note">
                                Nothing in your pack would tempt an animal. Grain, cheese, eggs, spawn and raw meat all serve.
                            </p>
                        )}

                        <ErrorLine message={baitNotice} className="trapline-error" />
                    </div>
                )}

                <div className="trapline-place">
                    {trapline.trapTypes.map(t => {
                        const locked = trapline.huntingLevel < t.requiredLevel
                        const canPlace = !locked && !slotsFull && t.inInventory > 0
                        return (
                            <div key={t.id} className="trapline-place-row">
                                <span>{t.name} <span className="muted-text">(you have {t.inInventory})</span></span>
                                <button className="trap-btn trap-btn-place" disabled={!canPlace || busy} onClick={() => doPlace(t.id)}>
                                    {locked ? `Level ${t.requiredLevel}`
                                        : slotsFull ? 'Slots full'
                                            : t.inInventory === 0 ? `No ${t.itemName}`
                                                : chosenBait ? `Set with ${(BAIT_LABELS[chosenBait] ?? chosenBait).toLowerCase()}`
                                                    : 'Set trap'}
                                </button>
                            </div>
                        )
                    })}
                </div>

                <ErrorLine message={trapError} className="trapline-error" />
                {trapNote && <p className="last-result-jewelry">{trapNote}</p>}
            </div>
        )
    }

    return (
        <div className="modal-overlay" {...backdropClose(onClose)}>
            <div className="hunting-menu-modal" onClick={e => e.stopPropagation()}>
                <div className="hunting-menu-header">
                    <h3 className="gold-text">Hunting Grounds</h3>
                    <button className="modal-close-btn" onClick={onClose}>✕</button>
                </div>

                {/* Tabs */}
                <div className="hunting-tabs">
                    <button
                        className={`hunting-tab-btn ${tab === 'hunting' ? 'active' : ''}`}
                        onClick={() => setTab('hunting')}
                    >
                        Hunting
                    </button>
                    <button
                        className={`hunting-tab-btn ${tab === 'trapping' ? 'active' : ''}`}
                        onClick={() => setTab('trapping')}
                    >
                        Trapping
                    </button>
                </div>

                {tab === 'hunting' && (
                    animals.length === 0 ? (
                        <p className="hunting-empty">There is nothing to hunt here.</p>
                    ) : (
                        <div className="hunting-animal-grid">
                            {animals.map(animal => {
                                const locked = playerHuntingLevel < animal.required_level
                                return (
                                    <div
                                        key={animal.id}
                                        className={`hunting-animal-card ${locked ? 'locked' : ''}`}
                                        onClick={() => {
                                            if (!locked) { onStartHunt(animal.id); onClose() }
                                        }}
                                    >
                                        <div className="hunting-animal-image">
                                            <img
                                                src={getCreatureImage(animal.name)}
                                                alt={animal.name}
                                                onError={(e) => { e.currentTarget.style.display = 'none' }}
                                            />
                                        </div>
                                        <span className="hunting-animal-name">{animal.name}</span>
                                        {animal.islet_remaining ? (
                                            <div className="hunting-trail-left">{animal.islet_remaining} {animal.islet_remaining === 1 ? 'hunt' : 'hunts'} left on the trail</div>
                                        ) : null}
                                        {locked && (
                                            <div className="hunting-locked-label">Level {animal.required_level}</div>
                                        )}
                                        {!locked && animal.arrowWarning && (
                                            <div className="hunting-arrow-warning">{animal.arrowWarning}</div>
                                        )}
                                    </div>
                                )
                            })}
                        </div>
                    )
                )}

                {tab === 'trapping' && renderTrapping()}
            </div>
        </div>
    )
}
