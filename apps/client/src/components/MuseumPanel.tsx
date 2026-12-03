import { useState, useEffect, useCallback } from 'react'
import { apiFetch, apiUrl } from '../lib/api'
import { getItemIcon } from '../lib/items'
import { useItemTooltip } from './ItemTooltip'
import ConfirmModal from './ConfirmModal'
import './FarmPanel.css'
import './MuseumPanel.css'
import { backdropClose } from '../lib/backdrop'
import ErrorLine from './ErrorLine'

// An island museum (docs/WORLD-EVENTS-AND-MUSEUMS.md, Part 2). One modal, a tab
// per exhibit, a case per item. A case shows the item's outline until you have
// given yours; the plaque under it names whoever gave one first.
// Until you have given it, a case says nothing else about what it holds: no
// name and no tooltip (Nathan, 2026-10-12). The outline is the only clue, and
// the server cuts it and sends no name with it (services/museumSilhouettes.ts),
// so the page holds nothing to read it from. One you carry lights up so you can
// give it, and the confirmation names it.

interface MuseumCase {
    caseId: number
    /** Only once you have given one or carry one. */
    itemId: number | null
    name: string | null
    /** The outline's address while the case is unfilled. */
    silhouette: string | null
    donated: boolean
    held: number
    firstDonor: string | null
    firstDonatedAt: string | null
    /** You gave the first one. */
    yourFirst: boolean
}

interface Exhibit {
    id: number
    name: string
    description: string | null
    cases: MuseumCase[]
    completedBy: number
}

interface Museum {
    id: number
    name: string
    island: string
    town: string | null
    total: number
    given: number
    firsts: number
    exhibits: Exhibit[]
}

const shortDate = (at: string) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function CaseIcon({ c, hover }: { c: MuseumCase; hover: Record<string, unknown> }) {
    const [failed, setFailed] = useState(false)
    if (failed) return <span className="museum-case-blank" {...hover}>?</span>
    return (
        <img
            className="inventory-item-icon"
            src={c.donated && c.name ? getItemIcon(c.name) : apiUrl(c.silhouette ?? '')}
            alt={c.donated && c.name ? c.name : ''}
            onError={() => setFailed(true)}
            {...hover}
        />
    )
}


