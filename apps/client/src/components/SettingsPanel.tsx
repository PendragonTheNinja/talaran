import { useState, useEffect } from 'react'
import { setItemAnimationEnabled } from '../lib/itemFly'
import { apiFetch } from '../lib/api'
import './SettingsPanel.css'
import './ChatPanel.css'
import { useIsMobile } from '../lib/useIsMobile'
import { useDockableWindow } from '../lib/useDockableWindow'
import DockableWindow from './DockableWindow'
import { THEMES, applyTheme, currentTheme, saveTheme, type ThemeId } from '../lib/theme'
import { useTalerStore, openSupport } from '../lib/talerStore'
import PaletteEditor from './PaletteEditor'
import PaletteGallery from './PaletteGallery'
import CombatAwaySetting from './CombatAwaySetting'
import CombatBotCheckSetting from './CombatBotCheckSetting'
import AvatarSetting from './AvatarSetting'
import NameChangeSetting from './NameChangeSetting'
import SupporterSettings from './SupporterSettings'
import PrivacySettings from './PrivacySettings'
import ShowcaseSettings from './ShowcaseSettings'
import ChatMessageLine from './ChatMessageLine'
import BellSetting from './BellSetting'
import NotificationSetting from './NotificationSetting'
import IgnoreListSetting from './IgnoreListSetting'
import DeleteAccountSetting from './DeleteAccountSetting'
import { useHighlightName, setHighlightName } from '../lib/chatMention'
import { CHAT_SIZES, currentChatSize, setChatSize, type ChatSizeId } from '../lib/chatSize'
import { SCENE_PICTURES_ENABLED, scenePicturesOn, setScenePictures } from '../lib/scenePictures'
import { mapPinsOn, setMapPins } from '../lib/mapPins'
import { workPicturesOn, setWorkPictures } from '../lib/workPictures'
import { PACK_ROWS_MAX, PACK_ROWS_MIN, packRows, setPackRows } from '../lib/packRows'
import { sceneButtonsMode, setSceneButtonsMode, type SceneButtonsMode } from '../lib/sceneButtons'
import { CHAT_START_CHOICES, chatStartChoice, setChatStartChoice, type ChatStartId } from '../lib/chatChannel'
import ErrorLine from './ErrorLine'
import AccountSwitchButton from './AccountSwitchButton'

type SettingsTab = 'profile' | 'account' | 'chat' | 'game' | 'combat' | 'themes'

interface SettingsPanelProps {
    onClose: () => void
    closing?: boolean
    /** Open at this tab (lib/avatar.ts openSettings). */
    initialTab?: SettingsTab
    /** Log Out lives here on a desktop (Nathan, 2026-12-05): in the top bar it
     *  wrapped onto a second row on its own below about 1400px. The phone's
     *  drawer keeps its own. */
    onLogout?: () => void
    /** The owner's account switch (server lib/accountPair.ts): the other
     *  account of the pair, sent only to those two accounts. */
    switchTo?: { id: number; username: string }
}

