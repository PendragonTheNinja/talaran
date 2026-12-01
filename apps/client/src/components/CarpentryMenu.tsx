import { useState } from 'react'
import { getItemIcon } from '../lib/items'
import RecipeList from './RecipeList'
import './SmithingMenu.css'
import { backdropClose } from '../lib/backdrop'
import { RackTab, type StationRack } from './WorkstationPanel'

interface CarpentryMenuProps {
    onClose: () => void
    onStartSawing: (sawKey: string) => void
    onStartRecipe: (recipeId: number, batches: number | null) => void
    playerCarpentryLevel: number
    stationActive?: boolean
    /** Why sawing will run at the public bench, when you have a workshop of your own here. */
    sawNote?: string | null
    /** Your own workshop's tool rack, once Geossica's lesson is done: a tab here. */
    rack?: StationRack | null
    initialTab?: 'saw' | 'woodwork' | 'rack'
}

const WOODS = [
    { type: 'lanai', planks: 'Lanai Planks', level: 1 },
    { type: 'hatch', planks: 'Hatch Planks', level: 25 },
    { type: 'bearn', planks: 'Bearn Planks', level: 50 },
    { type: 'mirrith', planks: 'Mirrith Planks', level: 75 },
    { type: 'craxial', planks: 'Craxial Planks', level: 100 },
]

const QUALITIES = [
    { key: 'poor', label: 'Poor', yield: 1 },
    { key: 'fine', label: 'Fine', yield: 2 },
    { key: 'excellent', label: 'Excellent', yield: 3 },
]

export default function CarpentryMenu({ onClose, onStartSawing, onStartRecipe, playerCarpentryLevel, stationActive = true, sawNote, rack, initialTab }: CarpentryMenuProps) {
    const [tab, setTab] = useState<'saw' | 'woodwork' | 'rack'>(initialTab === 'rack' && !rack ? 'saw' : (initialTab ?? 'saw'))

    return (
        <div className="modal-overlay" {...backdropClose(onClose)}>
            <div className="smithing-menu-modal" onClick={e => e.stopPropagation()}>
                <div className="smithing-menu-header">
                    <h3 className="gold-text">Carpentry Workshop</h3>
                    <button className="modal-close-btn" onClick={onClose}>✕</button>
                </div>

                <div className="smithing-categories">
                    <button className={`smithing-category-btn ${tab === 'saw' ? 'active' : ''}`} onClick={() => setTab('saw')}>Saw Planks</button>
                    <button className={`smithing-category-btn ${tab === 'woodwork' ? 'active' : ''}`} onClick={() => setTab('woodwork')}>Woodworking</button>
                    {rack && <button className={`smithing-category-btn ${tab === 'rack' ? 'active' : ''}`} onClick={() => setTab('rack')}>Tool Rack</button>}
                </div>

                {tab === 'rack' && rack && <RackTab rack={rack} onClose={onClose} />}

                {tab === 'saw' && sawNote && <p className="station-broken-notice">{sawNote}</p>}
                {tab === 'saw' && (
                    <div className="smithing-recipe-grid">
                        {WOODS.map(w => {
                            const locked = playerCarpentryLevel < w.level
                            return (
                                <div key={w.type} className={`smithing-recipe-card ${locked ? 'locked' : ''}`}>
                                    <div className="smithing-recipe-image">
                                        <img src={getItemIcon(w.planks)} alt={w.planks}
                                            onError={(e) => { e.currentTarget.style.display = 'none' }} />
                                        <span className="smithing-recipe-name">{w.planks}</span>
                                    </div>
                                    {locked ? (
                                        <div className="smithing-locked-label">Level {w.level}</div>
                                    ) : (
                                        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '6px' }}>
                                            {QUALITIES.map(q => (
                                                <button key={q.key} className="btn" style={{ fontSize: '0.75rem', padding: '2px 6px' }}
                                                    onClick={() => { onStartSawing(`${w.type}_${q.key}`); onClose() }}>
                                                    {q.label} → {q.yield}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )
                        })}
                    </div>
                )}

                {tab === 'woodwork' && (
                    <RecipeList
                        skill="Carpentry"
                        playerLevel={playerCarpentryLevel}
                        stationActive={stationActive}
                        onStartRecipe={(recipeId, batches) => { onStartRecipe(recipeId, batches); onClose() }}
                    />
                )}

            </div>
        </div>
    )
}