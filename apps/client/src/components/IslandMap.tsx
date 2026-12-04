import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import ZoomableMap from './ZoomableMap'
import './IslandMap.css'
import TravelTo from './TravelTo'
import { MAP_PINS_EVENT, mapPinsOn } from '../lib/mapPins'

/**
 * The island's map with a pin at every place a road reaches (Nathan,
 * 2026-12-03; positions are locations.map_pin_x/y, read off the crosses the
 * maps paint). Tap a pin and the journey there is shown: its way, its time at
 * the player's speed, and Go, or why it is out of reach. The same list and the
 * same journey as "Travel to…" under the minimap (TravelTo.tsx; server
 * routes/travel.ts /routes and /route).
 */

interface Place {
    id: number
    name: string
    roads: number
    via: string[]
    seconds: number
    pin: { x: number; y: number } | null
    allowed: boolean
    reason: string | null
}

interface Routes { here: { x: number; y: number } | null; from: string | null; places: Place[] }

function fmt(s: number): string {
    const m = Math.floor(s / 60), sec = Math.round(s % 60)
    if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`
    return m ? `${m}m ${sec}s` : `${sec}s`
}

export default function IslandMap({ src, alt, onRoute, locationId }: {
    src: string
    alt: string
    /** Set off for a place; without it the pins are not drawn. */
    onRoute?: (toLocationId: number) => void
    /** Where the player stands: the pins are read again when it changes. */
    locationId?: number | null
}) {
    const [routes, setRoutes] = useState<Routes | null>(null)
    const [picked, setPicked] = useState<Place | null>(null)
    // Settings > Game Options, this device only (lib/mapPins.ts).
    const [pinsOn, setPinsOn] = useState(mapPinsOn)
    useEffect(() => {
        const onChange = (e: Event) => { setPinsOn((e as CustomEvent<boolean>).detail); setPicked(null) }
        window.addEventListener(MAP_PINS_EVENT, onChange)
        return () => window.removeEventListener(MAP_PINS_EVENT, onChange)
    }, [])

    // Whether the pins are wanted, not the function: a parent makes a new one every render.
    const wanted = !!onRoute
    useEffect(() => {
        if (!wanted) return
        let live = true
        apiFetch<Routes>('/api/travel/routes').then(d => { if (live) { setRoutes(d); setPicked(null) } }).catch(() => { /* a map with no pins */ })
        return () => { live = false }
    }, [wanted, locationId])

    const stop = (e: React.PointerEvent | React.MouseEvent) => e.stopPropagation()

    const pins = routes && onRoute && pinsOn ? (scale: number) => (
        <>
            {routes.here && (
                <span className="map-pin here" style={{ left: `${routes.here.x}%`, top: `${routes.here.y}%`, transform: `translate(-50%, -50%) scale(${1 / scale})` }}
                    aria-label={`You are at ${routes.from ?? 'this place'}`} />
            )}
            {routes.places.filter(p => p.pin).map(p => (
                <button
                    key={p.id}
                    type="button"
                    className={`map-pin ${p.allowed ? '' : 'out-of-reach'} ${picked?.id === p.id ? 'picked' : ''}`}
                    style={{ left: `${p.pin!.x}%`, top: `${p.pin!.y}%`, transform: `translate(-50%, -50%) scale(${1 / scale})` }}
                    aria-label={p.name}
                    onPointerDown={stop}
                    onDoubleClick={stop}
                    onClick={() => setPicked(p)}
                />
            ))}
        </>
    ) : undefined

    return (
        <ZoomableMap src={src} alt={alt} pins={pins}>
            {/* The same places as a list, for those who would rather read than look (TravelTo.tsx). */}
            {onRoute && routes && routes.places.length > 0 && !picked && <TravelTo onRoute={onRoute} className="map-list-btn" label="List" />}
            {picked && onRoute && (
                <div className="map-pin-card" onPointerDown={stop} onDoubleClick={stop}>
                    <button className="map-pin-card-x" onClick={() => setPicked(null)} aria-label="Close">×</button>
                    <strong className="map-pin-card-name">{picked.name}</strong>
                    <span className="map-pin-card-way">
                        {picked.roads === 1 ? 'One road' : `${picked.roads} roads, by way of ${picked.via.join(', ')}`} · {fmt(picked.seconds)}
                    </span>
                    {picked.allowed
                        ? <button className="btn btn-gold map-pin-go" onClick={() => { const id = picked.id; setPicked(null); onRoute(id) }}>Go</button>
                        : <span className="map-pin-card-reason">{picked.reason}</span>}
                </div>
            )}
        </ZoomableMap>
    )
}
