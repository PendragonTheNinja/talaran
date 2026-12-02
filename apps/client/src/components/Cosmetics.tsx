import { useEffect, useState, type ReactNode, type CSSProperties } from 'react'
import { usePetInfo, petOrigin } from '../lib/pets'
import HoverTip from './HoverTip'
import './Cosmetics.css'

/**
 * Supporter cosmetics and pets as drawn (server services/cosmetics.ts and
 * services/pets.ts). Every picture is a file at a fixed path, listed in
 * docs/art-list.md. Until a file exists, each piece falls back to something
 * that still reads: a pet to its emoji, a frame to a colored border, a
 * backdrop to a gradient, an emote to its :word:, a sign to a painted board.
 * Art that arrives later simply appears; nothing here needs to change.
 */

const frameSrc = (key: string) => `/images/frames/${key}.png`
const backdropSrc = (key: string) => `/images/backdrops/${key}.jpg`
const signSrc = (key: string) => `/images/shops/sign-${key}.png`
const emoteSrc = (key: string) => `/images/emotes/${key}.png`
const petSpriteSrc = (key: string) => `/images/pets/${key}.png`
const petBadgeSrc = (key: string) => `/images/badges/pet-${key}.png`

interface Probe { ok: boolean; w: number; h: number; padL: number; padR: number }

/**
 * The empty columns either side of the drawing in the first square frame of an
 * image, so a narrow animal in a 32x32 frame sits tight against the name
 * beside it instead of behind a margin of nothing. Measured once per file.
 */
function sidePadding(img: HTMLImageElement): { padL: number; padR: number } {
    try {
        const f = img.naturalHeight
        const c = document.createElement('canvas')
        c.width = f; c.height = f
        const ctx = c.getContext('2d')
        if (!ctx) return { padL: 0, padR: 0 }
        ctx.drawImage(img, 0, 0)
        const data = ctx.getImageData(0, 0, f, f).data
        const filled = (x: number) => { for (let y = 0; y < f; y++) if (data[(y * f + x) * 4 + 3] > 8) return true; return false }
        let padL = 0; while (padL < f - 1 && !filled(padL)) padL++
        let padR = 0; while (padR < f - 1 - padL && !filled(f - 1 - padR)) padR++
        return { padL, padR }
    } catch {
        return { padL: 0, padR: 0 }
    }
}

// One probe a path, shared by every component that asks: the answer, its width and height, and its side padding.
const probes = new Map<string, Promise<Probe>>()
function probe(src: string) {
    let p = probes.get(src)
    if (!p) {
        p = new Promise(resolve => {
            const img = new Image()
            img.onload = () => resolve({ ok: true, w: img.naturalWidth, h: img.naturalHeight, ...sidePadding(img) })
            img.onerror = () => resolve({ ok: false, w: 0, h: 0, padL: 0, padR: 0 })
            img.src = src
        })
        probes.set(src, p)
    }
    return p
}

function useProbe(src: string | null) {
    const [state, setState] = useState<({ src: string } & Probe) | null>(null)
    useEffect(() => {
        let live = true
        if (src) probe(src).then(s => { if (live) setState({ src, ...s }) })
        return () => { live = false }
    }, [src])
    // An answer for an earlier path is no answer for this one.
    return state && state.src === src ? state : null
}

/**
 * A worn pet beside a name: its sprite strip played as a short loop (frames
 * side by side, each as wide as the strip is tall), or its emoji until the
 * sprite exists. Players who prefer less motion see the first frame only.
 */
export function PetMark({ petKey, emoji, size = 18, title }: { petKey: string | null | undefined; emoji?: string | null; size?: number; title?: string }) {
    const s = useProbe(petKey ? petSpriteSrc(petKey) : null)
    const info = usePetInfo(petKey)
    if (!petKey) return null
    // What it is, in the shared tooltip box (HoverTip.tsx), once the pet list
    // has loaded; the caller's words until then.
    const tip = info ? (
        <>
            <p className="item-tooltip-name" style={{ color: 'var(--color-gold-bright)' }}>{info.name}</p>
            {petOrigin(info) && <p className="item-tooltip-quality">{petOrigin(info)}</p>}
            <p className="item-tooltip-desc" style={{ margin: 0 }}>{info.description}</p>
        </>
    ) : title ? <p className="item-tooltip-desc" style={{ margin: 0 }}>{title}</p> : null
    return <HoverTip tip={tip}><PetMarkArt petKey={petKey} emoji={emoji} size={size} s={s} label={info?.name ?? title} /></HoverTip>
}

