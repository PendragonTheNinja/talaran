import { useEffect, useState } from 'react'
import { useSessionXp, resetSessionXp, paceOf } from '../lib/sessionXp'
import { askConfirm } from '../lib/confirm'

/**
 * The log panel's Session tab (lib/sessionXp.ts): each skill's XP since this
 * page opened, its pace an hour, and the next level at that pace. The skill
 * worked most recently is first.
 */

function span(ms: number): string {
    const m = Math.max(1, Math.round(ms / 60_000))
    if (m < 60) return `${m}m`
    const h = Math.floor(m / 60)
    if (h < 48) return `${h}h ${m % 60}m`
    return `${Math.floor(h / 24)}d ${h % 24}h`
}

export default function SessionXp() {
    const { startedAt, skills } = useSessionXp()
    // Paces move with the clock, not only with XP.
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), 30_000)
        return () => clearInterval(t)
    }, [])

    const reset = async () => {
        if (await askConfirm('Start the count again from now?', { confirmLabel: 'Reset' })) resetSessionXp()
    }

    const total = skills.reduce((n, s) => n + s.gained, 0)

    return (
        <div className="session-xp">
            <div className="session-xp-head">
                <span className="muted-text">
                    Since {new Date(startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {span(now - startedAt)}
                    {total > 0 && <> · <span className="num">{total.toLocaleString()}</span> XP</>}
                </span>
                <button className="session-xp-reset" onClick={reset}>Reset</button>
            </div>
            {skills.length === 0 && (
                <p className="muted-text session-xp-empty">Nothing earned yet this session. XP shows here as it comes in.</p>
            )}
            {skills.map(s => {
                const pace = paceOf(s, now)
                const eta = pace && s.toNext > 0 ? (s.toNext / pace) * 3_600_000 : null
                return (
                    <div key={s.skill} className="session-xp-row">
                        <img className="session-xp-icon" alt="" src={`/images/skills/${s.skill.replace(/ /g, '_')}Skill.png`}
                            onError={e => { e.currentTarget.style.visibility = 'hidden' }} />
                        <div className="session-xp-skill">
                            <span className="session-xp-name">{s.skill} <span className="muted-text">Lv {s.level}{s.levelsGained > 0 ? ` (+${s.levelsGained})` : ''}</span></span>
                            <span className="muted-text session-xp-sub">
                                {pace ? <><span className="num">{Math.round(pace).toLocaleString()}</span> XP an hour</> : 'Pace after five minutes'}
                                {eta !== null && <> · next level in {span(eta)}</>}
                            </span>
                        </div>
                        <span className="session-xp-gained num">+{s.gained.toLocaleString()}</span>
                    </div>
                )
            })}
        </div>
    )
}
