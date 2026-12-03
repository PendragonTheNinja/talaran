import { useEffect, useState } from 'react'
import { useIgnores, loadIgnores, ignorePlayer, unignorePlayer } from '../lib/ignores'

/**
 * Settings > Chat: everyone this player has ignored (lib/ignores.ts), each with
 * a way back, and a box to ignore someone by name. A player's profile has the
 * same switch.
 */
export default function IgnoreListSetting() {
    const { list, loaded } = useIgnores()
    const [name, setName] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    useEffect(() => { loadIgnores() }, [])

    const add = async () => {
        if (!name.trim()) return
        setBusy(true); setError(null)
        try {
            await ignorePlayer({ username: name.trim() })
            setName('')
        } catch (e) {
            setError(e instanceof Error ? e.message : 'That did not work.')
        } finally {
            setBusy(false)
        }
    }

    const remove = async (id: number) => {
        setBusy(true); setError(null)
        try { await unignorePlayer(id) } catch (e) { setError(e instanceof Error ? e.message : 'That did not work.') } finally { setBusy(false) }
    }

    return (
        <>
            <h4 className="settings-section-title settings-section-gap">Ignored Players</h4>
            <p className="muted-text" style={{ fontSize: '14px', marginBottom: '12px' }}>
                Their lines are hidden from your chat, and they cannot whisper you, send you messages, trade with you, or ask to be your friend. Staff cannot be ignored.
            </p>
            <div className="ignore-add-row">
                <input
                    type="text"
                    className="ignore-add-input"
                    placeholder="Player name"
                    value={name}
                    maxLength={32}
                    onChange={e => setName(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') add() }}
                />
                <button className="btn" disabled={busy || !name.trim()} onClick={add}>Ignore</button>
            </div>
            {error && <p className="ignore-error">{error}</p>}
            {loaded && list.length === 0 && <p className="muted-text" style={{ fontSize: '14px' }}>You are ignoring nobody.</p>}
            {list.map(p => (
                <div key={p.id} className="settings-toggle-row">
                    <div className="settings-toggle-info">
                        <span className="settings-toggle-label">{p.username}</span>
                        <span className="muted-text" style={{ fontSize: '13px' }}>Since {new Date(p.since).toLocaleDateString()}</span>
                    </div>
                    <button className="settings-toggle-btn active" disabled={busy} onClick={() => remove(p.id)}>Unignore</button>
                </div>
            ))}
        </>
    )
}
