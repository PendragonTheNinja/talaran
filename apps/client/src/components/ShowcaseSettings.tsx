import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import Badge from './Badge'
import { PetMark } from './Cosmetics'
import './SettingsPanel.css'

/**
 * Settings > Profile: the showcase (Nathan, 2026-11-30). Up to six badges and
 * six pets to show on the profile, beside the one of each worn by the name.
 * Tap to add or take out; they show in the order tapped. The server checks
 * every key is owned (services/showcase.ts), so this list is a convenience.
 */

interface Choices {
    max: number
    badges: { key: string; glyph: string | null }[]
    pets: { key: string; name: string; emoji: string }[]
    chosenBadges: string[]
    chosenPets: string[]
}

export default function ShowcaseSettings() {
    const [c, setC] = useState<Choices | null>(null)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        apiFetch<Choices>('/api/feats/showcase').then(setC).catch(() => { })
    }, [])

    if (!c || (c.badges.length === 0 && c.pets.length === 0)) return null

    const toggle = async (kind: 'badges' | 'pets', key: string) => {
        const field = kind === 'badges' ? 'chosenBadges' : 'chosenPets'
        const was = c[field]
        const next = was.includes(key) ? was.filter(k => k !== key) : [...was, key]
        if (next.length > c.max) { setError(`Up to ${c.max} at a time. Take one out first.`); return }
        setError(null)
        setC({ ...c, [field]: next })
        try {
            await apiFetch('/api/feats/showcase', { method: 'POST', body: JSON.stringify({ kind, keys: next }) })
        } catch (e) {
            setC(prev => prev ? { ...prev, [field]: was } : prev)
            setError(e instanceof Error ? e.message : 'That did not save.')
        }
    }

    const place = (list: string[], key: string) => {
        const i = list.indexOf(key)
        return i < 0 ? null : <span className="showcase-pick-order">{i + 1}</span>
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)', marginTop: 'var(--space-lg)' }}>
            <span className="settings-toggle-label">Showcase</span>
            <span className="muted-text" style={{ fontSize: '13px' }}>
                Up to {c.max} badges and {c.max} pets to show on your profile. Tap to add or take one out; they show in the order you pick them.
            </span>
            {c.badges.length > 0 && (
                <div className="showcase-picker">
                    {c.badges.map(b => (
                        <button key={b.key} type="button" className={`showcase-pick${c.chosenBadges.includes(b.key) ? ' active' : ''}`}
                            onClick={() => toggle('badges', b.key)}>
                            <Badge badgeKey={b.key} glyph={b.glyph} size={28} />
                            {place(c.chosenBadges, b.key)}
                        </button>
                    ))}
                </div>
            )}
            {c.pets.length > 0 && (
                <div className="showcase-picker">
                    {c.pets.map(p => (
                        <button key={p.key} type="button" aria-label={p.name} className={`showcase-pick${c.chosenPets.includes(p.key) ? ' active' : ''}`}
                            onClick={() => toggle('pets', p.key)}>
                            <PetMark petKey={p.key} emoji={p.emoji} size={32} title={p.name} />
                            {place(c.chosenPets, p.key)}
                        </button>
                    ))}
                </div>
            )}
            {error && <span className="guild-error">{error}</span>}
        </div>
    )
}
