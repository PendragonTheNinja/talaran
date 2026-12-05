import { useState, useEffect } from 'react'
import { formatGameDateTime } from '../lib/time'
import { apiFetch } from '../lib/api'
import AdminContentBrowser from './AdminContentBrowser'
import AdminBalanceCalculator from './AdminBalanceCalculator'
import AdminBalanceChecks from './AdminBalanceChecks'
import AdminManualEditor from './AdminManualEditor'
import AdminChronicle from './AdminChronicle'
import AdminCrier from './AdminCrier'
import AdminQuests from './AdminQuests'
import AdminIsletNames from './AdminIsletNames'
import './AdminQuests.css'
import LanguageFlags from './LanguageFlags'
import { FILTER_PLACE } from '../lib/filterPlaces'
import AdminEvents from './AdminEvents'
import AdminTears from './AdminTears'
import AdminAntiCheat, { PlayerInvestigation } from './AdminAntiCheat'
import AdminCountdown from './AdminCountdown'
import AdminStaff from './AdminStaff'
import PlayerStaffSection from './PlayerStaffSection'
import { avatarSrc } from '../lib/avatar'
import './AdminPanel.css'
import ErrorLine from './ErrorLine'

interface PlayerInfo {
    id: number
    username: string
    email: string
    is_admin: boolean
    is_mod: boolean
    is_banned: boolean
    is_chat_muted: boolean
    chat_muted_until: string | null
    is_forum_banned: boolean
    forum_banned_until: string | null
    banned_until: string | null
    ban_reason: string | null
    /** Asked to be deleted; locked until then, and staff may restore it (services/accountDeletion.ts). */
    delete_after?: string | null
    deleted_at?: string | null
    strike_count: number
    created_at: string
    last_login: string
    location_name: string
    avatar_url: string | null
    avatar_blocked: boolean
}

interface Warning {
    id: number
    reason: string
    type: string
    strike_number: number
    issued_by_name: string
    created_at: string
}

interface Mute {
    id: number
    type: string
    reason: string | null
    expires_at: string | null
    issued_by_name: string
    created_at: string
}

interface ModPerms {
    can_moderate_chat: boolean
    can_moderate_forum: boolean
    can_view_players: boolean
    can_send_messages: boolean
    can_ban: boolean
    can_run_events: boolean
    can_investigate: boolean
}

interface AdminPanelProps {
    onClose: () => void
    closing?: boolean
    isAdmin: boolean
    isMod: boolean
}

