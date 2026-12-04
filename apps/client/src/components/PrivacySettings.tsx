import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import './SettingsPanel.css'

/**
 * Settings > Profile: privacy (Nathan, 2026-11-29). Keep out of Wenna's
 * Chronicle (player_settings.chronicle_opt_out), and announce finds without a
 * name (private_finds: world firsts, museum firsts, and pets read "Someone").
 * And support anonymously (player_settings.hide_from_patrons;
 * services/supporter.ts): off the Patrons plaque, and an unnamed thank-you in
 * chat. It sat with the supporter settings until 2026-12-04 (Nathan).
 */
export default function PrivacySettings() {
    const [chronicle, setChronicle] = useState(false)
    const [finds, setFinds] = useState(false)
    const [anonymous, setAnonymous] = useState(false)

    useEffect(() => {
        apiFetch<{ chronicleOptOut?: boolean; privateFinds?: boolean; hideFromPatrons?: boolean }>('/api/settings')
            .then(s => { setChronicle(!!s.chronicleOptOut); setFinds(!!s.privateFinds); setAnonymous(!!s.hideFromPatrons) })
            .catch(() => { })
    }, [])

    const save = async (body: { chronicleOptOut?: boolean; privateFinds?: boolean }, undo: () => void) => {
        try {
            await apiFetch('/api/settings/privacy', { method: 'POST', body: JSON.stringify(body) })
        } catch {
            undo()
        }
    }

    const toggleAnonymous = async () => {
        const next = !anonymous
        setAnonymous(next)
        try {
            await apiFetch('/api/settings/patrons-plaque', { method: 'POST', body: JSON.stringify({ hide: next }) })
        } catch {
            setAnonymous(!next)
        }
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)', marginTop: 'var(--space-lg)' }}>
            <span className="settings-toggle-label">Privacy</span>
            <label className="settings-toggle" style={{ display: 'flex', gap: 'var(--space-sm)', alignItems: 'center', cursor: 'pointer' }}>
                <input type="checkbox" checked={chronicle} onChange={() => {
                    const next = !chronicle
                    setChronicle(next)
                    save({ chronicleOptOut: next }, () => setChronicle(!next))
                }} />
                <span>
                    <span className="settings-toggle-label">Keep me out of the Chronicle</span>
                    <span className="muted-text" style={{ fontSize: '13px', display: 'block' }}>
                        Wenna never names you in her daily tidings, whatever you do.
                    </span>
                </span>
            </label>
            <label className="settings-toggle" style={{ display: 'flex', gap: 'var(--space-sm)', alignItems: 'center', cursor: 'pointer' }}>
                <input type="checkbox" checked={finds} onChange={() => {
                    const next = !finds
                    setFinds(next)
                    save({ privateFinds: next }, () => setFinds(!next))
                }} />
                <span>
                    <span className="settings-toggle-label">Keep my finds private</span>
                    <span className="muted-text" style={{ fontSize: '13px', display: 'block' }}>
                        When you are the first to find something, the first to give it to a museum, or you find a pet,
                        the announcement says "Someone" instead of your name.
                    </span>
                </span>
            </label>
            <label className="settings-toggle" style={{ display: 'flex', gap: 'var(--space-sm)', alignItems: 'center', cursor: 'pointer' }}>
                <input type="checkbox" checked={anonymous} onChange={toggleAnonymous} />
                <span>
                    <span className="settings-toggle-label">Support anonymously</span>
                    <span className="muted-text" style={{ fontSize: '13px', display: 'block' }}>
                        When you buy Talers, chat thanks you by name, and each museum keeps a plaque of the ten who have given most
                        (by name and place, never by how much). Tick this and chat thanks an anonymous friend instead, and the plaque leaves you off.
                    </span>
                </span>
            </label>
        </div>
    )
}