function PetMarkArt({ petKey, emoji, size, s, label }: { petKey: string; emoji?: string | null; size: number; s: ReturnType<typeof useProbe>; label?: string }) {
    if (s?.ok && s.h > 0) {
        const frames = Math.max(1, Math.round(s.w / s.h))
        // Drawn without the empty columns either side of the animal, so it sits
        // tight beside the name and badge (Nathan, 2026-11-30).
        const scale = size / s.h
        const left = Math.floor(s.padL * scale)
        const width = Math.max(1, size - left - Math.floor(s.padR * scale))
        return (
            <span
                className="pet-mark pet-mark-sprite"
                role="img"
                aria-label={label}
                style={{
                    width, height: size,
                    backgroundImage: `url(${petSpriteSrc(petKey)})`,
                    backgroundSize: `${size * frames}px ${size}px`,
                    backgroundPosition: `-${left}px 0`,
                    ['--pet-frames' as string]: frames,
                    ['--pet-x0' as string]: `-${left}px`,
                    ['--pet-x1' as string]: `-${left + size * frames}px`,
                }}
            />
        )
    }
    return <span className="pet-mark" role="img" aria-label={label} style={{ fontSize: Math.round(size * 0.85) }}>{emoji || '🐾'}</span>
}

/** A pet's badge for a list: its badge art, or its emoji on a dark round. */
export function PetBadge({ petKey, emoji, size = 40, dim = false }: { petKey: string; emoji: string; size?: number; dim?: boolean }) {
    const s = useProbe(petBadgeSrc(petKey))
    return (
        <span className={`pet-badge${dim ? ' pet-badge-dim' : ''}`} style={{ width: size, height: size }}>
            {s?.ok
                ? <img src={petBadgeSrc(petKey)} alt="" width={size} height={size} />
                : <span style={{ fontSize: Math.round(size * 0.55) }}>{emoji}</span>}
        </span>
    )
}

/**
 * An avatar in its frame. The frame art is drawn over the picture, its middle
 * clear (docs/art-list.md: border within the outer tenth). Until the art
 * exists the frame is a CSS border in the frame's colors.
 */
export function FramedAvatar({ frame, children, size }: { frame: string | null | undefined; children: ReactNode; size: number }) {
    const s = useProbe(frame ? frameSrc(frame) : null)
    if (!frame) return <>{children}</>
    // The frame sits ON the picture's edge, its band half over the picture and
    // half beyond it (Nathan, 2026-12-02): drawn larger by its band's depth, and
    // the avatar given that much room so the overhang never clips or crowds.
    // Both are CSS variables (Cosmetics.css), so a stylesheet that resizes the
    // avatar (the phone's forum, MobileShell.css) carries the frame with it.
    const style = { width: size, height: size, '--frame-size': `${size}px`, '--frame-out': s?.ok ? frameOverhang(frame) : 0 } as CSSProperties
    return (
        <span className={`framed-avatar${s?.ok ? ' frame-art' : ` frame-fallback frame-${frame}`}`} style={style}>
            {children}
            {s?.ok && <img className="framed-avatar-frame" src={frameSrc(frame)} alt="" />}
        </span>
    )
}

/**
 * How far a frame reaches past the picture, as a share of the picture's size:
 * the middle of its band, measured on the 256px art (public/images/frames),
 * c of the art's width, comes to c / (1 - 2c) of the picture's. A frame not
 * listed takes the usual depth, so new art needs no code unless its band sits
 * deeper or shallower than most.
 */
