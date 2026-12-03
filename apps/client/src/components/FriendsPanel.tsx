import { useEffect, useState } from 'react'
import { useFriends, loadFriends, askFriend, acceptFriend, endFriend, WHISPER_TO_EVENT, OPEN_PROFILE_EVENT, type Friend } from '../lib/friends'
import { askConfirm } from '../lib/confirm'
import './FriendsPanel.css'

/**
 * Friends (lib/friends.ts; Nathan, 2026-12-03): two-way, by request. Requests
 * to answer come first, then friends online with where they stand, then the
 * rest, then requests sent and not yet answered. The desktop side tabs hold
 * it; on a phone it opens from the drawer.
 */
export default function FriendsPanel() {
    const { list, loaded } = useFriends()
    const [name, setName] = useState('')
    const [busy, setBusy] = useState(false)
    const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)

    useEffect(() => {
        loadFriends(true)
        // Who is online changes without a push; read again while the tab is open.
        const t = setInterval(() => loadFriends(true), 60_000)
        return () => clearInterval(t)
    }, [])

    const run = async (fn: () => Promise<string | null>) => {
        setBusy(true); setNote(null)
        try {
            const message = await fn()
            if (message) setNote({ text: message, bad: false })
        } catch (e) {
            setNote({ text: e instanceof Error ? e.message : 'That did not work.', bad: true })
        } finally {
            setBusy(false)
        }
    }

    const ask = () => {
        if (!name.trim()) return
        run(async () => { const m = await askFriend({ username: name.trim() }); setName(''); return m })
    }
    const remove = async (f: Friend) => {
        if (!(await askConfirm(`Remove ${f.username} from your friends? You leave their list too.`, { confirmLabel: 'Remove' }))) return
        run(async () => { await endFriend(f.id); return null })
    }

    const incoming = list.filter(f => f.kind === 'incoming')
    const friends = list.filter(f => f.kind === 'friend')
    const outgoing = list.filter(f => f.kind === 'outgoing')
    const online = friends.filter(f => f.online).length

    const nameButton = (f: Friend) => (
        <button className="friend-name" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_PROFILE_EVENT, { detail: { id: f.id } }))}>
            {f.username}
        </button>
    )

    return (
        <div className="friends-panel">
            <div className="friends-add">
                <input
                    type="text"
                    placeholder="Ask a player by name"
                    value={name}
                    maxLength={32}
                    onChange={e => setName(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') ask() }}
                />
                <button className="btn btn-gold" disabled={busy || !name.trim()} onClick={ask}>Ask</button>
            </div>
            {note && <p className={note.bad ? 'friends-note bad' : 'friends-note'}>{note.text}</p>}

            {incoming.length > 0 && (
                <section>
                    <h4 className="friends-heading">Asking to be your friend</h4>
                    {incoming.map(f => (
                        <div key={f.id} className="friend-row">
                            {nameButton(f)}
                            <div className="friend-actions">
                                <button className="btn btn-gold" disabled={busy} onClick={() => run(() => acceptFriend(f.id))}>Accept</button>
                                <button className="btn" disabled={busy} onClick={() => run(async () => { await endFriend(f.id); return null })}>Decline</button>
                            </div>
                        </div>
                    ))}
                </section>
            )}

            <section>
                <h4 className="friends-heading">
                    Friends{friends.length ? ` · ${online} of ${friends.length} online` : ''}
                </h4>
                {loaded && friends.length === 0 && (
                    <p className="muted-text friends-empty">No friends yet. Ask someone by name above, or from their profile.</p>
                )}
                {friends.map(f => (
                    <div key={f.id} className={`friend-row ${f.online ? 'online' : ''}`}>
                        <span className={`friend-dot ${f.online ? 'on' : ''}`} aria-label={f.online ? 'Online' : 'Offline'} />
                        <div className="friend-who">
                            {nameButton(f)}
                            <span className="muted-text friend-where">
                                {f.online ? (f.place ? `${f.place}${f.island ? `, ${f.island}` : ''}` : 'Online') : 'Offline'}
                            </span>
                        </div>
                        <div className="friend-actions">
                            {f.online && (
                                <button className="btn" onClick={() => window.dispatchEvent(new CustomEvent(WHISPER_TO_EVENT, { detail: { name: f.username } }))}>Whisper</button>
                            )}
                            <button className="btn friend-remove" disabled={busy} onClick={() => remove(f)} aria-label={`Remove ${f.username}`}>✕</button>
                        </div>
                    </div>
                ))}
            </section>

            {outgoing.length > 0 && (
                <section>
                    <h4 className="friends-heading">Asked, not yet answered</h4>
                    {outgoing.map(f => (
                        <div key={f.id} className="friend-row">
                            {nameButton(f)}
                            <div className="friend-actions">
                                <button className="btn" disabled={busy} onClick={() => run(async () => { await endFriend(f.id); return null })}>Withdraw</button>
                            </div>
                        </div>
                    ))}
                </section>
            )}
        </div>
    )
}
