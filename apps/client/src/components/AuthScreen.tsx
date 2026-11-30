import { useState, useEffect, useCallback } from 'react'
import { formatGameDateLong } from '../lib/time'
import './AuthScreen.css'
import { Link, useNavigate } from 'react-router-dom'
import { RulesAgree } from './RulesPage'
import ErrorLine from './ErrorLine'
import { deviceHeaders } from '../lib/device'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000'

/* ────────────────────────────────────────────────────────────────
   SCREENSHOTS — drop files in apps/client/public/images/home/ and
   add a line here. 16:9 reads best. Order is the order they show.
   A file that fails to load drops itself from the strip, so a
   renamed or missing image never shows a broken frame.
   ──────────────────────────────────────────────────────────────── */
const SCREENSHOTS: { src: string; caption: string }[] = [
    { src: '/images/home/fishing.jpg', caption: 'Luxmere: Freshwater fishing.' },
    { src: '/images/home/forum.jpg', caption: 'The player forum, where the island argues about grain.' },
    { src: '/images/home/market.jpg', caption: 'Talador Marketplace: Player shops line the quay.' },
    { src: '/images/home/lanaivale.jpg', caption: 'Lanaivale: The lumberjack and forager\'s haven.' },
    { src: '/images/home/smithing.jpg', caption: 'Emberra: Forge the world\'s tools.' },
]

const SLIDE_MS = 5000

/* The skills a player can train today, in the order the grid shows them.
   The live list comes from /api/highscores/skills (every implemented skill)
   on load; this is what shows before it arrives or if it cannot. A skill the
   server adds that is not named here goes on the end, so a new skill appears
   without anyone editing this page. */
const TRADES = [
    'Woodcutting', 'Mining', 'Fishing', 'Foraging', 'Hunting', 'Farming',
    'Husbandry', 'Carpentry', 'Smithing', 'Crafting', 'Cooking', 'Melee',
    'Defense', 'Constitution', 'Wayfaring', 'Talar',
]

const NUMBER_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen', 'Twenty']

/** The live skills, in the grid's order, new ones last. */
function orderTrades(names: string[]): string[] {
    const live = new Set(names)
    const known = TRADES.filter(n => live.has(n))
    const added = names.filter(n => !TRADES.includes(n)).sort()
    return [...known, ...added]
}

const DISCORD_URL = 'https://discord.gg/ceHFe8nEAB'

interface AuthScreenProps {
    onLogin: (token: string, player: { id: number; username: string; email: string }) => void
}

interface NewsPost {
    id: number
    title: string
    body: string
    published_at: string
}

type AuthMode = 'login' | 'register' | 'forgot'

