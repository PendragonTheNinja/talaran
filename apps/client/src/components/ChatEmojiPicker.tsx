import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import { Emote } from './Cosmetics'
import './ChatEmojiPicker.css'

/**
 * The picker beside the chat box (Nathan, 2026-11-29). Two tabs:
 *   Emoji      ordinary emoji, free to everyone, typed into the message as is.
 *   Talaran    the Chat Emotes perk's pictures and the player's pets' own, put in
 *              as :key:; the server keeps only those the sender owns
 *              (server services/cosmetics.ts emotesFor), so this list is a
 *              convenience, never the gate.
 */

const EMOJI = [
    '😀', '😄', '😂', '🙂', '😉', '😍', '😎', '🤔', '😅', '😮', '😢', '😭', '😡', '😴', '🥳', '🙏',
    '👍', '👎', '👋', '👏', '💪', '🤝', '✌️', '🫡', '❤️', '🔥', '⭐', '✨', '🎉', '💯', '💰', '🍺',
    '⚔️', '🛡️', '🏹', '🪓', '⛏️', '🎣', '🌾', '🍞', '🐟', '🦌', '🐄', '🐔', '🌲', '🪨', '💎', '🌙',
]

interface Owned { emotes: string[]; pets: string[] }

export default function ChatEmojiPicker({ onPick }: { onPick: (text: string) => void }) {
    const [open, setOpen] = useState(false)
    const [tab, setTab] = useState<'emoji' | 'talaran'>('emoji')
    const [owned, setOwned] = useState<Owned | null>(null)
    const box = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (!open || owned) return
        Promise.all([
            apiFetch<{ cosmetics?: { emotes: string[] } }>('/api/store').catch(() => null),
            apiFetch<{ pets: { key: string; owned: boolean }[] }>('/api/store/pets').catch(() => null),
        ]).then(([store, pets]) => setOwned({
            emotes: store?.cosmetics?.emotes ?? [],
            pets: (pets?.pets ?? []).filter(p => p.owned).map(p => `pet-${p.key}`),
        }))
    }, [open, owned])

    // Close on a tap anywhere else.
    useEffect(() => {
        if (!open) return
        const away = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
        document.addEventListener('pointerdown', away)
        return () => document.removeEventListener('pointerdown', away)
    }, [open])

    const talaran = owned ? [...owned.emotes, ...owned.pets] : []

    return (
        <div className="chat-emoji" ref={box}>
            <button type="button" className="btn chat-emoji-btn" aria-label="Emoji" aria-expanded={open} onClick={() => setOpen(o => !o)}>🙂</button>
            {open && (
                <div className="chat-emoji-pop" role="dialog" aria-label="Pick an emoji">
                    <div className="chat-emoji-tabs">
                        <button className={`chat-emoji-tab${tab === 'emoji' ? ' active' : ''}`} onClick={() => setTab('emoji')}>Emoji</button>
                        <button className={`chat-emoji-tab${tab === 'talaran' ? ' active' : ''}`} onClick={() => setTab('talaran')}>
                            Talaran{owned && talaran.length === 0 ? ' 🔒' : ''}
                        </button>
                    </div>
                    {tab === 'emoji' ? (
                        <div className="chat-emoji-grid">
                            {EMOJI.map(e => <button key={e} className="chat-emoji-cell" onClick={() => onPick(e)}>{e}</button>)}
                        </div>
                    ) : !owned ? (
                        <p className="chat-emoji-note">Opening…</p>
                    ) : talaran.length === 0 ? (
                        <p className="chat-emoji-note">
                            Talaran's own emotes come with the Chat Emotes perk in the store, and every pet you find brings one of its own.
                        </p>
                    ) : (
                        <div className="chat-emoji-grid">
                            {talaran.map(k => (
                                <button key={k} className="chat-emoji-cell" title={`:${k}:`} onClick={() => onPick(`:${k}:`)}>
                                    <Emote name={k} />
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}