export default function SettingsPanel({ onClose, closing, initialTab, onLogout, switchTo }: SettingsPanelProps) {
    // GameLayout remounts the panel (key) when it is asked to open at a tab.
    const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'account')
    const highlightName = useHighlightName()
    const [error, setError] = useState<string | null>(null)
    const [success, setSuccess] = useState<string | null>(null)

    // Account fields
    const [currentPassword, setCurrentPassword] = useState('')
    const [newPassword, setNewPassword] = useState('')
    const [confirmPassword, setConfirmPassword] = useState('')
    const [newEmail, setNewEmail] = useState('')
    const [emailPassword, setEmailPassword] = useState('')
    const [showTravelLog, setShowTravelLog] = useState(true)
    const [manualReferenceMode, setManualReferenceMode] = useState(false)
    const [showItemAnimation, setShowItemAnimation] = useState(true)
    const [hideTallyWhenBuilt, setHideTallyWhenBuilt] = useState(false)
    const [activeTheme, setActiveTheme] = useState<string>(() => {
        try { return localStorage.getItem('talaran-theme') ?? currentTheme() } catch { return currentTheme() }
    })
    // The store, for what is owned. Buying lives in Support (lib/talerStore.ts).
    const { store, owns } = useTalerStore()
    const hasPalettePerk = owns('perk:custom_palette')

    const themeOwned = (id: ThemeId): boolean => {
        const meta = THEMES.find(t => t.id === id)
        return !meta?.premium || owns(`theme:${id}`)
    }

    const handleThemeSelect = async (id: ThemeId) => {
        if (!themeOwned(id)) return
        applyTheme(id)            // instant, live
        setActiveTheme(id)
        try {
            await saveTheme(id)   // persists across devices
        } catch {
            setError('Theme applied but could not be saved. It may reset on another device.')
        }
    }

    // Chat text size: this device only (lib/chatSize.ts).
    const [chatSize, setChatSizeState] = useState<ChatSizeId>(currentChatSize)
    // Place pictures behind the scene: this device only (lib/scenePictures.ts).
    const [placePictures, setPlacePictures] = useState(scenePicturesOn)
    // Pins on the Island Map: this device only (lib/mapPins.ts).
    const [mapPins, setMapPinsState] = useState(mapPinsOn)
    // One-time tips, on or off for the account (server services/tips.ts).
    const [tipsOn, setTipsOn] = useState<boolean | null>(null)
    useEffect(() => {
        apiFetch<{ on: boolean }>('/api/tips').then(d => setTipsOn(d.on)).catch(() => { /* hidden until known */ })
    }, [])
    const switchTips = (on: boolean) => {
        setTipsOn(on)
        apiFetch('/api/tips/switch', { method: 'POST', body: JSON.stringify({ on }) }).catch(() => setTipsOn(!on))
    }
    // A picture of the work behind the scene while it runs: this device only (lib/workPictures.ts).
    const [workPictures, setWorkPicturesState] = useState(workPicturesOn)
    // Rows of the pack shown at once: this device only (lib/packRows.ts).
    const [rows, setRowsState] = useState(packRows)
    // The scene's log, bell, and bot check: drawer or corners, this device only (lib/sceneButtons.ts).
    const [sceneButtons, setSceneButtonsState] = useState<SceneButtonsMode>(sceneButtonsMode)
    // Which channel chat opens on: this device only (lib/chatChannel.ts).
    const [chatStart, setChatStartState] = useState<ChatStartId>(chatStartChoice)
    const chooseChatSize = (id: ChatSizeId) => { setChatSize(id); setChatSizeState(id) }

    // Chat settings
    const [mutedChannels, setMutedChannels] = useState<Record<string, boolean>>({
        world: false,
        region: false,
        trade: false,
        help: false,
    })

    const isMobile = useIsMobile()
    const dock = useDockableWindow('settings')

    useEffect(() => {
        loadSettings()
    }, [])

    const loadSettings = async () => {
        try {
            const data = await apiFetch<{ mutedChannels: string[]; showTravelLog?: boolean; showItemAnimation?: boolean; hideTallyWhenBuilt?: boolean; manualReferenceMode?: boolean }>('/api/settings')
            const muted: Record<string, boolean> = {
                world: false,
                region: false,
                trade: false,
                help: false,
            }
            data.mutedChannels?.forEach(ch => { muted[ch] = true })
            setMutedChannels(muted)
            setShowTravelLog(data.showTravelLog ?? true)
            setManualReferenceMode(data.manualReferenceMode ?? false)
            setShowItemAnimation(data.showItemAnimation ?? true)
            setHideTallyWhenBuilt(data.hideTallyWhenBuilt ?? false)
        } catch (err) { }
    }

    const handlePasswordChange = async () => {
        setError(null)
        if (!currentPassword || !newPassword || !confirmPassword) {
            setError('All fields are required.')
            return
        }
        if (newPassword !== confirmPassword) {
            setError('New passwords do not match.')
            return
        }
        // Mirrors PASSWORD_MIN_LENGTH in the server's lib/credentials.ts, which
        // is the rule that counts; this only saves a round trip.
        if (newPassword.length < 8) {
            setError('Password must be at least 8 characters.')
            return
        }
        try {
            const result = await apiFetch<{ token?: string }>('/api/settings/password', {
                method: 'POST',
                body: JSON.stringify({ currentPassword, newPassword }),
            })
            // Changing the password ends every other session, this one's old
            // token included; the response carries this tab's replacement.
            if (result.token) localStorage.setItem('talaran_token', result.token)
            setSuccess('Password updated! Any other devices have been logged out.')
            setCurrentPassword('')
            setNewPassword('')
            setConfirmPassword('')
            setTimeout(() => setSuccess(null), 3000)
        } catch (err: any) {
            setError(err.message)
        }
    }

    /**
     * Sign out everywhere else: a phone left logged in, a shared computer, or an
     * account the player suspects someone else is using. This tab carries on
     * with the fresh token the server hands back.
     */
    const handleLogoutOthers = async () => {
        setError(null)
        try {
            const result = await apiFetch<{ token?: string }>('/api/settings/logout-others', { method: 'POST' })
            if (result.token) localStorage.setItem('talaran_token', result.token)
            setSuccess('Every other device has been logged out.')
            setTimeout(() => setSuccess(null), 3000)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleEmailChange = async () => {
        setError(null)
        if (!newEmail || !emailPassword) {
            setError('Email and password are required.')
            return
        }
        try {
            await apiFetch('/api/settings/email', {
                method: 'POST',
                body: JSON.stringify({ newEmail, password: emailPassword }),
            })
            setSuccess('Email updated!')
            setNewEmail('')
            setEmailPassword('')
            setTimeout(() => setSuccess(null), 3000)
        } catch (err: any) {
            setError(err.message)
        }
    }

    const handleChannelToggle = async (channel: string) => {
        const newMuted = { ...mutedChannels, [channel]: !mutedChannels[channel] }
        setMutedChannels(newMuted)
        try {
            const muted = Object.entries(newMuted).filter(([, v]) => v).map(([k]) => k)
            await apiFetch('/api/settings/chat', {
                method: 'POST',
                body: JSON.stringify({ mutedChannels: muted }),
            })
        } catch (err) {
            // Revert on error
            setMutedChannels(mutedChannels)
        }
    }

    const handleTallyLinkToggle = async () => {
        const next = !hideTallyWhenBuilt
        setHideTallyWhenBuilt(next)
        try {
            await apiFetch('/api/settings/tally-link', {
                method: 'POST',
                body: JSON.stringify({ hideTallyWhenBuilt: next }),
            })
        } catch (err) {
            setHideTallyWhenBuilt(!next) // revert on failure
        }
    }

    const handleItemAnimationToggle = async () => {
        const next = !showItemAnimation
        setShowItemAnimation(next)
        // Apply immediately so the next find reflects the choice without a reload.
        setItemAnimationEnabled(next)
        try {
            await apiFetch('/api/settings/item-animation', {
                method: 'POST',
                body: JSON.stringify({ showItemAnimation: next }),
            })
        } catch (err) {
            setShowItemAnimation(!next) // revert on failure
            setItemAnimationEnabled(!next)
        }
    }

    const handleTravelLogToggle = async () => {
        const next = !showTravelLog
        setShowTravelLog(next)
        try {
            await apiFetch('/api/settings/travel-log', {
                method: 'POST',
                body: JSON.stringify({ showTravelLog: next }),
            })
        } catch (err) {
            setShowTravelLog(!next) // revert on failure
        }
    }

    const handleManualModeToggle = async () => {
        const next = !manualReferenceMode
        setManualReferenceMode(next)
        try {
            await apiFetch('/api/settings/manual-mode', {
                method: 'POST',
                body: JSON.stringify({ manualReferenceMode: next }),
            })
        } catch {
            setManualReferenceMode(!next) // revert on failure
        }
    }

    const TABS = [
        { key: 'profile', label: 'Profile' },
        { key: 'account', label: 'Account' },
        { key: 'chat', label: 'Chat' },
        { key: 'game', label: 'Game' },
        { key: 'combat', label: 'Combat' },
        { key: 'themes', label: 'Themes' },
    ]

    return (
        <DockableWindow
            dock={dock}
            enabled={!isMobile}
            onClose={onClose}
            className={`settings-panel ${closing ? 'closing' : ''}`}
            dragHandleClassName="settings-header"
        >
            <div className="settings-header">
                <h3 className="gold-text">Settings</h3>
                <div className="settings-header-actions">
                    {switchTo && <AccountSwitchButton to={switchTo} />}
                    {onLogout && (
                        <button className="btn btn-red settings-logout" onClick={onLogout}>Log Out</button>
                    )}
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

            <div className="settings-tabs">
                {TABS.map(t => (
                    <button
                        key={t.key}
                        className={`settings-tab ${tab === t.key ? 'active' : ''}`}
                        onClick={() => setTab(t.key as any)}
                    >
                        {t.label}
                    </button>
                ))}
            </div>

            <ErrorLine message={error} className="guild-error" style={{ padding: '0 var(--space-lg)' }} />
            {success && <p className="guild-success" style={{ padding: '0 var(--space-lg)' }}>{success}</p>}

            <div className="settings-body">

                {/* Account tab */}
                {tab === 'account' && (
                    <div className="settings-section-group">
                        <div className="settings-section">
                            <h4 className="settings-section-title">Change Email</h4>
                            <div className="settings-field">
                                <label className="muted-text">New Email</label>
                                <input
                                    className="chat-input"
                                    type="email"
                                    value={newEmail}
                                    onChange={e => setNewEmail(e.target.value)}
                                    placeholder="New email address"
                                />
                            </div>
                            <div className="settings-field">
                                <label className="muted-text">Current Password</label>
                                <input
                                    className="chat-input"
                                    type="password"
                                    value={emailPassword}
                                    onChange={e => setEmailPassword(e.target.value)}
                                    onKeyDown={e => e.key === 'Enter' && handleEmailChange()}
                                    placeholder="Confirm with your password"
                                />
                            </div>
                            <button className="btn btn-gold" onClick={handleEmailChange}>
                                Update Email
                            </button>
                        </div>

                        <div className="settings-divider" />

                        <div className="settings-section">
                            <h4 className="settings-section-title">Change Password</h4>
                            <div className="settings-field">
                                <label className="muted-text">Current Password</label>
                                <input
                                    className="chat-input"
                                    type="password"
                                    value={currentPassword}
                                    onChange={e => setCurrentPassword(e.target.value)}
                                    placeholder="Current password"
                                />
                            </div>
                            <div className="settings-field">
                                <label className="muted-text">New Password</label>
                                <input
                                    className="chat-input"
                                    type="password"
                                    value={newPassword}
                                    onChange={e => setNewPassword(e.target.value)}
                                    placeholder="New password"
                                />
                            </div>
                            <div className="settings-field">
                                <label className="muted-text">Confirm New Password</label>
                                <input
                                    className="chat-input"
                                    type="password"
                                    value={confirmPassword}
                                    onChange={e => setConfirmPassword(e.target.value)}
                                    onKeyDown={e => e.key === 'Enter' && handlePasswordChange()}
                                    placeholder="Confirm new password"
                                />
                            </div>
                            <button className="btn btn-gold" onClick={handlePasswordChange}>
                                Update Password
                            </button>
                        </div>

                        <div className="settings-divider" />

                        <div className="settings-section">
                            <h4 className="settings-section-title">Sessions</h4>
                            <p className="settings-hint">
                                Signed in somewhere you no longer use? This keeps you logged in here
                                and signs you out everywhere else.
                            </p>
                            <button className="btn" onClick={handleLogoutOthers}>
                                Log Out of Other Devices
                            </button>
                        </div>

                        <div className="settings-divider" />

                        <DeleteAccountSetting />

                    </div>
                )}

                {/* Chat tab */}
                {tab === 'chat' && (
                    <div className="settings-section">
                        <h4 className="settings-section-title">Chat Channels</h4>
                        <p className="muted-text" style={{ fontSize: '14px', marginBottom: '16px' }}>
                            Muted channels will not display messages in your chat feed. Guild chat cannot be muted, and of the server's own lines only museum firsts can be hidden.
                        </p>
                        {[
                            { key: 'world', label: 'World Chat', desc: 'General chat visible to all players.' },
                            { key: 'region', label: 'Region Chat', desc: 'Chat visible to players on the same island.' },
                            { key: 'trade', label: 'Trade Chat', desc: 'Buying, selling, and auction listings.' },
                            { key: 'help', label: 'Help Chat', desc: 'Game questions and answers.' },
                            { key: 'topic:museum', label: 'Museum Firsts', desc: 'The line when someone is the first to give an item to a museum.' },
                        ].map(ch => (
                            <div key={ch.key} className="settings-toggle-row">
                                <div className="settings-toggle-info">
                                    <span className="settings-toggle-label">{ch.label}</span>
                                    <span className="muted-text" style={{ fontSize: '13px' }}>{ch.desc}</span>
                                </div>
                                <button
                                    className={`settings-toggle-btn ${mutedChannels[ch.key] ? 'muted' : 'active'}`}
                                    onClick={() => handleChannelToggle(ch.key)}
                                >
                                    {mutedChannels[ch.key] ? 'Muted' : 'Visible'}
                                </button>
                            </div>
                        ))}

                        <h4 className="settings-section-title settings-section-gap">Opening Channel</h4>
                        <p className="muted-text" style={{ fontSize: '14px', marginBottom: '12px' }}>
                            Which channel chat is on when the game loads. Saved on this device only.
                        </p>
                        <div className="settings-size-row" role="radiogroup" aria-label="Opening chat channel">
                            {CHAT_START_CHOICES.map(c => (
                                <button
                                    key={c.id}
                                    role="radio"
                                    aria-checked={chatStart === c.id}
                                    className={`settings-size-btn ${chatStart === c.id ? 'active' : ''}`}
                                    onClick={() => { setChatStartChoice(c.id); setChatStartState(c.id) }}
                                >
                                    {c.label}
                                </button>
                            ))}
                        </div>

                        <h4 className="settings-section-title settings-section-gap">Text Size</h4>
                        <p className="muted-text" style={{ fontSize: '14px', marginBottom: '12px' }}>
                            How large chat messages are drawn. Saved on this device only, so a phone and a computer can differ.
                        </p>
                        <div className="settings-size-row" role="radiogroup" aria-label="Chat text size">
                            {CHAT_SIZES.map(s => (
                                <button
                                    key={s.id}
                                    role="radio"
                                    aria-checked={chatSize === s.id}
                                    className={`settings-size-btn ${chatSize === s.id ? 'active' : ''}`}
                                    onClick={() => chooseChatSize(s.id)}
                                >
                                    {s.label}
                                </button>
                            ))}
                        </div>
                        <div className="settings-size-sample">
                            <ChatMessageLine msg={{
                                id: 0, channel: 'world', playerName: 'Geoffrey', guildTag: null,
                                message: 'Anvil is hot. Bring me ore and I will show you how it is done.',
                                timestamp: '12:04', rawTimestamp: 0,
                            }} />
                        </div>

                        <h4 className="settings-section-title settings-section-gap">Your Name in Chat</h4>
                        <div className="settings-toggle-row">
                            <div className="settings-toggle-info">
                                <span className="settings-toggle-label">Mark My Name</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>A line that says your name is marked in gold. The bell can ring for it too: choose "Someone says your name" in the bell's list. Saved on this device only.</span>
                            </div>
                            <button
                                className={`settings-toggle-btn ${highlightName ? 'active' : 'muted'}`}
                                onClick={() => setHighlightName(!highlightName)}
                            >
                                {highlightName ? 'On' : 'Off'}
                            </button>
                        </div>

                        <IgnoreListSetting />
                    </div>
                )}

                {/* Themes tab */}
                {tab === 'themes' && (
                    <div className="settings-section">
                        <h4 className="settings-section-title">Theme</h4>
                        <div className="settings-theme-grid">
                            {THEMES.filter(t => themeOwned(t.id)).map(t => (
                                <div
                                    key={t.id}
                                    className={`settings-theme-card ${activeTheme === t.id ? 'active' : ''}`}
                                    onClick={() => handleThemeSelect(t.id)}
                                    role="button"
                                >
                                    <span className="settings-theme-swatches">
                                        {t.swatches.map((c, i) => (
                                            <span key={i} className="settings-theme-swatch" style={{ background: c }} />
                                        ))}
                                    </span>
                                    <span className="settings-theme-name">{t.name}</span>
                                    <span className="muted-text" style={{ fontSize: '12px' }}>{t.description}</span>
                                    {activeTheme === t.id && <span className="settings-theme-active gold-text">✓ Active</span>}
                                </div>
                            ))}
                        </div>
                        {store && THEMES.some(t => !themeOwned(t.id) && !t.seasonal) && (
                            <p className="muted-text settings-more-themes">
                                More themes can be tried on and unlocked in Support.
                                <button className="btn" onClick={() => openSupport('themes')}>See themes</button>
                            </p>
                        )}
                        {SCENE_PICTURES_ENABLED && (<>
                        <h4 className="settings-section-title settings-section-gap">Place Pictures</h4>
                        <p className="muted-text" style={{ fontSize: '14px', marginBottom: '12px' }}>
                            A picture of where you stand behind the scene, where a place has one. Saved on this device only.
                        </p>
                        <div className="settings-size-row" role="radiogroup" aria-label="Place pictures">
                            {[{ on: true, label: 'Shown' }, { on: false, label: 'Hidden' }].map(o => (
                                <button
                                    key={o.label}
                                    role="radio"
                                    aria-checked={placePictures === o.on}
                                    className={`settings-size-btn ${placePictures === o.on ? 'active' : ''}`}
                                    onClick={() => { setScenePictures(o.on); setPlacePictures(o.on) }}
                                >
                                    {o.label}
                                </button>
                            ))}
                        </div>
                        </>)}
                        <PaletteEditor
                            hasPerk={hasPalettePerk}
                            perkPrice={store?.items.find(i => i.key === 'perk:custom_palette')?.effectivePrice ?? 1500}
                            onPurchasePerk={() => openSupport('perks')}
                            activeTheme={activeTheme}
                            onApplied={setActiveTheme}
                            onError={setError}
                        />
                        <PaletteGallery
                            hasPerk={hasPalettePerk}
                            activeTheme={activeTheme}
                            onApplied={setActiveTheme}
                            onError={setError}
                        />
                    </div>
                )}

                {tab === 'profile' && (
                    <div className="settings-section">
                        <h4 className="settings-section-title">Profile</h4>
                        <AvatarSetting />
                        <NameChangeSetting />
                        <SupporterSettings />
                        <ShowcaseSettings />
                        <PrivacySettings />
                    </div>
                )}

                {tab === 'combat' && (
                    <div className="settings-section">
                        <h4 className="settings-section-title">Combat</h4>
                        <CombatAwaySetting />
                        <CombatBotCheckSetting />
                    </div>
                )}

                {tab === 'game' && (
                    <div className="settings-section">
                        <h4 className="settings-section-title">Game Options</h4>
                        <div className="settings-toggle-row">
                            <div className="settings-toggle-info">
                                <span className="settings-toggle-label">Item Animation</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>
                                    Fly found items into your pack. Turn this off for a quieter screen.
                                </span>
                            </div>
                            <button
                                className={`settings-toggle-btn ${showItemAnimation ? 'active' : 'muted'}`}
                                onClick={handleItemAnimationToggle}
                            >
                                {showItemAnimation ? 'On' : 'Off'}
                            </button>
                        </div>

                        {!isMobile && (
                            <div className="settings-toggle-row">
                                <div className="settings-toggle-info">
                                    <span className="settings-toggle-label">Pack Rows</span>
                                    <span className="muted-text" style={{ fontSize: '13px' }}>
                                        How many rows of your pack show at once. Fewer leave more room below it; more show more without scrolling. Saved on this device only.
                                    </span>
                                    <div className="settings-size-row" role="radiogroup" aria-label="Pack rows">
                                        {Array.from({ length: PACK_ROWS_MAX - PACK_ROWS_MIN + 1 }, (_, i) => PACK_ROWS_MIN + i).map(n => (
                                            <button
                                                key={n}
                                                role="radio"
                                                aria-checked={rows === n}
                                                className={`settings-size-btn ${rows === n ? 'active' : ''}`}
                                                onClick={() => { setPackRows(n); setRowsState(n) }}
                                            >
                                                {n}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        )}

                        <div className="settings-toggle-row">
                            <div className="settings-toggle-info">
                                <span className="settings-toggle-label">Log, Bell, and Bot Check</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>
                                    Keep them in a drawer at the bottom of the scene, opened by pointing at its handle or tapping it, or in the scene's corners, always to hand. Saved on this device only.
                                </span>
                                <div className="settings-size-row" role="radiogroup" aria-label="Log, bell, and bot check">
                                    {([['drawer', 'In a drawer'], ['corners', 'In the corners']] as const).map(([mode, label]) => (
                                        <button
                                            key={mode}
                                            role="radio"
                                            aria-checked={sceneButtons === mode}
                                            className={`settings-size-btn ${sceneButtons === mode ? 'active' : ''}`}
                                            onClick={() => { setSceneButtonsMode(mode); setSceneButtonsState(mode) }}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>

                        {tipsOn !== null && (
                        <div className="settings-toggle-row">
                            <div className="settings-toggle-info">
                                <span className="settings-toggle-label">Tips</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>
                                    A short card the first time you meet something new: a tool past its sure uses, a fall, a locked chest. Each shows once. Saved on your account.
                                </span>
                            </div>
                            <button
                                className={`settings-toggle-btn ${tipsOn ? 'active' : 'muted'}`}
                                onClick={() => switchTips(!tipsOn)}
                            >
                                {tipsOn ? 'On' : 'Off'}
                            </button>
                        </div>
                        )}

                        <div className="settings-toggle-row">
                            <div className="settings-toggle-info">
                                <span className="settings-toggle-label">Work Pictures</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>
                                    A picture of the work behind the scene while you chop, mine, forage, or fish, where there is one. Saved on this device only.
                                </span>
                            </div>
                            <button
                                className={`settings-toggle-btn ${workPictures ? 'active' : 'muted'}`}
                                onClick={() => { setWorkPictures(!workPictures); setWorkPicturesState(!workPictures) }}
                            >
                                {workPictures ? 'On' : 'Off'}
                            </button>
                        </div>

                        <div className="settings-toggle-row">
                            <div className="settings-toggle-info">
                                <span className="settings-toggle-label">Island Map Pins</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>
                                    Mark every place on the Island Map, to tap and travel there. Off, the map is bare, and its List button still lists every place. Saved on this device only.
                                </span>
                            </div>
                            <button
                                className={`settings-toggle-btn ${mapPins ? 'active' : 'muted'}`}
                                onClick={() => { setMapPins(!mapPins); setMapPinsState(!mapPins) }}
                            >
                                {mapPins ? 'On' : 'Off'}
                            </button>
                        </div>

                        <div className="settings-toggle-row">
                            <div className="settings-toggle-info">
                                <span className="settings-toggle-label">Travel Log</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>
                                    Show your journey log automatically when you find an item while traveling.
                                </span>
                            </div>
                            <button
                                className={`settings-toggle-btn ${showTravelLog ? 'active' : 'muted'}`}
                                onClick={handleTravelLogToggle}
                            >
                                {showTravelLog ? 'On' : 'Off'}
                            </button>
                        </div>

                        <div className="settings-toggle-row">
                            <div className="settings-toggle-info">
                                <span className="settings-toggle-label">Hide Tally Board Link</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>
                                    Once a board is built, hide its link everywhere on that island
                                    except where the board itself stands.
                                </span>
                            </div>
                            <button
                                className={`settings-toggle-btn ${hideTallyWhenBuilt ? 'active' : 'muted'}`}
                                onClick={handleTallyLinkToggle}
                            >
                                {hideTallyWhenBuilt ? 'On' : 'Off'}
                            </button>
                        </div>

                        <div className="settings-toggle-row">
                            <div className="settings-toggle-info">
                                <span className="settings-toggle-label">Manual: Reference Mode</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>
                                    Show skill pages as tables and headings only, without the written explanations. Getting Started pages are unaffected.
                                </span>
                            </div>
                            <button
                                className={`settings-toggle-btn ${manualReferenceMode ? 'active' : 'muted'}`}
                                onClick={handleManualModeToggle}
                            >
                                {manualReferenceMode ? 'On' : 'Off'}
                            </button>
                        </div>

                        <h4 className="settings-section-title settings-section-gap">Bell and Notifications</h4>
                        <BellSetting hasCustomPerk={owns('perk:custom_sound')} hasBellPack={owns('perk:bell_pack')} />
                        <NotificationSetting />
                    </div>
                )}
            </div>
        </DockableWindow>
    )
}