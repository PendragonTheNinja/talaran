import { useState } from 'react'
import { createPortal } from 'react-dom'
import { apiFetch } from '../lib/api'
import { backdropClose } from '../lib/backdrop'
import './TravelTo.css'

/**
 * "Travel to…" (server routes/travel.ts /routes and /route; Nathan,
 * 2026-12-03): the Island Map's List button (IslandMap.tsx), never on the
 * minimap, where it shrank the picture and moved its exits off their roads
 * (Nathan, 2026-12-04). Every place on the island a road reaches, its way and its time
 * at the player's speed. Mounted, any of them; on foot, as many roads as
 * Wayfaring allows, the rest shown with the reason. Each road is still
 * travelled in full; the minimap's own exits still take one road.
 */

interface Place {
    id: number
    name: string
    roads: number
    via: string[]
    seconds: number
    allowed: boolean
    reason: string | null
}

interface Routes { from: string | null; mounted: boolean; maxRoads: number | null; places: Place[] }

function fmt(s: number): string {
    const m = Math.floor(s / 60), sec = Math.round(s % 60)
    if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`
    return m ? `${m}m ${sec}s` : `${sec}s`
}

export default function TravelTo({ onRoute, className = 'travel-to-btn', label = 'Travel to…' }: { onRoute: (toLocationId: number) => void; className?: string; label?: string }) {
    const [open, setOpen] = useState(false)
    const [data, setData] = useState<Routes | null>(null)
    const [error, setError] = useState<string | null>(null)

    const show = () => {
        setOpen(true); setData(null); setError(null)
        apiFetch<Routes>('/api/travel/routes').then(setData).catch(e => setError(e instanceof Error ? e.message : 'Could not read the roads.'))
    }
    const go = (p: Place) => {
        setOpen(false)
        onRoute(p.id)
    }

    return (
        <>
            <button className={className} onClick={show} onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>{label}</button>
            {/* At the page's root: inside the map's frame, the frame would take its wheel and drags. */}
            {/* React carries a portal's events up its own tree, to the map's frame,
                which would take the pointer from the list: stopped at the root. */}
            {open && createPortal(
                <div style={{ display: 'contents' }} onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
                <div className="modal-overlay travel-to-overlay" {...backdropClose(() => setOpen(false))}>
                    <div className="travel-to-modal" onClick={e => e.stopPropagation()}>
                        <button className="modal-close-btn" onClick={() => setOpen(false)} aria-label="Close">✕</button>
                        <h3 className="gold-text travel-to-title">Travel to…</h3>
                        {data && (
                            <p className="muted-text travel-to-sub">
                                From {data.from ?? 'here'}. {data.mounted
                                    ? 'Mounted, you can ride anywhere on the island.'
                                    : `On foot, you can take ${data.maxRoads} road${data.maxRoads === 1 ? '' : 's'} at a stretch.`}
                            </p>
                        )}
                        {error && <p className="travel-to-error">{error}</p>}
                        {!data && !error && <p className="muted-text">Reading the roads…</p>}
                        <div className="travel-to-list">
                            {data?.places.map(p => (
                                <button key={p.id} className={`travel-to-row ${p.allowed ? '' : 'out-of-reach'}`} disabled={!p.allowed} onClick={() => go(p)}>
                                    <span className="travel-to-name">{p.name}</span>
                                    <span className="travel-to-time">{fmt(p.seconds)}</span>
                                    <span className="muted-text travel-to-way">
                                        {p.roads === 1 ? 'One road' : `${p.roads} roads, by way of ${p.via.join(', ')}`}
                                    </span>
                                    {p.reason && <span className="travel-to-reason">{p.reason}</span>}
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
                </div>,
                document.body,
            )}
        </>
    )
}
