import { useState } from 'react'
import { useBadgeInfo } from '../lib/badges'
import HoverTip from './HoverTip'

interface BadgeProps {
    /** Stable key, and the image filename. */
    badgeKey: string | null | undefined
    /** The character to draw when no image exists for that key yet. */
    glyph?: string | null
    /** Roughly a capital letter in chat, larger in a picker. */
    size?: number
    /** Hover text when the badge's own feat is not known (lib/badges.ts says what it is otherwise). */
    title?: string
}

/**
 * A feat badge.
 *
 * Tries /images/badges/{key}.png and falls back to the glyph when it is
 * missing. That is the whole point: art can arrive one badge at a time with
 * nothing to coordinate. Drop in master-smith.png and that badge becomes a
 * picture while the others keep their characters until their turn comes.
 *
 * The fallback is state rather than a CSS trick because a broken img leaves a
 * gap even when hidden, and a badge sits inline in a chat line where a gap
 * shows.
 */
export default function Badge({ badgeKey, glyph, size = 14, title: fallbackTitle }: BadgeProps) {
    const [failed, setFailed] = useState(false)
    // Its title and the feat behind it, rather than a bare "A feat badge".
    const info = useBadgeInfo(badgeKey)

    if (!badgeKey) return null

    // What it is, in the shared tooltip box (HoverTip.tsx): the feat, the title
    // it gives when that is not just its name, and what earns it. A badge whose
    // feat is not known (a hidden one) says only what the caller passed.
    const sameTitle = !info?.title || info.title.toLowerCase() === info.name.toLowerCase()
    const tip = info ? (
        <>
            <p className="item-tooltip-name" style={{ color: 'var(--color-gold-bright)' }}>{info.name}</p>
            {!sameTitle && <p className="item-tooltip-quality">Title: {info.title}</p>}
            <p className="item-tooltip-desc" style={{ margin: 0 }}>{info.description}</p>
        </>
    ) : fallbackTitle ? <p className="item-tooltip-desc" style={{ margin: 0 }}>{fallbackTitle}</p> : null
    const label = info?.name ?? fallbackTitle ?? ''

    // The art 404'd, so draw the character instead. No glyph either means the
    // badge does not render at all, which beats an empty box.
    if (failed) {
        return glyph ? <HoverTip tip={tip}><span className="name-badge" aria-label={label}>{glyph}</span></HoverTip> : null
    }

    return (
        <HoverTip tip={tip}>
            <img
                className="name-badge-img"
                src={`/images/badges/${badgeKey}.png`}
                alt={label}
                width={size}
                height={size}
                onError={() => setFailed(true)}
            />
        </HoverTip>
    )
}
