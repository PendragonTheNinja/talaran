import { useState, useEffect, useRef } from 'react'
import { apiFetch } from '../lib/api'
import { openTalerCheckout, paddleConfigured } from '../lib/paddle'
import { inAndroidApp } from '../lib/appShell'
import DockableWindow from './DockableWindow'
import { useDockableWindow } from '../lib/useDockableWindow'
import { useIsMobile } from '../lib/useIsMobile'
import { useTalerStore, type SupportTab } from '../lib/talerStore'
import { openSettings, avatarSrc, AVATAR_CHANGED } from '../lib/avatar'
import { THEMES, applyTheme, previewTheme, initTheme, saveTheme, type ThemeId } from '../lib/theme'
import type { StoreItem } from '../lib/talerStore'
import { CosmeticPreview, ShopFront } from './Cosmetics'
import PlayerProfile, { type TryOn } from './PlayerProfile'
import ConfirmModal from './ConfirmModal'
import './SupportPanel.css'
import './SettingsPanel.css'
import ErrorLine from './ErrorLine'

interface Tier {
    usdCents: number
    talers: number
    bonusLabel: string | null
    paddlePriceId: string | null
    available: boolean
}

interface LedgerEntry {
    delta: number
    reason: string
    created_at: string
    /** For an unlock, what it was: "Forgeheart theme" (routes/talers.ts). */
    detail?: string | null
}

interface SupportPanelProps {
    playerId: number
    onClose: () => void
    closing?: boolean
    /** Guests have no email, so Paddle checkout cannot complete for them. */
    isGuest?: boolean
    /** Open at this tab (lib/talerStore.ts openSupport). */
    initialTab?: SupportTab
}

/** The theme bundle saves this much against buying each missing theme alone. */
const SINGLE_THEME_PRICE = 300

/** A seasonal item's last day on sale, as '31 October' (UTC, the store's clock). */
function lastSaleDay(saleEndsAt: string | null): string | null {
    if (!saleEndsAt) return null
    return new Date(new Date(saleEndsAt).getTime() - 1)
        .toLocaleDateString(undefined, { day: 'numeric', month: 'long', timeZone: 'UTC' })
}

/** Where a perk or cosmetic is used, once owned: the Settings tab that holds it. */
const PERK_SETTINGS: Record<string, string> = {
    'perk:custom_palette': 'themes',
    'perk:custom_sound': 'game',
    'perk:bell_pack': 'game',
    'perk:name_color': 'profile',
    'perk:emotes': 'profile',
    'perk:awning': 'profile',
}

/**
 * The Perks tab in groups, so it reads as a few short shelves rather than one
 * long scroll (Nathan, 2026-11-30). A perk that matches no group falls into
 * the last, so a new one is never lost from the store.
 */
const PERK_GROUPS: { title: string; hint?: string; match: (key: string) => boolean }[] = [
    { title: 'Your Name', match: k => k === 'perk:name_color' || k === 'token:name_change' },
    { title: 'Titles', hint: "Worn beside your name like a feat's title, chosen in your Feats.", match: k => k.startsWith('title:') },
    { title: 'Look and Sound', match: () => true },
]

