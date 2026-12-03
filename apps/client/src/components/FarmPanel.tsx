import { useState, useEffect, useCallback } from 'react'
import { apiFetch } from '../lib/api'
import RecipeList from './RecipeList'
import PropertyStorage from './PropertyStorage'
import ShareHomestead from './ShareHomestead'
import AnimalsTab from './AnimalsTab'
import ConfirmModal from './ConfirmModal'
import HireSection from './HireSection'
import { listWords } from '../lib/listWords'
import { getItemIcon } from '../lib/items'
import './FarmPanel.css'
import ErrorLine from './ErrorLine'

interface CropDef {
    id: number; name: string; seedItem: string; produceItem: string
    plantLevel: number; growSeconds: number; yieldPerSeed: number
    seedReturnTenths?: number
    cropType: string; isPerennial: boolean; unlocked: boolean; seedsHeld: number
    /** XP per seed at this player's level, from the harvest's own maths. */
    xpPerSeed?: number | null
    /** A perennial's per-seed XP once established. */
    regrowthXpPerSeed?: number | null
    /** How much this crop still teaches, as a percentage. Under 100 once outgrown. */
    teachesPercent?: number | null
}
interface Plot {
    id: number; slotIndex: number; state: string; soilState: string
    /** Percent of a crop's XP this field teaches, by its place (server lib/holdingShare.ts). */
    xpShare?: number
    /** seedItem and produceItem are the item names the card draws (server services/farming.ts). */
    crop: { id: number; name: string; isPerennial: boolean; seedItem?: string; produceItem?: string
        /** Grain or flax: a scythe brings it in quicker and larger. */
        scythed?: boolean } | null
    seedCount: number; readyAt: string | null; secondsRemaining: number | null
    yieldModifier?: number; restingSecondsToNextStep?: number | null; tended?: boolean
}
interface TierOffer {
    tier: number; storageSlots: number; carpentryReq: number; carpentryOk: boolean
    cost: { itemName: string; qty: number }[]
    canAfford: boolean; missing: { itemName: string; need: number; have: number }[]
    seconds: number
}

/** What is in the ground, drawn: one seed for each sown while it grows, one of
 *  the crop for each once it is ready (Nathan, 2026-12-01). */
// A field holds at most 10 seeds (server PLOT_CAPACITY), drawn as two rows of
// five so a count reads at a glance; anything past that shows as +N.
const FIELD_ICONS_MAX = 10
function FieldContents({ item, count }: { item?: string; count: number }) {
    if (!item || count < 1) return null
    const shown = Math.min(count, FIELD_ICONS_MAX)
    return (
        <div className="farm-field-contents" aria-label={`${count} ${item}`}>
            {Array.from({ length: shown }, (_, i) => (
                <img key={i} src={getItemIcon(item)} alt="" draggable={false}
                    onError={e => { e.currentTarget.style.visibility = 'hidden' }} />
            ))}
            {count > shown && <span className="farm-field-more">+{count - shown}</span>}
        </div>
    )
}

/** What a build or upgrade needs, held against what is in the pack. */
function CostRows({ offer }: { offer: TierOffer }) {
    return (
        <div className="farm-cost">
            <div className={`farm-cost-row ${offer.carpentryOk ? 'ok' : 'short'}`}>
                <span>Carpentry</span>
                <span>{offer.carpentryReq}</span>
            </div>
            {offer.cost.map(c => {
                const miss = offer.missing.find(m => m.itemName === c.itemName)
                const have = miss ? miss.have : c.qty
                return (
                    <div key={c.itemName} className={`farm-cost-row ${miss ? 'short' : 'ok'}`}>
                        <span>{c.itemName}</span>
                        <span>{have.toLocaleString()} / {c.qty.toLocaleString()}</span>
                    </div>
                )
            })}
        </div>
    )
}

/** The player's fields on their other homesteads, counted ahead of or behind this one's (server lib/holdingShare.ts). */
interface FieldOrder { ahead: { island: string; fields: number }[]; behind: { island: string; fields: number }[] }

