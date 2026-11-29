import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import './SettingsPanel.css'

/**
 * Settings > Profile: privacy (Nathan, 2026-11-29). Keep out of Wenna's
 * Chronicle (player_settings.chronicle_opt_out), and announce finds without a
 * name (private_finds: world firsts, museum firsts, and pets read "Someone").
 * Supporting anonymously is its own switch, with the supporter settings.
 */
export default function PrivacySettings() {
    const [chronicle, setChronicle] = useState(false)
    const [finds, setFinds] = useState(false)

    useEffect(() => {
        apiFetch<{ chronicleOptOut?: boolean; privateFinds?: boolean }>('/api/settings')
            .then(s => { setChronicle(!!s.chronicleOptOut); setFinds(!!s.privateFinds) })
            .catch(() => { })
    }, [])

    const save = async (body: { chronicleOptOut?: boolean; privateFinds?: boolean }, undo: () => void) => {
        try {
            await apiFetch('/api/settings/privacy', { method: 'POST', body: JSON.stringify(body) })
        } catch {
            undo()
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
        </div>
    )
}