/** A title's own line, without the sentence every title shares (said once, on its shelf). */
const perkBlurb = (p: StoreItem) => p.key.startsWith('title:')
    ? p.description.replace(/\s*Worn beside your name like a feat's title, chosen in your Feats\.$/, '')
    : p.description

/** Perks are everything sold that is not a theme, a bundle, or a cosmetic. */
const isPerk = (key: string) => key.startsWith('perk:') || key.startsWith('title:') || key.startsWith('token:')

/**
 * The Cosmetics tab's shelves (server services/cosmetics.ts). The awning is a
 * perk by key ('perk:awning', one buy gives every color) but sold here, beside
 * the shop signs, where a player looks for it.
 */
type CosmeticKind = 'frame' | 'backdrop' | 'sign' | 'pet'
const COSMETIC_GROUPS: { title: string; hint: string; prefix: string; kind: CosmeticKind }[] = [
    { title: 'Avatar Frames', hint: 'Around your picture on your profile.', prefix: 'frame:', kind: 'frame' },
    { title: 'Profile Backdrops', hint: 'The picture behind the top of your profile.', prefix: 'backdrop:', kind: 'backdrop' },
    { title: 'Shop Signs', hint: "Behind your shop's name, on every island.", prefix: 'sign:', kind: 'sign' },
    { title: 'Holiday Pets', hint: 'Walk beside your name in chat and among the folk about. Sold in their season, kept for good.', prefix: 'pet:', kind: 'pet' },
]
const AWNING_COLORS = ['red', 'green', 'blue', 'gold', 'purple', 'white']

/** Not owned first, then owned; each in the server's order. */
const unownedFirst = (items: StoreItem[]) => [...items.filter(i => !i.owned), ...items.filter(i => i.owned)]

/** Out of season, a seasonal item is shown only to those who own it (as themes are). */
const showable = (i: StoreItem) => !i.seasonal || i.owned || !!i.saleEndsAt

/** "Hide what I own", remembered on this device (a convenience, never needed). */
const HIDE_OWNED_KEY = 'talaran_store_hide_owned'
function readHideOwned(): boolean {
    try { return localStorage.getItem(HIDE_OWNED_KEY) === '1' } catch { return false }
}

const REASON_LABELS: Record<string, string> = {
    purchase: 'Taler purchase',
    unlock: 'Unlock',
    admin_grant: 'Grant',
}

export default function SupportPanel({ playerId, onClose, closing, isGuest, initialTab }: SupportPanelProps) {
    const [tab, setTab] = useState<SupportTab>(initialTab ?? 'talers')
    const { store, buy: buyItem, item, owns } = useTalerStore()
    const [confirmBuy, setConfirmBuy] = useState<{ key: string; name: string; price: number } | null>(null)
    // Buying something for someone else (server services/store.ts giftItem).
    const [giftFor, setGiftFor] = useState<{ key: string; name: string; price: number } | null>(null)
    const [giftTo, setGiftTo] = useState('')
    const [notice, setNotice] = useState<string | null>(null)
    const [previewing, setPreviewing] = useState<ThemeId | null>(null)
    const [balance, setBalance] = useState<number | null>(null)
    const [history, setHistory] = useState<LedgerEntry[]>([])
    const [tiers, setTiers] = useState<Tier[]>([])
    const [error, setError] = useState<string | null>(null)
    const [crediting, setCrediting] = useState(false)
    const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null)
    const isMobile = useIsMobile()
    const dock = useDockableWindow('support')
    // Hide what is already owned on the Themes, Cosmetics, and Perks tabs.
    const [hideOwned, setHideOwned] = useState(readHideOwned)
    const toggleHideOwned = () => {
        const next = !hideOwned
        setHideOwned(next)
        try { localStorage.setItem(HIDE_OWNED_KEY, next ? '1' : '0') } catch { /* this device only */ }
    }
    // The player's own picture, for the frames' previews, kept current if it changes.
    const [avatar, setAvatar] = useState<string | null>(null)
    useEffect(() => {
        apiFetch<{ player: { avatar_url?: string | null } }>(`/api/player/${playerId}/profile`)
            .then(d => setAvatar(avatarSrc(d.player.avatar_url)))
            .catch(() => { })
        const onChanged = (e: Event) => setAvatar(avatarSrc((e as CustomEvent<string | null>).detail))
        window.addEventListener(AVATAR_CHANGED, onChanged)
        return () => window.removeEventListener(AVATAR_CHANGED, onChanged)
    }, [playerId])
    // A frame or backdrop being tried on: the player's own profile, drawn with it.
    const [tryOn, setTryOn] = useState<{ kind: 'frame' | 'backdrop'; key: string; item: StoreItem } | null>(null)

    const loadBalance = async () => {
        const d = await apiFetch<{ balance: number; history: LedgerEntry[] }>('/api/talers')
        setBalance(d.balance)
        setHistory(d.history)
        return d.balance
    }

    useEffect(() => {
        loadBalance().catch(() => setError('Could not load your Taler balance.'))
        apiFetch<{ tiers: Tier[] }>('/api/talers/tiers')
            .then(d => setTiers(d.tiers))
            .catch(() => setError('Could not load support tiers.'))
        return () => { if (pollTimer.current) clearInterval(pollTimer.current) }
    }, [])

    // A theme tried on here is only ever a preview: closing the panel puts
    // back whatever the player actually wears.
    const previewingRef = useRef<ThemeId | null>(null)
    useEffect(() => { previewingRef.current = previewing }, [previewing])
    useEffect(() => () => { if (previewingRef.current) initTheme() }, [])

    const tryTheme = (id: ThemeId) => { previewTheme(id); setPreviewing(id) }
    const endPreview = () => { initTheme(); setPreviewing(null) }

    const wearTheme = async (id: ThemeId) => {
        applyTheme(id)
        setPreviewing(null)
        try { await saveTheme(id) } catch { setError('Theme applied but could not be saved. It may reset on another device.') }
    }

    /** Give a store item to another player, after the confirmation. */
    const give = async () => {
        if (!giftFor) return
        const what = giftFor
        setGiftFor(null)
        setError(null)
        setNotice(null)
        try {
            const res = await apiFetch<{ balance: number; to: string }>('/api/store/gift', { method: 'POST', body: JSON.stringify({ key: what.key, to: giftTo.trim() }) })
            setBalance(res.balance)
            setNotice(`${what.name} is on its way to ${res.to}.`)
            setGiftTo('')
            loadBalance().catch(() => { })
        } catch (err) {
            const message = (err as { message?: string }).message
            setError(message === 'Not enough Talers.' ? 'Not enough Talers. You can buy more on the Talers tab.' : message || 'The gift did not go.')
        }
    }

    /** Buy a theme or perk with Talers, after the confirmation. */
    const purchase = async (key: string) => {
        setError(null)
        try {
            const res = await buyItem(key)
            setBalance(res.balance)
            // A single theme bought is worn at once.
            if (key.startsWith('theme:')) await wearTheme(key.slice('theme:'.length) as ThemeId)
            loadBalance().catch(() => { })
        } catch (err) {
            const message = (err as { message?: string }).message
            setError(message === 'Not enough Talers.'
                ? 'Not enough Talers. You can buy more on the Talers tab.'
                : message || 'Purchase failed.')
        }
    }

    // After Paddle reports completion, the webhook credits asynchronously:
    // poll until the balance moves (up to ~30s), then celebrate.
    const startCreditPolling = (before: number) => {
        setCrediting(true)
        let attempts = 0
        pollTimer.current = setInterval(async () => {
            attempts++
            try {
                const now = await loadBalance()
                if (now > before || attempts >= 15) {
                    if (pollTimer.current) clearInterval(pollTimer.current)
                    setCrediting(false)
                    if (now <= before) setError('Payment received. Talers are taking longer than usual to arrive; they will appear shortly.')
                }
            } catch { /* keep polling */ }
        }, 2000)
    }

    const buy = async (tier: Tier) => {
        if (!tier.paddlePriceId || inAndroidApp()) return
        // Stopped here rather than at the server. Paddle needs an email to bill,
        // so a guest reaching checkout gets its generic "something went wrong",
        // which reads as the store being broken rather than as a restriction.
        if (isGuest) {
            setError('Claim your character first. Talers need an account with an email address.')
            return
        }
        setError(null)
        try {
            const before = balance ?? 0
            await openTalerCheckout(tier.paddlePriceId, playerId, () => startCreditPolling(before))
        } catch (err: any) {
            setError(err.message || 'Could not open checkout.')
        }
    }

    /** Buy, or where to use it once owned, and Give: the same on every card. */
    const itemActions = (p: StoreItem, settingsTab?: string) => {
        const where = PERK_SETTINGS[p.key] ?? settingsTab
        return (
            <span className="settings-theme-actions">
                {p.owned
                    ? where && <button className="btn" onClick={() => { onClose(); openSettings(where) }}>{settingsTab ? 'Wear it' : 'Settings'}</button>
                    : <button className="btn btn-gold" disabled={!p.available} onClick={() => setConfirmBuy({ key: p.key, name: p.name, price: p.effectivePrice })}>Buy</button>}
                {p.available && (
                    <button className="btn" onClick={() => setGiftFor({ key: p.key, name: p.name, price: p.price })}>Give</button>
                )}
            </span>
        )
    }

    return (
        <DockableWindow
            dock={dock}
            enabled={!isMobile}
            onClose={onClose}
            className={`support-panel-window ${closing ? 'closing' : ''}`}
            dragHandleClassName="support-header"
        >
            <div className="support-header">
                <h3 className="gold-text">Support the Game</h3>
                <div className="settings-header-actions">
                    {!isMobile && (
                        <button className="dock-btn" onClick={dock.togglePop} title={dock.isPopped ? 'Dock panel' : 'Pop out'}>
                            {dock.isPopped ? '\u2921' : '\u2922'}
                        </button>
                    )}
                    {!isMobile && dock.isPopped && (
                        <button className={`dock-btn ${dock.isPinned ? 'active' : ''}`} onClick={dock.togglePin} title={dock.isPinned ? 'Unpin (click-away closes)' : 'Pin on top'}>📌</button>
                    )}
                    <button className="modal-close-btn" onClick={onClose} aria-label="Close">{'\u2715'}</button>
                </div>
            </div>
            <div className="support-tabs" role="tablist">
                <button role="tab" aria-selected={tab === 'talers'} className={`support-tab ${tab === 'talers' ? 'active' : ''}`} onClick={() => setTab('talers')}>Talers</button>
                <button role="tab" aria-selected={tab === 'themes'} className={`support-tab ${tab === 'themes' ? 'active' : ''}`} onClick={() => setTab('themes')}>Themes</button>
                <button role="tab" aria-selected={tab === 'cosmetics'} className={`support-tab ${tab === 'cosmetics' ? 'active' : ''}`} onClick={() => setTab('cosmetics')}>Cosmetics</button>
                <button role="tab" aria-selected={tab === 'perks'} className={`support-tab ${tab === 'perks' ? 'active' : ''}`} onClick={() => setTab('perks')}>Perks</button>
            </div>
            <div className="support-panel">
                <div className="support-balance">
                    <span className="support-balance-label">Your Talers</span>
                    <span className="support-balance-value gold-text">
                        {balance === null ? '…' : balance.toLocaleString()}
                    </span>
                    {crediting && <span className="support-crediting">Payment received. Crediting…</span>}
                </div>

                {tab !== 'talers' && (
                    <label className="store-hide-owned">
                        <input type="checkbox" checked={hideOwned} onChange={toggleHideOwned} />
                        Hide what I own
                    </label>
                )}

                <ErrorLine message={error} className="guild-error" />
                {notice && <p className="guild-success">{notice}</p>}

                {tab === 'talers' && (
                    <>
                        <p className="support-pitch">
                            <span className="gold-text">Talers</span> are Talaran's in-game currency, spent
                            on cosmetic upgrades: themes, frames, backdrops, shop signs, pets, and perks. Cosmetic only: never
                            power, never progression. And since Talaran is a one-person project, every purchase
                            also helps keep the servers lit and the world growing.
                        </p>

                        {/* Google Play: no Talers sold in the app, and nothing says where they are (lib/appShell.ts). */}
                        {inAndroidApp() ? (
                            <p className="muted-text">Talers aren't sold in this app. Everything you already own works here.</p>
                        ) : !paddleConfigured() ? (
                            <p className="muted-text">Purchases aren't available just yet. Check back soon.</p>
                        ) : (
                            <div className="support-tiers">
                                {tiers.map(t => (
                                    <button
                                        key={t.usdCents}
                                        className="support-tier-card"
                                        disabled={!t.available}
                                        onClick={() => buy(t)}
                                    >
                                        <span className="support-tier-talers gold-text">{t.talers.toLocaleString()}</span>
                                        <span className="support-tier-unit">Talers</span>
                                        {t.bonusLabel && <span className="support-tier-bonus">{t.bonusLabel} bonus</span>}
                                        <span className="support-tier-price">${(t.usdCents / 100).toFixed(0)}</span>
                                        {!t.available && <span className="muted-text" style={{ fontSize: '11px' }}>coming soon</span>}
                                    </button>
                                ))}
                            </div>
                        )}

                        {history.length > 0 && (
                            <div className="support-history">
                                <p className="support-history-title">History</p>
                                {history.map((h, i) => (
                                    <div key={i} className="support-history-row">
                                        <span className="muted-text">{new Date(h.created_at).toLocaleDateString()}</span>
                                        <span>
                                            {REASON_LABELS[h.reason] ?? h.reason}
                                            {h.detail ? `: ${h.detail}` : ''}
                                        </span>
                                        <span className={h.delta > 0 ? 'gold-text' : 'muted-text'}>
                                            {h.delta > 0 ? '+' : ''}{h.delta.toLocaleString()}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}

                        {!inAndroidApp() && <p className="support-legal muted-text">
                            Payments are securely processed by Paddle, our merchant of record, so your statement
                            will show Paddle. Talers have no real-world value, are non-transferable, and are
                            non-refundable once spent. See our <a href="/terms">Terms</a>,{' '}
                            <a href="/refunds">Refund Policy</a>, and <a href="/privacy">Privacy Policy</a>.
                        </p>}
                    </>
                )}

                {tab === 'themes' && (
                    <>
                        <p className="support-pitch">
                            Themes repaint every panel in the game. Try one on before you buy it; nothing is
                            charged or saved until you buy it. Pick between the ones you own in Settings.
                        </p>
                        {previewing && (
                            <p className="settings-previewing">
                                Trying on <span className="gold-text">{THEMES.find(t => t.id === previewing)?.name}</span>. Nothing is saved yet.
                                <button className="btn" style={{ marginLeft: '8px', fontSize: '11px', padding: '2px 8px' }} onClick={endPreview}>Take it off</button>
                            </p>
                        )}
                        <div className="settings-theme-grid">
                            {THEMES.filter(t => t.premium).map(t => {
                                const it = item(`theme:${t.id}`)
                                const owned = owns(`theme:${t.id}`)
                                const saleLastDay = t.seasonal ? lastSaleDay(it?.saleEndsAt ?? null) : null
                                // Out of season, a seasonal theme is shown only to those who own it.
                                if (t.seasonal && !owned && !saleLastDay) return null
                                if (hideOwned && owned) return null
                                const price = it?.price ?? SINGLE_THEME_PRICE
                                return (
                                    <div key={t.id} className={`settings-theme-card ${owned ? '' : 'locked'}`}>
                                        <span className="settings-theme-swatches">
                                            {t.swatches.map((c, i) => (
                                                <span key={i} className="settings-theme-swatch" style={{ background: c }} />
                                            ))}
                                        </span>
                                        <span className="settings-theme-name">
                                            {t.name}
                                            {!owned && <span className="settings-theme-price gold-text"> · {price} Talers</span>}
                                        </span>
                                        <span className="muted-text" style={{ fontSize: '12px' }}>{t.description}</span>
                                        {saleLastDay && !owned && <span className="settings-theme-season">On sale until {saleLastDay}</span>}
                                        <span className="settings-theme-actions">
                                            {owned ? (
                                                <>
                                                    <span className="settings-theme-active gold-text">Owned</span>
                                                    <button className="btn" onClick={() => wearTheme(t.id)}>Wear it</button>
                                                </>
                                            ) : (
                                                <>
                                                    <button className="btn" onClick={() => tryTheme(t.id)}>Try it</button>
                                                    <button className="btn btn-gold" onClick={() => setConfirmBuy({ key: `theme:${t.id}`, name: t.name, price })}>Buy</button>
                                                </>
                                            )}
                                            {(!t.seasonal || saleLastDay) && (
                                                <button className="btn" onClick={() => setGiftFor({ key: `theme:${t.id}`, name: t.name, price })}>Give</button>
                                            )}
                                        </span>
                                    </div>
                                )
                            })}
                        </div>
                        {(() => {
                            const bundle = item('bundle:themes')
                            if (!bundle || bundle.owned) return null
                            const missing = bundle.grants.filter(g => !owns(g)).length
                            const saving = missing * SINGLE_THEME_PRICE - bundle.effectivePrice
                            const label = missing === bundle.grants.length
                                ? `All three year-round themes. Saves ${saving} Talers.`
                                : `The ${missing} you are missing. Saves ${saving} Talers.`
                            return (
                                <div className="settings-theme-bundle">
                                    <span>
                                        <span className="settings-theme-name">{bundle.name}</span>
                                        <span className="muted-text" style={{ fontSize: '12px', marginLeft: '8px' }}>{label}</span>
                                    </span>
                                    <button className="btn btn-gold" onClick={() => setConfirmBuy({ key: bundle.key, name: bundle.name, price: bundle.effectivePrice })}>
                                        {bundle.effectivePrice} Talers
                                    </button>
                                </div>
                            )
                        })()}
                    </>
                )}

                {tab === 'perks' && (
                    <>
                        <p className="support-pitch">
                            Perks are yours for good once bought, on every device you play from.
                        </p>
                        {store && PERK_GROUPS.map((g, gi) => {
                            const taken = PERK_GROUPS.slice(0, gi)
                            const items = store.items.filter(i => isPerk(i.key) && i.key !== 'perk:awning' && showable(i) && !(hideOwned && i.owned)
                                && g.match(i.key) && !taken.some(t => t.match(i.key)))
                            if (!items.length) return null
                            return (
                                <section key={g.title} className="store-shelf">
                                    <h4 className="store-shelf-title">{g.title}</h4>
                                    {g.hint && <p className="store-shelf-hint">{g.hint}</p>}
                                    <div className="store-perk-grid">
                                        {unownedFirst(items).map(p => (
                                            <div key={p.key} className={`store-perk ${p.owned ? 'owned' : ''}`}>
                                                <span className="store-perk-head">
                                                    <span className="store-card-name">{p.name.replace(/^Title: /, '')}</span>
                                                    {p.owned
                                                        ? <span className="store-card-owned">Owned</span>
                                                        : <span className="store-card-price">{p.effectivePrice.toLocaleString()}</span>}
                                                </span>
                                                <span className="store-card-desc">{perkBlurb(p)}</span>
                                                {itemActions(p)}
                                            </div>
                                        ))}
                                    </div>
                                </section>
                            )
                        })}
                        {!store && <p className="muted-text">Opening the ledger…</p>}
                    </>
                )}

                {tab === 'cosmetics' && (
                    <>
                        <p className="support-pitch">
                            Frames, backdrops, shop signs, and pets: how you look to everyone else. Yours for good
                            once bought; choose what you wear in Settings, Profile.
                        </p>
                        {store && COSMETIC_GROUPS.map(g => {
                            const items = store.items.filter(i => i.key.startsWith(g.prefix) && showable(i) && !(hideOwned && i.owned))
                            if (!items.length) return null
                            return (
                                <section key={g.title} className="store-shelf">
                                    <h4 className="store-shelf-title">{g.title}</h4>
                                    <p className="store-shelf-hint">{g.hint}</p>
                                    <div className="store-cosmetic-grid">
                                        {unownedFirst(items).map(c => (
                                            <div key={c.key} className={`store-cosmetic ${c.owned ? 'owned' : ''}`}>
                                                {(g.kind === 'frame' || g.kind === 'backdrop') && !c.owned ? (
                                                    // Tap the picture to try it on, on your own profile.
                                                    <button className="store-try" onClick={() => setTryOn({ kind: g.kind as 'frame' | 'backdrop', key: c.key.slice(g.prefix.length), item: c })}>
                                                        <CosmeticPreview kind={g.kind} cosKey={c.key.slice(g.prefix.length)} avatar={avatar} />
                                                        <span className="store-try-label">Try it on</span>
                                                    </button>
                                                ) : (
                                                    <CosmeticPreview kind={g.kind} cosKey={c.key.slice(g.prefix.length)} avatar={avatar} />
                                                )}
                                                <span className="store-card-name">{c.name.replace(/^(Backdrop|Pet): /, '')}</span>
                                                <span className="store-card-desc">{c.description}</span>
                                                {c.owned
                                                    ? <span className="store-card-owned">Owned</span>
                                                    : <span className="store-card-price">{c.effectivePrice.toLocaleString()} Talers</span>}
                                                {c.seasonal && !c.owned && c.saleEndsAt && (
                                                    <span className="settings-theme-season">On sale until {lastSaleDay(c.saleEndsAt)}</span>
                                                )}
                                                {itemActions(c, 'profile')}
                                            </div>
                                        ))}
                                    </div>
                                </section>
                            )
                        })}
                        {(() => {
                            const awning = item('perk:awning')
                            if (!awning || (hideOwned && awning.owned)) return null
                            return (
                                <section className="store-shelf">
                                    <h4 className="store-shelf-title">Shop Awning</h4>
                                    <div className={`store-perk store-awning ${awning.owned ? 'owned' : ''}`}>
                                        <span className="store-awning-row">
                                            {AWNING_COLORS.map(c => (
                                                <ShopFront key={c} sign={null} awning={c}><span className="store-awning-label">{c[0].toUpperCase() + c.slice(1)}</span></ShopFront>
                                            ))}
                                        </span>
                                        <span className="store-perk-head">
                                            <span className="store-card-name">{awning.name}</span>
                                            {awning.owned
                                                ? <span className="store-card-owned">Owned</span>
                                                : <span className="store-card-price">{awning.effectivePrice.toLocaleString()}</span>}
                                        </span>
                                        <span className="store-card-desc">{awning.description}</span>
                                        {itemActions(awning)}
                                    </div>
                                </section>
                            )
                        })()}
                        {!store && <p className="muted-text">Opening the ledger…</p>}
                    </>
                )}
            </div>
            {giftFor && (
                <ConfirmModal
                    message={`Give ${giftFor.name} to another player for ${giftFor.price.toLocaleString()} Talers? They are told it came from you.`}
                    confirmLabel="Give"
                    onConfirm={give}
                    onCancel={() => setGiftFor(null)}
                >
                    <input className="chat-input" value={giftTo} maxLength={32} placeholder="Their name" onChange={e => setGiftTo(e.target.value)} autoFocus />
                </ConfirmModal>
            )}
            {tryOn && (
                <PlayerProfile
                    playerId={playerId}
                    onClose={() => setTryOn(null)}
                    tryOn={{
                        [tryOn.kind]: tryOn.key,
                        name: tryOn.item.name.replace(/^Backdrop: /, ''),
                        price: tryOn.item.effectivePrice,
                        onBuy: () => {
                            const it = tryOn.item
                            setTryOn(null)
                            setConfirmBuy({ key: it.key, name: it.name, price: it.effectivePrice })
                        },
                    } as TryOn}
                />
            )}
            {confirmBuy && (
                <ConfirmModal
                    message={`Buy ${confirmBuy.name} for ${confirmBuy.price.toLocaleString()} Talers?`}
                    confirmLabel="Buy"
                    onConfirm={() => { const key = confirmBuy.key; setConfirmBuy(null); purchase(key) }}
                    onCancel={() => setConfirmBuy(null)}
                />
            )}
        </DockableWindow>
    )
}
