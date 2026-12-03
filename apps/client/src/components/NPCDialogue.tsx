import { useState, useEffect } from 'react'
import { apiFetch } from '../lib/api'
import './NPCDialogue.css'
import { backdropClose } from '../lib/backdrop'
import { getItemIcon } from '../lib/items'

/** A kind of locked chest the player carries, at Geoffrey's fee (server services/chests.ts chestOffer). */
interface ChestKind { lockedItem: string; unlockedItem: string; fee: number; held: number }

interface DialogueOption {
    label: string
    next_stage: string | null
    action: string | null
}

interface QuestObjective {
    id: number
    description: string
    type: string
    required_amount: number
    current_amount: number
    is_complete: boolean
    order: number
}

interface DialogueData {
    npc: {
        id: number
        name: string
        title: string
        avatar: string
    }
    stage: string
    dialogue: {
        text_lines: string[]
        options: DialogueOption[]
    }
    questProgress: QuestObjective[] | null
    /** On the closing stage: what this conversation is about to hand over. */
    pendingRewards: QuestRewards | null
}

interface QuestRewards {
    questName: string
    items: Array<{ itemName: string; quantity: number }>
    xp: number
    skill: string | null
    /** Every skill the quest pays; xp/skill are its first entry. */
    xpAwards?: Array<{ skill: string; xp: number }>
    gold: number
}

interface NPCDialogueProps {
    npcId: number
    onClose: () => void
    onInteraction?: () => void
    /** An option whose action is "open:<what>" opens that panel here instead of talking to the server (Wenna's "open:tavern"). */
    onOpen?: (what: string) => void
}

