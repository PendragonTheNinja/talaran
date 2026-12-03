import { useState, useEffect } from 'react'
import SkillsPanel from './SkillsPanel'
import PlayerStats from './PlayerStats'
import QuestsView from './QuestsView'
import FeatsPanel from './FeatsPanel'
import { apiFetch } from '../lib/api'
import './TabbedPanel.css'
import UiIcon from './UiIcon'
import HoverTip from './HoverTip'
import FriendsPanel from './FriendsPanel'
import { useFriends, loadFriends } from '../lib/friends'

type TabKey = 'skills' | 'stats' | 'quests' | 'feats' | 'friends'

interface EquipmentData {
    head: any | null; neck: any | null; back: any | null; chest: any | null
    mainhand: any | null; offhand: any | null; legs: any | null; hands: any | null
    feet: any | null; finger: any | null; mount: any | null; trophy: any | null
}

interface Skill {
    id: number; name: string; type: string; xp: number; level: number; xpToNext: number
}

interface TabbedPanelProps {
    playerId: number
    skills: Skill[]
    equipmentData: EquipmentData | null
    onEquipmentUpdate: () => void
    onInventoryUpdate: () => void
    /* Identity line above the skills grid. This is the DESKTOP mount of
       SkillsPanel; GameLayout's skillsPanelEl is the mobile one. Both need
       these or the header only shows on one of them. */
    playerName?: string
    totalLevel?: number
    totalXp?: number
    combatLevel?: number
    gold?: number
}

// Painted icons (images/ui/icons), each with the emoji it shows until its file exists.
const TABS: { key: TabKey; label: string; icon: string; fallback: string }[] = [
    { key: 'skills', label: 'Skills', icon: 'tab-skills', fallback: '📜' },
    { key: 'stats', label: 'Stats', icon: 'tab-stats', fallback: '📊' },
    { key: 'quests', label: 'Quests', icon: 'tab-quests', fallback: '❗' },
    { key: 'feats', label: 'Feats', icon: 'tab-feats', fallback: '✦' },
    { key: 'friends', label: 'Friends', icon: 'tab-friends', fallback: '👥' },
]

export default function TabbedPanel({ playerId, skills, equipmentData, onEquipmentUpdate, onInventoryUpdate, playerName, totalLevel, totalXp, combatLevel, gold }: TabbedPanelProps) {
    const [active, setActive] = useState<TabKey>('skills')
    // Requests waiting mark the Friends tab (lib/friends.ts).
    const { incoming } = useFriends()
    useEffect(() => { loadFriends() }, [])

    /**
     * What the player is wearing, for the Skills header.
     *
     * Fetched here rather than threaded down from the app, because the Feats
     * panel that changes it is a sibling: one shared parent is the shortest
     * path between the two, and the feat-earned event already exists to say
     * when it might have changed.
     */
    const [worn, setWorn] = useState<{ title: string | null; badge: string | null; glyph: string | null }>(
        { title: null, badge: null, glyph: null },
    )

    useEffect(() => {
        const load = () => {
            apiFetch<{
                wornTitle: string | null
                wornBadge: string | null
                badges: { key: string; glyph: string | null }[]
            }>('/api/feats')
                .then(d => setWorn({
                    title: d.wornTitle,
                    badge: d.wornBadge,
                    // The glyph for the worn key, for the image fallback.
                    glyph: d.badges.find(b => b.key === d.wornBadge)?.glyph ?? null,
                }))
                .catch(() => { /* a missing title is not worth a message */ })
        }
        load()
        window.addEventListener('talaran:feat-earned', load)
        window.addEventListener('talaran:worn-changed', load)
        return () => {
            window.removeEventListener('talaran:feat-earned', load)
            window.removeEventListener('talaran:worn-changed', load)
        }
    }, [])

    // F1–F3 routing (guarded so it doesn't fight typing in inputs)
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const tag = (e.target as HTMLElement)?.tagName
            if (tag === 'INPUT' || tag === 'TEXTAREA') return
            const map: Record<string, TabKey> = { F1: 'skills', F2: 'stats', F3: 'quests', F4: 'feats' }
            if (map[e.key]) {
                e.preventDefault()
                setActive(map[e.key])
            }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [])

    return (
        <div className="tabbed-panel panel">
            <div className="tab-bar">
                {TABS.map(t => (
                    // The icon alone, its name in the game's tooltip box and for
                    // screen readers (Nathan, 2026-12-01).
                    <HoverTip key={t.key} tip={<span className="tab-tip">{t.label}</span>} width={110}>
                        <button
                            className={`tab-btn ${active === t.key ? 'active' : ''}`}
                            onClick={() => setActive(t.key)}
                            aria-label={t.label}
                            aria-pressed={active === t.key}
                        >
                            <UiIcon className="tab-icon" name={t.icon} fallback={t.fallback} />
                            {t.key === 'friends' && incoming > 0 && <span className="tab-badge">{incoming}</span>}
                        </button>
                    </HoverTip>
                ))}
            </div>
            <div className="tab-content">
                {active === 'skills' && (
                    <SkillsPanel
                        skills={skills}
                        playerName={playerName}
                        totalLevel={totalLevel}
                        totalXp={totalXp}
                        combatLevel={combatLevel}
                        gold={gold}
                        wornTitle={worn.title}
                        wornBadge={worn.badge}
                        wornBadgeGlyph={worn.glyph}
                    />
                )}
                {active === 'stats' && <PlayerStats playerId={playerId} />}
                {active === 'quests' && <QuestsView />}
                {active === 'feats' && <FeatsPanel />}
                {active === 'friends' && <FriendsPanel />}
            </div>
        </div>
    )
}