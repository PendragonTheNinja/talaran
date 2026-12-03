import { useState, useEffect } from 'react'
import { FramedAvatar, PetBadge, PetMark, ProfileBackdrop } from './Cosmetics'
import Badge from './Badge'
import { formatGameDateLong } from '../lib/time'
import { apiFetch } from '../lib/api'
import { getItemIcon, getSlotIcon } from '../lib/items'
import PaletteGallery from './PaletteGallery'
import { apiFetch as apiFetchPalettes } from '../lib/api'
import './PlayerProfile.css'
import { useSkillTooltip } from './SkillTooltip'
import { avatarSrc } from '../lib/avatar'
import { backdropClose } from '../lib/backdrop'
import ReportPlayer from './ReportPlayer'
import './ReportPlayer.css'
import { useIgnores, loadIgnores, ignorePlayer, unignorePlayer } from '../lib/ignores'
import { useFriends, loadFriends, askFriend, acceptFriend } from '../lib/friends'

interface ProfileSkill {
    name: string
    type: string
    xp: number
    level: number
    /** Added so another player's skills show the same tooltip as your own. */
    description?: string
    progress?: number
    xpIntoLevel?: number
    xpLevelSpan?: number
}

interface ProfileData {
    player: {
        id: number
        username: string
        guild_tag: string | null
        worn_title: string | null
        worn_badge: string | null
        badge_glyph: string | null
        /** The name they went by until lately, for a month after a change. */
        formerly?: string | null
        forum_post_count: number
        created_at: string
        avatar_url?: string | null
        /** Supporter cosmetics (server services/cosmetics.ts). */
        avatar_frame?: string | null
        profile_backdrop?: string | null
        /** Pets found, given, or bought, and the one worn (server services/pets.ts). */
        pets?: { worn: string | null; pets: { key: string; name: string; emoji: string; skill: string | null; kind: string; foundAt: string | null }[] }
        /** Up to six badges and six pets they chose to show (server services/showcase.ts). */
        showcase?: { badges: { key: string; glyph: string | null }[]; pets: { key: string; name: string; emoji: string }[] }
    }
    skills: ProfileSkill[]
    equipment: Record<string, string | null>
    totalLevel: number
    totalXp: number
    /** From the server; never worked out here. */
    combatLevel?: number
    /** You both stand in the same port (routes/player.ts), so a trade may be asked for. */
    canTrade?: boolean
}

interface PublicGuild {
    guild: { name: string; tag: string; description: string | null; openApplications: boolean }
    members: { id: number; username: string; rank: number; roleLabel: string }[]
}

interface PlayerProfileProps {
    playerId: number
    onClose: () => void
    /** Puts "Name@" in the chat box (forum, 2026-11-23). Absent where there is no chat. */
    onWhisper?: (username: string) => void
    /** Opens Messages on a new letter to them (Nathan, 2026-11-25). */
    onMessage?: (username: string) => void
    /** The viewer's own name: no Whisper button on their own profile. */
    selfName?: string
    /** Asks them to trade; shown only when the server says you both stand in a port. */
    onTrade?: (playerId: number) => void
    /**
     * Trying on a frame or backdrop from the store (SupportPanel.tsx): your own
     * profile drawn as it would look with it. Only on this screen; nothing is
     * saved or bought from here except through onBuy.
     */
    tryOn?: TryOn
}

export interface TryOn {
    frame?: string
    backdrop?: string
    name: string
    price: number
    onBuy: () => void
}

const SLOTS = [
    { key: 'neck', label: 'Neck' },
    { key: 'head', label: 'Head' },
    { key: 'back', label: 'Back' },
    { key: 'mainhand', label: 'Main Hand' },
    { key: 'chest', label: 'Chest' },
    { key: 'offhand', label: 'Off Hand' },
    { key: 'finger', label: 'Finger' },
    { key: 'legs', label: 'Legs' },
    { key: 'hands', label: 'Hands' },
    { key: 'mount', label: 'Mount' },
    { key: 'feet', label: 'Feet' },
    { key: 'trophy', label: 'Trophy' },
]

