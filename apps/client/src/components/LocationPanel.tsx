import { Fragment, useState, useEffect, useCallback } from 'react'
import { PetMark } from './Cosmetics'
import SharedStoragePanel from './SharedStoragePanel'
import TallyBoardPanel from './TallyBoardPanel'
import { apiFetch } from '../lib/api'
import { onSocket } from '../lib/socket'
import { coalesce } from '../lib/coalesce'
import './LocationPanel.css'
import { getItemIcon } from '../lib/items'
import { minutesUntil, waitWords, useCountdownClock } from '../lib/countdown'
import NPCDialogue from './NPCDialogue'
import TavernPanel from './TavernPanel'
import SlipPanel from './SlipPanel'
import HallWorkPanel from './HallWorkPanel'
import IsletActions from './IsletActions'
import Badge from './Badge'
import ConfirmModal from './ConfirmModal'
import MarketplaceMenu from './MarketplaceMenu'
import TravellingMerchantMenu from './TravellingMerchantMenu'
import MuseumPanel from './MuseumPanel'
import ChurchPanel from './ChurchPanel'
import PortalDoors from './PortalDoors'
import ShopsMenu from './ShopsMenu'
import MyShopMenu from './MyShopMenu'
import CaskPanel from './CaskPanel'
import TaproomPanel from './TaproomPanel'
import { useItemTooltip } from './ItemTooltip'
import { useWorldEvents, isMerchant, isTear } from '../lib/worldEvents'
import './EventsPanel.css'
import { listWords } from '../lib/listWords'

interface GroundItem {
  id: number
  item_name: string
  quantity: number
  dropped_by: string
}

/** What the water is called, per place. Luxmere is a lake; Dawncrest is coast. */
const WATER_LABELS: Record<string, string> = {
  Luxmere: 'Fish the Lake',
  Dawncrest: 'Fish the Sea',
}

interface PlayerAtLocation {
  id: number
  username: string
  /** Same column chat reads, so a tag looks identical wherever a name appears. */
  guild_tag?: string | null
  badge_key?: string | null
  badge?: string | null
  /** A supporter's name color (server services/store.ts NAME_COLORS), or none. */
  name_color?: string | null
  /** A worn pet (server services/pets.ts), and its emoji until the sprite exists. */
  pet_key?: string | null
  pet_emoji?: string | null
  combat_level?: number
  onRequestTrade?: (playerId: number) => void
}

interface LocationPanelProps {
  locationData: any
  currentAction: string | null
  onStartAction: (type: string, id: number | string) => void
  veins: any[]
  onKilnMaxLogs?: (max: number) => void
  onActionLimitChange?: (limit: number | null) => void
  onInventoryUpdate?: () => void
  groundItemsKey?: number
  onLocationRefresh?: () => void
  onViewProfile?: (playerId: number) => void
  /** The player's own name, for the tavern book's "Days I was named". */
  selfName?: string
  currentPlayerId?: number
  smithingStatusKey?: number
  layout?: 'stacked' | 'columns'
}

type PhoneTab = 'places' | 'people' | 'ground'
const PHONE_TAB_KEY = 'talaran_location_tab'
function readPhoneTab(): PhoneTab {
  try {
    const v = localStorage.getItem(PHONE_TAB_KEY)
    return v === 'people' || v === 'ground' ? v : 'places'
  } catch {
    return 'places'
  }
}