export default function NPCDialogue({ npcId, onClose, onInteraction, onOpen }: NPCDialogueProps) {
    const [data, setData] = useState<DialogueData | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const [transitioning, setTransitioning] = useState(false)
    // What the NPC said back to an action (Geoffrey unlocking chests).
    const [said, setSaid] = useState<string | null>(null)
    // Geoffrey's chest view (Nathan, 2026-12-01): what the player carries, how
    // many of each to open, and the total before anything is paid. While it is
    // open, the rest of his talk is put away.
    const [chests, setChests] = useState<{ gold: number; chests: ChestKind[] } | null>(null)
    const [pick, setPick] = useState<Record<string, number>>({})

    const loadChests = async () => {
        const offer = await apiFetch<{ gold: number; chests: ChestKind[] }>(`/api/npcs/${npcId}/chests`)
        setChests(offer)
        setPick(Object.fromEntries(offer.chests.map(c => [c.lockedItem, 0])))
    }

    const loadDialogue = async () => {
        try {
            const result = await apiFetch<DialogueData>(`/api/npcs/${npcId}/dialogue`)
            setData(result)
            setError(null)
        } catch (err: any) {
            setError(err.message)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        loadDialogue()
    }, [npcId])

    const handleOption = async (option: DialogueOption) => {

        if (option.action === 'close') {
            onClose()
            return
        }

        if (option.action?.startsWith('open:')) {
            onClose()
            onOpen?.(option.action.slice('open:'.length))
            return
        }

        setTransitioning(true)

        try {
            if (option.action === 'unlock_chests') {
                setSaid(null)
                setError(null)
                await loadChests()
                return
            }
            if (option.action) {
                // Server action — interact then reload
                const result = await apiFetch<{ rewards?: QuestRewards | null; message?: string; end?: boolean; options?: DialogueOption[] | null; action?: string }>(
                    `/api/npcs/${npcId}/interact`,
                    { method: 'POST', body: JSON.stringify({ action: option.action }) },
                )
                setSaid(result?.message ?? null)
                onInteraction?.()

                // Done with the talk (a tutor's task taken on for the day):
                // nothing more to say, so the window closes.
                if (result?.action === 'close') {
                    onClose()
                    return
                }

                // Finishing a quest ends the conversation. The rewards were
                // already shown alongside the farewell, so there is nothing
                // left to say: close rather than reload into whatever the NPC
                // says to a stranger afterwards.
                if (result?.rewards) {
                    onClose()
                    return
                }

                // The reply comes with its own answers (an errand taken: go, or
                // not after all), or is the last word (an errand given up or
                // finished): show it with those, not what the NPC says next time.
                if (result?.options?.length || result?.end) {
                    const options = result.options?.length ? result.options : [{ label: 'Leave', next_stage: null, action: 'close' }]
                    setData(d => d ? { ...d, dialogue: { ...d.dialogue, text_lines: [], options }, questProgress: null } : d)
                    return
                }

                // An option can carry BOTH an action and a next_stage, and the
                // next_stage has to win. Reloading instead re-runs resolveStage,
                // which answers "where is this player in the quest" rather than
                // "what did they just click" — so accepting a quest whose next
                // stage is more conversation jumped straight past all of it to
                // the mid-quest nag, and showed the objective list at the same
                // time.
                if (option.next_stage) {
                    const staged = await apiFetch<DialogueData>(
                        `/api/npcs/${npcId}/dialogue?stage=${option.next_stage}`,
                    )
                    setData(staged)
                } else {
                    await loadDialogue()
                }
            } else if (option.next_stage) {
                // Client-side stage navigation — fetch that specific stage
                const result = await apiFetch<DialogueData>(`/api/npcs/${npcId}/dialogue?stage=${option.next_stage}`)
                setData(result)
            }
        } catch (err: any) {
            setError(err.message)
        } finally {
            setTransitioning(false)
        }
    }

    const chestTotal = chests ? chests.chests.reduce((sum, c) => sum + (pick[c.lockedItem] ?? 0) * c.fee, 0) : 0
    const chestCount = chests ? chests.chests.reduce((sum, c) => sum + (pick[c.lockedItem] ?? 0), 0) : 0
    const setCount = (c: ChestKind, n: number) =>
        setPick(p => ({ ...p, [c.lockedItem]: Math.max(0, Math.min(c.held, Math.floor(Number.isFinite(n) ? n : 0))) }))

    const openChests = async () => {
        if (!chests || chestCount < 1) return
        setTransitioning(true)
        setError(null)
        try {
            const counts = Object.fromEntries(Object.entries(pick).filter(([, n]) => n > 0))
            const result = await apiFetch<{ message?: string }>(`/api/npcs/${npcId}/interact`, {
                method: 'POST', body: JSON.stringify({ action: 'unlock_chests', counts }),
            })
            setSaid(result?.message ?? null)
            onInteraction?.()
            await loadChests()
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err))
        } finally {
            setTransitioning(false)
        }
    }

    const backFromChests = async () => {
        setChests(null)
        setSaid(null)
        setError(null)
        await loadDialogue()
    }

    const chestView = chests && (
        <div className="npc-body">
            {error && <p className="npc-chest-error">{error}</p>}
            {said
                ? <p className="npc-text">{said}</p>
                : <p className="npc-text">{chests.chests.length ? '"Let\'s see what you\'ve got. Each lock has its price."' : '"Bring me something locked and I will open it. You have nothing of the sort."'}</p>}
            {chests.chests.length > 0 && (
                <>
                    <div className="npc-chests">
                        {chests.chests.map(c => {
                            const n = pick[c.lockedItem] ?? 0
                            return (
                                <div key={c.lockedItem} className="npc-chest-row">
                                    <img className="npc-chest-icon" src={getItemIcon(c.lockedItem)} alt="" />
                                    <div className="npc-chest-main">
                                        <span className="npc-chest-name">{c.lockedItem}</span>
                                        <span className="npc-chest-sub">You have {c.held.toLocaleString()} · {c.fee.toLocaleString()}g each</span>
                                    </div>
                                    <div className="npc-chest-qty">
                                        <button className="btn" disabled={transitioning || n < 1} onClick={() => setCount(c, n - 1)} aria-label="One fewer">−</button>
                                        <input type="number" min={0} max={c.held} value={n}
                                            onChange={e => setCount(c, Number(e.target.value))} aria-label={`How many ${c.lockedItem}`} />
                                        <button className="btn" disabled={transitioning || n >= c.held} onClick={() => setCount(c, n + 1)} aria-label="One more">+</button>
                                        <button className="btn" disabled={transitioning || n >= c.held} onClick={() => setCount(c, c.held)}>All</button>
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                    <div className="npc-chest-total">
                        <span>{chestCount.toLocaleString()} chest{chestCount === 1 ? '' : 's'}</span>
                        <span className={chestTotal > chests.gold ? 'npc-chest-short' : 'gold-text'}>
                            {chestTotal.toLocaleString()}g
                            <span className="npc-chest-purse"> of {chests.gold.toLocaleString()}g</span>
                        </span>
                    </div>
                    {chestTotal > chests.gold && <p className="npc-chest-error">You cannot pay for that many.</p>}
                </>
            )}
            <div className="npc-options">
                {chests.chests.length > 0 && (
                    <button className="npc-option-btn btn-gold btn" disabled={transitioning || chestCount < 1 || chestTotal > chests.gold} onClick={openChests}>
                        {chestCount > 0 ? `Open ${chestCount.toLocaleString()} for ${chestTotal.toLocaleString()}g` : 'Choose how many to open'}
                    </button>
                )}
                <button className="npc-option-btn btn" disabled={transitioning} onClick={backFromChests}>Back</button>
            </div>
        </div>
    )

    return (
        <div className="npc-overlay" {...backdropClose(onClose)}>
            <div className="npc-dialogue" onClick={e => e.stopPropagation()}>

                {loading ? (
                    <div className="npc-body">
                        <p className="muted-text" style={{ fontStyle: 'italic' }}>...</p>
                    </div>
                ) : !data ? (
                    <div className="npc-body">
                        <p style={{ color: 'var(--color-red-glow)' }}>{error || 'Could not load dialogue.'}</p>
                        <button className="btn" onClick={onClose}>Close</button>
                    </div>
                ) : (
                    <>
                        <div className="npc-header">
                            <div className="npc-identity">
                                {/* No emoji beside a name (Nathan, 2026-11-25): the name and title are enough. */}
                                <div>
                                    <p className="npc-name gold-text">{data.npc.name}</p>
                                    {data.npc.title && <p className="npc-title muted-text">{data.npc.title}</p>}
                                </div>
                            </div>
                            <button className="modal-close-btn" onClick={onClose}>✕</button>
                        </div>

                        {chestView || <div className="npc-body">
                            {error && (
                                <p style={{ color: 'var(--color-red-glow)', fontSize: '13px', marginBottom: '8px' }}>
                                    {error}
                                </p>
                            )}
                            {said && <p className="npc-text" style={{ whiteSpace: 'pre-line' }}>{said}</p>}

                            {/* Dialogue text */}
                            <div className="npc-text-block">
                                {data.dialogue.text_lines.map((line, i) => (
                                    <p key={i} className="npc-text">{line}</p>
                                ))}
                            </div>

                            {/* Quest progress if in progress stage */}
                            {data.questProgress && data.questProgress.length > 0 && (
                                <div className="npc-quest-progress">
                                    <p className="muted-text" style={{ fontSize: '12px', marginBottom: '8px' }}>
                                        Quest Progress:
                                    </p>
                                    {data.questProgress.map(obj => (
                                        <div key={obj.id} className="npc-objective">
                                            <div className="npc-objective-row">
                                                <span style={{ fontSize: '14px' }}>{obj.description}</span>
                                                <span className="gold-text" style={{ fontSize: '14px', whiteSpace: 'nowrap' }}>
                                                    {obj.current_amount}/{obj.required_amount}
                                                </span>
                                            </div>
                                            <div className="npc-progress-bar">
                                                <div
                                                    className="npc-progress-fill"
                                                    style={{
                                                        width: `${Math.min(100, (obj.current_amount / obj.required_amount) * 100)}%`
                                                    }}
                                                />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {data.pendingRewards && (
                                <div className="npc-rewards">
                                    <p className="npc-rewards-head">{data.pendingRewards.questName}</p>
                                    <ul className="npc-rewards-list">
                                        {data.pendingRewards.items.map((it, i) => (
                                            <li key={`i${i}`}>
                                                <span>{it.itemName}</span>
                                                <span className="npc-rewards-amt">×{it.quantity.toLocaleString()}</span>
                                            </li>
                                        ))}
                                        {data.pendingRewards.gold > 0 && (
                                            <li>
                                                <span>Gold</span>
                                                <span className="npc-rewards-amt">{data.pendingRewards.gold.toLocaleString()}g</span>
                                            </li>
                                        )}
                                        {(data.pendingRewards.xpAwards
                                            ?? (data.pendingRewards.xp > 0 ? [{ skill: data.pendingRewards.skill ?? '', xp: data.pendingRewards.xp }] : [])
                                        ).map(a => (
                                            <li key={`x${a.skill}`}>
                                                <span>{a.skill} experience</span>
                                                <span className="npc-rewards-amt">{a.xp.toLocaleString()}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}

                            {/* Options */}
                            <div className="npc-options">
                                {data.dialogue.options.map((option, i) => (
                                    <button
                                        key={i}
                                        className={`npc-option-btn ${option.action === 'close' ? '' : 'btn-gold'} btn`}
                                        onClick={() => handleOption(option)}
                                        disabled={transitioning}
                                    >
                                        {option.label}
                                    </button>
                                ))}
                            </div>
                        </div>}
                    </>
                )}
            </div>
        </div>
    )
}