export default function AuthScreen({ onLogin }: AuthScreenProps) {
    const navigate = useNavigate()

    // Read once, on mount. Presenting a login form to somebody who already has
    // a session is what actually invites a second account: it is a box asking
    // for credentials, shown to a person who is signed in. A Play button in the
    // same place removes the invitation instead of adding one. No username and
    // no "log in as someone else" appear anywhere.
    const [hasSession] = useState(() => !!localStorage.getItem('talaran_token'))

    const play = () => {
        if (hasSession) {
            navigate('/game')
            return
        }
        // Signed out, Play means "the form is down here", not a dead end.
        document.getElementById('ledger')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
    const [mode, setMode] = useState<AuthMode>('login')
    const [username, setUsername] = useState('')
    const [email, setEmail] = useState('')
    const [password, setPassword] = useState('')
    const [agreeRules, setAgreeRules] = useState(false)
    const [error, setError] = useState('')
    const [info, setInfo] = useState('')
    const [loading, setLoading] = useState(false)
    const [news, setNews] = useState<NewsPost[]>([])
    const [playerStats, setPlayerStats] = useState({ totalPlayers: 0, onlinePlayers: 0 })
    const [slide, setSlide] = useState(0)
    const [shots, setShots] = useState(SCREENSHOTS)
    const [zoom, setZoom] = useState(false)
    const [guestLoading, setGuestLoading] = useState(false)
    const [trades, setTrades] = useState<string[]>(TRADES)

    useEffect(() => {
        fetch(`${API_URL}/api/highscores/skills`)
            .then(r => r.json())
            .then((d: { skills?: { name: string }[] }) => {
                const names = (d.skills ?? []).map(sk => sk.name).filter(Boolean)
                if (names.length) setTrades(orderTrades(names))
            })
            .catch(() => { })
    }, [])

    useEffect(() => {
        fetch(`${API_URL}/api/news/latest`)
            .then(r => r.json())
            .then(d => setNews(d.posts || []))
            .catch(err => console.error('News fetch failed:', err))
    }, [])

    useEffect(() => {
        fetch(`${API_URL}/api/player/stats`)
            .then(r => r.json())
            .then(d => setPlayerStats(d))
            .catch(() => { })
    }, [])

    /* Auto-advance. Held still for anyone who asked the OS to reduce motion. */
    useEffect(() => {
        if (shots.length < 2 || zoom) return
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
        const t = setInterval(() => setSlide(s => (s + 1) % shots.length), SLIDE_MS)
        return () => clearInterval(t)
    }, [shots.length, zoom])

    /* Esc closes, arrows step through. Registered only while open so the
       page keeps its normal keyboard behaviour the rest of the time. */
    useEffect(() => {
        if (!zoom) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setZoom(false)
            if (e.key === 'ArrowRight') setSlide(s => (s + 1) % shots.length)
            if (e.key === 'ArrowLeft') setSlide(s => (s - 1 + shots.length) % shots.length)
        }
        window.addEventListener('keydown', onKey)
        const prev = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => {
            window.removeEventListener('keydown', onKey)
            document.body.style.overflow = prev
        }
    }, [zoom, shots.length])

    const dropShot = useCallback((src: string) => {
        setShots(prev => {
            const next = prev.filter(s => s.src !== src)
            setSlide(s => (next.length ? s % next.length : 0))
            return next
        })
    }, [])

    const handleSubmit = async () => {
        setError('')
        setInfo('')
        setLoading(true)

        if (mode === 'forgot') {
            try {
                const res = await fetch(`${API_URL}/api/auth/forgot-password`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email }),
                })
                const data = await res.json()
                setInfo(data.message || 'If an account exists for that email, a reset link is on its way.')
            } catch {
                setError('Could not connect to the server. Please try again.')
            } finally {
                setLoading(false)
            }
            return
        }

        if (mode === 'register' && !agreeRules) {
            setError('Please tick the box to agree to the rules.')
            setLoading(false)
            return
        }

        const endpoint = mode === 'login'
            ? `${API_URL}/api/auth/login`
            : `${API_URL}/api/auth/register`

        const body = mode === 'login'
            ? { username, password }
            : { username, email, password, agreeRules }

        try {
            const res = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...deviceHeaders() },
                body: JSON.stringify(body),
            })

            const data = await res.json()

            if (!res.ok) {
                setError(data.error || 'Something went wrong')
                return
            }

            localStorage.setItem('talaran_token', data.token)
            onLogin(data.token, data.player)
            navigate('/game')
        } catch {
            setError('Could not connect to the server. Please try again.')
        } finally {
            setLoading(false)
        }
    }

    // The reason this whole page exists: someone who will not hand over an
    // email can still be playing in one click.
    const startGuest = async () => {
        setError('')
        setInfo('')
        setGuestLoading(true)
        try {
            const res = await fetch(`${API_URL}/api/auth/guest`, { method: 'POST', headers: deviceHeaders() })
            const data = await res.json()
            if (!res.ok) {
                setError(data.error || 'Could not start a guest session.')
                return
            }
            localStorage.setItem('talaran_token', data.token)
            onLogin(data.token, data.player)
        } catch {
            setError('Could not connect to the server. Please try again.')
        } finally {
            setGuestLoading(false)
        }
    }

    const goRegister = () => {
        setMode('register')
        setError('')
        setInfo('')
        document.getElementById('ledger')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }

    const formatDate = (str: string) => formatGameDateLong(new Date(str))

    const latestNews = news[0]
    const olderNews = news.slice(1, 4)

    return (
        <div className="home">
            {/* ── Masthead ────────────────────────────────────── */}
            <header className="home-masthead">
                <div className="home-masthead-in">
                    <span className="home-brand">Talaran</span>
                    <nav className="home-mast-nav">
                        <button className="home-mast-link is-play" onClick={play}>Play</button>
                        <Link to="/manual" className="home-mast-link">Manual</Link>
                        <Link to="/news" className="home-mast-link">News</Link>
                        <Link to="/highscores" className="home-mast-link">Highscores</Link>
                        <Link to="/chronicle" className="home-mast-link">Chronicle</Link>
                        <a
                            href={DISCORD_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="home-mast-link is-discord"
                        >Discord</a>
                    </nav>
                </div>
            </header>

            {/* ── Hero ────────────────────────────────────────── */}
            <section className="home-hero">
                <div className="home-chart" aria-hidden="true" />
                <div className="home-wrap">
                    <div className="home-hero-in">
                        <div className="home-hero-copy">
                            <p className="home-eyebrow">The World of Talaran · Open alpha</p>
                            <h1 className="home-wordmark">Talaran</h1>
                            <p className="home-subhead">A medieval skilling game that runs in a browser tab.</p>
                            <p className="home-lede">
                                Fell timber and saw it into boards. Set snares and come back
                                for whatever walked into them. Raise cattle, soak the hides in bark liquor,
                                and sell the leather from <em>your own shop</em> at Talador. Fight what
                                lives in the hills, or fill a cut stone with light at the Rift.
                            </p>
                            <p className="home-lede-two">
                                No download, no client, no install. Your work keeps running thirty minutes after
                                walking away, and it is still waiting when you get back.
                            </p>
                            <div className="home-cta">
                                <button className="home-btn home-btn-gold" onClick={goRegister}>
                                    Create a character
                                </button>
                                <Link to="/manual" className="home-btn">Read the manual</Link>
                            </div>
                            {!hasSession && (
                            <>
                            <button
                                className="home-try"
                                onClick={startGuest}
                                disabled={guestLoading}
                            >
                                {guestLoading ? 'Starting…' : 'Try it without an account'}
                            </button>
                            <p className="home-try-note">
                                No email, no password. You get an hour on the island, and you can
                                keep the character if you want it.
                            </p>
                            </>
                            )}
                        </div>

                        {/* ── Ledger (auth) ── */}
                        {hasSession ? (
                            <div className="home-ledger" id="ledger">
                                <div className="home-ledger-head">Talaran</div>
                                <div className="home-ledger-body">
                                    <p className="home-hint">
                                        Anything you set running has been ticking away while you
                                        were reading.
                                    </p>
                                    <button className="home-btn home-btn-gold home-btn-wide" onClick={play}>
                                        Play
                                    </button>
                                </div>
                            </div>
                        ) : (
                        <div className="home-ledger" id="ledger">
                            <div className="home-ledger-head">
                                {mode === 'login' ? 'Enter the realm' : mode === 'register' ? 'Begin your journey' : 'Reset password'}
                            </div>
                            <div className="home-ledger-body">
                                {mode !== 'forgot' && (
                                    <div className="home-tabs">
                                        <button
                                            className={`home-tab ${mode === 'login' ? 'on' : ''}`}
                                            onClick={() => { setMode('login'); setError(''); setInfo('') }}
                                        >Log in</button>
                                        <button
                                            className={`home-tab ${mode === 'register' ? 'on' : ''}`}
                                            onClick={() => { setMode('register'); setError(''); setInfo('') }}
                                        >Register</button>
                                    </div>
                                )}

                                {mode === 'forgot' && (
                                    <p className="home-hint">
                                        Enter the email on your account and we will send a link to reset your password.
                                    </p>
                                )}

                                {mode !== 'forgot' && (
                                    <div className="home-field">
                                        <label htmlFor="home-username">Character name</label>
                                        <input
                                            id="home-username"
                                            type="text"
                                            value={username}
                                            onChange={e => setUsername(e.target.value)}
                                            onKeyDown={e => e.key === 'Enter' && handleSubmit()}
                                            placeholder="Your character name"
                                            autoComplete="username"
                                        />
                                    </div>
                                )}

                                {(mode === 'register' || mode === 'forgot') && (
                                    <div className="home-field">
                                        <label htmlFor="home-email">Email</label>
                                        <input
                                            id="home-email"
                                            type="email"
                                            value={email}
                                            onChange={e => setEmail(e.target.value)}
                                            onKeyDown={e => e.key === 'Enter' && handleSubmit()}
                                            placeholder="your@email.com"
                                            autoComplete="email"
                                        />
                                    </div>
                                )}

                                {mode !== 'forgot' && (
                                    <div className="home-field">
                                        <label htmlFor="home-password">Password</label>
                                        <input
                                            id="home-password"
                                            type="password"
                                            value={password}
                                            onChange={e => setPassword(e.target.value)}
                                            onKeyDown={e => e.key === 'Enter' && handleSubmit()}
                                            placeholder="••••••••"
                                            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                                        />
                                    </div>
                                )}

                                {mode === 'register' && (
                                    <RulesAgree id="home-agree-rules" checked={agreeRules} onChange={setAgreeRules} />
                                )}

                                <ErrorLine message={error} className="home-error" as="div" />
                                {info && <div className="home-info">{info}</div>}

                                <button
                                    className="home-btn home-btn-gold home-btn-wide"
                                    onClick={handleSubmit}
                                    disabled={loading}
                                >
                                    {loading ? 'Please wait' : mode === 'login' ? 'Enter Talaran' : mode === 'register' ? 'Create character' : 'Send reset link'}
                                </button>

                                {mode === 'login' && (
                                    <p className="home-ledger-foot">
                                        <button className="home-linkbtn" onClick={() => { setMode('forgot'); setError(''); setInfo('') }}>
                                            Forgot your password?
                                        </button>
                                    </p>
                                )}

                                {mode === 'forgot' && (
                                    <p className="home-ledger-foot">
                                        <button className="home-linkbtn" onClick={() => { setMode('login'); setError(''); setInfo('') }}>
                                            Back to login
                                        </button>
                                    </p>
                                )}

                            </div>
                        </div>
                        )}
                    </div>
                </div>
            </section>

            {/* ── Tally strip ─────────────────────────────────── */}
            <div className="home-tally">
                <div className="home-tally-in">
                    <div className="home-tally-item">
                        <span className="home-tally-n">{playerStats.totalPlayers}</span>
                        <span className="home-tally-l">Adventurers</span>
                    </div>
                    <div className="home-tally-item">
                        <span className="home-tally-n live">{playerStats.onlinePlayers}</span>
                        <span className="home-tally-l">Online now</span>
                    </div>
                    <div className="home-tally-item">
                        <span className="home-tally-n">{trades.length}</span>
                        <span className="home-tally-l">Skills</span>
                    </div>
                    <a
                        className="home-tally-discord"
                        href={DISCORD_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.07.07 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.08.08 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057c.002.022.015.043.03.053a19.9 19.9 0 0 0 5.993 3.03.08.08 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.08.08 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.06.06 0 0 0-.031-.03z" />
                        </svg>
                        Discord
                    </a>
                </div>
            </div>

            {/* ── The island (screenshots) ────────────────────── */}
            {shots.length > 0 && (
                <section className="home-band">
                    <div className="home-wrap">
                        <div className="home-sec-head">
                            <span className="home-sec-title">Our World</span>
                            <span className="home-sec-rule" />
                            <Link to="/manual" className="home-sec-more">See the map</Link>
                        </div>

                        <div className="home-casement">
                            <div className="home-frame">
                                <span className="home-nail tl" /><span className="home-nail tr" />
                                <span className="home-nail bl" /><span className="home-nail br" />
                                <button
                                    className="home-pane"
                                    onClick={() => setZoom(true)}
                                    aria-label={`Enlarge screenshot: ${shots[slide]?.caption ?? ''}`}
                                >
                                    {shots.map((s, i) => (
                                        <img
                                            key={s.src}
                                            className={`home-slide ${i === slide ? 'on' : ''}`}
                                            src={s.src}
                                            alt={s.caption}
                                            loading={i === 0 ? 'eager' : 'lazy'}
                                            onError={() => dropShot(s.src)}
                                        />
                                    ))}
                                    <span className="home-glass" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                                            strokeWidth="2" strokeLinecap="round">
                                            <circle cx="10.5" cy="10.5" r="6.5" />
                                            <path d="M15.4 15.4 21 21M10.5 7.8v5.4M7.8 10.5h5.4" />
                                        </svg>
                                    </span>
                                </button>
                            </div>
                            <div className="home-plate">
                                <span className="home-plate-cap">{shots[slide]?.caption}</span>
                                {shots.length > 1 && (
                                    <div className="home-dots">
                                        {shots.map((s, i) => (
                                            <button
                                                key={s.src}
                                                className={`home-dot ${i === slide ? 'on' : ''}`}
                                                onClick={() => setSlide(i)}
                                                aria-label={`View ${s.caption}`}
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </section>
            )}

            {/* ── Lightbox ────────────────────────────────────── */}
            {zoom && shots[slide] && (
                <div
                    className="home-lightbox"
                    role="dialog"
                    aria-modal="true"
                    aria-label={shots[slide].caption}
                    onClick={() => setZoom(false)}
                >
                    <button
                        className="home-lb-close"
                        onClick={() => setZoom(false)}
                        aria-label="Close"
                    >×</button>

                    {shots.length > 1 && (
                        <button
                            className="home-lb-arrow prev"
                            onClick={e => { e.stopPropagation(); setSlide(s => (s - 1 + shots.length) % shots.length) }}
                            aria-label="Previous screenshot"
                        >‹</button>
                    )}

                    {/* Stops the backdrop handler from firing on the image itself. */}
                    <figure className="home-lb-figure" onClick={e => e.stopPropagation()}>
                        <img src={shots[slide].src} alt={shots[slide].caption} />
                        <figcaption>
                            {shots[slide].caption}
                            <span>{slide + 1} of {shots.length}</span>
                        </figcaption>
                    </figure>

                    {shots.length > 1 && (
                        <button
                            className="home-lb-arrow next"
                            onClick={e => { e.stopPropagation(); setSlide(s => (s + 1) % shots.length) }}
                            aria-label="Next screenshot"
                        >›</button>
                    )}
                </div>
            )}

            {/* ── Trades ──────────────────────────────────────── */}
            <section className="home-band home-band-alt">
                <div className="home-wrap">
                    <div className="home-sec-head">
                        <span className="home-sec-title">{NUMBER_WORDS[trades.length] ?? trades.length} skills, available now</span>
                        <span className="home-sec-rule" />
                    </div>
                    <div className="home-trades">
                        {trades.map(name => (
                            <div className="home-trade" key={name}>
                                <img
                                    src={`/images/skills/${name}Skill.png`}
                                    alt=""
                                    loading="lazy"
                                    onError={e => { e.currentTarget.style.visibility = 'hidden' }}
                                />
                                <span>{name}</span>
                            </div>
                        ))}
                    </div>
                    <p className="home-trades-note">
                        Every one of these is live, and most of them feed another. The hunter draws a bow
                        the carpenter made, and the cook bakes with the farmer's flour.
                    </p>
                </div>
            </section>

            {/* ── News ────────────────────────────────────────── */}
            {news.length > 0 && (
                <section className="home-band">
                    <div className="home-wrap">
                        <div className="home-sec-head">
                            <span className="home-sec-title">From the Creator</span>
                            <span className="home-sec-rule" />
                            <Link to="/news" className="home-sec-more">All updates</Link>
                        </div>

                        <div className="home-news-grid">
                            {latestNews && (
                                <Link to="/news" className="home-news-lead">
                                    <span className="home-news-date">{formatDate(latestNews.published_at)}</span>
                                    <h2>{latestNews.title}</h2>
                                    <p>
                                        {latestNews.body.length > 300
                                            ? latestNews.body.slice(0, 300) + '...'
                                            : latestNews.body}
                                    </p>
                                </Link>
                            )}

                            {olderNews.length > 0 && (
                                <div className="home-news-side">
                                    <p className="home-news-side-h">Earlier</p>
                                    {olderNews.map(post => (
                                        <Link to="/news" key={post.id} className="home-news-item">
                                            <b>{post.title}</b>
                                            <span>{formatDate(post.published_at)}</span>
                                        </Link>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </section>
            )}

            {/* ── Footer ──────────────────────────────────────── */}
            <footer className="home-foot">
                <div className="home-foot-in">
                    <span className="home-foot-brand">Talaran</span>
                    <span>© 2026 · Alpha</span>
                    <span className="home-foot-sep">·</span>
                    <Link to="/rules">Rules</Link>
                    <span className="home-foot-sep">·</span>
                    <Link to="/terms">Terms</Link>
                    <span className="home-foot-sep">·</span>
                    <Link to="/refunds">Refunds</Link>
                    <span className="home-foot-sep">·</span>
                    <Link to="/privacy">Privacy</Link>
                </div>
            </footer>
        </div>
    )
}