export default function MuseumPanel({ museumId, onClose }: { museumId: number; onClose: () => void }) {
    const { hoverProps, tooltipEl } = useItemTooltip()
    const [museum, setMuseum] = useState<Museum | null>(null)
    const [tab, setTab] = useState<number | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    // The Patrons plaque (server services/supporter.ts topPatrons): a brass plate
    // by the door, not one of the exhibits (Nathan, 2026-12-03), so it opens from
    // the header and stands in place of the cases until put away.
    const [plaqueOpen, setPlaqueOpen] = useState(false)
    const [patrons, setPatrons] = useState<{ rank: number; name: string }[] | null>(null)
    useEffect(() => {
        if (!plaqueOpen || patrons) return
        apiFetch<{ patrons: { rank: number; name: string }[] }>('/api/museum/patrons')
            .then(d => setPatrons(d.patrons))
            .catch(() => setPatrons([]))
    }, [plaqueOpen, patrons])
    const [giving, setGiving] = useState<MuseumCase | null>(null)

    const load = useCallback(() => {
        return apiFetch<Museum>(`/api/museum/${museumId}`)
            .then(m => {
                setMuseum(m)
                setTab(t => t ?? m.exhibits[0]?.id ?? null)
            })
            .catch(() => setError('Could not open the museum.'))
    }, [museumId])

    useEffect(() => { load() }, [load])

    const give = async (c: MuseumCase) => {
        setGiving(null)
        setError(null)
        try {
            const r = await apiFetch<{ name: string; first: boolean; museum: string }>('/api/museum/donate', {
                method: 'POST', body: JSON.stringify({ caseId: c.caseId }),
            })
            setNotice(r.first
                ? `You gave the ${r.museum} its first ${r.name}. Your name goes on the plaque.`
                : `You gave your ${r.name} to the ${r.museum}.`)
        } catch (e) {
            setError(e instanceof Error ? e.message : 'That did not work.')
        } finally {
            load()
        }
    }

    const pick = (c: MuseumCase) => {
        setNotice(null)
        if (c.donated) return
        if (c.held < 1) {
            setNotice('You have nothing to put in that case yet.')
            return
        }
        setGiving(c)
    }

    const exhibit = museum?.exhibits.find(e => e.id === tab) ?? null

    return (
        <div className="farm-overlay" {...backdropClose(onClose)}>
            <div className="farm-modal museum-modal" onClick={e => e.stopPropagation()}>
                <div className="farm-header">
                    <h2>{museum?.name ?? 'Museum'}</h2>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {museum && (
                            <button className={`museum-plaque-btn${plaqueOpen ? ' open' : ''}`} onClick={() => { setPlaqueOpen(o => !o); setNotice(null) }}
                                title="The plaque by the door: the ten who have given most to keep Talaran going">
                                Patrons' Plaque
                            </button>
                        )}
                        {museum && (
                            <span className="museum-progress tabular-num">
                                {museum.given} of {museum.total} given
                                {museum.firsts > 0 && <span className="museum-firsts"> · ★ {museum.firsts} first{museum.firsts === 1 ? '' : 's'}</span>}
                            </span>
                        )}
                        <button className="farm-close" onClick={onClose}>✕</button>
                    </div>
                </div>

                {!museum && !error && <p className="farm-empty">Pushing open the doors…</p>}
                <ErrorLine message={error} className="farm-error" />
                <ErrorLine message={notice} className="farm-note museum-notice" />

                {museum && !plaqueOpen && (
                    <div className="farm-tabs museum-tabs">
                        {museum.exhibits.map(e => {
                            const done = e.cases.filter(c => c.donated).length
                            return (
                                <button key={e.id} className={`farm-tab ${tab === e.id ? 'active' : ''}`} onClick={() => { setTab(e.id); setNotice(null) }}>
                                    {e.name} <span className="tabular-num">{done}/{e.cases.length}</span>
                                </button>
                            )
                        })}
                    </div>
                )}

                {plaqueOpen && (
                    <div className="museum-plaque-view">
                        <p className="farm-build-lead">
                            A brass plaque by the door, polished more often than the cases. It names the ten who have given most to keep Talaran going.
                        </p>
                        <div className="patrons-plaque">
                            <p className="patrons-plaque-title">Patrons of Talaran</p>
                            {!patrons ? <p className="patrons-plaque-empty">Reading the plaque…</p>
                                : patrons.length === 0 ? <p className="patrons-plaque-empty">The plaque is still bare.</p>
                                : (
                                    <ol className="patrons-plaque-names">
                                        {patrons.map(p => (
                                            <li key={p.rank}><span className="patrons-plaque-rank tabular-num">{p.rank}</span>{p.name}</li>
                                        ))}
                                    </ol>
                                )}
                        </div>
                        <button className="museum-plaque-back" onClick={() => setPlaqueOpen(false)}>Back to the exhibits</button>
                    </div>
                )}

                {!plaqueOpen && exhibit && (
                    <>
                        {exhibit.description && <p className="farm-build-lead">{exhibit.description}</p>}
                        <p className="farm-note">
                            {exhibit.completedBy === 0
                                ? 'No islander has filled this exhibit yet.'
                                : `${exhibit.completedBy} islander${exhibit.completedBy === 1 ? ' has' : 's have'} filled this exhibit.`}
                        </p>
                        <div className="museum-grid">
                            {exhibit.cases.map(c => (
                                <div key={c.caseId} className={`museum-case ${c.donated ? 'given' : c.held > 0 ? 'can-give' : ''} ${c.yourFirst ? 'your-first' : ''}`}>
                                    <button className="inventory-slot occupied museum-slot" onClick={() => pick(c)}>
                                        <CaseIcon c={c} hover={c.donated ? hoverProps({ name: c.name ?? '' }, 'Given') : {}} />
                                        {!c.donated && c.held > 0 && <span className="museum-held tabular-num">{c.held}</span>}
                                    </button>
                                    <span className="museum-case-name">{c.donated ? c.name : '?'}</span>
                                    <span className="museum-plaque">
                                        {c.yourFirst
                                            ? <span className="museum-your-first">★ You gave the first, {shortDate(c.firstDonatedAt!)}</span>
                                            : c.firstDonor
                                                ? <>First given by <strong>{c.firstDonor}</strong>, {shortDate(c.firstDonatedAt!)}</>
                                                : 'Nobody has given one yet'}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </>
                )}
            </div>

            {giving && (
                <ConfirmModal
                    message={`Give one ${giving.name ?? 'of these'} to the ${museum?.name ?? 'museum'}? It stays in the case for good.`}
                    confirmLabel="Give It"
                    onConfirm={() => give(giving)}
                    onCancel={() => setGiving(null)}
                />
            )}
            {tooltipEl}
        </div>
    )
}