const FRAME_BAND_CENTER: Record<string, number> = {
    holly: 16.5 / 256, gilt: 14 / 256, knotwork: 19 / 256,
    driftwood: 24 / 256, iron: 13 / 256, annwn: 15.5 / 256,
}
function frameOverhang(frame: string): number {
    const c = FRAME_BAND_CENTER[frame] ?? 16 / 256
    return c / (1 - 2 * c)
}

/** The picture behind the top of a profile, or a gradient until it exists. */
export function ProfileBackdrop({ backdrop }: { backdrop: string | null | undefined }) {
    const s = useProbe(backdrop ? backdropSrc(backdrop) : null)
    if (!backdrop) return null
    return (
        <div
            className={`profile-backdrop${s?.ok ? '' : ` backdrop-fallback backdrop-${backdrop}`}`}
            style={s?.ok ? { backgroundImage: `url(${backdropSrc(backdrop)})` } : undefined}
            aria-hidden
        />
    )
}

/** One emote in a chat line: the picture, or the typed :word: if it is missing. */
export function Emote({ name }: { name: string }) {
    const [failed, setFailed] = useState(false)
    if (failed) return <span className="chat-emote-text">{`:${name}:`}</span>
    return <img className="chat-emote" src={emoteSrc(name)} alt={`:${name}:`} title={`:${name}:`} onError={() => setFailed(true)} />
}

/**
 * A shop's sign behind its name, and an awning above it. The sign art is a
 * 384x96 board drawn as a border image (Cosmetics.css .shop-sign-art), so its
 * frame stays sharp however long the name is and only the middle stretches.
 * It falls back to a painted board; the awning is drawn in CSS and needs no art.
 */
export function ShopFront({ sign, awning, children }: { sign: string | null | undefined; awning: string | null | undefined; children: ReactNode }) {
    const s = useProbe(sign ? signSrc(sign) : null)
    return (
        <span className={`shop-front${sign ? ` shop-sign shop-sign-${sign}` : ''}${sign ? (s?.ok ? ' shop-sign-art' : ' shop-sign-fallback') : ''}`}
            style={sign && s?.ok ? { borderImageSource: `url(${signSrc(sign)})` } : undefined}>
            {awning && <span className={`shop-awning shop-awning-${awning}`} aria-hidden />}
            {children}
        </span>
    )
}

/**
 * A store tile's picture of a cosmetic (SupportPanel.tsx, the Cosmetics tab):
 * the same pieces drawn as they are worn, at a size for a card, with the same
 * fallbacks, so an item sold before its art still shows something.
 */
export function CosmeticPreview({ kind, cosKey, avatar }: { kind: 'frame' | 'backdrop' | 'sign' | 'pet'; cosKey: string; avatar?: string | null }) {
    switch (kind) {
        case 'frame':
            // Around the player's own picture, or a stand-in until they have one.
            return (
                <span className="cosmetic-preview">
                    <FramedAvatar frame={cosKey} size={58}>
                        {avatar
                            ? <img className="cosmetic-preview-avatar" src={avatar} alt="" />
                            : <span className="cosmetic-preview-face" aria-hidden>👤</span>}
                    </FramedAvatar>
                </span>
            )
        case 'backdrop':
            return <span className="cosmetic-preview cosmetic-preview-wide"><BackdropThumb backdrop={cosKey} /></span>
        case 'sign':
            return (
                <span className="cosmetic-preview">
                    <ShopFront sign={cosKey} awning={null}><span className="cosmetic-preview-shopname">Your Shop</span></ShopFront>
                </span>
            )
        case 'pet':
            return <span className="cosmetic-preview"><PetMark petKey={cosKey} size={44} /></span>
    }
}

/** A backdrop as a thumbnail: the whole picture, not faded as behind a profile. */
function BackdropThumb({ backdrop }: { backdrop: string }) {
    const s = useProbe(backdropSrc(backdrop))
    return (
        <span
            className={`cosmetic-backdrop-thumb${s?.ok ? '' : ` backdrop-fallback backdrop-${backdrop}`}`}
            style={s?.ok ? { backgroundImage: `url(${backdropSrc(backdrop)})` } : undefined}
            aria-hidden
        />
    )
}
