import { Link, useNavigate } from 'react-router-dom'
import './SiteMasthead.css'
import { DISCORD_URL } from '../lib/links'

/**
 * The masthead every public page shares (Nathan, 2026-12-04): the home page,
 * News, the Manual, Highscores, the Chronicle, the Store, and the legal pages.
 * Each page used to draw its own, with only some of the links, so a link
 * vanished depending on where you stood. One set now, the page you are on
 * marked. Stonehold carves it like the game's top bar (themes/stonehold.css).
 */

export type MastheadPage = 'home' | 'manual' | 'news' | 'highscores' | 'chronicle' | 'other'

const LINKS: { page: MastheadPage; to: string; label: string }[] = [
    { page: 'manual', to: '/manual', label: 'Manual' },
    { page: 'news', to: '/news', label: 'News' },
    { page: 'highscores', to: '/highscores', label: 'Highscores' },
    { page: 'chronicle', to: '/chronicle', label: 'Chronicle' },
]

export default function SiteMasthead({ here = 'other', onPlay }: {
    /** The page this is, marked in the links. */
    here?: MastheadPage
    /** The home page's own Play (it scrolls to the sign-in form); elsewhere Play goes home, or into the game with a session. */
    onPlay?: () => void
}) {
    const navigate = useNavigate()
    const play = onPlay ?? (() => {
        let signedIn = false
        try { signedIn = !!localStorage.getItem('talaran_token') } catch { /* private mode */ }
        navigate(signedIn ? '/game' : '/')
    })

    return (
        <header className="home-masthead">
            <div className="home-masthead-in">
                <Link to="/" className="home-brand">Talaran</Link>
                <nav className="home-mast-nav">
                    <button className="home-mast-link is-play" onClick={play}>Play</button>
                    {LINKS.map(l => (
                        <Link key={l.page} to={l.to} className={`home-mast-link${here === l.page ? ' is-here' : ''}`}
                            aria-current={here === l.page ? 'page' : undefined}>
                            {l.label}
                        </Link>
                    ))}
                    <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="home-mast-link is-discord">Discord</a>
                </nav>
            </div>
        </header>
    )
}