/** "12 fields on Taiar Island", or several joined: "4 fields on Antura and 12 on Taiar Island". */
function fieldsWords(list: { island: string; fields: number }[]): string {
    return listWords(list.map((g, i) => `${g.fields}${i === 0 ? ` field${g.fields === 1 ? '' : 's'}` : ''} on ${g.island}`))
}
const fieldCount = (list: { fields: number }[]) => list.reduce((n, g) => n + g.fields, 0)

interface FarmState {
    hasFarmstead: boolean; atNovita: boolean; farmingLevel: number; hasHoe: boolean
    /** A scythe in hand: a grain or flax harvest comes in quicker and larger (server services/farming.ts). */
    hasScythe?: boolean
    /** The crops a scythe cuts, by name (server services/farming.ts). */
    scytheCrops?: string[]
    /** Fields count highest-tier island first for the experience share, across every homestead. */
    fieldOrder?: FieldOrder
    build?: {
        carpentryReq: number; cost: { itemName: string; qty: number }[]
        canAfford: boolean; missing: { itemName: string; need: number; have: number }[]
        plotsGranted: number; plotCapacity: number; seconds: number
    }
    /** The homestead place on this island (Novita on Taiar, Farefield on Antura). */
    homeName?: string | null
    /** Every tier that can be raised outright, tier 1 first. */
    builds?: TierOffer[]
    property?: { id: number; tier: number; plotSlots: number; storageSlots?: number }
    /** The next tier up, when there is one. */
    upgrade?: (TierOffer & { missingTool: string | null }) | null
    plotCapacity?: number
    plots?: Plot[]
    crops: CropDef[]
    /** Every plantable crop is below full teaching. */
    outgrownCrops?: boolean
    plotCap?: number
    plotMax?: number
    nextPlot?: {
        number: number
        cost: { itemName: string; qty: number }[]
        canAfford: boolean
        missing: { itemName: string; need: number; have: number }[]
        seconds: number
    } | null
    timers?: { till: number; sowPerSeed: number; harvestPerSeed: number; buildPlot: number; manure: number }
    /** Fields needed before harvest-all unlocks. From the server, never hard-coded here. */
    harvestAllMinPlots?: number
    manure?: { held: number; cost: number }
    tend?: { hasBucket: boolean; plots: number; secondsPerPlot: number; speedup: number }
}

function fmtDuration(s: number): string {
    if (s <= 0) return 'ready'
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
    if (h > 0) return `${h}h ${m}m`
    if (m > 0) return `${m}m ${sec}s`
    return `${sec}s`
}

const SOIL_LABEL: Record<string, string> = { rich: 'Rich soil', normal: 'Normal soil', depleted: 'Depleted soil' }

interface FarmPanelProps {
    onClose: () => void
    onActionStarted: (timerSeconds: number, kind: string, family?: 'farming' | 'husbandry') => void
    onStartRecipe: (recipeId: number, batches: number | null) => void
    storeMode: boolean
    onToggleStoreMode: () => void
    storeAmount: number
    onStoreAmountChange: (n: number) => void
    storeRefresh?: number
    /** Opens the manual at the Farming page. Optional so the panel still works standalone. */
    /** Opens the manual at the page matching whatever tab is showing. */
    onHelp?: (section: string, slug: string) => void
}

type FarmTab = 'storage' | 'fields' | 'animals' | 'processing'
const FARM_TABS: FarmTab[] = ['storage', 'fields', 'animals', 'processing']
const FARM_TAB_KEY = 'talaran-farm-tab'

/** What a scythe is for, by name while the list is short (Wild Grain, Barley, and Flax). */
function scytheWords(crops: string[] | undefined): string {
    if (!crops?.length || crops.length > 4) return 'grain crops and flax'
    return listWords(crops)
}