export default function LocationPanel({ locationData, currentAction, onStartAction, veins, onKilnMaxLogs, onActionLimitChange, groundItemsKey, onInventoryUpdate, onLocationRefresh, onViewProfile, onRequestTrade, currentPlayerId, selfName, smithingStatusKey, layout = 'stacked' }: LocationPanelProps) {
  const [groundItems, setGroundItems] = useState<any[]>([])
  const [playersHere, setPlayersHere] = useState<PlayerAtLocation[]>([])
  // On the phone the panel is three tabs, Places, People, and Ground, each the
  // full width, in place of three columns too narrow for a name (Nathan,
  // 2026-11-30). The last one used is remembered on this device.
  const [phoneTab, setPhoneTabState] = useState<PhoneTab>(readPhoneTab)
  const setPhoneTab = (t: PhoneTab) => {
    setPhoneTabState(t)
    try { localStorage.setItem(PHONE_TAB_KEY, t) } catch { /* private window: not remembered */ }
  }
  const [forgeOpen, setForgeOpen] = useState(false)
  // Self-contained: the panel fetches its own state, so no props to thread.
  const [tallyOpen, setTallyOpen] = useState(false)
  const [caskOpen, setCaskOpen] = useState(false)
  const [marketplaceOpen, setMarketplaceOpen] = useState(false)
  const [merchantOpen, setMerchantOpen] = useState(false)
  // The Salty Sloth (docs/chronicle-spec.md §2), from its button or from Wenna.
  const [tavernOpen, setTavernOpen] = useState(false)
  const [slipOpen, setSlipOpen] = useState(false)
  const [sailOpen, setSailOpen] = useState(false)
  const [hallWorkOpen, setHallWorkOpen] = useState(false)
  // Ground items get the same tooltip the pack does.
  const { hoverProps, tooltipEl } = useItemTooltip()
  const [shopsOpen, setShopsOpen] = useState(false)
  // A homestead here whose owner gave this player a key (server services/propertyPartners.ts).
  const [sharedOpen, setSharedOpen] = useState<{ propertyId: number; owner: string } | null>(null)
  const sharedHere: { propertyId: number; owner: string }[] = locationData?.sharedHomesteadsHere ?? []
  // A key given or taken back: the buttons below change.
  useEffect(() => onSocket('property_shared', () => onLocationRefresh?.()), [onLocationRefresh])
  // A tear opening or closing here adds or takes away its fighting spot
  // (server services/invasions.ts pushes tear_changed to the place).
  useEffect(() => onSocket('tear_changed', () => onLocationRefresh?.()), [onLocationRefresh])
  const [shopUnseen, setShopUnseen] = useState(0)
  const [myShopOpen, setMyShopOpen] = useState(false)

  /* Gold lives on playerData, so a purchase has to refresh it or the skills
     header keeps showing the old purse. Memoised because the marketplace panel
     would otherwise see a new function on every render of this one. */
  /* The badge is the whole notification system: passive, self-collapsing, and
     impossible to spam with. Opening History clears it. */
  const refreshShopBadge = useCallback(() => {
    apiFetch<{ count: number }>('/api/shops/mine/unseen')
      .then(r => setShopUnseen(r.count))
      .catch(() => { })
  }, [])

  const handleGoldChanged = useCallback(() => {
    onLocationRefresh?.()
    onInventoryUpdate?.()
  }, [onLocationRefresh, onInventoryUpdate])
  const [smithingStatus, setSmithingStatus] = useState<any>(null)

  const [carpentryStatus, setCarpentryStatus] = useState<any>(null)
  // The cookhouse uses the generic workstation endpoint rather than a bespoke
  // status route, since that already reports whether the rack is complete.
  const [cookingStation, setCookingStation] = useState<any>(null)
  const [cookQuestStatus, setCookQuestStatus] = useState<string | null>(null)
  const [lapidaryStation, setLapidaryStation] = useState<{ exists: boolean; isActive: boolean } | null>(null)
  const [textileStation, setTextileStation] = useState<{ exists: boolean; slots?: { filled: unknown[] }[] } | null>(null)
  const [lapidaryQuestStatus, setLapidaryQuestStatus] = useState<string | null>(null)
  const [workshopOpen, setWorkshopOpen] = useState(false)
  const [cookhouseOpen, setCookhouseOpen] = useState(false)

  const [tanningStatus, setTanningStatus] = useState<any>(null)
  const [craftworksOpen, setCraftworksOpen] = useState(false)
  const [trapsCaught, setTrapsCaught] = useState(0)

  const location = locationData?.location
  const nodes = locationData?.nodes || []
  const connections = locationData?.connections || []
  const seaRoutes: { id: number; to_location_id: number; to_location_name: string; ferry_fare?: number | null }[] =
    connections.filter((c: { travel_type?: string }) => c.travel_type === 'sea')

  // The benches a player may set up here, and which a keeper lends, from the
  // place's own row (locations.bench_types), never a town name: Antura's
  // smithy at Mettlefell and lapidary at Wendhaven came this way.
  const benches: { type: string; public: boolean }[] = locationData?.benches ?? []
  const benchHere = (type: string) => benches.some(b => b.type === type)
  const lentHere = (type: string) => benches.some(b => b.type === type && b.public)
  const isEmberra = benchHere('smithing')
  const isVerdale = benchHere('carpentry')
  // The craftworks proper (tannery, wheel and loom, the crafting bench) stand
  // where tanning does; a lapidary may stand alone.
  const isCaliwen = benchHere('tanning')
  const hasLapidary = benchHere('lapidary')
  // The Crafting Bench: Crafting's benchless work (sewing, cordage, nets).
  const hasCraftBench = benchHere('crafting')
  const isPhoenwick = benchHere('cooking')
  // An island's homestead ground and its port with player shops, as the server marks them (services/islands.ts).
  const isHomestead = !!locationData?.homesteadHere
  const hasShops = !!locationData?.shopsHere

  useEffect(() => {
    if (hasShops) refreshShopBadge()
  }, [hasShops, refreshShopBadge])

  const [questStatus, setQuestStatus] = useState<'not_started' | 'active' | 'completed'>('not_started')
  const [showBlacksmith, setShowBlacksmith] = useState(false)

  const [activeNpcId, setActiveNpcId] = useState<number | null>(null)
  const [npcs, setNpcs] = useState<any[]>([])

  const loadGroundItems = async () => {
    try {
      const data = await apiFetch<{ items: any[] }>('/api/ground-items')
      setGroundItems(data.items)
    } catch (err) { }
  }

  // Your own stacks here that only you can see yet: a death pile, taken back
  // in one go while it is still private (POST /api/ground-items/take-back).
  // Once the window closes the button goes, for you as for anyone, and stacks
  // are picked up one at a time (Nathan, 2026-10-12).
  // Read at once whenever the list changes, then every few seconds, while any
  // stack here is the player's own.
  const [groundClock, setGroundClock] = useState(0)
  const ownStacks = groundItems.filter(i => i.dropped_by_player_id === currentPlayerId)
  const ownPrivate = ownStacks.filter(i => new Date(i.visible_to_all_at).getTime() > groundClock)
  const privateUntil = ownPrivate.reduce((t, i) => Math.max(t, new Date(i.visible_to_all_at).getTime()), 0)
  const showTakeBack = groundClock > 0 && ownPrivate.length >= 2
  useEffect(() => {
    if (!ownStacks.length) return
    const tick = () => setGroundClock(Date.now())
    const first = window.setTimeout(tick, 0)
    const t = window.setInterval(tick, 5000)
    return () => { clearTimeout(first); clearInterval(t) }
  }, [ownStacks.length, groundItems])
  const [takingBack, setTakingBack] = useState(false)
  // Gear worn at death goes back on when its stack is taken back while still
  // private, by the button or one at a time (services/equipment.ts
  // restoreDeathLoadoutWithin). The paper doll refreshes from the server's
  // equipment_changed push; this only says so.
  const announceReequipped = (names?: string[]) => {
    if (!names?.length) return
    const list = listWords(names)
    window.dispatchEvent(new CustomEvent('talaran:notice', {
      detail: { message: `You put your ${list} back on.`, type: 'success' },
    }))
  }
  const takeBack = async () => {
    setTakingBack(true)
    try {
      const data = await apiFetch<{ reequipped?: string[] }>('/api/ground-items/take-back', { method: 'POST' })
      announceReequipped(data.reequipped)
    } catch (err) {
      window.dispatchEvent(new CustomEvent('talaran:notice', {
        detail: { message: (err instanceof Error && err.message) || 'That did not work.', type: 'error' },
      }))
    } finally {
      setTakingBack(false)
      loadGroundItems()
    }
  }

  useEffect(() => {
    loadGroundItems()
  }, [locationData, groundItemsKey])

  const loadPlayersHere = useCallback(() => {
    apiFetch<{ players: PlayerAtLocation[] }>('/api/location/players-here')
      .then(data => setPlayersHere(data.players))
      .catch(() => setPlayersHere([]))
  }, [])

  // Someone arrived, set off, came online or closed their last tab here
  // (lib/realtime.ts announcePlayersHere): read the list again. Coalesced, so
  // a group arriving together reads it once.
  useEffect(() => onSocket('players_here_changed', coalesce(loadPlayersHere, 400)), [loadPlayersHere])

  // The Town Crier stands here only while this player has a poll to answer
  // (server routes/npcs.ts), so the people here are read again whenever the
  // polls change: one opens or closes, or this player answers.
  const locationId = location?.id
  const loadNpcs = useCallback(() => {
    if (!locationId) return
    apiFetch<{ npcs: typeof npcs }>(`/api/npcs/location/${locationId}`)
      .then(data => setNpcs(data.npcs || []))
      .catch(() => { })
  }, [locationId])
  useEffect(() => onSocket('crier_polls_changed', coalesce(loadNpcs, 400)), [loadNpcs])
  useEffect(() => {
    window.addEventListener('talaran:crier-changed', loadNpcs)
    return () => window.removeEventListener('talaran:crier-changed', loadNpcs)
  }, [loadNpcs])

  const loadTanning = () => {
    apiFetch<any>('/api/tanning/status').then(data => {
      setTanningStatus(data)
    }).catch(() => setTanningStatus(null))
  }

  useEffect(() => {
    setPlayersHere([])
    loadPlayersHere()

    refreshStations()

    if (isCaliwen) loadTanning()

    // Sprung traps at this location — surfaces on the Hunting Grounds button
    apiFetch<any>('/api/trapping/traps')
      .then(data => setTrapsCaught((data.traps || []).filter((t: any) => t.sprung).length))
      .catch(() => setTrapsCaught(0))

    if (location?.id) {
      apiFetch<{ npcs: any[] }>(`/api/npcs/location/${location.id}`).then(data => {
        setNpcs(data.npcs || [])
      })
    }
  }, [locationData, smithingStatusKey])

  const woodcuttingNodes = nodes.filter((n: any) => n.skill === 'woodcutting')
  // Rock to swing at, as the server marks it (routes/location.ts); ore nodes only seed veins.
  const miningNodes = nodes.filter((n: any) => n.skill === 'mining' && n.mineable)
  const huntableAnimals = locationData?.huntableAnimals || []
  const foragingHabitats = locationData?.foragingHabitats || []
  const fishSpeciesCount = locationData?.fishSpeciesCount || 0
  const fightingSpots: { id: number; name: string }[] = locationData?.fightingSpots || []

  const handlePickup = async (groundItemId: number) => {
    try {
      const data = await apiFetch<{ itemName: string; quantity: number; reequipped?: string[] }>('/api/ground-items/pickup', {
        method: 'POST',
        body: JSON.stringify({ groundItemId }),
      })
      announceReequipped(data.reequipped)
      // The pack refreshes from the server's inventory_changed push.
      loadGroundItems()
    } catch (err: any) {
      console.error('Pickup failed:', err.message)
    }
  }

  /**
   * A workstation you have not been given the run of yet.
   *
   * The submenu still renders, because a town with no visible work reads as
   * broken rather than as locked. Clicking says who to ask instead of doing
   * nothing.
   */
  /**
   * Re-read whichever station this location has.
   *
   * Called on arrival and again after any NPC interaction, so accepting a quest
   * flips the links from (locked) to (her hearth) without a page refresh. This
   * used to refresh smithing only, which is why Verdale and Phoenwick sat stale
   * until you reloaded.
   */
  /**
   * A campfire burns for half an hour, so the link has to appear the moment it
   * is lit and go the moment it goes out. Counted down locally; the server is
   * the authority and sweeps the row on read, so this only has to look right.
   */
  const [fireLeft, setFireLeft] = useState<number | null>(null)

  useEffect(() => {
    setFireLeft(cookingStation?.isTemporary ? cookingStation.secondsLeft : null)
  }, [cookingStation?.isTemporary, cookingStation?.secondsLeft])

  useEffect(() => {
    if (fireLeft === null) return
    const t = setInterval(() => {
      setFireLeft(v => {
        if (v === null) return null
        if (v <= 1) { setCookingStation(null); return null }
        return v - 1
      })
    }, 1000)
    return () => clearInterval(t)
  }, [fireLeft === null])

  useEffect(() => {
    const onLit = () => {
      apiFetch<any>('/api/workstations/cooking').then(setCookingStation).catch(() => {})
    }
    window.addEventListener('talaran:campfire-lit', onLit)
    return () => window.removeEventListener('talaran:campfire-lit', onLit)
  }, [])

  /**
   * Build a hearth. Asks the server for the cost first so the prompt names real
   * materials rather than the client keeping its own copy of the list.
   */
  const [confirmHearth, setConfirmHearth] = useState<
    { cost: { itemName: string; qty: number }[]; seconds: number; tool?: string } | null
  >(null)

  const buildHearth = async () => {
    try {
      const q = await apiFetch<{ cost: { itemName: string; qty: number }[]; seconds: number; tool?: string }>(
        '/api/workstations/hearth/cost',
      )
      setConfirmHearth(q)
    } catch (err: any) {
      window.dispatchEvent(new CustomEvent('talaran:notice', {
        detail: { message: err.message || 'That did not work.', type: 'error' },
      }))
    }
  }

  const refreshStations = () => {
    if (isEmberra) {
      apiFetch<any>('/api/smithing/status').then(setSmithingStatus).catch(() => {})
      apiFetch<any>('/api/quests').then(data => {
        const q = data.quests?.find((x: any) => x.name === "The Blacksmith's Bargain")
        if (q) setQuestStatus(q.status)
      }).catch(() => {})
    }
    if (isVerdale) {
      apiFetch<any>('/api/carpentry/status').then(setCarpentryStatus).catch(() => {})
    }
    // Fetched everywhere, not just Phoenwick: a campfire can be lit anywhere,
    // and it is the same cooking station row.
    apiFetch<any>('/api/workstations/cooking').then(setCookingStation).catch(() => setCookingStation(null))

    if (isPhoenwick) {
      apiFetch<any>('/api/quests').then(data => {
        const q = data.quests?.find((x: any) => x.name === "The Cook's Conundrum")
        if (q) setCookQuestStatus(q.status)
      }).catch(() => {})
    }
    if (isCaliwen || hasLapidary) {
      apiFetch<{ exists: boolean; isActive: boolean }>('/api/workstations/lapidary').then(setLapidaryStation).catch(() => setLapidaryStation(null))
      apiFetch<{ exists: boolean; slots?: { filled: unknown[] }[] }>('/api/workstations/textile').then(setTextileStation).catch(() => setTextileStation(null))
      apiFetch<{ quests?: { name: string; status: string }[] }>('/api/quests').then(data => {
        const q = data.quests?.find(x => x.name === "The Lapidary's Lesson")
        if (q) setLapidaryQuestStatus(q.status)
      }).catch(() => {})
    }
  }

  /**
   * A hearth is a PERMANENT station. Not merely a row.
   *
   * `exists` is true for any cooking workstation, and two things create one
   * that is not a hearth: socketing a tool back when the hearth was a slot, and
   * lighting a campfire, which is a cooking row with an expiry on it. Gating
   * the build button on `exists` alone therefore hid it from exactly the people
   * who needed it.
   */
  const hasHearth = !!cookingStation?.exists && !cookingStation?.isTemporary

  const cookUnlocked = cookQuestStatus === 'active' || cookQuestStatus === 'completed' || !!cookingStation?.exists

  // Geosper's wheel is open from accepting his quest; a lapidary of your own
  // (any tool socketed) is yours whatever the quest says.
  const lapidaryUnlocked = lapidaryQuestStatus === 'active' || lapidaryQuestStatus === 'completed' || !!lapidaryStation?.exists

  const locked = (npcName: string) => () => {
    window.dispatchEvent(new CustomEvent('talaran:notice', {
      detail: { message: `Speak to ${npcName} for the use of this place.`, type: 'error' },
    }))
  }

  // null means "not answered yet", and nothing renders until it is.
  //
  // This used to start at true, so the link painted on the first frame and then
  // vanished once the server said to hide it. A player who had turned it off
  // saw it flash on every refresh, which is worse than a slightly late link.
  // Failure still opens the link, just after the request settles rather than
  // before it is sent.
  const [showTallyLink, setShowTallyLink] = useState<boolean | null>(null)

  useEffect(() => {
    let cancelled = false
    apiFetch<{ show: boolean }>('/api/tally/link')
      .then(d => { if (!cancelled) setShowTallyLink(d.show) })
      .catch(() => { if (!cancelled) setShowTallyLink(true) })   // fail open
    // Travelling remounts this with a new location before the old request
    // lands; without the guard the stale answer wins and the flash returns.
    return () => { cancelled = true }
  }, [location?.id])

  // The museum standing here, if any: asked of the server, so a second
  // island's museum needs no change here.
  const [museum, setMuseum] = useState<{ id: number; name: string } | null>(null)
  const [museumOpen, setMuseumOpen] = useState(false)
  useEffect(() => {
    let cancelled = false
    apiFetch<{ museum: { id: number; name: string } | null }>('/api/museum/here')
      .then(d => { if (!cancelled) setMuseum(d.museum) })
      .catch(() => { if (!cancelled) setMuseum(null) })
    return () => { cancelled = true }
  }, [location?.id])

  // The church standing here, if any (services/church.ts), the museum's way.
  const [church, setChurch] = useState<{ id: number; name: string } | null>(null)
  const [churchOpen, setChurchOpen] = useState(false)
  useEffect(() => {
    let cancelled = false
    apiFetch<{ church: { id: number; name: string } | null }>('/api/church/here')
      .then(d => { if (!cancelled) setChurch(d.church) })
      .catch(() => { if (!cancelled) setChurch(null) })
    return () => { cancelled = true }
  }, [location?.id])

  const worldEvents = useWorldEvents()
  const eventsHere = worldEvents.live.filter(e => e.locationId === location?.id)
  const merchantHere = eventsHere.some(isMerchant)

  // Kiln and vat timers count down on their own, and the panel re-reads its
  // station when one finishes so the Collect button appears without a reload.
  const kiln = smithingStatus?.kilnStatus
  const soaking: { readyAt: string }[] = (tanningStatus?.vats || []).filter((v: { isReady: boolean }) => !v.isReady)
  const clock = useCountdownClock((!!kiln && !kiln.isReady) || soaking.length > 0)
  const kilnDone = !!kiln && !kiln.isReady && minutesUntil(kiln.readyAt, clock) === 0
  const vatDone = soaking.some(v => minutesUntil(v.readyAt, clock) === 0)
  useEffect(() => {
    if (kilnDone) refreshStations()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kilnDone])
  useEffect(() => {
    if (vatDone) loadTanning()
  }, [vatDone])

  const tabbed = layout === 'columns'
  const shown = (t: PhoneTab) => !tabbed || phoneTab === t
  // Everyone else standing here, NPCs included: the People tab's count.
  const peopleCount = npcs.length + playersHere.filter(p => p.id !== currentPlayerId).length

  return (
    <aside className={`location-panel panel location-panel--${layout}`}>

      {tabbed && (
        <div className="location-tabs" role="tablist">
          <button role="tab" aria-selected={phoneTab === 'places'} className={`location-tab${phoneTab === 'places' ? ' active' : ''}`} onClick={() => setPhoneTab('places')}>
            Places
          </button>
          <button role="tab" aria-selected={phoneTab === 'people'} className={`location-tab${phoneTab === 'people' ? ' active' : ''}`} onClick={() => setPhoneTab('people')}>
            People{peopleCount > 0 && <span className="location-tab-count">{peopleCount}</span>}
          </button>
          <button role="tab" aria-selected={phoneTab === 'ground'}
            className={`location-tab${phoneTab === 'ground' ? ' active' : ''}${showTakeBack && phoneTab !== 'ground' ? ' location-tab-call' : ''}`}
            onClick={() => setPhoneTab('ground')}>
            Ground{groundItems.length > 0 && <span className="location-tab-count">{groundItems.length}</span>}
          </button>
        </div>
      )}

      {/* Location actions */}
      <div className="location-panel-section" hidden={!shown('places')}>
        <div className="panel-title" style={{ cursor: 'pointer' }} onClick={() => onLocationRefresh?.()}>
          {locationData?.location?.given_name || locationData?.location?.name || 'Location Menu'}
        </div>
        {/* An islet's alpha name stands over its charted one (server services/isletNames.ts). */}
        {locationData?.location?.given_name && (
          <p className="muted-text">Charted as {locationData.location.name}</p>
        )}
        {/* A world event on here: what it favours, and for how long. */}
        {eventsHere.map(e => (
          <div key={e.id} className="location-event">
            <span className="location-event-name">{e.name}</span>
            {e.skill && <> · +{e.bonusPercent}% {e.skill} XP here</>}
            {isMerchant(e) ? ' is here' : ''}
            {isTear(e) && !e.opened ? ' · something is coming through'
              : <>{isTear(e) && <> · +{e.bonusPercent}% combat XP here</>}{' · '}{e.poolLeft.toLocaleString()} {isMerchant(e) ? 'goods unsold' : isTear(e) ? 'of the horde left' : 'left'}</>}
          </div>
        ))}
        {merchantHere && (
          <button className="location-action-btn" onClick={() => setMerchantOpen(true)}>
            The Travelling Merchant
          </button>
        )}

        {/* On an islet: sail on or home (services/voyages.ts). */}
        {location?.islet_kind && (
          <IsletActions
            locationId={location?.id}
            busy={currentAction === 'traveling'}
            onVoyage={(what) => onStartAction('voyage', what)}
          />
        )}

        {/* The sea from a port, under one heading (Nathan, 2026-11-25: a port
            had too many links): the slip for boats (services/boats.ts), and
            the crossings (routes/travel.ts), by ferry for a fare or in a boat
            of the player's own. */}
        {(location?.has_slip || seaRoutes.length > 0) && (
          <div className="location-submenu">
            <button
              className={`location-action-btn submenu-toggle ${sailOpen ? 'open' : ''} ${currentAction === 'vessel_build' ? 'active' : ''}`}
              onClick={() => setSailOpen(!sailOpen)}
            >
              {sailOpen ? '▼' : '▶'} Sail
            </button>
            {sailOpen && (
              <div className="submenu-items">
                {location?.has_slip && (
                  <button
                    className={`location-action-btn sub ${currentAction === 'vessel_build' ? 'active' : ''}`}
                    onClick={() => setSlipOpen(true)}
                  >
                    The Slip
                  </button>
                )}
                {seaRoutes.map(c => (
                  <Fragment key={`sea-${c.id}`}>
                    {c.ferry_fare !== null && c.ferry_fare !== undefined && (
                      <button className="location-action-btn sub" disabled={currentAction === 'traveling'}
                        onClick={() => onStartAction('cross', `${c.to_location_id}|ferry`)}>
                        Ferry to {c.to_location_name} ({c.ferry_fare} gold)
                      </button>
                    )}
                    {(locationData?.ownBoats ?? []).map((b: { key: string; name: string }) => (
                      <button key={b.key} className="location-action-btn sub" disabled={currentAction === 'traveling'}
                        onClick={() => onStartAction('cross', `${c.to_location_id}|${b.key}`)}>
                        Sail to {c.to_location_name} in your {b.name}
                      </button>
                    ))}
                  </Fragment>
                ))}
              </div>
            )}
          </div>
        )}

        {/* A tavern here, from the location payload (routes/location.ts). */}
        {locationData?.tavern && (
          <button className="location-action-btn" onClick={() => setTavernOpen(true)}>
            {locationData.tavern.name}
          </button>
        )}

        {woodcuttingNodes.map((node: any) => (
          <button
            key={node.id}
            className={`location-action-btn ${currentAction === 'woodcutting' ? 'active' : ''}`}
            onClick={() => onStartAction('woodcutting', node.id)}
          >
            Chop {node.name}{node.islet_remaining ? ` (${node.islet_remaining} left in the stand)` : ''}
          </button>
        ))}

        {miningNodes.map((node: any) => (
          <button
            key={node.id}
            className={`location-action-btn ${currentAction === 'mining_rock' ? 'active' : ''}`}
            onClick={() => onStartAction('mining_rock', node.id)}
          >
            Mine {node.name}
          </button>
        ))}

        {veins.map((vein: any) => (
          <button
            key={vein.id}
            className={`location-action-btn vein ${currentAction === 'mining_vein' ? 'active' : ''}`}
            onClick={() => onStartAction('mining_vein', vein.id)}
          >
            ⛏ {vein.ore_name} Vein ({vein.remaining_quantity})
          </button>
        ))}

        {/* Your guild's hall stands here (server services/guildHall.ts). */}
        {locationData?.guildHallHere && (
          <button
            className={`location-action-btn ${currentAction === 'guild_build' ? 'active' : ''}`}
            onClick={() => onStartAction('guild_hall_menu', 0)}
          >
            Guild Hall
          </button>
        )}

        {/* Another guild's hall here that named this player a hand (building for hire). */}
        {locationData?.hallWorkHere && (
          <button
            className={`location-action-btn ${currentAction === 'guild_build' ? 'active' : ''}`}
            onClick={() => setHallWorkOpen(true)}
          >
            Hall Work
          </button>
        )}

        {/* A rift: gems are filled here (services/talar.ts). The flag is the
            location row's own, so any later rift gets this with no client change. */}
        {location?.is_rift && (
          <button
            className={`location-action-btn ${currentAction === 'talar_fill' ? 'active' : ''}`}
            onClick={() => onStartAction('talar_fill_menu', 0)}
          >
            Fill a Gem
          </button>
        )}

        {huntableAnimals.length > 0 && (
          <button
            className={`location-action-btn`}
            onClick={() => onStartAction('hunting_menu', 0)}
          >
            Hunting Grounds
            {trapsCaught > 0 && (
              <span className="gold-text"> ({trapsCaught} caught!)</span>
            )}
          </button>
        )}

        {foragingHabitats.length > 0 && (
          <button
            className={`location-action-btn ${currentAction === 'foraging' ? 'active' : ''}`}
            onClick={() => onStartAction('foraging_menu', 0)}
          >
            {location?.islet_kind ? 'Forage the Wild Patch' : 'Forage the Forest'}
          </button>
        )}

        {fishSpeciesCount > 0 && (
          <button
            className={`location-action-btn ${String(currentAction || '').startsWith('fishing_') ? 'active' : ''}`}
            onClick={() => onStartAction('fishing_menu', 0)}
          >
            {/* Named for what is actually out there. Anywhere not listed keeps
                the generic label. */}
            {location?.islet_kind ? 'Fish the Shoal' : WATER_LABELS[locationData?.location?.name ?? ''] ?? 'Fish the Water'}
          </button>
        )}

        {/* Places to fight (docs/combat-spec.md §8). Each opens its menu:
            take what comes, or pick a creature at a chosen spot. */}
        {fightingSpots.map(spot => (
          <button
            key={`fight-${spot.id}`}
            className={`location-action-btn ${currentAction === 'combat' ? 'active' : ''}`}
            onClick={() => onStartAction('fight_menu', spot.id)}
          >
            {spot.name}
          </button>
        ))}

        {/* The cask (services/brewing.ts): a town fixture, Mettlefell's alone. */}
        {locationData?.location?.has_cask && (
          <button className="location-action-btn" onClick={() => setCaskOpen(true)}>
            The Cask
          </button>
        )}

        {museum && (
          <button className="location-action-btn" onClick={() => setMuseumOpen(true)}>
            {museum.name}
          </button>
        )}

        <PortalDoors key={location?.id} locationId={location?.id} />

        {church && (
          <button className="location-action-btn" onClick={() => setChurchOpen(true)}>
            {church.name}
          </button>
        )}

        {/* Merchants here (routes/location.ts names the market). */}
        {locationData?.marketName && (
          <button className="location-action-btn" onClick={() => setMarketplaceOpen(true)}>
            {locationData.marketName}
          </button>
        )}


        {hasShops && (
          <button className="location-action-btn" onClick={() => setShopsOpen(true)}>
            Player Shops
            {shopUnseen > 0 && <span className="location-badge">{shopUnseen > 99 ? '99+' : shopUnseen}</span>}
          </button>
        )}

        {isHomestead && (
          <button
            className={`location-action-btn ${currentAction === 'farming' ? 'active' : ''}`}
            onClick={() => onStartAction('farm_panel', 0)}
          >
            {/* Straight to it: a Farmstead drop-down held this one button (Nathan, 2026-11-13). */}
            Your Homestead
          </button>
        )}

        {sharedHere.map(h => (
          <button key={h.propertyId} className="location-action-btn" onClick={() => setSharedOpen(h)}>
            {h.owner}&apos;s Store (shared)
          </button>
        ))}

        {/* Smithing — Emberra only */}
        {isEmberra && (
          <div className="location-submenu">
            <button
              className={`location-action-btn submenu-toggle ${forgeOpen ? 'open' : ''}`}
              onClick={() => setForgeOpen(!forgeOpen)}
            >
              {forgeOpen ? '▼' : '▶'} Forge
            </button>
            {forgeOpen && (
              <div className="submenu-items">

                {/* NPCs in forge submenu */}
                {/* Your own bench. Opens the tool rack whether or not anything
                    is on it: fitting the first tool is what sets it up, so
                    there is no separate "set up workstation" step any more. */}
                {questStatus === 'completed' ? (
                  <button
                    className="location-action-btn sub"
                    onClick={() => onStartAction('workstation_smithing', 0)}
                  >
                    Your Tool Rack
                    {!smithingStatus?.workstation?.is_active && (
                      <span className="station-tag warn">(incomplete)</span>
                    )}
                  </button>
                ) : (
                  <button className="location-action-btn sub locked" onClick={locked('Geoffrey')}>
                    Your Tool Rack
                    <span className="station-tag locked">(locked)</span>
                  </button>
                )}

                {/* Kiln: its own entry in the submenu, above the bench. */}
                {(questStatus === 'active' || questStatus === 'completed') && (
                  smithingStatus?.kilnStatus ? (
                    smithingStatus.kilnStatus.isReady ? (
                      <button
                        className="location-action-btn sub gold"
                        onClick={() => onStartAction('kiln_collect', 0)}
                      >
                        Collect Charc ({smithingStatus.kilnStatus.charcYield})
                      </button>
                    ) : (
                      <div className="location-action-info">
                        Kiln burning... {waitWords(minutesUntil(smithingStatus.kilnStatus.readyAt, clock))}
                      </div>
                    )
                  ) : (
                    <button
                      className="location-action-btn sub"
                      onClick={() => onStartAction('kiln_load', 0)}
                    >
                      Load Kiln
                    </button>
                  )
                )}

                {/* One bench, two halves. Smelting needs only the quest started;
                    the anvil needs it finished, so the menu opens either way and
                    the Anvil tab is simply empty until the player qualifies. */}
                {(questStatus === 'active' || questStatus === 'completed' || smithingStatus?.workstation?.is_active) ? (
                  <button
                    className={`location-action-btn sub ${(currentAction === 'smelting' || currentAction === 'crafting') ? 'active' : ''}`}
                    onClick={() => onStartAction('forge_menu', 0)}
                  >
                    Work the Forge
                    {!smithingStatus?.workstation?.is_active && (
                      <span className="station-tag warn">{lentHere('smithing') ? "(smith's forge)" : '(set up your tool rack)'}</span>
                    )}
                  </button>
                ) : (
                  <button className="location-action-btn sub locked" onClick={locked('Geoffrey')}>
                    Work the Forge
                    <span className="station-tag locked">(locked)</span>
                  </button>
                )}

              </div>
            )}
          </div>
        )}

        {/* A campfire, wherever it was lit. Temporary by nature, so it sits on
            its own rather than inside a town's submenu, and it reuses the same
            cookhouse menu: only the plain roasting recipes will run on it. */}
        {fireLeft !== null && (
          <button
            className={`location-action-btn ${currentAction === 'crafting' ? 'active' : ''}`}
            onClick={() => onStartAction('campfire_menu', 0)}
          >
            Your Campfire
            <span className="station-tag warn">
              ({Math.floor(fireLeft / 60)}m {String(fireLeft % 60).padStart(2, '0')}s)
            </span>
          </button>
        )}

        {/* Cooking: wherever a hearth may stand (Phoenwick, Farefield). Gated on Geomima's quest the same way the
            forge and workshop are gated on theirs: her hearth is a favour, not
            a public amenity. */}
        {isPhoenwick && (
          <div className="location-submenu">
            <button
              className={`location-action-btn submenu-toggle ${cookhouseOpen ? 'open' : ''}`}
              onClick={() => setCookhouseOpen(!cookhouseOpen)}
            >
              {cookhouseOpen ? '▼' : '▶'} Cookhouse
            </button>
            {cookhouseOpen && (
              <div className="submenu-items">
                {/* A hearth is mortared stone, so it is built once and never
                    carried. Until it exists there is no rack to open. */}
                {cookUnlocked && !hasHearth && (
                  <button
                    className="location-action-btn sub"
                    onClick={() => buildHearth()}
                  >
                    Build Your Hearth
                  </button>
                )}

                {cookUnlocked && hasHearth ? (
                  <button
                    className="location-action-btn sub"
                    onClick={() => onStartAction('workstation_cooking', 0)}
                  >
                    Your Tool Rack
                    {!cookingStation?.isActive && (
                      <span className="station-tag warn">(incomplete)</span>
                    )}
                  </button>
                ) : cookUnlocked ? null : (
                  <button className="location-action-btn sub locked" onClick={locked('Geomima')}>
                    Your Tool Rack
                    <span className="station-tag locked">(locked)</span>
                  </button>
                )}

                {/* Cook at your own hearth, or Geomima's where she keeps one;
                    Farefield has no hearth but your own. */}
                {cookUnlocked && !hasHearth && !lentHere('cooking') ? null : cookUnlocked ? (
                  <button
                    className={`location-action-btn sub ${currentAction === 'crafting' ? 'active' : ''}`}
                    onClick={() => onStartAction('cooking_menu', 0)}
                  >
                    Cook
                    {/* No hearth of your own means you are on hers, whatever
                        stray workstation row may exist. */}
                    {!hasHearth && (
                      <span className="station-tag warn">(her hearth)</span>
                    )}
                  </button>
                ) : (
                  <button className="location-action-btn sub locked" onClick={locked('Geomima')}>
                    Cook
                    <span className="station-tag locked">(locked)</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Carpentry — Verdale only */}
        {isVerdale && (
          <div className="location-submenu">
            <button
              className={`location-action-btn submenu-toggle ${workshopOpen ? 'open' : ''}`}
              onClick={() => setWorkshopOpen(!workshopOpen)}
            >
              {workshopOpen ? '▼' : '▶'} Workshop
            </button>
            {workshopOpen && (
              <div className="submenu-items">

                {carpentryStatus?.questStatus === 'completed' ? (
                  <button
                    className="location-action-btn sub"
                    onClick={() => onStartAction('workstation_carpentry', 0)}
                  >
                    Your Tool Rack
                    {!carpentryStatus?.workstation?.is_active && (
                      <span className="station-tag warn">(incomplete)</span>
                    )}
                  </button>
                ) : (
                  <button className="location-action-btn sub locked" onClick={locked('Geossica')}>
                    Your Tool Rack
                    <span className="station-tag locked">(locked)</span>
                  </button>
                )}

                {/* Open with a workshop to use, saw in hand or not: without one only
                    sawing waits, and the sawing menu says why. */}
                {(carpentryStatus?.hasAccess ?? carpentryStatus?.canSaw) ? (
                  <button
                    className={`location-action-btn sub ${(currentAction === 'sawing' || currentAction === 'crafting') ? 'active' : ''}`}
                    onClick={() => onStartAction('carpentry_menu', 0)}
                  >
                    Carpentry Workshop
                    {!carpentryStatus?.workstation?.is_active && (
                      <span className="station-tag warn">(carpenter's bench)</span>
                    )}
                  </button>
                ) : (
                  <button className="location-action-btn sub locked" onClick={locked('Geossica')}>
                    Carpentry Workshop
                    <span className="station-tag locked">(locked)</span>
                  </button>
                )}

              </div>
            )}
          </div>
        )}

        {/* Crafting: the craftworks where tanning stands, or a workbench (lapidary, Crafting Bench) elsewhere. */}
        {(isCaliwen || hasLapidary || hasCraftBench) && (
          <div className="location-submenu">
            <button
              className={`location-action-btn submenu-toggle ${craftworksOpen ? 'open' : ''}`}
              onClick={() => setCraftworksOpen(!craftworksOpen)}
            >
              {craftworksOpen ? '▼' : '▶'} {isCaliwen ? 'Craftworks' : 'Workbench'}
            </button>
            {craftworksOpen && (
              <div className="submenu-items">
                {isCaliwen && (<>

                {/* The tannery's tools (rack and barrel), like every other
                    bench's: what is in, what is missing. Above the vats. */}
                <button
                  className="location-action-btn sub"
                  onClick={() => onStartAction('workstation_tanning', 0)}
                >
                  Your Tannery
                  {!tanningStatus?.hasRack && (
                    <span className="station-tag warn">({tanningStatus?.partial ? 'incomplete' : 'not set up'})</span>
                  )}
                </button>

                {/* Tanning rack */}
                {!tanningStatus?.hasRack ? (
                  tanningStatus?.canSetup ? (
                    <button
                      className="location-action-btn sub"
                      onClick={() => onStartAction('tanning_setup', 0)}
                    >
                      Set Up Tannery
                    </button>
                  ) : (
                    <div className="location-action-info">
                      No tannery here. Build a rack and a barrel in Verdale.
                    </div>
                  )
                ) : (
                  <>
                    {(tanningStatus?.vats || []).map((vat: any) => (
                      vat.isReady ? (
                        <button
                          key={vat.id}
                          className="location-action-btn sub gold"
                          onClick={() => onStartAction('tanning_collect', vat.id)}
                        >
                          Collect {vat.yield}× {vat.outputItemName}
                        </button>
                      ) : (
                        <div key={vat.id} className="location-action-info">
                          {vat.hideCount} hide{vat.hideCount > 1 ? 's' : ''} soaking... {waitWords(minutesUntil(vat.readyAt, clock))}
                        </div>
                      )
                    ))}

                    {tanningStatus && tanningStatus.vatsInUse < tanningStatus.maxVats && (
                      <button
                        className="location-action-btn sub"
                        onClick={() => onStartAction('tanning_load', 0)}
                      >
                        Fill a Vat ({tanningStatus.vatsInUse}/{tanningStatus.maxVats})
                      </button>
                    )}
                  </>
                )}


                {/* Spinning and weaving (migration 20261103140000): your own
                    wheel and loom, or the public pair here at half speed. */}
                <button
                  className="location-action-btn sub"
                  onClick={() => onStartAction('workstation_textile', 0)}
                >
                  Your Spinning Wheel and Loom
                  {!textileStation?.slots?.some(s => s.filled.length > 0) && (
                    <span className="station-tag warn">(none yet)</span>
                  )}
                </button>
                <button
                  className={`location-action-btn sub ${currentAction === 'crafting' ? 'active' : ''}`}
                  onClick={() => onStartAction('textile_menu', 0)}
                >
                  Spinning and Weaving
                  {!textileStation?.slots?.some(s => s.filled.length > 0) && (
                    <span className="station-tag warn">(public wheel)</span>
                  )}
                </button>

                </>)}

                {/* The Crafting Bench (bench type 'crafting'): Caliwen's, and Wendhaven's. */}
                {hasCraftBench && (
                  <button
                    className={`location-action-btn sub ${currentAction === 'crafting' ? 'active' : ''}`}
                    onClick={() => onStartAction('crafting_menu', 0)}
                  >
                    Crafting Bench
                  </button>
                )}

                {/* Lapidary: gems are cut here, and later set into jewelry.
                    Gated on Geosper's quest like the other keepers' benches. */}
                {hasLapidary && (lapidaryUnlocked ? (
                  <>
                    <button
                      className="location-action-btn sub"
                      onClick={() => onStartAction('workstation_lapidary', 0)}
                    >
                      Your Lapidary
                      {!lapidaryStation?.isActive && (
                        <span className="station-tag warn">(incomplete)</span>
                      )}
                    </button>
                    {(lentHere('lapidary') || lapidaryStation?.isActive) && (
                      <button
                        className={`location-action-btn sub ${currentAction === 'crafting' ? 'active' : ''}`}
                        onClick={() => onStartAction('lapidary_menu', 0)}
                      >
                        Lapidary
                        {!lapidaryStation?.isActive && (
                          <span className="station-tag warn">(Geosper's wheel)</span>
                        )}
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button className="location-action-btn sub locked" onClick={locked('Geosper')}>
                      Your Lapidary
                      <span className="station-tag locked">(locked)</span>
                    </button>
                    <button className="location-action-btn sub locked" onClick={locked('Geosper')}>
                      Lapidary
                      <span className="station-tag locked">(locked)</span>
                    </button>
                  </>
                ))}

              </div>
            )}
          </div>
        )}
        {/* Tally board. Top level and unconditional: it reports work from
            everywhere, so it must be reachable everywhere, and it doubles as
            the prompt to raise one. Always the last link (Nathan, 2026-11-25). */}
        {showTallyLink === true && (
          <button className="location-action-btn" onClick={() => setTallyOpen(true)}>
            Tally Board
          </button>
        )}
      </div>

      {!tabbed && <div className="divider" />}

      {/* Players at location */}
      <div className="location-panel-section" hidden={!shown('people')}>
        {!tabbed && <div className="panel-title">Players Here</div>}

        {/* NPCs are people standing in the room, so they belong in the list of
            people standing in the room — pinned above the players and sorted
            among themselves. Clicking one opens their dialogue. */}
        {[...npcs].sort((a, b) => a.name.localeCompare(b.name)).map(npc => (
          <div key={`npc-${npc.id}`} className="location-player location-npc">
            {/* Name first, so NPC names sit on the same left edge as player
                names. The tag trails the name as a label rather than leading it
                as a bullet, which would indent every NPC out of line. */}
            <span
              className="location-player-name npc-name"
              style={{ cursor: 'pointer' }}
              onClick={() => npc.opens === 'crier_poll'
                ? window.dispatchEvent(new CustomEvent('talaran:open-crier'))
                : setActiveNpcId(npc.id)}
              title={npc.title ? `${npc.name}, ${npc.title}` : npc.name}
            >
              {npc.name}
            </span>
            <span className="location-npc-tag">NPC</span>
          </div>
        ))}

        {playersHere.length === 0 ? (
          npcs.length === 0 && <p className="location-panel-empty">No other players here.</p>
        ) : (
          playersHere.map(p => (
            <div key={p.id} className="location-player">
              <span
                className={`location-player-name gold-text${p.name_color ? ` name-color-${p.name_color}` : ''}`}
                style={{ cursor: 'pointer' }}
                onClick={() => onViewProfile?.(p.id)}
              >
                {/* Badge and pet inside the name span, so they sit against
                    the last letter. The guild tag is pushed to the far right by
                    its own margin, and a badge out there reads as another tag
                    rather than as part of who you are. On a column too narrow
                    for all three, the name gives way with an ellipsis and the
                    badge and pet keep their size: they once fell onto a line of
                    their own and doubled the row (Nathan, 2026-11-30). */}
                <span className="location-player-text">{p.username}</span>
                <Badge badgeKey={p.badge_key} glyph={p.badge} size={20} title="A feat badge" />
                <PetMark petKey={p.pet_key} emoji={p.pet_emoji} size={24} title="A pet" />
              </span>
              {/* Trails the name, matching chat and the highscores. Outside the
                  clickable name so it does not read as part of the profile
                  link. */}
              {p.guild_tag && <span className="location-guild-tag">[{p.guild_tag}]</span>}
              {locationData?.tradeHere && p.id !== currentPlayerId && (
                <button
                  className="btn location-trade-btn"
                  style={{ fontSize: '11px', padding: '2px 6px' }}
                  onClick={() => onRequestTrade?.(p.id)}
                >
                  Trade
                </button>
              )}
            </div>
          ))
        )}
      </div>

      {!tabbed && <div className="divider" />}

      {/* Ground items */}
      <div className="location-panel-section" hidden={!shown('ground')}>
        {!tabbed && (
          <div className="panel-title">
            <span>On the Ground</span>
          </div>
        )}
        {showTakeBack && (
          <div className="ground-take-back">
            <button className="btn btn-gold" disabled={takingBack} onClick={takeBack}>
              Take back your things ({ownPrivate.length})
            </button>
            <span className="muted-text">
              Only you can see these for {Math.max(1, Math.ceil((privateUntil - groundClock) / 60000))} more minute{Math.ceil((privateUntil - groundClock) / 60000) > 1 ? 's' : ''}.
            </span>
          </div>
        )}
        {groundItems.length === 0 ? (
          <p className="location-panel-empty">Nothing on the ground.</p>
        ) : (
          <div className="ground-items-grid">
            {groundItems.map(item => (
              <div
                key={item.id}
                className="ground-item-slot"
                {...hoverProps(item, 'Left-click to pick up')}
                onClick={() => handlePickup(item.id)}
              >
                <img
                  src={getItemIcon(item.name)}
                  alt={item.name}
                  className="inventory-item-icon"
                  onError={e => {
                    e.currentTarget.style.display = 'none'
                    e.currentTarget.nextElementSibling?.removeAttribute('style')
                  }}
                />
                <span className="inventory-item-text" style={{ display: 'none' }}>{item.name.split(' ')[0]}</span>
                {item.quantity > 1 && (
                  <span className="inventory-item-qty">{item.quantity}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {confirmHearth && (
        <ConfirmModal
          message={`Build a hearth here? It takes ${confirmHearth.cost.map(c => `${c.qty} ${c.itemName.toLowerCase()}`).join(', ')}${confirmHearth.tool ? `, a ${confirmHearth.tool.toLowerCase()} in hand` : ''}, and about ${Math.round(confirmHearth.seconds / 60)} minutes. Once it is set it stays here for good.`}
          confirmLabel="Build It"
          onConfirm={async () => {
            setConfirmHearth(null)
            try {
              const res = await apiFetch<{ message: string; timerSeconds: number }>(
                '/api/workstations/hearth', { method: 'POST' },
              )
              // The action exists server-side now, but nothing on screen knows
              // it. Hand the timer up the same way husbandry does, or the
              // player sees nothing happen and tries again.
              onStartAction('build_hearth', res.timerSeconds)
            } catch (err: any) {
              window.dispatchEvent(new CustomEvent('talaran:notice', {
                detail: { message: err.message || 'That did not work.', type: 'error' },
              }))
            }
          }}
          onCancel={() => setConfirmHearth(null)}
        />
      )}

      {activeNpcId && (
        <NPCDialogue
          npcId={activeNpcId}
          onClose={() => setActiveNpcId(null)}
          onInteraction={refreshStations}
          onOpen={(what) => { if (what === 'tavern') setTavernOpen(true) }}
        />
      )}

      {hallWorkOpen && (
        <HallWorkPanel
          onClose={() => setHallWorkOpen(false)}
          onStartBuild={(item, hallId) => onStartAction('guild_build', `${item}|hall:${hallId}`)}
        />
      )}

      {slipOpen && (
        <SlipPanel
          onClose={() => setSlipOpen(false)}
          onStartBuild={(boat, item, owner) => onStartAction('vessel_build', owner ? `${boat}|${item}|${owner}` : `${boat}|${item}`)}
          onPutToSea={(boat) => onStartAction('voyage', `sail:${boat}`)}
        />
      )}

      {/* A tavern with no bard is a plain taproom: rounds and the keeper's ale, no Chronicle. */}
      {tavernOpen && locationData?.tavern && !locationData.tavern.bard_npc_id && (
        <TaproomPanel
          name={locationData.tavern.name}
          description={locationData.tavern.description}
          onClose={() => setTavernOpen(false)}
        />
      )}
      {tavernOpen && !(locationData?.tavern && !locationData.tavern.bard_npc_id) && (
        <TavernPanel
          onClose={() => setTavernOpen(false)}
          selfName={selfName ?? null}
          onViewProfile={(id) => { setTavernOpen(false); onViewProfile?.(id) }}
        />
      )}

      {tallyOpen && <TallyBoardPanel onClose={() => setTallyOpen(false)} />}
      {caskOpen && <CaskPanel onClose={() => setCaskOpen(false)} />}

      {sharedOpen && (
        <SharedStoragePanel
          propertyId={sharedOpen.propertyId}
          owner={sharedOpen.owner}
          onClose={() => setSharedOpen(null)}
          onEnded={() => onLocationRefresh?.()}
        />
      )}

      {shopsOpen && (
        <ShopsMenu
          onClose={() => setShopsOpen(false)}
          onChanged={handleGoldChanged}
          onManage={() => setMyShopOpen(true)}
          onActionStarted={(secs, type) => { setShopsOpen(false); onStartAction(type === 'shop_upgrade' ? 'shop_upgrade' : 'shop_build', secs) }}
        />
      )}

      {myShopOpen && (
        <MyShopMenu
          onClose={() => { setMyShopOpen(false); refreshShopBadge() }}
          onChanged={handleGoldChanged}
          onActionStarted={(secs) => { setMyShopOpen(false); onStartAction('shop_upgrade', secs) }}
        />
      )}

      {churchOpen && church && (
        <ChurchPanel churchId={church.id} onClose={() => setChurchOpen(false)}
          onKeepVigil={(key) => { setChurchOpen(false); onStartAction('spell_vigil', key) }} />
      )}

      {museumOpen && museum && (
        <MuseumPanel museumId={museum.id} onClose={() => setMuseumOpen(false)} />
      )}

      {merchantOpen && (
        <TravellingMerchantMenu
          onClose={() => setMerchantOpen(false)}
          onGoldChanged={handleGoldChanged}
        />
      )}

      {marketplaceOpen && (
        <MarketplaceMenu
          name={locationData?.marketName ?? 'Marketplace'}
          onClose={() => setMarketplaceOpen(false)}
          onGoldChanged={handleGoldChanged}
        />
      )}

      {tooltipEl}
    </aside>
  )
}