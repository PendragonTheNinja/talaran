import { useState } from 'react'

/**
 * A painted UI icon from images/ui/icons/<name>.png, or its emoji until the
 * file exists (docs/art-list.md §9b), so a new icon is a file dropped in and
 * no code. The picture is sized by its `className`; the emoji by font size.
 */
export default function UiIcon({ name, fallback, className = '' }: { name: string; fallback: string; className?: string }) {
    const [missing, setMissing] = useState(false)
    if (missing) return <span className={className} aria-hidden="true">{fallback}</span>
    return (
        <img className={`ui-icon ${className}`} src={`/images/ui/icons/${name}.png`} alt="" aria-hidden="true"
            draggable={false} onError={() => setMissing(true)} />
    )
}