export default function FarmPanel({ onClose, onActionStarted, onStartRecipe, storeMode, onToggleStoreMode, storeAmount, onStoreAmountChange, storeRefresh, onHelp }: FarmPanelProps) {
    const [data, setData] = useState<FarmState | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const [sow, setSow] = useState<Record<number, { cropId: number; count: number }>>({})
    // Sow All's one choice for every field (Nathan, 2026-12-03).
    const [sowAll, setSowAll] = useState<{ cropId: number; count: number } | null>(null)
    // Opens on the tab last used (forum, 2026-11-14: tending animals is several
    // trips into the panel, and each one opened on Storage). Kept on this device.
    const [tab, setTabState] = useState<FarmTab>(() => {
        try {
            const saved = localStorage.getItem(FARM_TAB_KEY)
            return FARM_TABS.includes(saved as FarmTab) ? saved as FarmTab : 'storage'
        } catch { return 'storage' }
    })
    const setTab = (next: FarmTab) => {
        setTabState(next)
        try { localStorage.setItem(FARM_TAB_KEY, next) } catch { /* private mode: this visit only */ }
    }
    // Processing holds two trades now: crops on the Farming side, dairy on the
    // Husbandry side. Farming is the default since it is the older, larger list.
    const [processingSkill, setProcessingSkill] = useState<'Farming' | 'Husbandry'>('Farming')
    // Uprooting destroys a crop with nothing refunded, so it asks first.
    const [confirmUproot, setConfirmUproot] = useState<any>(null)

    // The help button follows the tab: a player asking "what is this?" means the
    // thing in front of them, not whichever page the panel was first written for.
    const helpTarget = (() => {
        if (tab === 'storage') return { section: 'systems', slug: 'the-homestead', label: 'the Homestead' }
        if (tab === 'animals') return { section: 'skills', slug: 'husbandry', label: 'Husbandry' }
        if (tab === 'processing') {
            return processingSkill === 'Husbandry'
                ? { section: 'skills', slug: 'husbandry', label: 'Husbandry' }
                : { section: 'skills', slug: 'farming', label: 'Farming' }
        }
        return { section: 'skills', slug: 'farming', label: 'Farming' }
    })()

    const [husbandryLevel, setHusbandryLevel] = useState<number | null>(null)
    useEffect(() => {
        // peek: only the level is wanted here, so growing up is left to be
        // paid where the Animals tab can say so.
        apiFetch<{ husbandryLevel: number }>('/api/husbandry/state?peek=1')
            .then(d => setHusbandryLevel(d.husbandryLevel)).catch(() => setHusbandryLevel(1))
    }, [])

    const load = useCallback(() => {
        return apiFetch<FarmState>('/api/farming/state')
            .then(setData).catch(() => setError('Could not load your farm.')).finally(() => setLoading(false))
    }, [])
    useEffect(() => { load() }, [load])
    // Refresh countdowns once a minute.
    useEffect(() => { const t = setInterval(load, 60000); return () => clearInterval(t) }, [load])

    async function act(path: string, body?: any) {
        setBusy(true); setError('')
        try {
            const res = await apiFetch<{ timerSeconds: number }>(path, {
                method: 'POST', body: body ? JSON.stringify(body) : undefined,
            })
            const kind = (path.split('/').pop() || 'till').replace('-', '_')
            onActionStarted(res.timerSeconds, kind)   // hands off to the game view timer
        } catch (e: any) {
            // 423 = a bot check is due. The server has already emitted
            // bot_check_required, so GameView's overlay is about to appear on top
            // of this panel — showing a red error underneath it just reads as a
            // failure the player has to go and fix somewhere else.
            if (e?.status !== 423) setError(e.message || 'That did not work.')
            setBusy(false)
        }
    }

    const unlockedCrops = data?.crops.filter(c => c.unlocked) ?? []

    return (
        <div
            className={`farm-overlay ${storeMode ? 'store-open' : ''}`}
            onClick={() => { if (!storeMode) onClose() }}
        >
            <div className="farm-modal" onClick={e => e.stopPropagation()}>
                <div className="farm-header">
                    <h2>Homestead</h2>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {onHelp && (
                            <button className="manual-help-btn"
                                onClick={() => onHelp(helpTarget.section, helpTarget.slug)}
                                title={`Read about ${helpTarget.label}`}>
                                ?
                            </button>
                        )}
                        <button className="farm-close" onClick={onClose}>✕</button>
                    </div>
                </div>

                {!loading && data?.hasFarmstead && (
                    <div className="farm-tabs">
                        <button className={`farm-tab ${tab === 'storage' ? 'active' : ''}`} onClick={() => setTab('storage')}>Storage</button>
                        <button className={`farm-tab ${tab === 'fields' ? 'active' : ''}`} onClick={() => setTab('fields')}>Fields</button>
                        <button className={`farm-tab ${tab === 'animals' ? 'active' : ''}`} onClick={() => setTab('animals')}>Animals</button>
                        <button className={`farm-tab ${tab === 'processing' ? 'active' : ''}`} onClick={() => setTab('processing')}>Processing</button>
                    </div>
                )}

                {loading && <p className="farm-empty">Walking the fields…</p>}
                <ErrorLine message={error} className="farm-error" />

                {/* ── Build offer ─────────────────────────────── */}
                {!loading && data && !data.hasFarmstead && data.build && (
                    <div className="farm-build">
                        <p className="farm-build-lead">
                            You have no farmstead here. Raising one is the work of a season: timber, dressed stone, and nails.<br></br>Come back with those, a mallet, and a saw.
                        </p>
                        {(data.builds ?? []).map(b => (
                            <div key={b.tier} className="farm-tier-offer">
                                <p className="farm-build-grants">
                                    {b.tier === 1 ? 'A farmstead' : `A tier ${b.tier} farmstead`}: storage for {b.storageSlots} kinds of thing · {data.build!.plotsGranted} field to begin, {data.build!.plotCapacity} seeds each · {fmtDuration(b.seconds)}
                                </p>
                                <CostRows offer={b} />
                                <button
                                    className="farm-btn primary"
                                    disabled={busy || !b.canAfford || !b.carpentryOk || !data.atNovita}
                                    onClick={() => act('/api/farming/establish', { tier: b.tier })}
                                >
                                    {b.tier === 1 ? 'Raise Farmstead' : `Raise a Tier ${b.tier} Farmstead`}
                                </button>
                            </div>
                        ))}
                        {!data.atNovita && <p className="farm-note">Travel to {data.homeName ?? 'the homestead ground'} to raise your farmstead.</p>}
                        {(data.fieldOrder?.behind.length ?? 0) > 0 && (
                            <p className="farm-note">
                                Fields on a newer island count first for experience. Its first field here moves your {fieldsWords(data.fieldOrder!.behind)} down one place each.
                            </p>
                        )}
                        <HireSection kind="farmstead" onStarted={(secs, type) => onActionStarted(secs, type.replace('farm_', ''))} />
                    </div>
                )}

                {/* ── The farm ────────────────────────────────── */}
                {!loading && data && data.hasFarmstead && tab === 'fields' && (
                    <>
                        <div className="farm-status">
                            <span>Farming Lv {data.farmingLevel}</span>
                            {/* Which tool does what (forum, 2026-12-02): the hoe tills, sows,
                                and uproots; the scythe is for the harvest, and only helps. */}
                            <span className={`farm-tool ${data.hasHoe ? 'tool-on' : 'tool-off'}`}
                                title="A hoe tills, sows, and uproots. Harvesting needs no hoe.">
                                <img src={getItemIcon('Ambren Hoe')} alt="" draggable={false} />
                                {data.hasHoe ? 'Hoe' : 'No hoe'}<span className="farm-tool-use">to till and sow</span>
                            </span>
                            <span className={`farm-tool ${data.hasScythe ? 'tool-on' : 'tool-off'}`}
                                title={`A scythe brings in ${listWords(data.scytheCrops?.length ? data.scytheCrops : ['grain crops', 'flax'])} quicker, with more to show for it. Any crop can be harvested by hand.`}>
                                <img src={getItemIcon('Ambren Scythe')} alt="" draggable={false} />
                                {data.hasScythe ? 'Scythe' : 'No scythe'}<span className="farm-tool-use">to harvest {scytheWords(data.scytheCrops)}</span>
                            </span>
                            <span>Fields {data.plots?.length ?? 0} / {data.plotCap ?? 1}</span>
                        </div>
                        {(data.fieldOrder?.ahead.length ?? 0) > 0 && (
                            <p className="farm-note">
                                Your {fieldsWords(data.fieldOrder!.ahead)} count first for experience, so the fields here start at place {fieldCount(data.fieldOrder!.ahead) + 1}.
                            </p>
                        )}

                        {/* Every ripe field in one go, once the farm is big enough
                            for one-by-one to be the chore. It saves clicks, not
                            time: the timer is the sum of each field's harvest. */}
                        {(() => {
                            // The server sends a ripe field as 'ready'. This asked for
                            // 'growing' with no time left, which never happens, so the
                            // button never showed (forum, 2026-11-13). It shows once
                            // as many fields are ripe as Harvest All asks for.
                            const minPlots = data.harvestAllMinPlots ?? 2
                            const plots = data.plots ?? []
                            const ripe = plots.filter(p => p.crop && (p.state === 'ready'
                                || (p.state === 'growing' && p.secondsRemaining != null && p.secondsRemaining <= 0)))
                            if (ripe.length < minPlots) return null
                            const perSeed = data.timers?.harvestPerSeed ?? 8
                            const seconds = ripe.reduce((s, p) => s + Math.max(1, p.seedCount) * perSeed, 0)
                            return (
                                <div className="farm-tend-bar">
                                    <span>{ripe.length} field{ripe.length === 1 ? ' is' : 's are'} ready</span>
                                    <button
                                        className="farm-btn primary"
                                        disabled={busy}
                                        onClick={() => act('/api/farming/harvest-all')}
                                    >
                                        Harvest All ({fmtDuration(seconds)})
                                    </button>
                                </div>
                            )
                        })()}

                        {/* Every untilled field, then every tilled one with one seed,
                            as chains of single jobs (Nathan, 2026-12-03). Like
                            Harvest All, they save clicks, not time. */}
                        {(() => {
                            const minPlots = data.harvestAllMinPlots ?? 2
                            const empty = (data.plots ?? []).filter(p => p.state === 'empty')
                            if (empty.length < minPlots || !data.hasHoe) return null
                            const seconds = empty.length * (data.timers?.till ?? 0)
                            return (
                                <div className="farm-tend-bar">
                                    <span>{empty.length} fields want tilling</span>
                                    <button className="farm-btn primary" disabled={busy}
                                        onClick={() => act('/api/farming/till-all')}>
                                        Till All{seconds ? ` (${fmtDuration(seconds)})` : ''}
                                    </button>
                                </div>
                            )
                        })()}

                        {(() => {
                            const minPlots = data.harvestAllMinPlots ?? 2
                            const tilled = (data.plots ?? []).filter(p => p.state === 'tilled')
                            if (tilled.length < minPlots || unlockedCrops.length === 0) return null
                            const cap = data.plotCapacity ?? 10
                            // Until the player picks, the crop they hold most seed for.
                            const mostSeed = unlockedCrops.reduce((best, c) => c.seedsHeld > best.seedsHeld ? c : best, unlockedCrops[0])
                            const choice = sowAll ?? { cropId: mostSeed.id, count: cap }
                            const crop = unlockedCrops.find(c => c.id === choice.cropId) ?? unlockedCrops[0]
                            const count = Math.max(1, Math.min(cap, Math.floor(choice.count) || 1))
                            const fields = Math.min(tilled.length, Math.floor(crop.seedsHeld / count))
                            const seconds = fields * count * (data.timers?.sowPerSeed ?? 0)
                            return (
                                <div className="farm-tend-bar farm-sow-all">
                                    <span>{tilled.length} fields are ready for seed</span>
                                    <div className="farm-sow">
                                        <select value={crop.id}
                                            onChange={e => setSowAll({ cropId: +e.target.value, count })}>
                                            {unlockedCrops.map(c => (
                                                <option key={c.id} value={c.id}>{c.name} ({c.seedsHeld})</option>
                                            ))}
                                        </select>
                                        <input type="number" min={1} max={cap} value={count}
                                            aria-label="Seeds in each field"
                                            onChange={e => setSowAll({ cropId: crop.id, count: +e.target.value })} />
                                        <span className="muted-text">a field</span>
                                        <button className="farm-btn primary" disabled={busy || fields < minPlots}
                                            onClick={() => act('/api/farming/sow-all', { cropId: crop.id, seedCount: count })}>
                                            Sow All{fields >= minPlots ? ` ${fields} (${fmtDuration(seconds)})` : ''}
                                        </button>
                                    </div>
                                    {fields < minPlots && (
                                        <span className="muted-text">
                                            {crop.seedsHeld} {crop.name} seed{crop.seedsHeld === 1 ? '' : 's'} is not enough for {minPlots} fields of {count}.
                                        </span>
                                    )}
                                </div>
                            )
                        })()}

                        {data.tend && data.tend.plots > 0 && (
                            <div className="farm-tend-bar">
                                <span>
                                    {data.tend.plots} field{data.tend.plots === 1 ? '' : 's'} can be tended
                                    {' '}(−{Math.round(data.tend.speedup * 100)}% of time left each)
                                </span>
                                <button
                                    className="farm-btn primary"
                                    disabled={busy || !data.tend.hasBucket}
                                    title={data.tend.hasBucket ? undefined : 'You need a bucket to carry water'}
                                    onClick={() => act('/api/farming/tend')}
                                >
                                    {data.tend.hasBucket
                                        ? `Tend Fields (${fmtDuration(data.tend.plots * data.tend.secondsPerPlot)})`
                                        : 'Tend Fields (need a bucket)'}
                                </button>
                            </div>
                        )}

                        <div className="farm-plots">
                            {data.plots?.map(p => (
                                <div key={p.id} className={`farm-plot state-${p.state}`}>
                                    <div className="farm-plot-head">
                                        Plot {p.slotIndex + 1}
                                        {p.xpShare !== undefined && p.xpShare < 100 && (
                                            <span className="holding-share" title="Each field after the first teaches a smaller share of its crop's XP. The work of planting and harvesting pays in full, and the crop is never smaller.">
                                                {p.xpShare}% XP
                                            </span>
                                        )}
                                        <span className={`farm-soil soil-${p.soilState}`}>
                                            {SOIL_LABEL[p.soilState] || p.soilState}
                                            {p.yieldModifier && p.yieldModifier !== 1
                                                ? ` (${p.yieldModifier > 1 ? '+' : ''}${Math.round((p.yieldModifier - 1) * 100)}% yield)`
                                                : ''}
                                        </span>
                                    </div>
                                    {p.restingSecondsToNextStep != null && (
                                        <p className="farm-resting">Resting, recovers in {fmtDuration(p.restingSecondsToNextStep)}</p>
                                    )}
                                    {p.soilState !== 'rich' && (data.manure?.held ?? 0) >= (data.manure?.cost ?? 5) && (
                                        <button className="farm-btn farm-manure-btn" disabled={busy}
                                            onClick={() => act('/api/farming/manure', { plotId: p.id })}>
                                            Spread Manure ({data.manure?.cost})
                                        </button>
                                    )}

                                    {p.state === 'empty' && (
                                        <>
                                            <p className="farm-plot-desc">Untilled ground.</p>
                                            <button className="farm-btn" disabled={busy || !data.hasHoe}
                                                onClick={() => act('/api/farming/till', { plotId: p.id })}>Till{data.timers ? ` (${fmtDuration(data.timers.till)})` : ''}</button>
                                        </>
                                    )}

                                    {p.state === 'tilled' && (
                                        <div className="farm-sow">
                                            <select
                                                value={sow[p.id]?.cropId ?? unlockedCrops[0]?.id ?? 0}
                                                onChange={e => setSow(s => ({ ...s, [p.id]: { cropId: +e.target.value, count: s[p.id]?.count ?? 10 } }))}
                                            >
                                                {unlockedCrops.map(c => (
                                                    <option key={c.id} value={c.id}>
                                                        {c.name} ({c.seedsHeld}){c.xpPerSeed ? ` · ${Math.max(1, Math.round(c.xpPerSeed * (p.xpShare ?? 100) / 100))} XP/seed` : ''}
                                                    </option>
                                                ))}
                                            </select>
                                            <input type="number" min={1} max={data.plotCapacity ?? 10}
                                                value={sow[p.id]?.count ?? 10}
                                                onChange={e => setSow(s => ({ ...s, [p.id]: { cropId: s[p.id]?.cropId ?? unlockedCrops[0]?.id ?? 0, count: +e.target.value } }))}
                                            />
                                            <button className="farm-btn" disabled={busy || unlockedCrops.length === 0}
                                                onClick={() => act('/api/farming/sow', {
                                                    plotId: p.id,
                                                    cropId: sow[p.id]?.cropId ?? unlockedCrops[0]?.id,
                                                    seedCount: sow[p.id]?.count ?? 10,
                                                })}>Sow</button>
                                        </div>
                                    )}

                                    {p.state === 'growing' && (
                                        <>
                                            <p className="farm-plot-desc">{p.crop?.name} · {p.seedCount} sown</p>
                                            <FieldContents item={p.crop?.seedItem} count={p.seedCount} />
                                            <p className="farm-grow">
                                                Growing, {fmtDuration(p.secondsRemaining ?? 0)}
                                                {p.tended && <span className="farm-tended"> · tended</span>}
                                            </p>
                                        </>
                                    )}

                                    {p.state === 'ready' && (
                                        <>
                                            <p className="farm-plot-desc gold-text">{p.crop?.name} · ready!</p>
                                            <FieldContents item={p.crop?.produceItem} count={p.seedCount} />
                                            <button className="farm-btn primary" disabled={busy}
                                                onClick={() => act('/api/farming/harvest', { plotId: p.id })}>Harvest</button>
                                            {p.crop?.scythed && !data.hasScythe && (
                                                <p className="farm-scythe-hint">A scythe would bring in more, and quicker.</p>
                                            )}
                                        </>
                                    )}

                                    {/* Anything planted can be pulled up. Perennials need this most:
                                        without it a strawberry plot is spoken for permanently. */}
                                    {p.crop && (p.state === 'growing' || p.state === 'ready') && (
                                        <button className="farm-btn danger" disabled={busy || !data.hasHoe}
                                            title={data.hasHoe
                                                ? 'Clear this plot. The crop is lost.'
                                                : 'You need a hoe equipped'}
                                            onClick={() => setConfirmUproot(p)}>
                                            Uproot
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>

                        {data.nextPlot && (
                            <div className="farm-newplot">
                                <div className="farm-newplot-title">Enclose field {data.nextPlot.number}</div>
                                <div className="farm-cost">
                                    {data.nextPlot.cost.map(c => {
                                        const miss = data.nextPlot!.missing.find(m => m.itemName === c.itemName)
                                        const have = miss ? miss.have : c.qty
                                        return (
                                            <div key={c.itemName} className={`farm-cost-row ${miss ? 'short' : 'ok'}`}>
                                                <span>{c.itemName}</span>
                                                <span>{have.toLocaleString()} / {c.qty.toLocaleString()}</span>
                                            </div>
                                        )
                                    })}
                                </div>
                                {(data.fieldOrder?.behind.length ?? 0) > 0 && (
                                    <p className="farm-note">
                                        It counts ahead of your {fieldsWords(data.fieldOrder!.behind)}, moving each of them down one place for experience.
                                    </p>
                                )}
                                <button className="farm-btn primary" disabled={busy || !data.nextPlot.canAfford}
                                    onClick={() => act('/api/farming/build-plot')}>Enclose Field</button>
                            </div>
                        )}
                        {!data.nextPlot && (data.plots?.length ?? 0) < (data.plotMax ?? 20) && (
                            <p className="farm-note">Raise your Farming level to enclose another field.</p>
                        )}

                        <div className="farm-crops">
                            <div className="farm-crops-title">Crops</div>
                            {/* The level taper, said out loud. Easy crops teach less
                                once you have outgrown them, and a player should be
                                able to see that rather than wonder where the XP went. */}
                            {data.outgrownCrops && (
                                <p className="farm-note">
                                    You've outgrown the crops you know. They still grow, but they teach you less.
                                </p>
                            )}
                            {data.crops.map(c => (
                                <div key={c.id} className={`farm-crop-row ${c.unlocked ? '' : 'locked'}`}>
                                    <span>{c.name}{c.isPerennial ? ' 🌳' : ''}</span>
                                    <span className="farm-crop-meta tabular-num">
                                        {c.unlocked
                                            ? `${c.seedsHeld} seed${c.seedsHeld === 1 ? '' : 's'} · ${fmtDuration(c.growSeconds)} · ${c.yieldPerSeed}×${c.seedReturnTenths ? ` · ${c.seedReturnTenths} in 10 back` : ''}`
                                            : `Lv ${c.plantLevel} · ${c.seedsHeld} seed${c.seedsHeld === 1 ? '' : 's'}`}
                                    </span>
                                    {c.unlocked && c.xpPerSeed != null && (
                                        <span className={`farm-crop-xp tabular-num${(c.teachesPercent ?? 100) < 100 ? ' tapered' : ''}`}>
                                            {c.xpPerSeed} XP/seed
                                            {c.regrowthXpPerSeed != null && `, then ${c.regrowthXpPerSeed}`}
                                            {(c.teachesPercent ?? 100) < 100 && ` · ${c.teachesPercent}% at your level`}
                                        </span>
                                    )}
                                </div>
                            ))}
                        </div>
                    </>
                )}
                {!loading && data && data.hasFarmstead && tab === 'storage' && data.property && (
                    <div className="farm-build farm-upgrade">
                        <p className="farm-build-grants">
                            Tier {data.property.tier} farmstead · storage for {data.property.storageSlots ?? 50} kinds of thing
                        </p>
                        {data.upgrade && (
                            <>
                                <p className="farm-note">
                                    A bigger barn raises it to tier {data.upgrade.tier}, with storage for {data.upgrade.storageSlots}. {fmtDuration(data.upgrade.seconds)} of work.
                                </p>
                                <CostRows offer={data.upgrade} />
                                {data.upgrade.missingTool && <p className="farm-note">Missing: {data.upgrade.missingTool}.</p>}
                                <button
                                    className="farm-btn primary"
                                    disabled={busy || !data.upgrade.canAfford || !data.upgrade.carpentryOk || !!data.upgrade.missingTool || !data.atNovita}
                                    onClick={() => act('/api/farming/upgrade')}
                                >
                                    Raise to Tier {data.upgrade.tier}
                                </button>
                            </>
                        )}
                        <HireSection kind="farmstead" onStarted={(secs, type) => onActionStarted(secs, type.replace('farm_', ''))} />
                    </div>
                )}
                {!loading && data && data.hasFarmstead && tab === 'storage' && (
                    <PropertyStorage
                        storeMode={storeMode}
                        onToggleStoreMode={onToggleStoreMode}
                        storeAmount={storeAmount}
                        onStoreAmountChange={onStoreAmountChange}
                        refreshKey={storeRefresh}
                    />
                )}
                {!loading && data && data.hasFarmstead && tab === 'storage' && <ShareHomestead />}

                {confirmUproot && (
                    <ConfirmModal
                        message={`Uproot the ${confirmUproot.crop?.name ?? 'crop'}? It will be lost, and no seeds are returned.${confirmUproot.crop?.isPerennial ? ' This plot will stop regrowing.' : ''}`}
                        onConfirm={() => {
                            const plot = confirmUproot
                            setConfirmUproot(null)
                            act('/api/farming/uproot', { plotId: plot.id })
                        }}
                        onCancel={() => setConfirmUproot(null)}
                    />
                )}

                {!loading && data && data.hasFarmstead && tab === 'animals' && (
                    <AnimalsTab
                        onActionStarted={(secs, kind) => onActionStarted(secs, kind, 'husbandry')}
                    />
                )}

                {!loading && data && data.hasFarmstead && tab === 'processing' && (
                    <>
                        <div className="farm-tabs farm-subtabs">
                            <button className={`farm-tab ${processingSkill === 'Farming' ? 'active' : ''}`}
                                onClick={() => setProcessingSkill('Farming')}>Farming</button>
                            <button className={`farm-tab ${processingSkill === 'Husbandry' ? 'active' : ''}`}
                                onClick={() => setProcessingSkill('Husbandry')}>Husbandry</button>
                        </div>
                        <RecipeList
                            key={processingSkill}
                            skill={processingSkill}
                            playerLevel={processingSkill === 'Farming' ? data.farmingLevel : (husbandryLevel ?? 1)}
                            onStartRecipe={(id, batches) => { onStartRecipe(id, batches); onClose() }}
                        />
                    </>
                )}
            </div>
        </div>
    )
}
