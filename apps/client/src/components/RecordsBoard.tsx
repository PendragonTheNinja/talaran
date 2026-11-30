import { useEffect, useMemo, useState } from 'react'
import { getItemIcon } from '../lib/items'
import { formatGameDate } from '../lib/time'
import './RecordsBoard.css'

/**
 * The hall of records (server GET /api/records, services/records.ts): who was
 * first to each skill milestone, and who first found each item. The Records
 * tab of Highscores, in the game window and on the public page (Nathan,
 * 2026-11-30). Plain fetch, like the highscores: the public page is read by
 * visitors with no login.
 *
 * Milestones show every skill, so an unclaimed one reads "Open": on a fresh
 * server most of the board is there for the taking.
 */

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000'
const LEVELS = [25, 50, 75, 100]

interface Records {
    milestones: { skill: string; level: number; player: string; at: string }[]
    items: { item: string; player: string; source: string | null; at: string }[]
}

export default function RecordsBoard() {
    const [records, setRecords] = useState<Records | null>(null)
    const [skills, setSkills] = useState<string[]>([])
    const [failed, setFailed] = useState(false)
    const [filter, setFilter] = useState('')

    useEffect(() => {
        let live = true
        Promise.all([
            fetch(`${API_URL}/api/records`).then(r => (r.ok ? r.json() : Promise.reject(r.status))),
            fetch(`${API_URL}/api/highscores/skills`).then(r => (r.ok ? r.json() : [])).catch(() => []),
        ]).then(([rec, sk]) => {
            if (!live) return
            setRecords(rec)
            setSkills((Array.isArray(sk) ? sk : sk.skills ?? []).map((s: { name: string }) => s.name))
        }).catch(() => { if (live) setFailed(true) })
        return () => { live = false }
    }, [])

    const byMilestone = useMemo(() => {
        const m = new Map<string, { player: string; at: string }>()
        for (const r of records?.milestones ?? []) m.set(`${r.skill}|${r.level}`, r)
        return m
    }, [records])

    // Every skill on the highscores, plus any skill a record names that the
    // list does not (so nothing claimed is ever hidden).
    const skillRows = useMemo(() => {
        const names = [...skills]
        for (const r of records?.milestones ?? []) if (!names.includes(r.skill)) names.push(r.skill)
        return names
    }, [skills, records])

    const items = useMemo(() => {
        const q = filter.trim().toLowerCase()
        const all = records?.items ?? []
        return q ? all.filter(i => i.item.toLowerCase().includes(q) || i.player.toLowerCase().includes(q)) : all
    }, [records, filter])

    if (failed) return <p className="records-empty">The records could not be read just now.</p>
    if (!records) return <p className="records-empty">Loading...</p>

    return (
        <div className="records-board">
            <section>
                <h4 className="records-heading">First to the milestones</h4>
                <p className="records-hint">The first player to reach each level in each skill. "Open" is still to be claimed.</p>
                <div className="records-scroll">
                    <table className="records-table">
                        <thead>
                            <tr>
                                <th>Skill</th>
                                {LEVELS.map(l => <th key={l} className="records-num">{l}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {skillRows.map(skill => (
                                <tr key={skill}>
                                    <td className="records-skill">{skill}</td>
                                    {LEVELS.map(l => {
                                        const r = byMilestone.get(`${skill}|${l}`)
                                        return (
                                            <td key={l} className="records-num">
                                                {r
                                                    ? <span className="gold-text" title={formatGameDate(new Date(r.at))}>{r.player}</span>
                                                    : <span className="records-open">Open</span>}
                                            </td>
                                        )
                                    })}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>

            <section>
                <h4 className="records-heading">First finds</h4>
                <p className="records-hint">The first player to find each item, newest first.</p>
                <input
                    className="records-filter"
                    type="search"
                    placeholder="Filter by item or player"
                    value={filter}
                    onChange={e => setFilter(e.target.value)}
                />
                {items.length === 0 ? (
                    <p className="records-empty">{records.items.length ? 'Nothing matches.' : 'Nothing has been found yet.'}</p>
                ) : (
                    <ul className="records-finds">
                        {items.map(i => (
                            <li key={`${i.item}|${i.at}`} className="records-find">
                                <img
                                    className="records-find-icon"
                                    src={getItemIcon(i.item)}
                                    alt=""
                                    onError={e => { e.currentTarget.style.visibility = 'hidden' }}
                                />
                                <span className="records-find-item">{i.item}</span>
                                <span className={i.player === 'Someone' ? 'records-find-player muted-text' : 'records-find-player gold-text'}>{i.player}</span>
                                <span className="records-find-date tabular-num">{formatGameDate(new Date(i.at))}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    )
}