export default function PlayerProfile({ playerId, onClose, onWhisper, onMessage, selfName, onTrade, tryOn }: PlayerProfileProps) {
    const [hasPalettePerk, setHasPalettePerk] = useState(false)
    useEffect(() => {
        apiFetchPalettes<{ hasPerk: boolean }>('/api/palettes')
            .then(d => setHasPalettePerk(d.hasPerk))
            .catch(() => { /* leave false */ })
    }, [])
    const [profile, setProfile] = useState<ProfileData | null>(null)
    // Reporting this player to staff (ReportPlayer.tsx).
    const [reporting, setReporting] = useState(false)
    const [loading, setLoading] = useState(true)
    const [activeTab, setActiveTab] = useState<'skills' | 'equipment' | 'guild' | 'pets'>('equipment')
    // The guild behind the tag, fetched when the tag is tapped (forum, 2026-11-17).
    const [guild, setGuild] = useState<PublicGuild | null>(null)
    const [guildError, setGuildError] = useState('')
    const openGuild = (tag: string) => {
        setActiveTab('guild')
        if (guild?.guild.tag === tag) return
        setGuildError('')
        apiFetch<PublicGuild>(`/api/guilds/public/${encodeURIComponent(tag)}`)
            .then(setGuild)
            .catch((e: { message?: string }) => setGuildError(e?.message || 'Could not load that guild.'))
    }
    // The same skill tooltip the player's own panel uses, named for whose
    // skills these are.
    const { hoverProps, tooltipEl } = useSkillTooltip(profile?.player?.username ?? null)

    useEffect(() => {
        apiFetch<ProfileData>(`/api/player/${playerId}/profile`)
            .then(data => setProfile(data))
            .catch(() => { })
            .finally(() => setLoading(false))
    }, [playerId])

    const formatDate = (str: string) => formatGameDateLong(new Date(str))
    return (
        <div className={`profile-overlay${tryOn ? ' profile-overlay-tryon' : ''}`} {...backdropClose(onClose)}>
            <div className="profile-popup" onClick={e => e.stopPropagation()}>
                <button className="modal-close-btn profile-close" onClick={onClose}>✕</button>
                {tryOn && (
                    <div className="profile-tryon">
                        <span>Trying on <span className="gold-text">{tryOn.name}</span>. Only you see this, and nothing is bought yet.</span>
                        <span className="profile-tryon-actions">
                            <button className="btn btn-gold" onClick={tryOn.onBuy}>Buy for {tryOn.price.toLocaleString()} Talers</button>
                            <button className="btn" onClick={onClose}>Take it off</button>
                        </span>
                    </div>
                )}

                {loading ? (
                    <p className="muted-text" style={{ padding: '32px', textAlign: 'center', fontSize: '14px' }}>Loading...</p>
                ) : !profile ? (
                    <p className="muted-text" style={{ padding: '32px', textAlign: 'center', fontSize: '14px' }}>Player not found.</p>
                ) : (
                    <>
                        {/* The backdrop fills the whole header, behind the name, the
                            numbers, and the showcase, however tall that runs (Nathan, 2026-11-30). */}
                        <div className="profile-top">
                        <ProfileBackdrop backdrop={tryOn?.backdrop ?? profile.player.profile_backdrop} />
                        {/* Header */}
                        <div className="profile-header">
                            {avatarSrc(profile.player.avatar_url) ? (
                                <FramedAvatar frame={tryOn?.frame ?? profile.player.avatar_frame} size={96}>
                                    <img className="profile-avatar" src={avatarSrc(profile.player.avatar_url)!} alt={profile.player.username} />
                                </FramedAvatar>
                            ) : tryOn?.frame && (
                                // No picture yet: a frame tried on still shows, around a stand-in.
                                <FramedAvatar frame={tryOn.frame} size={96}>
                                    <span className="cosmetic-preview-face" aria-hidden>👤</span>
                                </FramedAvatar>
                            )}
                            <div className="profile-header-main">
                            <div className="profile-username">
                                <span className="gold-text" style={{ fontSize: '22px', fontFamily: 'var(--font-heading)' }}>
                                    {profile.player.username}
                                </span>
                                {/* A name changed lately (server services/nameChange.ts). */}
                                {profile.player.formerly && (
                                    <span className="muted-text" style={{ fontSize: '13px' }}>formerly {profile.player.formerly}</span>
                                )}
                                {profile.player.guild_tag && (
                                    <button
                                        className="profile-guild-tag"
                                        onClick={() => openGuild(profile.player.guild_tag!)}
                                        title="See this guild's members"
                                    >
                                        [{profile.player.guild_tag}]
                                    </button>
                                )}
                                {/* Badge then pet, close together, as in chat. */}
                                <span className="profile-name-marks">
                                    <Badge
                                        badgeKey={profile.player.worn_badge}
                                        glyph={profile.player.badge_glyph}
                                        size={20}
                                        title="A feat badge"
                                    />
                                    {profile.player.pets?.worn && (() => {
                                        const worn = profile.player.pets!.pets.find(p => p.key === profile.player.pets!.worn)
                                        return <PetMark petKey={profile.player.pets!.worn} emoji={worn?.emoji} size={24} title={worn?.name} />
                                    })()}
                                </span>
                            </div>

                            {/* The full title, which chat has no room for. A
                                profile is exactly where a phrase belongs. */}
                            {profile.player.worn_title && (
                                <div className="profile-title">{profile.player.worn_title}</div>
                            )}
                            <div className="profile-meta">
                                <span className="muted-text" style={{ fontSize: '13px' }}>Joined {formatDate(profile.player.created_at)}</span>
                                <span className="muted-text" style={{ fontSize: '13px' }}>{profile.player.forum_post_count} forum posts</span>
                            </div>
                            <div className="profile-totals">
                                <div className="profile-total-item">
                                    <span className="muted-text" style={{ fontSize: '12px' }}>Total Level</span>
                                    <span className="gold-text" style={{ fontSize: '18px', fontFamily: 'var(--font-heading)' }}>{profile.totalLevel}</span>
                                </div>
                                {profile.combatLevel !== undefined && (
                                    <div className="profile-total-item">
                                        <span className="muted-text" style={{ fontSize: '12px' }}>Combat</span>
                                        <span className="gold-text" style={{ fontSize: '18px', fontFamily: 'var(--font-heading)' }}>{profile.combatLevel}</span>
                                    </div>
                                )}
                                <div className="profile-total-item">
                                    <span className="muted-text" style={{ fontSize: '12px' }}>Total XP</span>
                                    <span className="gold-text" style={{ fontSize: '18px', fontFamily: 'var(--font-heading)' }}>{profile.totalXp.toLocaleString()}</span>
                                </div>
                            </div>
                            {/* What they chose to show off: up to six badges and six pets. */}
                            {profile.player.showcase && (profile.player.showcase.badges.length > 0 || profile.player.showcase.pets.length > 0) && (
                                <div className="profile-showcase">
                                    {profile.player.showcase.badges.length > 0 && <div className="profile-showcase-row">
                                    {profile.player.showcase.badges.map(b => (
                                        <span key={`b-${b.key}`} className="profile-showcase-slot">
                                            <Badge badgeKey={b.key} glyph={b.glyph} size={32} />
                                        </span>
                                    ))}
                                    </div>}
                                    {profile.player.showcase.pets.length > 0 && <div className="profile-showcase-row">
                                    {profile.player.showcase.pets.map(p => (
                                        <span key={`p-${p.key}`} className="profile-showcase-slot">
                                            <PetMark petKey={p.key} emoji={p.emoji} size={32} title={p.name} />
                                        </span>
                                    ))}
                                    </div>}
                                </div>
                            )}
                            </div>
                        </div>
                        </div>

                        {(onWhisper || onMessage) && profile.player.username !== selfName && (
                            <div className="profile-actions">
                                {onWhisper && (
                                    <button className="btn btn-gold profile-whisper-btn" onClick={() => onWhisper(profile.player.username)}>
                                        Whisper
                                    </button>
                                )}
                                {onMessage && (
                                    <button className="btn btn-gold profile-whisper-btn" onClick={() => onMessage(profile.player.username)}>
                                        Message
                                    </button>
                                )}
                                <FriendButton playerId={profile.player.id} />
                                {onTrade && profile.canTrade && (
                                    <button className="btn btn-gold profile-whisper-btn" onClick={() => onTrade(profile.player.id)}>
                                        Trade
                                    </button>
                                )}
                            </div>
                        )}
                        {reporting && (
                            <ReportPlayer targetId={profile.player.id} username={profile.player.username} onClose={() => setReporting(false)} />
                        )}

                        {/* Tabs */}
                        <div className="profile-tabs">
                            <button className={`profile-tab ${activeTab === 'equipment' ? 'active' : ''}`} onClick={() => setActiveTab('equipment')}>Equipment</button>
                            <button className={`profile-tab ${activeTab === 'skills' ? 'active' : ''}`} onClick={() => setActiveTab('skills')}>Skills</button>
                            {profile.player.guild_tag && (
                                <button className={`profile-tab ${activeTab === 'guild' ? 'active' : ''}`} onClick={() => openGuild(profile.player.guild_tag!)}>Guild</button>
                            )}
                            {!!profile.player.pets?.pets.length && (
                                <button className={`profile-tab ${activeTab === 'pets' ? 'active' : ''}`} onClick={() => setActiveTab('pets')}>Pets</button>
                            )}
                        </div>

                        {/* Pets tab: every pet they have, the worn one first */}
                        {activeTab === 'pets' && profile.player.pets && (
                            <div className="pet-collection" style={{ padding: 'var(--space-md)' }}>
                                {[...profile.player.pets.pets]
                                    .sort((a, b) => Number(b.key === profile.player.pets!.worn) - Number(a.key === profile.player.pets!.worn))
                                    .map(p => (
                                        <div key={p.key} className="pet-collection-item" title={p.foundAt ? `${p.name}, since ${new Date(p.foundAt).toLocaleDateString()}` : p.name}>
                                            <PetBadge petKey={p.key} emoji={p.emoji} size={48} />
                                            <span className={p.key === profile.player.pets!.worn ? 'gold-text' : 'muted-text'}>{p.name}</span>
                                        </div>
                                    ))}
                            </div>
                        )}

                        {/* Skills tab */}
                        {activeTab === 'skills' && (
                            <div className="profile-skills-grid">
                                {profile.skills.map(skill => (
                                    <div
                                        key={skill.name}
                                        className="profile-skill-item"
                                        {...hoverProps(skill)}
                                    >
                                        <div className="skill-icon-wrap">
                                            <img
                                                src={`/images/skills/${skill.name.replace(/ /g, '_')}Skill.png`}
                                                alt={skill.name}
                                                className="skill-icon"
                                                onError={e => { e.currentTarget.style.display = 'none' }}
                                            />
                                            <span className="skill-level">{skill.level}</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Guild tab: who else wears the tag */}
                        {activeTab === 'guild' && (
                            <div className="profile-guild">
                                {guildError ? (
                                    <p className="muted-text">{guildError}</p>
                                ) : !guild ? (
                                    <p className="muted-text">Loading...</p>
                                ) : (
                                    <>
                                        <div className="profile-guild-name">
                                            <span className="gold-text">{guild.guild.name}</span>
                                            <span className="muted-text"> [{guild.guild.tag}]</span>
                                        </div>
                                        {guild.guild.description && (
                                            <p className="profile-guild-desc">{guild.guild.description}</p>
                                        )}
                                        <div className="profile-guild-count muted-text">
                                            {guild.members.length} {guild.members.length === 1 ? 'member' : 'members'}
                                            {guild.guild.openApplications ? ' · taking applications' : ''}
                                        </div>
                                        <ul className="profile-guild-members">
                                            {guild.members.map(m => (
                                                <li key={m.id}>
                                                    <span>{m.username}</span>
                                                    <span className="muted-text">{m.roleLabel}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    </>
                                )}
                            </div>
                        )}

                        {/* Equipment tab */}
                        {activeTab === 'equipment' && (
                            <div className="profile-equipment-grid">
                                {SLOTS.map(({ key, label }) => {
                                    const itemName = profile.equipment?.[key]
                                    return (
                                        <div
                                            key={key}
                                            className={`equipment-slot panel-inset ${itemName ? 'occupied' : ''}`}
                                            title={itemName || label}
                                        >
                                            {itemName ? (
                                                <>
                                                    <img
                                                        src={getItemIcon(itemName)}
                                                        alt={itemName}
                                                        className="equipment-item-icon"
                                                        onError={e => {
                                                            e.currentTarget.style.display = 'none'
                                                            e.currentTarget.nextElementSibling?.removeAttribute('style')
                                                        }}
                                                    />
                                                    <span className="equipment-item-text" style={{ display: 'none' }}>{itemName.split(' ')[0]}</span>
                                                </>
                                            ) : (
                                                <img src={getSlotIcon(key)} alt={label} className="equipment-slot-icon" />
                                            )}
                                        </div>
                                    )
                                })}
                            </div>
                        )}

                        <PaletteGallery
                            playerId={playerId}
                            hasPerk={hasPalettePerk}
                            compact
                        />

                        {/* At the foot, out of the way of the things a player
                            means to press (Nathan, 2026-12-02). */}
                        {selfName && profile.player.username !== selfName && (
                            <div className="profile-footer">
                                <IgnoreButton playerId={profile.player.id} username={profile.player.username} />
                                <button className="profile-report-btn" onClick={() => setReporting(true)}>Report this player</button>
                            </div>
                        )}
                    </>
                )}
            </div>
            {tooltipEl}
        </div>
    )
}
/** Ignore or unignore this player (lib/ignores.ts): their chat is hidden, and
 *  they cannot whisper, message, trade with, or befriend you. */
function IgnoreButton({ playerId, username }: { playerId: number; username: string }) {
    const { ids } = useIgnores()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    useEffect(() => { loadIgnores() }, [])
    const on = ids.has(playerId)
    const toggle = async () => {
        setBusy(true); setError(null)
        try {
            if (on) await unignorePlayer(playerId)
            else await ignorePlayer({ playerId })
        } catch (e) {
            setError(e instanceof Error ? e.message : 'That did not work.')
        } finally {
            setBusy(false)
        }
    }
    return (
        <>
            <button className="profile-report-btn" disabled={busy} onClick={toggle}>
                {on ? `Stop ignoring ${username}` : `Ignore ${username}`}
            </button>
            {error && <span className="profile-ignore-error">{error}</span>}
        </>
    )
}

/** Ask, accept, or show where you stand with this player (lib/friends.ts). */
function FriendButton({ playerId }: { playerId: number }) {
    const { list } = useFriends()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    useEffect(() => { loadFriends() }, [])
    const kind = list.find(f => f.id === playerId)?.kind ?? 'none'
    const run = async (fn: () => Promise<unknown>) => {
        setBusy(true); setError(null)
        try { await fn() } catch (e) { setError(e instanceof Error ? e.message : 'That did not work.') } finally { setBusy(false) }
    }
    if (kind === 'friend') return <span className="profile-friend-state">Friends</span>
    if (kind === 'outgoing') return <span className="profile-friend-state">Asked to be friends</span>
    return (
        <>
            <button className="btn btn-gold profile-whisper-btn" disabled={busy}
                onClick={() => run(() => kind === 'incoming' ? acceptFriend(playerId) : askFriend({ playerId }))}>
                {kind === 'incoming' ? 'Accept Friend' : 'Add Friend'}
            </button>
            {error && <span className="profile-ignore-error">{error}</span>}
        </>
    )
}
