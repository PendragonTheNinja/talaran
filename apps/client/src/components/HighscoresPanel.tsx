import { useState, useEffect } from 'react'
import RecordsBoard from './RecordsBoard'
import './HighscoresPanel.css'
import { useIsMobile } from '../lib/useIsMobile'
import { useDockableWindow } from '../lib/useDockableWindow'
import DockableWindow from './DockableWindow'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000'

interface Skill {
    id: number
    name: string
}

interface PlayerRow {
    rank: number
    id: number
    username: string
    guildTag: string | null
    level?: number
    totalLevel?: number
    xp?: number
    totalXp?: number
    weeklyXp: number
    weeklyLevels: number
}

type Mode = 'alltime' | 'weekly'
type SortKey = 'level' | 'xp' | 'weeklyXp' | 'weeklyLevels'
type SortDir = 'asc' | 'desc'

interface HighscoresPanelProps {
    onClose: () => void
    closing?: boolean
}

export default function HighscoresPanel({ onClose, closing }: HighscoresPanelProps) {
    const [skills, setSkills] = useState<Skill[]>([])
    const [selectedSkill, setSelectedSkill] = useState<string>('total')
    // Highscores or the hall of records (RecordsBoard.tsx): two views of one window.
    const [view, setView] = useState<'scores' | 'records'>('scores')
    const [mode, setMode] = useState<Mode>('alltime')
    const [players, setPlayers] = useState<PlayerRow[]>([])
    const [totalCount, setTotalCount] = useState(0)
    const [page, setPage] = useState(1)
    const [limit, setLimit] = useState(50)
    const [totalPages, setTotalPages] = useState(1)
    const [sortKey, setSortKey] = useState<SortKey>('level')
    const [sortDir, setSortDir] = useState<SortDir>('desc')
    const [loading, setLoading] = useState(false)

    const isMobile = useIsMobile()
    const dock = useDockableWindow('highscores')

    useEffect(() => {
        fetch(`${API_URL}/api/highscores/skills`)
            .then(r => r.json())
            .then(d => setSkills(d.skills || []))
            .catch(() => { })
    }, [])

    useEffect(() => {
        loadHighscores()
    }, [selectedSkill, mode, page, limit, sortKey, sortDir])

    const loadHighscores = async () => {
        setLoading(true)
        try {
            const res = await fetch(
                `${API_URL}/api/highscores?skill=${selectedSkill}&mode=${mode}&page=${page}&limit=${limit}&sortBy=${sortKey}&sortDir=${sortDir}`
            )
            const data = await res.json()
            setPlayers(data.players || [])
            setTotalCount(data.totalCount || 0)
            setTotalPages(data.totalPages || 1)
        } catch (err) {
            console.error('Failed to load highscores:', err)
        } finally {
            setLoading(false)
        }
    }

    const formatXp = (xp: number) => xp.toLocaleString()
    const isTotal = selectedSkill === 'total'

    const handleSort = (key: SortKey) => {
        setPage(1)
        if (sortKey === key) {
            setSortDir(d => d === 'asc' ? 'desc' : 'asc')
        } else {
            setSortKey(key)
            setSortDir('desc')
        }
    }

    const SortTh = ({ label, sKey }: { label: string; sKey: SortKey }) => (
        <th className="hs-panel-th sortable" onClick={() => handleSort(sKey)}>
            {label}
            {sortKey === sKey && <span className="hs-panel-sort-ind">{sortDir === 'asc' ? ' ↑' : ' ↓'}</span>}
        </th>
    )

    return (
        <DockableWindow
            dock={dock}
            enabled={!isMobile}
            onClose={onClose}
            className={`hs-panel ${closing ? 'closing' : ''}`}
            dragHandleClassName="hs-panel-header"
        >
            <div className="hs-panel-header">
                <div className="hs-view-switch" role="tablist">
                    <button role="tab" aria-selected={view === 'scores'} className={`hs-view-btn ${view === 'scores' ? 'active' : ''}`} onClick={() => setView('scores')}>Highscores</button>
                    <button role="tab" aria-selected={view === 'records'} className={`hs-view-btn ${view === 'records' ? 'active' : ''}`} onClick={() => setView('records')}>Records</button>
                </div>
                <div className="hs-header-actions">
                    {!isMobile && (
                        <>
                            <button className="dock-btn" onClick={dock.togglePop} title={dock.isPopped ? 'Dock panel' : 'Pop out'}>
                                {dock.isPopped ? '⤡' : '⤢'}
                            </button>
                            {dock.isPopped && (
                                <button className={`dock-btn ${dock.isPinned ? 'active' : ''}`} onClick={dock.togglePin} title={dock.isPinned ? 'Unpin (click-away closes)' : 'Pin on top'}>📌</button>
                            )}
                        </>
                    )}
                    <button className="modal-close-btn" onClick={onClose}>✕</button>
                </div>
            </div>

            {view === 'records' ? (
                <div className="hs-panel-table-wrap"><RecordsBoard /></div>
            ) : (<>
            {/* Skill tabs */}
            <div className="hs-panel-skill-tabs">
                <button
                    className={`hs-panel-skill-tab ${selectedSkill === 'total' ? 'active' : ''}`}
                    onClick={() => { setSelectedSkill('total'); setPage(1) }}
                >Total</button>
                {/* Combat level: the server reads it from the combat skills. */}
                <button
                    className={`hs-panel-skill-tab ${selectedSkill === 'combat' ? 'active' : ''}`}
                    onClick={() => { setSelectedSkill('combat'); setPage(1) }}
                >Combat</button>
                {skills.map(skill => (
                    <button
                        key={skill.id}
                        className={`hs-panel-skill-tab ${selectedSkill === String(skill.id) ? 'active' : ''}`}
                        onClick={() => { setSelectedSkill(String(skill.id)); setPage(1) }}
                    >{skill.name}</button>
                ))}
            </div>

            {/* Mode + limit */}
            <div className="hs-panel-controls">
                <div className="hs-mode-toggle">
                    <button className={`hs-mode-btn ${mode === 'alltime' ? 'active' : ''}`} onClick={() => { setMode('alltime'); setPage(1); setSortKey('level'); setSortDir('desc') }}>All Time</button>
                    <button className={`hs-mode-btn ${mode === 'weekly' ? 'active' : ''}`} onClick={() => { setMode('weekly'); setPage(1); setSortKey('weeklyXp'); setSortDir('desc') }}>This Week</button>
                </div>
                <select className="hs-limit-select" value={limit} onChange={e => { setLimit(parseInt(e.target.value)); setPage(1) }}>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                    <option value={250}>250</option>
                    <option value={500}>500</option>
                </select>
            </div>

            {/* Table */}
            <div className="hs-panel-table-wrap">
                {loading ? (
                    <p className="hs-panel-empty">Loading...</p>
                ) : players.length === 0 ? (
                    <p className="hs-panel-empty">No players found.</p>
                ) : (
                    <table className="hs-panel-table">
                        <thead>
                            <tr>
                                <th className="hs-panel-th">Rank</th>
                                <th className="hs-panel-th">Player</th>
                                <SortTh label={isTotal ? 'Total Level' : 'Level'} sKey="level" />
                                <SortTh label={isTotal ? 'Total XP' : 'XP'} sKey="xp" />
                                {mode === 'weekly' && (
                                    <>
                                        <SortTh label="+XP Week" sKey="weeklyXp" />
                                        <SortTh label="+Lvls" sKey="weeklyLevels" />
                                    </>
                                )}
                            </tr>
                        </thead>
                        <tbody>
                            {players.map(player => (
                                <tr key={player.id} className="hs-panel-row">
                                    <td className="hs-panel-td">
                                        {player.rank <= 3 ? (
                                            player.rank === 1 ? '🥇' : player.rank === 2 ? '🥈' : '🥉'
                                        ) : (
                                            <span className="muted-text">#{player.rank}</span>
                                        )}
                                    </td>
                                    <td className="hs-panel-td">
                                        <span className="gold-text" style={{ fontSize: '18px' }}>{player.username}</span>
                                        {player.guildTag && <span className="muted-text" style={{ fontSize: '12px' }}> [{player.guildTag}]</span>}
                                    </td>
                                    <td className="hs-panel-td" style={{ color: 'var(--color-gold-bright)', fontSize: '16px' }}>
                                        {(player.level ?? player.totalLevel ?? 0).toLocaleString()}
                                    </td>
                                    <td className="hs-panel-td muted-text">
                                        {formatXp(player.xp ?? player.totalXp ?? 0)}
                                    </td>
                                    {mode === 'weekly' && (
                                        <>
                                            <td className="hs-panel-td" style={{ color: '#6ab87e', fontSize: '15px' }}>
                                                {player.weeklyXp > 0 ? `+${formatXp(player.weeklyXp)}` : '—'}
                                            </td>
                                            <td className="hs-panel-td" style={{ color: '#7eb8e8', fontSize: '15px' }}>
                                                {player.weeklyLevels > 0 ? `+${player.weeklyLevels}` : '—'}
                                            </td>
                                        </>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
                <div className="hs-panel-pagination">
                    <button className="btn" disabled={page === 1} onClick={() => setPage(1)}>««</button>
                    <button className="btn" disabled={page === 1} onClick={() => setPage(p => p - 1)}>‹</button>
                    <span className="muted-text" style={{ fontSize: '13px' }}>Page {page} of {totalPages}</span>
                    <button className="btn" disabled={page === totalPages} onClick={() => setPage(p => p + 1)}>›</button>
                    <button className="btn" disabled={page === totalPages} onClick={() => setPage(totalPages)}>»»</button>
                </div>
            )}
            </>)}
        </DockableWindow>
    )
}