export default function AdminPanel({ onClose, closing, isAdmin, isMod }: AdminPanelProps) {
    const [mainTab, setMainTab] = useState<'players' | 'content' | 'balance' | 'manual' | 'events' | 'chronicle' | 'polls' | 'quests' | 'islets' | 'tears' | 'watch' | 'staff'>('players')
    // A moderator with can_investigate gets the Watch tab (routes/adminAntiCheat.ts).
    const [investigates, setInvestigates] = useState(false)
    useEffect(() => {
        if (isAdmin || !isMod) return
        apiFetch('/api/admin/anticheat/watch').then(() => setInvestigates(true)).catch(() => { /* not theirs */ })
    }, [isAdmin, isMod])
    // A moderator who may run events (can_run_events) gets the Tears tab: the
    // route answers them, and refuses anyone else (docs/invasions-spec.md §3).
    const [runsEvents, setRunsEvents] = useState(false)
    useEffect(() => {
        if (isAdmin || !isMod) return
        apiFetch('/api/admin/events/tears').then(() => setRunsEvents(true)).catch(() => { /* not theirs to run */ })
    }, [isAdmin, isMod])

    /**
     * Problem count on the Balance label.
     *
     * A tab somebody has to remember to open is barely better than a check
     * nobody calls, which is what these were. The three cheap checks run once
     * when the panel opens, so "Balance (3)" is visible while you are in here
     * for something else entirely. The ledger walk is not included; it is
     * behind its own button inside the tab.
     */
    const [balanceProblems, setBalanceProblems] = useState(0)
    useEffect(() => {
        apiFetch<{ problemCount: number }>('/api/admin/balance/checks')
            .then(r => setBalanceProblems(r.problemCount))
            .catch(() => { /* the tab itself reports the failure */ })
    }, [])
    const [view, setView] = useState<'online' | 'search' | 'player'>('online')
    const [onlinePlayers, setOnlinePlayers] = useState<PlayerInfo[]>([])
    const [searchQuery, setSearchQuery] = useState('')
    const [searchResults, setSearchResults] = useState<PlayerInfo[]>([])
    const [selectedPlayer, setSelectedPlayer] = useState<PlayerInfo | null>(null)
    const [warnings, setWarnings] = useState<Warning[]>([])
    // The language filter's automatic warnings (only sent to staff who moderate chat).
    const [filterWarnings, setFilterWarnings] = useState<{ recent: { id: number; place: string; text: string; matched: string; created_at: string }[]; week: number; total: number } | null>(null)
    const [mutes, setMutes] = useState<Mute[]>([])
    // Every name the player has gone by (server services/nameChange.ts).
    const [nameChanges, setNameChanges] = useState<{ id: number; old_name: string; new_name: string; paid_with: string; changed_at: string; reverted_at: string | null; reverted_by: string | null }[]>([])
    const [modPerms, setModPerms] = useState<ModPerms | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [success, setSuccess] = useState<string | null>(null)

    // Action forms
    const [announcement, setAnnouncement] = useState('')
    const [warnReason, setWarnReason] = useState('')
    const [warnType, setWarnType] = useState<'chat' | 'formal'>('formal')
    const [muteType, setMuteType] = useState<'chat' | 'forum'>('chat')
    const [muteDuration, setMuteDuration] = useState('')
    const [muteReason, setMuteReason] = useState('')
    const [avatarReason, setAvatarReason] = useState('')
    const [banDuration, setBanDuration] = useState('')
    const [banReason, setBanReason] = useState('')
    const [msgSubject, setMsgSubject] = useState('')
    const [msgBody, setMsgBody] = useState('')
    const [pendingPerms, setPendingPerms] = useState<ModPerms>({
        can_moderate_chat: false,
        can_moderate_forum: false,
        can_view_players: false,
        can_send_messages: false,
        can_ban: false,
        can_run_events: false,
        can_investigate: false,
    })
    const [locations, setLocations] = useState<{ id: number; name: string; region: string }[]>([])
    const [teleRegion, setTeleRegion] = useState('')
    const [teleLocationId, setTeleLocationId] = useState('')

    const [allItems, setAllItems] = useState<{ id: number; name: string; type: string }[]>([])
    const [giveItemId, setGiveItemId] = useState('')
    const [allSkills, setAllSkills] = useState<{ id: number; name: string; is_implemented: boolean }[]>([])
    const [grantSkillId, setGrantSkillId] = useState('')
    const [grantMode, setGrantMode] = useState<'setLevel' | 'add'>('setLevel')
    const [grantAmount, setGrantAmount] = useState('10')
    const [giveQty, setGiveQty] = useState('1')
    const [grantCurrency, setGrantCurrency] = useState<'gold' | 'talers'>('gold')
    const [grantCurrencyAmount, setGrantCurrencyAmount] = useState('100')

    useEffect(() => {
        loadOnlinePlayers()
        if (isAdmin) {
            apiFetch<{ locations: { id: number; name: string; region: string }[] }>('/api/admin/locations')
                .then(d => setLocations(d.locations))
                .catch(() => { })
        }
    }, [])

    useEffect(() => {
        apiFetch<{ items: { id: number; name: string; type: string }[] }>('/api/admin/items')
            .then(d => setAllItems(d.items || []))
            .catch(() => { })
    }, [])

    const loadOnlinePlayers = async () => {
        try {
            const data = await apiFetch<{ players: PlayerInfo[] }>('/api/admin/players/online')
            setOnlinePlayers(data.players)
        } catch (err) { }
    }

    const handleSearch = async () => {
        if (!searchQuery.trim()) return
        try {
            const data = await apiFetch<{ players: PlayerInfo[] }>(`/api/admin/players/search?q=${encodeURIComponent(searchQuery)}`)
            setSearchResults(data.players)
            setView('search')
        } catch (err: any) {
            setError(err.message)
        }
    }

    const loadPlayer = async (playerId: number) => {
        try {
            const data = await apiFetch<{ player: PlayerInfo; warnings: Warning[]; mutes: Mute[]; modPerms: ModPerms | null; filterWarnings?: { recent: { id: number; place: string; text: string; matched: string; created_at: string }[]; week: number; total: number } | null; nameChanges?: typeof nameChanges }>(`/api/admin/players/${playerId}`)
            setNameChanges(data.nameChanges ?? [])
            setSelectedPlayer(data.player)
            setWarnings(data.warnings)
            setFilterWarnings(data.filterWarnings ?? null)
            setMutes(data.mutes)
            setModPerms(data.modPerms)
            setPendingPerms(data.modPerms || {
                can_moderate_chat: false,
                can_moderate_forum: false,
                can_view_players: false,
                can_send_messages: false,
                can_ban: false,
                can_run_events: false,
                can_investigate: false,
            })
            setView('player')
        } catch (err: any) {
            setError(err.message)
        }
    }

    const isTempBanned = selectedPlayer?.banned_until ? new Date(selectedPlayer.banned_until) > new Date() : false
    const isPermBanned = selectedPlayer?.is_banned ?? false
    const isBanned = isPermBanned || isTempBanned

    const handleAnnounce = async () => {
        if (!announcement.trim()) return
        try {
            await apiFetch('/api/admin/announce', {
                method: 'POST',
                body: JSON.stringify({ message: announcement }),
            })
            setSuccess('Announcement sent!')
            setAnnouncement('')
            setTimeout(() => setSuccess(null), 3000)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleWarn = async () => {
        if (!selectedPlayer || !warnReason.trim()) return
        try {
            const data = await apiFetch<{ strikeNumber: number }>('/api/admin/warn', {
                method: 'POST',
                body: JSON.stringify({ targetId: selectedPlayer.id, reason: warnReason, type: warnType }),
            })
            setSuccess(`Warning issued. Strike ${data.strikeNumber}.`)
            setWarnReason('')
            await loadPlayer(selectedPlayer.id)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleMute = async () => {
        if (!selectedPlayer) return
        try {
            await apiFetch('/api/admin/mute', {
                method: 'POST',
                body: JSON.stringify({
                    targetId: selectedPlayer.id,
                    type: muteType,
                    reason: muteReason,
                    durationHours: muteDuration ? parseInt(muteDuration) : null,
                }),
            })
            setSuccess(`${muteType === 'chat' ? 'Chat mute' : 'Forum ban'} applied.`)
            setMuteReason('')
            setMuteDuration('')
            await loadPlayer(selectedPlayer.id)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleBan = async () => {
        if (!selectedPlayer) return
        try {
            await apiFetch('/api/admin/ban', {
                method: 'POST',
                body: JSON.stringify({
                    targetId: selectedPlayer.id,
                    reason: banReason,
                    durationHours: banDuration ? parseInt(banDuration) : null,
                }),
            })
            setSuccess('Player banned.')
            setBanReason('')
            setBanDuration('')
            await loadPlayer(selectedPlayer.id)
        } catch (err: any) {
            setError(err.message)
        }
    }

    // A player's picture: clear it, clear it and stop them choosing another, or lift that.
    const handleAvatar = async (action: 'clear' | 'block' | 'unblock') => {
        if (!selectedPlayer) return
        try {
            await apiFetch('/api/admin/avatar', {
                method: 'POST',
                body: JSON.stringify({ targetId: selectedPlayer.id, action, reason: avatarReason }),
            })
            setSuccess(action === 'unblock' ? 'They may choose a picture again.' : action === 'block' ? 'Picture removed, and new ones blocked.' : 'Picture removed.')
            setAvatarReason('')
            await loadPlayer(selectedPlayer.id)
        } catch (err) {
            setError(err instanceof Error ? err.message : 'That did not work.')
        }
    }

    const handleUnban = async (type: string) => {
        if (!selectedPlayer) return
        try {
            await apiFetch('/api/admin/unban', {
                method: 'POST',
                body: JSON.stringify({ targetId: selectedPlayer.id, type }),
            })
            setSuccess(`${type} restriction lifted.`)
            await loadPlayer(selectedPlayer.id)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleRestoreAccount = async () => {
        if (!selectedPlayer) return
        try {
            await apiFetch('/api/admin/restore-account', {
                method: 'POST',
                body: JSON.stringify({ targetId: selectedPlayer.id }),
            })
            setSuccess('Account restored. They can sign in again as before.')
            await loadPlayer(selectedPlayer.id)
        } catch (err) {
            setError(err instanceof Error ? err.message : 'That did not work.')
        }
    }

    const handleTeleport = async () => {
        if (!selectedPlayer || !teleLocationId) return
        try {
            const data = await apiFetch<{ message: string }>('/api/admin/teleport', {
                method: 'POST',
                body: JSON.stringify({ targetId: selectedPlayer.id, locationId: Number(teleLocationId) }),
            })
            setSuccess(data.message)
            setError(null)
            await loadPlayer(selectedPlayer.id) // refresh their shown location
        } catch (err: any) {
            setError(err.message || 'Could not teleport player.')
        }
    }

    useEffect(() => {
        apiFetch<{ skills: { id: number; name: string; is_implemented: boolean }[] }>('/api/admin/skills')
            .then(d => setAllSkills(d.skills || []))
            .catch(() => setAllSkills([]))
    }, [])

    const handleGrantXp = async () => {
        if (!selectedPlayer || !grantSkillId) return
        setError(null); setSuccess(null)
        try {
            const data = await apiFetch<{ message: string }>('/api/admin/grant-xp', {
                method: 'POST',
                body: JSON.stringify({
                    targetId: selectedPlayer.id,
                    skillId: parseInt(grantSkillId),
                    amount: parseInt(grantAmount) || 0,
                    mode: grantMode,
                }),
            })
            setSuccess(data.message)
        } catch (err: any) {
            setError(err.message || 'Could not grant experience.')
        }
    }

    const handleGrantCurrency = async () => {
        if (!selectedPlayer) return
        setError(null); setSuccess(null)
        try {
            const data = await apiFetch<{ message: string }>('/api/admin/grant-currency', {
                method: 'POST',
                body: JSON.stringify({
                    targetId: selectedPlayer.id,
                    currency: grantCurrency,
                    amount: parseInt(grantCurrencyAmount) || 0,
                }),
            })
            setSuccess(data.message)
        } catch (err: any) {
            setError(err.message || 'Could not change that balance.')
        }
    }

    const handleGiveItem = async () => {
        if (!selectedPlayer || !giveItemId) return
        setError(null); setSuccess(null)
        try {
            const data = await apiFetch<{ message: string }>('/api/admin/give-item', {
                method: 'POST',
                body: JSON.stringify({
                    targetId: selectedPlayer.id,
                    itemId: parseInt(giveItemId),
                    quantity: parseInt(giveQty) || 1,
                }),
            })
            setSuccess(data.message)
            setGiveQty('1')
        } catch (err: any) {
            setError(err.message || 'Could not give item.')
        }
    }

    const handleMessage = async () => {
        if (!selectedPlayer || !msgBody.trim()) return
        try {
            await apiFetch('/api/admin/message', {
                method: 'POST',
                body: JSON.stringify({ targetId: selectedPlayer.id, subject: msgSubject, body: msgBody }),
            })
            setSuccess('Message sent.')
            setMsgSubject('')
            setMsgBody('')
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleUpdatePerms = async () => {
        if (!selectedPlayer) return
        try {
            await apiFetch('/api/admin/mod-permissions', {
                method: 'POST',
                body: JSON.stringify({ targetId: selectedPlayer.id, permissions: pendingPerms }),
            })
            setSuccess('Permissions updated.')
            await loadPlayer(selectedPlayer.id)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const formatDate = (str: string | null) => {
        if (!str) return 'Never'
        return formatGameDateTime(new Date(str))
    }

    return (
        <div className={`admin-panel ${closing ? 'closing' : ''}`}>
            <div className="admin-header">
                <div className="admin-header-main">
                    <h3 className="gold-text">Admin Panel</h3>
                    {!isAdmin && isMod && (
                        <div className="admin-tabs">
                            <button className={`admin-tab ${mainTab === 'players' ? 'active' : ''}`} onClick={() => setMainTab('players')}>Players</button>
                            <button className={`admin-tab ${mainTab === 'staff' ? 'active' : ''}`} onClick={() => setMainTab('staff')}>Staff</button>
                            {runsEvents && <button className={`admin-tab ${mainTab === 'tears' ? 'active' : ''}`} onClick={() => setMainTab('tears')}>Invasions</button>}
                            {investigates && <button className={`admin-tab ${mainTab === 'watch' ? 'active' : ''}`} onClick={() => setMainTab('watch')}>Watch</button>}
                        </div>
                    )}
                    {isAdmin && (
                        <div className="admin-tabs">
                            <button
                                className={`admin-tab ${mainTab === 'players' ? 'active' : ''}`}
                                onClick={() => setMainTab('players')}
                            >
                                Players
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'content' ? 'active' : ''}`}
                                onClick={() => setMainTab('content')}
                            >
                                Content
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'balance' ? 'active' : ''}`}
                                onClick={() => setMainTab('balance')}
                            >
                                Balance{balanceProblems ? ` (${balanceProblems})` : ''}
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'manual' ? 'active' : ''}`}
                                onClick={() => setMainTab('manual')}
                            >
                                Manual
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'events' ? 'active' : ''}`}
                                onClick={() => setMainTab('events')}
                            >
                                Events
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'chronicle' ? 'active' : ''}`}
                                onClick={() => setMainTab('chronicle')}
                            >
                                Chronicle
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'polls' ? 'active' : ''}`}
                                onClick={() => setMainTab('polls')}
                            >
                                Polls
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'quests' ? 'active' : ''}`}
                                onClick={() => setMainTab('quests')}
                            >
                                Quests
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'islets' ? 'active' : ''}`}
                                onClick={() => setMainTab('islets')}
                            >
                                Islet Names
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'watch' ? 'active' : ''}`}
                                onClick={() => setMainTab('watch')}
                            >
                                Watch
                            </button>
                            <button
                                className={`admin-tab ${mainTab === 'staff' ? 'active' : ''}`}
                                onClick={() => setMainTab('staff')}
                            >
                                Staff
                            </button>
                        </div>
                    )}
                </div>
                <button className="modal-close-btn" onClick={onClose}>✕</button>
            </div>

            <ErrorLine message={error} className="guild-error" style={{ padding: '0 var(--space-lg)' }} />
            {success && <p className="guild-success" style={{ padding: '0 var(--space-lg)' }}>{success}</p>}

            {mainTab === 'content' ? <AdminContentBrowser /> :
            mainTab === 'balance' ? (
                <div className="admin-balance-tab">
                    <AdminBalanceChecks />
                    <AdminBalanceCalculator />
                </div>
            ) :
            mainTab === 'manual' ? <AdminManualEditor /> :
            mainTab === 'events' ? <AdminEvents /> :
            mainTab === 'tears' ? <div className="admin-events"><AdminTears /></div> :
            mainTab === 'chronicle' ? <AdminChronicle /> :
            mainTab === 'polls' ? <AdminCrier /> :
            mainTab === 'quests' ? <div className="admin-tab-scroll"><AdminQuests /></div> :
            mainTab === 'islets' ? <div className="admin-tab-scroll"><AdminIsletNames /></div> :
            mainTab === 'watch' ? <AdminAntiCheat onOpenPlayer={(id) => { setMainTab('players'); loadPlayer(id) }} /> :
            mainTab === 'staff' ? <AdminStaff isAdmin={isAdmin} onOpenPlayer={(id) => { setMainTab('players'); loadPlayer(id) }} /> : (
            <div className={`admin-body admin-view-${view}`}>
                {/* On a phone the player list and a player's page take turns (MobileShell.css). */}
                {/* Sidebar */}
                <div className="admin-sidebar">

                    {/* Announcement */}
                    <div className="admin-section">
                        <p className="admin-section-title">Server Announcement</p>
                        <textarea
                            className="chat-input"
                            value={announcement}
                            onChange={e => setAnnouncement(e.target.value)}
                            placeholder="Message to all players..."
                            rows={3}
                            style={{ width: '100%', resize: 'none', fontSize: '14px' }}
                        />
                        <button className="btn btn-red" style={{ width: '100%', marginTop: '6px' }} onClick={handleAnnounce}>
                            📢 Broadcast
                        </button>
                    </div>

                    {isAdmin && (
                        <AdminCountdown onDone={(msg, err) => { setSuccess(msg); setError(err) }} />
                    )}

                    <div className="admin-divider" />

                    {/* Search */}
                    <div className="admin-section">
                        <p className="admin-section-title">Player Search</p>
                        <div style={{ display: 'flex', gap: '6px' }}>
                            <input
                                className="chat-input"
                                type="text"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                onKeyDown={e => e.key === 'Enter' && handleSearch()}
                                placeholder="Username..."
                                style={{ flex: 1, fontSize: '14px' }}
                            />
                            <button className="btn" onClick={handleSearch}>Search</button>
                        </div>
                    </div>

                    <div className="admin-divider" />

                    {/* Slurs the language filter stopped (shown only when there are any). */}
                    <LanguageFlags onOpenPlayer={loadPlayer} />

                    {/* Online players */}
                    <div className="admin-section" style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <p className="admin-section-title">Online ({onlinePlayers.length})</p>
                            <button className="btn" style={{ fontSize: '11px', padding: '2px 8px' }} onClick={loadOnlinePlayers}>↻</button>
                        </div>
                        <div className="admin-player-list">
                            {onlinePlayers.map(p => (
                                <div key={p.id} className="admin-player-row" onClick={() => loadPlayer(p.id)}>
                                    <span className="gold-text" style={{ fontSize: '14px' }}>{p.username}</span>
                                    <span className="muted-text" style={{ fontSize: '12px' }}>{p.location_name}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>

                {/* Main content */}
                <div className="admin-main">

                    {/* Search results */}
                    {view === 'search' && (
                        <div>
                            <p className="admin-section-title gold-text">Search Results</p>
                            {searchResults.length === 0 ? (
                                <p className="muted-text">No players found.</p>
                            ) : (
                                searchResults.map(p => (
                                    <div key={p.id} className="admin-player-row clickable" onClick={() => loadPlayer(p.id)}>
                                        <span className="gold-text" style={{ fontSize: '15px' }}>{p.username}</span>
                                        <span className="muted-text" style={{ fontSize: '13px' }}>{p.location_name}</span>
                                        {p.is_banned && <span style={{ color: 'var(--color-red-glow)', fontSize: '12px' }}>BANNED</span>}
                                        {p.is_chat_muted && <span style={{ color: '#e8a030', fontSize: '12px' }}>MUTED</span>}
                                    </div>
                                ))
                            )}
                        </div>
                    )}

                    {/* Player detail */}
                    {view === 'player' && selectedPlayer && (
                        <div className="admin-player-detail">
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
                                <button className="btn" style={{ fontSize: '12px' }} onClick={() => setView('online')}>← Back</button>
                                <h4 className="gold-text" style={{ fontSize: '20px' }}>{selectedPlayer.username}</h4>
                                {selectedPlayer.is_admin && <span className="forum-post-badge admin">Admin</span>}
                                {selectedPlayer.is_mod && <span className="forum-post-badge mod">Mod</span>}
                                {isBanned && <span style={{ color: 'var(--color-red-glow)', fontSize: '13px' }}>● BANNED</span>}
                                {selectedPlayer.is_chat_muted && <span style={{ color: '#e8a030', fontSize: '13px' }}>● MUTED</span>}
                            </div>

                            {/* Player info */}
                            <div className="admin-info-grid">
                                <div className="admin-info-item"><span className="muted-text">Email</span><span style={{ fontSize: '14px' }}>{selectedPlayer.email}</span></div>
                                <div className="admin-info-item"><span className="muted-text">Location</span><span style={{ fontSize: '14px' }}>{selectedPlayer.location_name}</span></div>
                                <div className="admin-info-item"><span className="muted-text">Joined</span><span style={{ fontSize: '14px' }}>{formatDate(selectedPlayer.created_at)}</span></div>
                                <div className="admin-info-item"><span className="muted-text">Last Login</span><span style={{ fontSize: '14px' }}>{formatDate(selectedPlayer.last_login)}</span></div>
                                <div className="admin-info-item"><span className="muted-text">Strikes</span><span style={{ fontSize: '14px', color: selectedPlayer.strike_count > 0 ? 'var(--color-red-glow)' : 'inherit' }}>{selectedPlayer.strike_count}</span></div>
                                {selectedPlayer.banned_until && <div className="admin-info-item"><span className="muted-text">Banned Until</span><span style={{ fontSize: '14px', color: 'var(--color-red-glow)' }}>{formatDate(selectedPlayer.banned_until)}</span></div>}
                                {selectedPlayer.chat_muted_until && <div className="admin-info-item"><span className="muted-text">Muted Until</span><span style={{ fontSize: '14px', color: '#e8a030' }}>{formatDate(selectedPlayer.chat_muted_until)}</span></div>}
                            </div>

                            <div className="admin-divider" />

                            {/* Deletion: waiting (restorable) or done (services/accountDeletion.ts). */}
                            {selectedPlayer.deleted_at ? (
                                <div className="admin-section">
                                    <p className="admin-section-title">🗑 Deleted Account</p>
                                    <p className="muted-text" style={{ fontSize: '14px' }}>
                                        Deleted by its owner on {formatDate(selectedPlayer.deleted_at)}. Its personal data is gone; it cannot be restored.
                                    </p>
                                </div>
                            ) : selectedPlayer.delete_after ? (
                                <div className="admin-section">
                                    <p className="admin-section-title">🗑 Waiting to Be Deleted</p>
                                    <p className="muted-text" style={{ fontSize: '14px', marginBottom: '8px' }}>
                                        Its owner asked to delete it. It is locked, and its personal data goes on {formatDate(selectedPlayer.delete_after)}.
                                        Restore it only for a request from the account's own email address{selectedPlayer.email ? ` (${selectedPlayer.email})` : ''}.
                                    </p>
                                    <button className="btn btn-gold" style={{ fontSize: '12px' }} onClick={handleRestoreAccount}>
                                        Restore Account
                                    </button>
                                </div>
                            ) : null}

                            {/* Active restrictions */}
                            {(isBanned || selectedPlayer.is_chat_muted || selectedPlayer.is_forum_banned) && (
                                <div className="admin-section">
                                    <p className="admin-section-title">Active Restrictions</p>
                                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                        {selectedPlayer.is_chat_muted && (
                                            <button className="btn" style={{ fontSize: '12px' }} onClick={() => handleUnban('chat')}>
                                                Unmute Chat
                                            </button>
                                        )}
                                        {selectedPlayer.is_forum_banned && (
                                            <button className="btn" style={{ fontSize: '12px' }} onClick={() => handleUnban('forum')}>
                                                Unban Forum
                                            </button>
                                        )}
                                        {isBanned && (
                                            <button className="btn" style={{ fontSize: '12px' }} onClick={() => handleUnban('account')}>
                                                Unban Account
                                            </button>
                                        )}
                                    </div>
                                </div>
                            )}

                            <div className="admin-actions-grid">

                                {/* Warn */}
                                <div className="admin-action-card">
                                    <p className="admin-section-title">⚠ Warn Player</p>
                                    <select className="chat-input" value={warnType} onChange={e => setWarnType(e.target.value as any)} style={{ fontSize: '14px', marginBottom: '6px' }}>
                                        <option value="formal">Formal (inbox message)</option>
                                        <option value="chat">Chat warning (visible in chat)</option>
                                    </select>
                                    <textarea
                                        className="chat-input"
                                        value={warnReason}
                                        onChange={e => setWarnReason(e.target.value)}
                                        placeholder="Reason..."
                                        rows={2}
                                        style={{ width: '100%', resize: 'none', fontSize: '14px' }}
                                    />
                                    <button className="btn" style={{ marginTop: '6px', fontSize: '13px' }} onClick={handleWarn}>Issue Warning</button>
                                </div>

                                {/* Mute */}
                                <div className="admin-action-card">
                                    <p className="admin-section-title">🔇 Mute / Forum Ban</p>
                                    <select className="chat-input" value={muteType} onChange={e => setMuteType(e.target.value as any)} style={{ fontSize: '14px', marginBottom: '6px' }}>
                                        <option value="chat">Chat Mute</option>
                                        <option value="forum">Forum Ban</option>
                                    </select>
                                    <input
                                        className="chat-input"
                                        type="number"
                                        value={muteDuration}
                                        onChange={e => setMuteDuration(e.target.value)}
                                        placeholder="Duration (minutes, blank = permanent)"
                                        style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                    />
                                    <input
                                        className="chat-input"
                                        type="text"
                                        value={muteReason}
                                        onChange={e => setMuteReason(e.target.value)}
                                        placeholder="Reason..."
                                        style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                    />
                                    <button className="btn" style={{ fontSize: '13px' }} onClick={handleMute}>Apply</button>
                                </div>

                                {/* Picture */}
                                <div className="admin-action-card">
                                    <p className="admin-section-title">🖼 Picture</p>
                                    <div style={{ display: 'flex', gap: '10px', alignItems: 'center', marginBottom: '6px' }}>
                                        {avatarSrc(selectedPlayer.avatar_url)
                                            ? <img src={avatarSrc(selectedPlayer.avatar_url)!} alt="" style={{ width: '64px', height: '64px', objectFit: 'cover', border: '1px solid var(--color-border-gold)' }} />
                                            : <span className="muted-text" style={{ fontSize: '13px' }}>No picture.</span>}
                                        {selectedPlayer.avatar_blocked && <span style={{ color: 'var(--color-red-glow)', fontSize: '13px' }}>Blocked from choosing one</span>}
                                    </div>
                                    <input
                                        className="chat-input"
                                        type="text"
                                        value={avatarReason}
                                        onChange={e => setAvatarReason(e.target.value)}
                                        placeholder="Reason (sent to them)..."
                                        style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                    />
                                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                        <button className="btn" style={{ fontSize: '13px' }} disabled={!selectedPlayer.avatar_url} onClick={() => handleAvatar('clear')}>Remove</button>
                                        {selectedPlayer.avatar_blocked
                                            ? <button className="btn" style={{ fontSize: '13px' }} onClick={() => handleAvatar('unblock')}>Allow Again</button>
                                            : <button className="btn" style={{ fontSize: '13px' }} onClick={() => handleAvatar('block')}>Remove and Block</button>}
                                    </div>
                                </div>

                                {/* Ban */}
                                {isAdmin && (
                                    <div className="admin-action-card">
                                        <p className="admin-section-title">🔨 Ban Account</p>
                                        <input
                                            className="chat-input"
                                            type="number"
                                            value={banDuration}
                                            onChange={e => setBanDuration(e.target.value)}
                                            placeholder="Duration (hours, blank = permanent)"
                                            style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                        />
                                        <input
                                            className="chat-input"
                                            type="text"
                                            value={banReason}
                                            onChange={e => setBanReason(e.target.value)}
                                            placeholder="Reason..."
                                            style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                        />
                                        <button className="btn btn-red" style={{ fontSize: '13px' }} onClick={handleBan}>Ban Player</button>
                                    </div>
                                )}

                                {/* Message */}
                                <div className="admin-action-card">
                                    <p className="admin-section-title">✉ Send Message</p>
                                    <input
                                        className="chat-input"
                                        type="text"
                                        value={msgSubject}
                                        onChange={e => setMsgSubject(e.target.value)}
                                        placeholder="Subject..."
                                        style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                    />
                                    <textarea
                                        className="chat-input"
                                        value={msgBody}
                                        onChange={e => setMsgBody(e.target.value)}
                                        placeholder="Message body..."
                                        rows={3}
                                        style={{ width: '100%', resize: 'none', fontSize: '14px' }}
                                    />
                                    <button className="btn" style={{ marginTop: '6px', fontSize: '13px' }} onClick={handleMessage}>Send</button>
                                </div>



                                {/* Teleport */}
                                {isAdmin && (
                                    <div className="admin-action-card">
                                        <p className="admin-section-title">📍 Teleport Player</p>
                                        <select
                                            className="chat-input"
                                            value={teleRegion}
                                            onChange={e => { setTeleRegion(e.target.value); setTeleLocationId('') }}
                                            style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                        >
                                            <option value="">Select island…</option>
                                            {[...new Set(locations.map(l => l.region))].map(r => (
                                                <option key={r} value={r}>{r}</option>
                                            ))}
                                        </select>
                                        <select
                                            className="chat-input"
                                            value={teleLocationId}
                                            onChange={e => setTeleLocationId(e.target.value)}
                                            disabled={!teleRegion}
                                            style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                        >
                                            <option value="">Select location…</option>
                                            {locations.filter(l => l.region === teleRegion).map(l => (
                                                <option key={l.id} value={l.id}>{l.name}</option>
                                            ))}
                                        </select>
                                        <button className="btn" style={{ fontSize: '13px' }} onClick={handleTeleport} disabled={!teleLocationId}>
                                            Move Player
                                        </button>
                                    </div>
                                )}

                                {/* Add items to inventory */}
                                {isAdmin && (
                                    <div className="admin-action-card">
                                        <p className="admin-section-title">🎁 Give Item</p>
                                        <select
                                            className="chat-input"
                                            value={giveItemId}
                                            onChange={e => setGiveItemId(e.target.value)}
                                            style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                        >
                                            <option value="">Select an item…</option>
                                            {Object.entries(
                                                allItems.reduce((groups: Record<string, typeof allItems>, item) => {
                                                    const letter = item.name[0].toUpperCase()
                                                        ; (groups[letter] ||= []).push(item)
                                                    return groups
                                                }, {})
                                            ).map(([letter, items]) => (
                                                <optgroup key={letter} label={letter}>
                                                    {items.map(item => (
                                                        <option key={item.id} value={item.id}>{item.name}</option>
                                                    ))}
                                                </optgroup>
                                            ))}
                                        </select>
                                        <input
                                            className="chat-input"
                                            type="number"
                                            min="1"
                                            value={giveQty}
                                            onChange={e => setGiveQty(e.target.value)}
                                            placeholder="Quantity"
                                            style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                        />
                                        <button className="btn" style={{ fontSize: '13px' }} onClick={handleGiveItem} disabled={!giveItemId}>
                                            Add Item
                                        </button>
                                    </div>
                                )}

                                {/* Grant experience — testing aid */}
                                {isAdmin && (
                                <div className="admin-action-card">
                                    <p className="admin-section-title">📈 Grant Experience</p>
                                    <select
                                        className="chat-input"
                                        value={grantSkillId}
                                        onChange={e => setGrantSkillId(e.target.value)}
                                        style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                    >
                                        <option value="">Select a skill…</option>
                                        {allSkills.map(sk => (
                                            <option key={sk.id} value={sk.id}>
                                                {sk.name}{sk.is_implemented ? '' : ' (not implemented)'}
                                            </option>
                                        ))}
                                    </select>
                                    <select
                                        className="chat-input"
                                        value={grantMode}
                                        onChange={e => setGrantMode(e.target.value as 'setLevel' | 'add')}
                                        style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                    >
                                        <option value="setLevel">Set to level</option>
                                        <option value="add">Add XP</option>
                                    </select>
                                    <input
                                        className="chat-input"
                                        type="number"
                                        value={grantAmount}
                                        onChange={e => setGrantAmount(e.target.value)}
                                        placeholder={grantMode === 'setLevel' ? 'Level (1-99)' : 'XP to add'}
                                        style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                    />
                                    <button className="btn" style={{ fontSize: '13px' }} onClick={handleGrantXp} disabled={!grantSkillId}>
                                        {grantMode === 'setLevel' ? 'Set Level' : 'Add XP'}
                                    </button>
                                </div>
                                )}

                                {/* Grant currency — one card for both, since it is
                                    the same decision with a different unit. A
                                    negative amount takes it back. */}
                                {isAdmin && (
                                <div className="admin-action-card">
                                    <p className="admin-section-title">💰 Grant Currency</p>
                                    <select
                                        className="chat-input"
                                        value={grantCurrency}
                                        onChange={e => setGrantCurrency(e.target.value as 'gold' | 'talers')}
                                        style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                    >
                                        <option value="gold">Gold</option>
                                        <option value="talers">Talers</option>
                                    </select>
                                    <input
                                        className="chat-input"
                                        type="number"
                                        value={grantCurrencyAmount}
                                        onChange={e => setGrantCurrencyAmount(e.target.value)}
                                        placeholder="Amount (negative to take away)"
                                        style={{ fontSize: '14px', marginBottom: '6px', width: '100%' }}
                                    />
                                    <button
                                        className="btn"
                                        style={{ fontSize: '13px' }}
                                        onClick={handleGrantCurrency}
                                        disabled={!parseInt(grantCurrencyAmount)}
                                    >
                                        {(parseInt(grantCurrencyAmount) || 0) < 0 ? 'Take' : 'Grant'}
                                        {grantCurrency === 'gold' ? ' Gold' : ' Talers'}
                                    </button>
                                </div>
                                )}


                                {/* Mod permissions */}
                                {isAdmin && (
                                    <div className="admin-action-card" style={{ gridColumn: '1 / -1' }}>
                                        <p className="admin-section-title">🛡 Mod Permissions</p>
                                        <div className="admin-perms-grid">
                                            {Object.entries(pendingPerms).map(([key, value]) => (
                                                <label key={key} className="admin-perm-label">
                                                    <input
                                                        type="checkbox"
                                                        checked={value}
                                                        onChange={e => setPendingPerms(prev => ({ ...prev, [key]: e.target.checked }))}
                                                    />
                                                    <span style={{ fontSize: '14px' }}>{key.replace(/_/g, ' ').replace('can ', 'Can ')}</span>
                                                </label>
                                            ))}
                                        </div>
                                        <button className="btn btn-gold" style={{ marginTop: '8px', fontSize: '13px' }} onClick={handleUpdatePerms}>Save Permissions</button>
                                    </div>
                                )}
                            </div>

                            {/* Connections, linked accounts, and behaviour (routes/adminAntiCheat.ts). */}
                            {selectedPlayer && <PlayerStaffSection key={`staff-${selectedPlayer.id}`} playerId={selectedPlayer.id} isAdmin={isAdmin} />}
                            {selectedPlayer && <PlayerInvestigation key={selectedPlayer.id} playerId={selectedPlayer.id} onOpenPlayer={loadPlayer} />}

                            {/* The language filter's automatic warnings: every time it changed their words. */}
                            {filterWarnings && filterWarnings.total > 0 && (
                                <div className="admin-section" style={{ marginTop: '16px' }}>
                                    <p className="admin-section-title">🧂 Language Warnings ({filterWarnings.week} this week, {filterWarnings.total} in all)</p>
                                    <div style={{ maxHeight: 260, overflowY: 'auto' }}>
                                        {filterWarnings.recent.map(w => (
                                            <div key={w.id} className="admin-history-item">
                                                <span className="muted-text" style={{ fontSize: '12px' }}>{formatDate(w.created_at)} · {FILTER_PLACE[w.place] ?? w.place}</span>
                                                <span style={{ fontSize: '13px', overflowWrap: 'anywhere' }}>{w.text}</span>
                                                <span className="muted-text" style={{ fontSize: '11px' }}>Matched: {w.matched}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Names: every change, and putting the last one back. */}
                            {nameChanges.length > 0 && (
                                <div className="admin-section" style={{ marginTop: '16px' }}>
                                    <p className="admin-section-title">🪪 Name Changes</p>
                                    {nameChanges.map(c => (
                                        <div key={c.id} className="admin-history-item">
                                            <span className="muted-text" style={{ fontSize: '12px' }}>{formatDate(c.changed_at)} · {c.paid_with === 'free' ? 'free change' : 'bought change'}</span>
                                            <span style={{ fontSize: '14px' }}>{c.old_name} → {c.new_name}</span>
                                            {c.reverted_at && <span className="muted-text" style={{ fontSize: '12px' }}>Put back {formatDate(c.reverted_at)}{c.reverted_by ? ` by ${c.reverted_by}` : ''}</span>}
                                        </div>
                                    ))}
                                    {nameChanges.some(c => !c.reverted_at) && (
                                        <button className="btn" style={{ fontSize: '13px', marginTop: '8px' }} onClick={async () => {
                                            if (!selectedPlayer) return
                                            try {
                                                const r = await apiFetch<{ name: string }>('/api/admin/name-revert', { method: 'POST', body: JSON.stringify({ targetId: selectedPlayer.id }) })
                                                setSuccess(`Name put back to ${r.name}.`)
                                                loadPlayer(selectedPlayer.id)
                                            } catch (err: any) { setError(err.message) }
                                        }}>Put the last name back</button>
                                    )}
                                </div>
                            )}

                            {/* Warning history */}
                            {warnings.length > 0 && (
                                <div className="admin-section" style={{ marginTop: '16px' }}>
                                    <p className="admin-section-title">Warning History</p>
                                    {warnings.map(w => (
                                        <div key={w.id} className="admin-history-item">
                                            <span className="muted-text" style={{ fontSize: '12px' }}>{formatDate(w.created_at)}</span>
                                            <span style={{ fontSize: '14px' }}>Strike {w.strike_number} — {w.reason}</span>
                                            <span className="muted-text" style={{ fontSize: '12px' }}>by {w.issued_by_name}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Default online view */}
                    {view === 'online' && (
                        <div>
                            <p className="muted-text" style={{ fontStyle: 'italic', fontSize: '14px' }}>
                                Select a player from the list or search to view their details.
                            </p>
                        </div>
                    )}
                </div>
            </div>
            )}
        </div >
    )
}