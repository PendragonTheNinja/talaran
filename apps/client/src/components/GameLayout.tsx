import { useState, useCallback, useEffect, useRef, cloneElement, lazy, Suspense, type ReactElement } from 'react'
import { islandMapSrc } from '../lib/islandMap'
import TopNav from './TopNav'
import LeftPanel from './LeftPanel'
import GameView from './GameView'
import RightPanel from './RightPanel'
import ChatPanel, { CHAT_OPEN_EVENT } from './ChatPanel'
import LocationPanel from './LocationPanel'
import { Player } from '../types'
import { apiFetch } from '../lib/api'
import { getSocket, onSocket } from '../lib/socket'
import './GameLayout.css'
import ForgeMenu from './ForgeMenu'
import CarpentryMenu from './CarpentryMenu'
import CraftingMenu from './CraftingMenu'
import TalarFillMenu from './TalarFillMenu'
import GuildPanel from './GuildPanel'
import MessagesPanel from './MessagesPanel'
import NewsPanel from './NewsPanel'
import HighscoresPanel from './HighscoresPanel'
import EventsPanel from './EventsPanel'
import { useWorldEvents, runningEventCount } from '../lib/worldEvents'
import SettingsPanel from './SettingsPanel'
import PlayerProfile from './PlayerProfile'
import TavernPanel from './TavernPanel'
import { getSkipConfirm, setSkipConfirm } from '../lib/confirmPrefs';
import { useIsMobile, useWidthBelow, SIDE_STACK_BREAKPOINT } from '../lib/useIsMobile'
import MobileShell from './MobileShell'
import EquipmentPanel, { type CombatProfile } from './EquipmentPanel'
import SkillsPanel from './SkillsPanel'
import MiniMap from './MiniMap'
import PlayerStats from './PlayerStats'
import QuestsView from './QuestsView'
import FeatsPanel from './FeatsPanel'
import HuntingMenu from './HuntingMenu'
import FightMenu from './FightMenu'
import BestiaryPanel from './BestiaryPanel'
import type { FightingSpot } from '../lib/combat'
import ForagingMenu from './ForagingMenu'
import WorkstationPanel from './WorkstationPanel'
import FishingMenu from './FishingMenu'
import FarmPanel from './FarmPanel'
import { syncThemeFromServer } from '../lib/theme'
import SupportPanel from './SupportPanel'
import JournalPanel from './JournalPanel'
import type { SupportTab } from '../lib/talerStore'
import { backdropClose } from '../lib/backdrop'
import ErrorBoundary from './ErrorBoundary'
import FriendsPanel from './FriendsPanel'
import { useFriends, WHISPER_TO_EVENT, OPEN_PROFILE_EVENT } from '../lib/friends'
import { watchSessionXp } from '../lib/sessionXp'

// Opened now and then, so fetched when first opened (audit 2026-11-09, D2).
const ForumPanel = lazy(() => import('./ForumPanel'))
const ManualPanel = lazy(() => import('./ManualPanel'))
const AdminPanel = lazy(() => import('./AdminPanel'))

/** The old tool rack links, and the menu each now opens at its Tool Rack tab. */
const RACK_MENUS: Record<string, { menu: string }> = {
  workstation_smithing: { menu: 'forge_menu' },
  workstation_carpentry: { menu: 'carpentry_menu' },
  workstation_cooking: { menu: 'cooking_menu' },
  workstation_lapidary: { menu: 'lapidary_menu' },
  workstation_textile: { menu: 'textile_menu' },
}
/** Each station menu, and the workstation type whose rack it carries. */
const MENU_RACKS: Record<string, string> = {
  forge_menu: 'smithing',
  carpentry_menu: 'carpentry',
  cooking_menu: 'cooking',
  lapidary_menu: 'lapidary',
  textile_menu: 'textile',
}

interface Skill {
  id: number
  name: string
  type: string
  xp: number
  level: number
  xpToNext: number
}

interface PlayerData {
  player: Player
  skills: Skill[]
  totalLevel: number
  totalXp: number
  /** From the server (lib/combatMath.ts on the server); never worked out here. */
  combatLevel?: number
  hp?: { current: number; max: number }
  /** The reservoir (services/talar.ts). */
  talar?: { current: number; max: number }
  currentAction: any
}

interface LocationData {
  location: {
    id: number
    name: string
    region: string
    type: string
    description: string
    /** Gems are filled here (services/talar.ts). */
    is_rift?: boolean
    /** Hulls are laid down here (services/boats.ts). */
    has_slip?: boolean
    /** An islet (services/voyages.ts): reached only by sea. */
    islet_kind?: string | null
  } | null
  nodes: {
    id: number
    skill: string
    name: string
    required_level: number
    xp_reward: number
  }[]
  connections: any[]
  allLocations: any[]
  /** Places to fight here (routes/location.ts). */
  fightingSpots?: FightingSpot[]
  /** The boats the player owns, sent where a sea road starts (routes/location.ts). */
  ownBoats?: { key: string; name: string }[]
}

interface InventoryItem {
  id: number
  item_id: number
  name: string
  type: string
  subtype: string | null
  quality: string | null
  tier: number
  description: string
  quantity: number
  slot?: string
}

interface EquipmentData {
  head: any | null
  neck: any | null
  back: any | null
  chest: any | null
  mainhand: any | null
  offhand: any | null
  legs: any | null
  hands: any | null
  feet: any | null
  finger: any | null
  mount: any | null
  trophy: any | null
}

interface GameLayoutProps {
  player: Player
  playerData: PlayerData | null
  locationData: LocationData | null
  inventoryData: InventoryItem[]
  equipmentData: EquipmentData | null
  combatProfile?: CombatProfile | null
  onLogout: () => void
  onPlayerDataUpdate: () => void
  onEquipmentUpdate: () => void
  onInventoryUpdate: () => void
  veinsData: any[]
  onLocationDataUpdate: () => void
  tradeMode?: boolean
  activeTrade?: { tradeId: number; otherPlayer: { id: number; username: string } } | null
  onNotify?: (message: string) => void
}

export default function GameLayout({
  player,
  playerData,
  locationData,
  inventoryData,
  equipmentData,
  combatProfile,
  onLogout,
  onPlayerDataUpdate,
  onEquipmentUpdate,
  onInventoryUpdate,
  veinsData,
  onLocationDataUpdate,
  tradeMode,
  activeTrade,
  onNotify,
}: GameLayoutProps) {
  // keepResult: the next road of a journey of several, so the arrival card stays up (GameView).
  const [travelStatus, setTravelStatus] = useState<{ message: string; seconds: number; keepResult?: boolean } | null>(null)

  // Apply the player's saved theme once logged in (server preference wins)
  useEffect(() => {
    syncThemeFromServer()
  }, [])

  // Restore travel status on refresh. Only when nothing is shown: the player
  // data is re-read on every arrival, and on a journey of several roads the
  // next road is already on screen with the last road's card kept up
  // (onContinueTravel). Replacing it here cleared that card a moment after it
  // appeared, and lost the "on the way to" line (Nathan, 2026-12-04).
  const keepShownJourney = (prev: { message: string; seconds: number; keepResult?: boolean } | null) =>
    prev && prev.seconds > 0 ? prev : null
  useEffect(() => {
    if (!playerData?.currentAction) return
    if (playerData.currentAction.action_type !== 'traveling') return

    const now = new Date().getTime()
    const completesAt = new Date(playerData.currentAction.completes_at).getTime()
    const secondsLeft = Math.max(0, Math.round((completesAt - now) / 1000))

    // A sea leg says only that the player is at sea: which islet is chance,
    // and is told on landing (server services/voyages.ts).
    const data = String((playerData.currentAction as { action_data?: unknown }).action_data ?? '')
    if (secondsLeft > 0 && data.includes('"sea"')) {
      void Promise.resolve().then(() => setTravelStatus({ message: 'At sea...', seconds: secondsLeft }))
      return
    }

    if (secondsLeft > 0) {
      const destination = playerData.currentAction.location_id
      // Fetch destination name
      apiFetch<{ location: { name: string } }>(`/api/location/${destination}`)
        .then(data => {
          setTravelStatus(prev => keepShownJourney(prev) ?? {
            message: `Traveling to ${data.location?.name || 'destination'}...`,
            seconds: secondsLeft,
          })
        })
        .catch(() => {
          setTravelStatus(prev => keepShownJourney(prev) ?? {
            message: 'Traveling...',
            seconds: secondsLeft,
          })
        })
    }
  }, [playerData])

  // `id` is whatever the action needs: a node id, a recipe id, or a key like
  // 'ambren' for smelting. It has always carried both; the type said number and
  // the string cases were errors nobody saw, because the root tsconfig has
  // "files": [] and `tsc --noEmit` checks nothing without -p tsconfig.app.json.
  const [gameViewAction, setGameViewAction] = useState<{ type: string; id: number | string; text?: string } | null>(null)

  // Remembers an action blocked by a bot check, so it auto-runs once the check passes.
  // What a bot check interrupted, to run once it is answered. `replacesWork`
  // marks a journey (a road or a voyage): it goes ahead even when answering the
  // check resumed other work, since leaving replaces that work; anything else
  // gives way to the resumed work, as before (forum, 2026-11-30: a voyage
  // clicked mid-chop was silently dropped).
  // Which station menus may show their Tool Rack tab, and whether to open on it.
  const [rackOpen, setRackOpen] = useState<Record<string, boolean>>({})
  const [rackFirst, setRackFirst] = useState(false)
  const pendingActionRef = useRef<{ fn: () => void; replacesWork: boolean } | null>(null)
  const rememberPendingAction = (fn: () => void, replacesWork = false) => { pendingActionRef.current = { fn, replacesWork } }

  /**
   * A blocked action always has to land somewhere visible.
   *
   * A 423 means a bot check is waiting, and the check is drawn inside the
   * action pane. On mobile the map is a separate tab, so tapping a road while
   * a check was pending stored the action, returned quietly, and left the
   * player looking at the same map with nothing to suggest the game had
   * noticed. They tap again, and again, and conclude it is broken.
   *
   * Sending them to the action pane makes the check the thing they see, which
   * is the whole point of raising one.
   */
  const blockedByBotCheck = (retry: () => void, replacesWork = false) => {
    rememberPendingAction(retry, replacesWork)
    setFocusAction(n => n + 1)
  }
  // A station's Tool Rack tab (WorkstationPanel's RackTab), when its menu may show one.
  // A tool in or out re-reads whether the bench is complete, which sets its speed.
  const rackFor = (station: string, title: string) => rackOpen[station] ? {
    type: station,
    title,
    onInventoryUpdate,
    onChanged: () => {
      setSmithingStatusKey(k => k + 1)
      if (station === 'smithing') apiFetch<{ workstation?: { is_active?: boolean } | null }>('/api/smithing/status').then(st => setSmithingStationActive(!!st?.workstation?.is_active)).catch(() => { })
      if (station === 'carpentry') apiFetch<{ workstation?: { is_active?: boolean } | null }>('/api/carpentry/status').then(st => setCarpentryStationActive(!!st?.workstation?.is_active)).catch(() => { })
    },
  } : null

  const runPendingAction = (resumedWork = false) => {
    const pending = pendingActionRef.current
    pendingActionRef.current = null
    if (pending && (!resumedWork || pending.replacesWork)) pending.fn()
  }
  const [showKilnModal, setShowKilnModal] = useState(false)
  const [showForgeMenu, setShowForgeMenu] = useState(false)
  const [smithingStatusKey, setSmithingStatusKey] = useState(0)
  const [showSmeltModal, setShowSmeltModal] = useState(false)
  const [smeltSkipConfirm, setSmeltSkipConfirm] = useState(false)
  const [smeltRecipe, setSmeltRecipe] = useState<any>(null)
  const [smeltMetalType, setSmeltMetalType] = useState<string>('ambren')

  const [showCarpentryMenu, setShowCarpentryMenu] = useState(false)
  const [showCraftingMenu, setShowCraftingMenu] = useState(false)
  const [showLapidaryMenu, setShowLapidaryMenu] = useState(false)
  const [showTextileMenu, setShowTextileMenu] = useState(false)
  const [showTalarFill, setShowTalarFill] = useState(false)
  const [showCookingMenu, setShowCookingMenu] = useState(false)
  const [cookingAtFire, setCookingAtFire] = useState(false)
  const [carpentryStationActive, setCarpentryStationActive] = useState(false)
  // The book of tidings, opened on a day from a chat line or the "Wenna sang
  // of you" notice (ChronicleNotice.tsx), wherever the player is.
  const [chronicleDay, setChronicleDay] = useState<string | null>(null)
  useEffect(() => {
    const open = (e: Event) => setChronicleDay((e as CustomEvent<{ dayKey: string }>).detail?.dayKey ?? null)
    window.addEventListener('talaran:open-chronicle', open)
    return () => window.removeEventListener('talaran:open-chronicle', open)
  }, [])
  // Why sawing cannot start here (no saw in hand), or that it runs at Geossica's bench.
  const [carpentrySawNote, setCarpentrySawNote] = useState<string | null>(null)
  const [smithingStationActive, setSmithingStationActive] = useState(false)
  const [showTanningModal, setShowTanningModal] = useState(false)
  const [tanningStatus, setTanningStatus] = useState<any>(null)
  const [tanningRecipeId, setTanningRecipeId] = useState<number | null>(null)
  const [tanningHideCount, setTanningHideCount] = useState(1)
  const [tanningError, setTanningError] = useState<string | null>(null)

  const [externalMessage, setExternalMessage] = useState<{ text: string; type: 'success' | 'info' | 'error' } | null>(null)

  const [dropMode, setDropMode] = useState(false)
  const [dropAmount, setDropAmount] = useState(1)
  const [storeMode, setStoreMode] = useState(false)
  const [storeAmount, setStoreAmount] = useState(1)
  const [storeRefresh, setStoreRefresh] = useState(0)

  // Deposit into the property store the player is standing at (mirrors drop mode).
  const handleStoreItem = async (itemId: number, quantity: number) => {
    try {
      await apiFetch('/api/property/storage/deposit', {
        method: 'POST',
        body: JSON.stringify({ itemId, quantity }),
      })
      onInventoryUpdate()
      setStoreRefresh(k => k + 1)
    } catch (err) {
      console.error(err)
    }
  }
  const [groundItemsKey, setGroundItemsKey] = useState(0)
  // The location the ground list belongs to, read by the socket handler below
  // without re-subscribing every time the player moves.
  const groundLocationRef = useRef<number | null>(null)
  const groundLocationId = locationData?.location?.id ?? null
  useEffect(() => { groundLocationRef.current = groundLocationId }, [groundLocationId])

  // Refresh the ground list when items here turn public, expire, or are picked
  // up (the server sends ground_items_changed from services/groundItems.ts).
  useEffect(() => {
    const onGroundChanged = ({ locationId }: { locationId: number }) => {
      if (locationId === groundLocationRef.current) setGroundItemsKey(k => k + 1)
    }
    let subscribed: ReturnType<typeof getSocket> = null
    const interval = setInterval(() => {
      const socket = getSocket()
      if (!socket) return
      clearInterval(interval)
      socket.on('ground_items_changed', onGroundChanged)
      subscribed = socket
    }, 100)
    return () => {
      clearInterval(interval)
      subscribed?.off('ground_items_changed', onGroundChanged)
    }
  }, [])

  const [showAdmin, setShowAdmin] = useState(false)
  const [adminClosing, setAdminClosing] = useState(false)

  const [showSettings, setShowSettings] = useState(false)
  // Settings opened at a tab from elsewhere (lib/avatar.ts openSettings), e.g.
  // the Change link under your picture on the Stats screen.
  const [settingsTab, setSettingsTab] = useState<'profile' | 'themes' | 'chat' | 'game' | undefined>(undefined)
  const [showSupport, setShowSupport] = useState(false)
  const [showJournal, setShowJournal] = useState(false)
  // Support opened at a tab from elsewhere (lib/talerStore.ts openSupport),
  // e.g. "More themes" in Settings. Bumped so asking again remounts at the tab.
  const [supportTab, setSupportTab] = useState<{ tab?: SupportTab; n: number }>({ n: 0 })
  const [settingsClosing, setSettingsClosing] = useState(false)

  const skillsPanelEl = (
    <SkillsPanel
      skills={playerData?.skills || []}
      playerName={player.username}
      totalLevel={playerData?.totalLevel}
      totalXp={playerData?.totalXp}
      combatLevel={playerData?.combatLevel}
      gold={playerData?.player?.gold}
    />
  )
  /* Bumped whenever something happens that the player should be watching.
     MobileShell switches to the action view on any change; on desktop the
     action scene is always on screen, so nothing reads it. */
  const [focusAction, setFocusAction] = useState(0)

  const isMobile = useIsMobile()
  // A narrow desktop window (half a 1920 screen): the place panel joins the right column.
  const sideStack = useWidthBelow(SIDE_STACK_BREAKPOINT)

  const [showHuntingMenu, setShowHuntingMenu] = useState(false)
  // The fighting spot whose menu is open, by id.
  const [fightSpotId, setFightSpotId] = useState<number | null>(null)
  const [showForagingMenu, setShowForagingMenu] = useState(false)
  // Which workstation's tool rack is open, or null. One piece of state serves
  // the forge, the carpentry bench, the cookhouse and the apiary.
  const [openWorkstation, setOpenWorkstation] = useState<{ type: string; title: string } | null>(null)
  const [showFishingMenu, setShowFishingMenu] = useState(false)
  const [showFarmPanel, setShowFarmPanel] = useState(false)

  /**
   * Deposit mode ends with the window that offers it.
   *
   * It used to survive the homestead closing, and since the only sign it was on
   * lived inside that window, a player who closed it and carried on tapping
   * their inventory was silently posting things into storage. One reported
   * watching two horses vanish one after another and believed he had destroyed
   * them; they were in the store the whole time.
   *
   * A mode with no visible state is a trap, so it is cleared here rather than
   * at each of the several places the window can close.
   */
  useEffect(() => {
    if (!showFarmPanel && storeMode) setStoreMode(false)
  }, [showFarmPanel, storeMode])

  const handleTravel = async (toLocationId: number, toLocationName: string, _travelTime: number, mode?: string) => {
    try {
      const res = await apiFetch<{ travelTime: number; message: string }>('/api/travel/start', {
        method: 'POST',
        // A sea road is crossed by the ferry or in a boat of the player's own (routes/travel.ts).
        body: JSON.stringify(mode ? { toLocationId, mode } : { toLocationId }),
      })
      setTravelStatus({ message: mode ? res.message : `Traveling to ${toLocationName}...`, seconds: res.travelTime })
      // On mobile the map is its own tab, so tapping a road there left the
      // player staring at the same map wondering whether anything happened.
      // Send them to where the journey is actually visible.
      setFocusAction(n => n + 1)
    } catch (err: any) {
      if (err.status === 423) { blockedByBotCheck(() => handleTravel(toLocationId, toLocationName, _travelTime, mode), true); return }
      setTravelStatus({ message: err.message || 'Could not travel there', seconds: 0 })
    }
  }

  // A journey of several roads (TravelTo.tsx; server routes/travel.ts /route).
  const handleRoute = async (toLocationId: number) => {
    try {
      const res = await apiFetch<{ travelTime: number; message: string; destination: string; route?: { to: string } }>('/api/travel/route', {
        method: 'POST',
        body: JSON.stringify({ toLocationId }),
      })
      setTravelStatus({
        message: res.route ? `Traveling to ${res.destination}, on the way to ${res.route.to}...` : `Traveling to ${res.destination}...`,
        seconds: res.travelTime,
      })
      setFocusAction(n => n + 1)
    } catch (err) {
      const e = err as { status?: number; message?: string }
      if (e.status === 423) { blockedByBotCheck(() => handleRoute(toLocationId), true); return }
      setTravelStatus({ message: e.message || 'Could not travel there', seconds: 0 })
    }
  }

  // A voyage (server services/voyages.ts): 'sail:<boat>' from a port, 'on'
  // to another islet, or 'home'. Each leg is an ordinary journey to the server.
  const handleVoyage = async (what: string) => {
    const [path, boat] = what.split(':')
    try {
      const res = await apiFetch<{ travelTime: number; message: string | null }>(`/api/voyages/${path}`, {
        method: 'POST',
        body: JSON.stringify(boat ? { boat } : {}),
      })
      setTravelStatus({ message: res.message || (path === 'home' ? 'Sailing home...' : 'At sea...'), seconds: res.travelTime })
      setFocusAction(n => n + 1)
    } catch (err) {
      const e = err as { status?: number; message?: string }
      if (e.status === 423) { blockedByBotCheck(() => handleVoyage(what), true); return }
      // Said where it is seen: a zero-second travel bar vanished at once, so a
      // refusal looked like nothing happening (forum, 2026-11-30).
      setExternalMessage({ text: e.message || 'You could not put to sea.', type: 'error' })
    }
  }

  const handleKilnCollect = async () => {
    try {
      const res = await apiFetch<{ timerSeconds: number }>('/api/smithing/kiln/collect/start', {
        method: 'POST',
      })
      setGameViewAction({ type: 'kiln_collecting', id: res.timerSeconds })
    } catch (err: any) {
      if (err.status === 423) { blockedByBotCheck(() => handleKilnCollect()); return }
      setExternalMessage({ text: err.message || 'Could not collect Charc.', type: 'error' })
    }
  }

  const handleTanningSetup = async () => {
    try {
      await apiFetch('/api/tanning/setup', { method: 'POST' })
      setExternalMessage({ text: 'Your tanning rack is ready.', type: 'success' })
      onInventoryUpdate()
      setSmithingStatusKey(k => k + 1)
    } catch (err: any) {
      setExternalMessage({
        text: err.message || 'Could not set up the tannery.',
        type: 'error'
      })
    }
  }

  const handleTanningCollect = async (jobId: number) => {
    try {
      const res = await apiFetch<any>('/api/tanning/collect', {
        method: 'POST',
        body: JSON.stringify({ jobId }),
      })
      setExternalMessage({
        text: `Collected ${res.quantity}x ${res.itemName} (+${res.xpAwarded} Crafting XP).`,
        type: 'success'
      })
      onInventoryUpdate()
      setSmithingStatusKey(k => k + 1)
    } catch (err: any) {
      setExternalMessage({ text: err.message || 'Could not collect from the rack.', type: 'error' })
    }
  }

  const handleTanningLoad = async () => {
    if (!tanningRecipeId) return
    setTanningError(null)
    try {
      await apiFetch('/api/tanning/load', {
        method: 'POST',
        body: JSON.stringify({ recipeId: tanningRecipeId, hideCount: tanningHideCount }),
      })
      setShowTanningModal(false)
      setExternalMessage({ text: 'Your hides are soaking.', type: 'success' })
      onInventoryUpdate()
      setSmithingStatusKey(k => k + 1)
    } catch (err: any) {
      setTanningError(err.message || 'Could not load the rack.')
    }
  }

  const handleLocationAction = useCallback((type: string, id: number | string) => {
    // A station's tool rack is a tab inside its menu (Nathan, 2026-11-30), not
    // a panel of its own: the old link opens the menu at that tab. A menu
    // opened with id 1 may show the rack (the location panel says whether the
    // player has a bench of their own there); the tannery keeps its own panel.
    const rackMenu = RACK_MENUS[type]
    if (rackMenu) {
      type = rackMenu.menu
      id = 1
      setRackFirst(true)
    } else if (MENU_RACKS[type]) {
      setRackFirst(false)
    }
    if (MENU_RACKS[type]) {
      const station = MENU_RACKS[type]
      setRackOpen(r => ({ ...r, [station]: id === 1 }))
    }
    if (type === 'travel') {
      const conn = locationData?.connections.find((c: any) => c.to_location_id === id)
      if (conn) handleTravel(id as number, conn.to_location_name, conn.base_travel_time)
    } else if (type === 'cross') {
      // A sea crossing from the location panel: "<to id>|ferry" or "<to id>|<boat key>".
      const [to, mode] = String(id).split('|')
      const conn = locationData?.connections.find((c: { to_location_id: number }) => c.to_location_id === Number(to))
      if (conn && mode) handleTravel(Number(to), conn.to_location_name, conn.base_travel_time, mode)
    } else if (type === 'voyage') {
      handleVoyage(String(id))
    } else if (type === 'kiln_load') {
      setKilnError(null)
      setKilnLogCount(20)
      apiFetch<any>('/api/smithing/status').then(s => {
        if (s.maxLogs) setKilnMaxLogs(s.maxLogs)
        if (s.logCounts) setKilnLogCounts(s.logCounts)
      }).catch(() => { })
      setShowKilnModal(true)
    } else if (type === 'kiln_collect') {
      handleKilnCollect()
    } else if (type === 'workstation_tanning') {
      // Fresh vats, so the rack and barrel show as locked while hides soak.
      apiFetch<{ vatsInUse?: number }>('/api/tanning/status').then(st => setTanningStatus(st)).catch(() => { })
      setOpenWorkstation({ type: 'tanning', title: 'Your Tannery' })
    } else if (type === 'textile_menu') {
      setShowTextileMenu(true)
    } else if (type === 'forge_menu') {
      apiFetch<any>('/api/smithing/status')
        .then(st => setSmithingStationActive(!!st?.workstation?.is_active))
        .catch(() => setSmithingStationActive(false))
      setShowForgeMenu(true)
    } else if (type === 'carpentry_menu') {
      apiFetch<any>('/api/carpentry/status')
        .then(st => {
          setCarpentryStationActive(!!st?.workstation?.is_active)
          // Sawing needs a saw in hand at your own workshop; Geossica's bench lends
          // hers (server canSawHere). Say why it cannot start, or that it is the bench,
          // before the player picks a log.
          setCarpentrySawNote(!st?.canSaw ? (st?.sawError ?? null)
            : st?.usingBench ? "You will saw at Geossica's bench, at half speed." : null)
        })
        .catch(() => setCarpentryStationActive(false))
      setShowCarpentryMenu(true)
    } else if (type === 'smelting') {
      if (getSkipConfirm('smelt')) {
        setGameViewAction({ type, id })
      } else {
        setSmeltMetalType(id as string)
        setSmeltSkipConfirm(false)
        setSmeltRecipe(null)
        apiFetch<any>('/api/smithing/recipes')
          .then(d => setSmeltRecipe((d.recipes?.smelt || []).find((s: any) => s.key === id) || null))
          .catch(() => { })
        setShowSmeltModal(true)
      }
    } else if (type === 'hunting_menu') {
      setShowHuntingMenu(true)
    } else if (type === 'fight_menu') {
      setFightSpotId(Number(id))
    } else if (type === 'foraging_menu') {
      setShowForagingMenu(true)
    } else if (type === 'fishing_menu') {
      setShowFishingMenu(true)
    } else if (type === 'farm_panel') {
      setShowFarmPanel(true)
    } else if (type === 'tanning_setup') {
      handleTanningSetup()
    } else if (type === 'tanning_collect') {
      handleTanningCollect(Number(id))
    } else if (type === 'tanning_load') {
      setTanningError(null)
      setTanningHideCount(1)
      apiFetch<any>('/api/tanning/status').then(st => {
        setTanningStatus(st)
        const first = (st.recipes || []).find((r: any) => !r.locked)
        setTanningRecipeId(first ? first.id : null)
      }).catch(() => { })
      setShowTanningModal(true)
    } else if (type === 'build_hearth') {
      // id carries the timer length the server just handed back.
      setGameViewAction({ type: 'build_hearth', id })
    } else if (type === 'cooking_menu') {
      setCookingAtFire(false)
      setShowCookingMenu(true)
    } else if (type === 'campfire_menu') {
      // Same menu, different name at the top: "Pendragon's Cookhouse" while
      // stood at a fire in the woods reads as the wrong building.
      setCookingAtFire(true)
      setShowCookingMenu(true)
    } else if (type === 'crafting_menu') {
      setShowCraftingMenu(true)
    } else if (type === 'lapidary_menu') {
      setShowLapidaryMenu(true)
    } else if (type === 'talar_fill_menu') {
      setShowTalarFill(true)
    } else if (type === 'guild_hall_menu') {
      // Through an event: the Guild panel's state is declared below this
      // callback (the listener sits after it).
      window.dispatchEvent(new CustomEvent('talaran:open-guild', { detail: { tab: 'hall' } }))
    } else if (type === 'shop_build') {
      // Raising a shopfront is Carpentry construction, so it borrows the
      // farming timer the farmstead already uses. id carries the seconds.
      setGameViewAction({ type: 'farming', id, text: 'build_shop' })
    } else if (type === 'shop_upgrade') {
      // Building on to a shop, on the same borrowed farming timer.
      setGameViewAction({ type: 'farming', id, text: 'upgrade_shop' })
    } else {
      setGameViewAction({ type, id })
    }
  }, [locationData])

  const [kilnLogCount, setKilnLogCount] = useState(20)
  const [kilnMaxLogs, setKilnMaxLogs] = useState(20)
  const [kilnQuality, setKilnQuality] = useState<'poor' | 'fine' | 'excellent'>('poor')
  const [kilnLogCounts, setKilnLogCounts] = useState<Record<string, number>>({ poor: 0, fine: 0, excellent: 0 })
  const KILN_RATES: Record<string, number> = { poor: 60, fine: 80, excellent: 100 }

  const [kilnError, setKilnError] = useState<string | null>(null)

  const handleKilnLoad = async () => {
    try {
      const res = await apiFetch<any>('/api/smithing/kiln/load', {
        method: 'POST',
        body: JSON.stringify({ logCount: kilnLogCount, quality: kilnQuality }),
      })
      setShowKilnModal(false)
      setKilnLogCount(20)
      setExternalMessage({ text: `Kiln loaded with ${kilnLogCount} logs. Charc ready in 3 hours!`, type: 'success' })
      onInventoryUpdate()
      setSmithingStatusKey(k => k + 1)
    } catch (err: any) {
      setKilnError(err.message || 'Could not load kiln.')
    }
  }

  const handleForceBotCheck = async () => {
    try {
      await apiFetch('/api/actions/bot-check/force', { method: 'POST' })
      // Server emits bot_check_required → GameView shows the challenge.
    } catch (err) { /* ignore — nothing to reset if it fails */ }
  }

  const startSmelt = () => {
    setShowSmeltModal(false)
    setGameViewAction({ type: 'smelting', id: smeltMetalType })
  }

  const [actionLimit, setActionLimit] = useState<number | null>(null)

  const [showGuildPanel, setShowGuildPanel] = useState(false)
  // Which tab the Guild panel opens on: the hall's location button opens 'hall'.
  const [guildTab, setGuildTab] = useState<'overview' | 'hall'>('overview')
  useEffect(() => {
    const onOpen = (e: Event) => {
      const tab = (e as CustomEvent<{ tab?: string }>).detail?.tab
      setGuildTab(tab === 'hall' ? 'hall' : 'overview')
      setShowGuildPanel(true)
    }
    window.addEventListener('talaran:open-guild', onOpen)
    return () => window.removeEventListener('talaran:open-guild', onOpen)
  }, [])
  const [guildClosing, setGuildClosing] = useState(false)

  const [showMessages, setShowMessages] = useState(false)
  // A profile's Message button opens the panel on a new message to them.
  const [messageTo, setMessageTo] = useState<string | null>(null)
  const [unreadMessages, setUnreadMessages] = useState(0)
  // New replies on threads this player started (routes/forum.ts): read on
  // load, every 30 seconds, and whenever the server says it changed.
  const [unreadForum, setUnreadForum] = useState(0)
  // Events running across Talaran, on the Events button (Nathan, 2026-12-04).
  const runningEvents = runningEventCount(useWorldEvents().live)
  const loadForumCount = useCallback(() => {
    apiFetch<{ count: number }>('/api/forum/replies/count')
      .then(data => setUnreadForum(data.count))
      .catch(() => { })
  }, [])
  useEffect(() => {
    loadForumCount()
    const interval = setInterval(loadForumCount, 30000)
    return () => clearInterval(interval)
  }, [loadForumCount])
  useEffect(() => onSocket('forum_replies_changed', () => loadForumCount()), [loadForumCount])

  const [showForum, setShowForum] = useState(false)
  const [forumOpenThreadId, setForumOpenThreadId] = useState<number | null>(null)

  const [showNews, setShowNews] = useState(false)

  const [showManual, setShowManual] = useState(false)

  // "Go and look at the book, then come back." Fires whenever the Manual opens;
  // the server ignores it unless an active quest is actually asking for it.
  useEffect(() => {
    if (!showManual) return
    apiFetch('/api/quests/visit', {
      method: 'POST',
      body: JSON.stringify({ target: 'Manual' }),
    }).catch(() => { })
  }, [showManual])
  // Which page the manual should open at. Null means the contents.
  const [manualTarget, setManualTarget] = useState<{ section: string; slug: string; seq: number } | null>(null)

  /**
   * Open the manual at a specific page: from contextual help, or "Manual" on an
   * inventory item. If the manual is already open it just turns to that page.
   * It used to close every panel first, the manual included, so asking from an
   * open manual scheduled the manual itself to close 200 ms later.
   */
  const openManualAt = (section: string, slug: string) => {
    if (!showManual) {
      closeAllPanels()
      setShowManual(true)
    }
    setManualTarget(prev => ({ section, slug, seq: (prev?.seq ?? 0) + 1 }))
  }

  const [messagesClosing, setMessagesClosing] = useState(false)
  const [newsClosing, setNewsClosing] = useState(false)
  const [manualClosing, setManualClosing] = useState(false)
  const [forumClosing, setForumClosing] = useState(false)

  const [profilePlayerId, setProfilePlayerId] = useState<number | null>(null)

  const [chatDraft, setChatDraft] = useState<string | null>(null)
  // The phone's Friends pop-up (the desktop has a side tab), and its count of
  // requests waiting for the drawer's mark (lib/friends.ts).
  const [showFriends, setShowFriends] = useState(false)
  // XP this session counts from the moment the game opens (lib/sessionXp.ts).
  useEffect(() => { watchSessionXp() }, [])
  const { incoming: friendRequests } = useFriends()
  // The Friends list's Whisper and name buttons (lib/friends.ts).
  useEffect(() => {
    const whisper = (e: Event) => {
      const name = (e as CustomEvent<{ name: string }>).detail?.name
      if (!name) return
      setChatDraft(`${name}@`)
      setShowFriends(false)
      window.dispatchEvent(new Event(CHAT_OPEN_EVENT))
    }
    const profile = (e: Event) => {
      const id = (e as CustomEvent<{ id: number }>).detail?.id
      if (id) setProfilePlayerId(id)
    }
    window.addEventListener(WHISPER_TO_EVENT, whisper)
    window.addEventListener(OPEN_PROFILE_EVENT, profile)
    return () => {
      window.removeEventListener(WHISPER_TO_EVENT, whisper)
      window.removeEventListener(OPEN_PROFILE_EVENT, profile)
    }
  }, [])
  const [showStatsModal, setShowStatsModal] = useState(false)
  const [showQuestsModal, setShowQuestsModal] = useState(false)
  const [showFeatsModal, setShowFeatsModal] = useState(false)
  // The Bestiary, opened from the fight screen, the fight menu or the mobile
  // drawer (lib/combat.ts openBestiary), at a creature when one is given.
  const [bestiary, setBestiary] = useState<{ creatureId?: number } | null>(null)
  useEffect(() => {
    const onOpen = (e: Event) => setBestiary({ creatureId: (e as CustomEvent<{ creatureId?: number }>).detail?.creatureId })
    window.addEventListener('talaran:open-bestiary', onOpen)
    return () => window.removeEventListener('talaran:open-bestiary', onOpen)
  }, [])
  // A timed action started from somewhere outside the game view (the pack's
  // Open: services/containers.ts), handed to it as any panel's start is.
  useEffect(() => {
    const onStart = (e: Event) => {
      const d = (e as CustomEvent<{ type: string; id: number | string }>).detail
      if (!d?.type) return
      setGameViewAction({ type: d.type, id: d.id })
      // On the phone the pack is its own tab: bring the scene forward so the
      // countdown is seen (forum, 2026-12-07: Open All looked like nothing happened).
      setFocusAction(n => n + 1)
    }
    window.addEventListener('talaran:start-action', onStart)
    return () => window.removeEventListener('talaran:start-action', onStart)
  }, [])
  useEffect(() => {
    const onOpen = (e: Event) => {
      const tab = (e as CustomEvent<{ tab?: string }>).detail?.tab
      setSettingsTab(tab === 'profile' || tab === 'themes' || tab === 'chat' || tab === 'game' ? tab : undefined)
      setShowStatsModal(false)
      setShowSupport(false)
      setShowSettings(true)
    }
    window.addEventListener('talaran:open-settings', onOpen)
    return () => window.removeEventListener('talaran:open-settings', onOpen)
  }, [])
  useEffect(() => {
    const onOpen = (e: Event) => {
      const tab = (e as CustomEvent<{ tab?: SupportTab }>).detail?.tab
      setSupportTab(prev => ({ tab, n: prev.n + 1 }))
      setShowSettings(false)
      setShowSupport(true)
    }
    window.addEventListener('talaran:open-support', onOpen)
    return () => window.removeEventListener('talaran:open-support', onOpen)
  }, [])

  useEffect(() => {
    const loadCount = () => {
      apiFetch<{ count: number }>('/api/messages/unread/count')
        .then(data => {
          setUnreadMessages(data.count)
        })
        .catch(() => { })
    }
    loadCount()
    const interval = setInterval(loadCount, 10000)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    const interval = setInterval(() => {
      const socket = getSocket()
      if (!socket) return
      clearInterval(interval)
      socket.on('new_message', () => {
        apiFetch<{ count: number }>('/api/messages/unread/count')
          .then(data => setUnreadMessages(data.count))
          .catch(() => { })
      })
    }, 100)
    return () => clearInterval(interval)
  }, [])

  const closePanel = (setClosing: (v: boolean) => void, setShow: (v: boolean) => void, duration = 200) => {
    setClosing(true)
    setTimeout(() => {
      setShow(false)
      setClosing(false)
    }, duration)
  }

  const closeAllPanels = () => {
    if (showMessages) closePanel(setMessagesClosing, setShowMessages)
    if (showNews) closePanel(setNewsClosing, setShowNews)
    if (showManual) closePanel(setManualClosing, setShowManual)
    if (showForum) closePanel(setForumClosing, setShowForum, 400)
    if (showHighscores) closePanel(setHighscoresClosing, setShowHighscores)
    if (showEvents) closePanel(setEventsClosing, setShowEvents)
    if (showGuildPanel) closePanel(setGuildClosing, setShowGuildPanel)
    if (showAdmin) closePanel(setAdminClosing, setShowAdmin)
    if (showSettings) closePanel(setSettingsClosing, setShowSettings)
    if (showSupport) setShowSupport(false)
    if (showJournal) setShowJournal(false)
  }

  // After a window faults (ErrorBoundary, variant 'window'): shut every pop-up
  // at once, with no closing animation, so the faulty one is not drawn again.
  const closeEveryWindow = () => {
    setBestiary(null)
    setChronicleDay(null)
    setFightSpotId(null)
    setOpenWorkstation(null)
    setProfilePlayerId(null)
    for (const close of [setShowAdmin, setShowCarpentryMenu, setShowCookingMenu, setShowCraftingMenu, setShowEvents,
      setShowFarmPanel, setShowFeatsModal, setShowFriends, setShowFishingMenu, setShowForagingMenu, setShowForgeMenu, setShowForum,
      setShowGuildPanel, setShowHighscores, setShowHuntingMenu, setShowJournal, setShowKilnModal, setShowLapidaryMenu,
      setShowManual, setShowMessages, setShowNews, setShowQuestsModal, setShowSettings, setShowSmeltModal,
      setShowStatsModal, setShowSupport, setShowTalarFill, setShowTanningModal, setShowTextileMenu]) close(false)
  }

  // One fault in a part of the game screen blanks that part, not the game.
  const guard = (where: string, el: ReactElement) => (
    <ErrorBoundary where={where} variant="area" resetKey={locationData?.location?.id}>{el}</ErrorBoundary>
  )

  const [showHighscores, setShowHighscores] = useState(false)
  const [highscoresClosing, setHighscoresClosing] = useState(false)
  const [showEvents, setShowEvents] = useState(false)
  const [eventsClosing, setEventsClosing] = useState(false)

  const handleDropItem = async (itemId: number, quantity: number) => {
    try {
      await apiFetch('/api/ground-items/drop', {
        method: 'POST',
        body: JSON.stringify({ itemId, quantity }),
      })
      onInventoryUpdate()
      setGroundItemsKey(k => k + 1)
    } catch (err: any) {
      console.error('Drop failed:', err.message)
    }
  }

  const gameViewEl = (
    <GameView
      locationData={locationData}
      playerData={playerData}
      onPlayerDataUpdate={onPlayerDataUpdate}
      travelStatus={travelStatus}
      onClearTravel={() => setTravelStatus(null)}
      onContinueTravel={(status: { message: string; seconds: number }) => setTravelStatus({ ...status, keepResult: true })}
      onTravel={handleTravel}
      externalAction={gameViewAction}
      onExternalActionHandled={() => setGameViewAction(null)}
      externalMessage={externalMessage}
      onExternalMessageHandled={() => setExternalMessage(null)}
      actionLimit={actionLimit}
      onTrapsChanged={() => setSmithingStatusKey(k => k + 1)}
      onActionLimitChange={setActionLimit}
      onInventoryUpdate={onInventoryUpdate}
      onEquipmentUpdate={onEquipmentUpdate}
      rememberPendingAction={blockedByBotCheck}
      runPendingAction={runPendingAction}
      onShareToChat={(text: string) => setChatDraft(text)}
      onLocationDataUpdate={onLocationDataUpdate}
      onForceBotCheck={handleForceBotCheck}
      veins={veinsData}
    />
  )

  // Asks another player to trade: from Players Here, or from their profile.
  const requestTrade = async (targetPlayerId: number) => {
    try {
      await apiFetch('/api/trades/request', {
        method: 'POST',
        body: JSON.stringify({ targetPlayerId }),
      })
      onNotify?.('Trade request sent! Waiting for response...')
    } catch (err: any) {
      onNotify?.(`Trade failed: ${err.message}`)
    }
  }

  const locationPanelEl = (
    <LocationPanel
      locationData={locationData}
      currentAction={playerData?.currentAction?.action_type || null}
      onStartAction={handleLocationAction}
      veins={veinsData}
      onKilnMaxLogs={(max) => setKilnMaxLogs(max)}
      onActionLimitChange={(limit) => {
        setActionLimit(limit)
      }}
      onInventoryUpdate={onInventoryUpdate}
      onDropModeChange={(active, amount) => {
        setDropMode(active)
        if (amount !== undefined) setDropAmount(amount)
      }}
      groundItemsKey={groundItemsKey}
      onLocationRefresh={() => {
        onPlayerDataUpdate()
        onLocationDataUpdate()
      }}
      onViewProfile={(id: number) => setProfilePlayerId(id)}
      onRequestTrade={requestTrade}
      currentPlayerId={player.id}
      selfName={player.username}
      smithingStatusKey={smithingStatusKey}
    />
  )

  const leftPanelEl = (
    <LeftPanel
      onOpenManualItem={name => openManualAt('item', name)}
      inventoryData={inventoryData}
      equipmentData={equipmentData}
      onEquipmentUpdate={onEquipmentUpdate}
      onInventoryUpdate={onInventoryUpdate}
      dropMode={dropMode}
      onToggleDropMode={() => setDropMode(d => !d)}
      onDropItem={handleDropItem}
      storeMode={storeMode}
      storeAmount={storeAmount}
      onStoreItem={handleStoreItem}
      dropAmount={dropAmount}
      onDropAmountChange={(amt: number) => setDropAmount(amt)}
      tradeMode={tradeMode}
      tradeId={activeTrade?.tradeId}
      hp={playerData?.hp}
      talar={playerData?.talar}
      combat={combatProfile}
    />
  )

  // BuffPanel lives inside LeftPanel, which serves desktop AND the mobile Items
  // tab. Adding it here as well would draw it twice on mobile, since
  // MobileShell takes leftPanelEl and equipmentPanelEl as separate tabs.
  const equipmentPanelEl = (
    <EquipmentPanel
      equipmentData={equipmentData}
      onEquipmentUpdate={onEquipmentUpdate}
      onInventoryUpdate={onInventoryUpdate}
      hp={playerData?.hp}
      talar={playerData?.talar}
      combat={combatProfile}
    />
  )

  const chatPanelEl = (
    <ChatPanel
      // Remounts on upgrade. connectSocket() disconnects and builds a NEW
      // socket, but the listeners inside ChatPanel are bound once on mount, so
      // without this they stay attached to the dead one and no live message
      // ever arrives again. Remounting also refetches history for the channels
      // that just became available.
      key={(player.is_guest ?? playerData?.player?.is_guest) ? 'guest' : 'full'}
      isGuest={player.is_guest ?? playerData?.player?.is_guest}
      selfName={player.username}
      onOpenForum={(threadId) => {
        setShowForum(true)
        setForumOpenThreadId(threadId)
      }}
      draft={chatDraft}
      onDraftConsumed={() => setChatDraft(null)}
    />
  )

  const miniMapEl = (
    <MiniMap
      currentLocationId={locationData?.location?.id || null}
      locationName={locationData?.location?.name || ''}
      connections={locationData?.connections || []}
      onTravel={handleTravel}
      region={locationData?.location?.region}
    />
  )

  const mapSrc = islandMapSrc(locationData?.location?.region, !!locationData?.location?.islet_kind)

  const mobileMenuItems = [
    { label: 'Messages', onClick: () => { closeAllPanels(); setShowMessages(true) }, badge: unreadMessages },
    { label: 'Forum', onClick: () => { closeAllPanels(); setShowForum(true) }, badge: unreadForum },
    { label: 'Guild', onClick: () => { closeAllPanels(); setShowGuildPanel(true) } },
    { label: 'Friends', onClick: () => { closeAllPanels(); setShowFriends(true) }, badge: friendRequests },
    { label: 'News', onClick: () => { closeAllPanels(); setShowNews(true) } },
    { label: 'Highscores', onClick: () => { closeAllPanels(); setShowHighscores(true) } },
    // In the drawer from the start: the Manual and Feats both shipped without
    // one and were unreachable on a phone.
    { label: 'Events', onClick: () => { closeAllPanels(); setShowEvents(true) }, badge: runningEvents, badgeIsNews: true },
    // Was desktop-only: the top nav has a Manual button and the mobile drawer
    // simply never got one, so the manual was unreachable on a phone.
    { label: 'Manual', onClick: () => { closeAllPanels(); setManualTarget(null); setShowManual(true) } },
    { label: 'Settings', onClick: () => { closeAllPanels(); setShowSettings(true) } },
    { label: 'Support', onClick: () => { closeAllPanels(); setSupportTab(p => ({ n: p.n + 1 })); setShowSupport(true) } },
    { label: 'Journal', onClick: () => { closeAllPanels(); setShowJournal(true) } },
    { label: 'Stats', onClick: () => { closeAllPanels(); setShowStatsModal(true) } },
    { label: 'Quests', onClick: () => { closeAllPanels(); setShowQuestsModal(true) } },
    // Feats shipped as a fourth tab on the desktop panel, and the mobile drawer
    // never got an entry, so the whole feature was unreachable on a phone.
    { label: 'Feats', onClick: () => { closeAllPanels(); setShowFeatsModal(true) } },
    { label: 'Bestiary', onClick: () => { closeAllPanels(); setBestiary({}) } },
    ...(playerData?.player?.is_admin || playerData?.player?.is_mod
      ? [{ label: 'Admin', onClick: () => { closeAllPanels(); setShowAdmin(true) } }]
      : []),
    { label: 'Log Out', onClick: onLogout, danger: true },
  ]

  const sharedModals = (
    <ErrorBoundary where="windows" variant="window" onClose={closeEveryWindow}>
      {chronicleDay && (
        <TavernPanel
          key={chronicleDay}
          openOnDay={chronicleDay}
          selfName={player.username}
          onClose={() => setChronicleDay(null)}
          onViewProfile={(id) => { setChronicleDay(null); setProfilePlayerId(id) }}
        />
      )}
      {showKilnModal && (
        <div className="modal-overlay" {...backdropClose(() => setShowKilnModal(false))}>
          <div className="modal-box" onClick={e => e.stopPropagation()}>
            <h3 className="gold-text">Load Kiln</h3>
            <p className="muted-text">Logs burn in batches of 20 over 3 hours. Better logs yield more Charc.</p>
            <p className="muted-text">Max {kilnMaxLogs} logs at your Smithing level.</p>
            <div className="kiln-quality-options">
              {(['poor', 'fine', 'excellent'] as const).map(q => (
                <button
                  key={q}
                  className={`kiln-quality-btn ${kilnQuality === q ? 'selected' : ''}`}
                  onClick={() => setKilnQuality(q)}
                  disabled={(kilnLogCounts[q] || 0) < 20}
                >
                  <span className="kiln-quality-name">{q.charAt(0).toUpperCase() + q.slice(1)}</span>
                  <span className="kiln-quality-rate muted-text">{KILN_RATES[q] / 20} Charc/log</span>
                  <span className="kiln-quality-have muted-text">You have {kilnLogCounts[q] || 0}</span>
                </button>
              ))}
            </div>
            <div className="modal-counter">
              <button className="btn" onClick={() => setKilnLogCount(Math.max(20, kilnLogCount - 20))}>-</button>
              <span className="modal-count gold-text">{kilnLogCount} logs ? {(kilnLogCount / 20) * KILN_RATES[kilnQuality]} Charc</span>
              <button
                className="btn"
                onClick={() => setKilnLogCount(Math.min(kilnMaxLogs, kilnLogCount + 20))}
                disabled={kilnLogCount >= kilnMaxLogs}
              >+</button>
            </div>
            {kilnError && (
              <p style={{ color: 'var(--color-red-glow)', fontSize: '13px' }}>{kilnError}</p>
            )}
            <div className="modal-actions">
              <button className="btn btn-gold" onClick={handleKilnLoad}>Load Kiln</button>
              <button className="btn" onClick={() => setShowKilnModal(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {showSmeltModal && (
        <div className="modal-overlay" {...backdropClose(() => setShowSmeltModal(false))}>
          <div className="modal-box" onClick={e => e.stopPropagation()}>
            {!smeltSkipConfirm ? (
              <>
                <h3 className="gold-text">Smelt {smeltRecipe?.name || 'Ingots'}</h3>
                {smeltRecipe ? (
                  <>
                    <p className="muted-text">Makes {smeltRecipe.outputQuantity}× per batch. Each batch consumes:</p>
                    <div className="smelt-ingredient-list">
                      {smeltRecipe.ingredients.map((ing: any) => {
                        const have = inventoryData.find(it => it.name === ing.name)?.quantity || 0
                        const short = have < ing.quantity
                        return (
                          <div key={ing.name} className="smelt-ingredient-row">
                            <span>{ing.name}</span>
                            <span style={{ color: short ? 'var(--color-red-glow)' : 'var(--color-text-muted)' }}>
                              {have} / {ing.quantity}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                    <div className="modal-input-row">
                      <span className="muted-text">Batches:</span>
                      <input
                        type="number"
                        min={0}
                        className="modal-count"
                        value={actionLimit ?? ''}
                        placeholder="8"
                        onChange={e => {
                          const v = e.target.value === '' ? null : Math.max(0, parseInt(e.target.value) || 0)
                          setActionLimit(v === 0 ? null : v)
                        }}
                      />
                      <span className="muted-text" style={{ fontSize: '11px' }}>(blank = until out)</span>
                    </div>
                    {(() => {
                      const canMake = smeltRecipe.ingredients.every((ing: any) =>
                        (inventoryData.find(it => it.name === ing.name)?.quantity || 0) >= ing.quantity)
                      return (
                        <div className="modal-actions">
                          <button className="btn btn-gold" onClick={startSmelt} disabled={!canMake}>
                            {canMake ? 'Smelt' : 'Not enough materials'}
                          </button>
                          <button className="btn" onClick={() => setShowSmeltModal(false)}>Cancel</button>
                        </div>
                      )
                    })()}
                    <button className="smelt-skip-link" onClick={() => setSmeltSkipConfirm(true)}>
                      Don't show this again
                    </button>
                  </>
                ) : (
                  <p className="muted-text">Loading recipe…</p>
                )}
              </>
            ) : (
              <>
                <h3 className="gold-text">Skip this confirmation?</h3>
                <p className="muted-text" style={{ lineHeight: 1.5 }}>
                  If you turn this off, clicking <strong>Smelt Ambren Ingots</strong> will start
                  immediately without showing the recipe or your material counts. You'll be
                  responsible for tracking what each batch consumes (including Burgh Ore and Charc).
                  You can re-enable this anytime by clearing it in your browser, and we'll add a
                  Settings toggle later.
                </p>
                <div className="modal-actions">
                  <button className="btn btn-gold" onClick={() => { setSkipConfirm('smelt', true); startSmelt() }}>
                    Yes, skip &amp; smelt
                  </button>
                  <button className="btn" onClick={() => setSmeltSkipConfirm(false)}>Back</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {showForgeMenu && (
        <ForgeMenu
          onClose={() => setShowForgeMenu(false)}
          onStartRecipe={(recipeId) => {
            setShowForgeMenu(false)
            setGameViewAction({ type: 'recipe', id: recipeId })
          }}
          onStartSmelt={(metalKey) => {
            setShowForgeMenu(false)
            // Straight through: the smelt confirmation modal existed to collect a
            // batch count, which the Action Limit bar now does for every bench.
            setGameViewAction({ type: 'smelting', id: metalKey })
          }}
          playerSmithingLevel={playerData?.skills?.find((s: any) => s.name === 'Smithing')?.level || 1}
          stationActive={smithingStationActive}
          inventory={inventoryData}
          rack={rackFor('smithing', 'Forge Tool Rack')}
          initialTab={rackFirst ? 'rack' : undefined}
        />
      )}

      {showCarpentryMenu && (
        <CarpentryMenu
          onClose={() => setShowCarpentryMenu(false)}
          onStartSawing={(sawKey) => {
            setShowCarpentryMenu(false)
            setGameViewAction({ type: 'sawing', id: sawKey })
          }}
          onStartRecipe={(recipeId) => {
            setShowCarpentryMenu(false)
            setGameViewAction({ type: 'recipe', id: recipeId })
          }}
          playerCarpentryLevel={playerData?.skills?.find((s: any) => s.name === 'Carpentry')?.level || 1}
          stationActive={carpentryStationActive}
          sawNote={carpentrySawNote}
          rack={rackFor('carpentry', 'Carpentry Tool Rack')}
          initialTab={rackFirst ? 'rack' : undefined}
        />
      )}

      {showCookingMenu && (
        <CraftingMenu
          onClose={() => setShowCookingMenu(false)}
          onStartRecipe={(recipeId) => {
            setShowCookingMenu(false)
            setGameViewAction({ type: 'recipe', id: recipeId })
          }}
          skill="Cooking"
          title={cookingAtFire ? 'Campfire' : 'Cookhouse'}
          groupBy="tool"
          stationType="cooking"
          keeperName={cookingAtFire ? undefined : 'Geomima'}
          ownerName={cookingAtFire ? undefined : (player?.username || 'Your')}
          playerLevel={playerData?.skills?.find((s: any) => s.name === 'Cooking')?.level || 1}
          rack={cookingAtFire ? null : rackFor('cooking', 'Cookhouse Tool Rack')}
          workLabel="Cook"
          initialTab={rackFirst ? 'rack' : undefined}
        />
      )}

      {showCraftingMenu && (
        <CraftingMenu
          onClose={() => setShowCraftingMenu(false)}
          onStartRecipe={(recipeId) => {
            setShowCraftingMenu(false)
            setGameViewAction({ type: 'recipe', id: recipeId })
          }}
          skill="Crafting"
          title="Crafting Bench"
          station={null}
          playerLevel={playerData?.skills?.find((s: any) => s.name === 'Crafting')?.level || 1}
        />
      )}

      {showTalarFill && (
        <TalarFillMenu
          onClose={() => setShowTalarFill(false)}
          onStartFill={(itemId) => setGameViewAction({ type: 'talar_fill', id: itemId ?? 0 })}
        />
      )}

      {showTextileMenu && (
        <CraftingMenu
          onClose={() => setShowTextileMenu(false)}
          onStartRecipe={(recipeId) => {
            setShowTextileMenu(false)
            setGameViewAction({ type: 'recipe', id: recipeId })
          }}
          skill="Crafting"
          title="Spinning and Weaving"
          station="textile"
          stationType="textile"
          playerLevel={playerData?.skills?.find((s: { name: string }) => s.name === 'Crafting')?.level || 1}
          rack={rackFor('textile', 'Spinning Wheel and Loom')}
          workLabel="Spin and Weave"
          initialTab={rackFirst ? 'rack' : undefined}
        />
      )}

      {showLapidaryMenu && (
        <CraftingMenu
          onClose={() => setShowLapidaryMenu(false)}
          onStartRecipe={(recipeId) => {
            setShowLapidaryMenu(false)
            setGameViewAction({ type: 'recipe', id: recipeId })
          }}
          skill="Crafting"
          title="Lapidary"
          station="lapidary"
          stationType="lapidary"
          playerLevel={playerData?.skills?.find((s: { name: string }) => s.name === 'Crafting')?.level || 1}
          rack={rackFor('lapidary', 'Lapidary Tool Rack')}
          workLabel="Cut Gems"
          initialTab={rackFirst ? 'rack' : undefined}
        />
      )}

      {showTanningModal && (
        <div className="modal-overlay" {...backdropClose(() => setShowTanningModal(false))}>
          <div className="modal-box" onClick={e => e.stopPropagation()}>
            <h3 className="gold-text">Fill a Vat</h3>
            <p className="muted-text">
              Hides soak in bark tannins for {Math.round((tanningStatus?.recipes?.[0]?.soakSeconds ?? 14400) / 3600)} hours. A vat holds up to {tanningStatus?.hidesPerVat ?? 10} hides
              of one kind — fewer is allowed, just a waste of a good soak.
            </p>
            <p className="muted-text">
              Vats in use: {tanningStatus?.vatsInUse ?? 0}/{tanningStatus?.maxVats ?? 1} (more at higher Crafting)
            </p>

            <div className="kiln-quality-options">
              {(tanningStatus?.recipes || []).map((r: any) => (
                <button
                  key={r.id}
                  className={`kiln-quality-btn ${tanningRecipeId === r.id ? 'selected' : ''}`}
                  onClick={() => setTanningRecipeId(r.id)}
                  disabled={r.locked}
                >
                  <span className="kiln-quality-name">{r.name.replace('Tan ', '')}</span>
                  <span className="kiln-quality-rate muted-text">{r.yieldPerHide} {r.outputItemName}/hide</span>
                  {r.locked ? (
                    <span className="kiln-quality-have muted-text">Level {r.requiredLevel}</span>
                  ) : (
                    <span className="kiln-quality-have muted-text">
                      {r.inputs.map((i: any) => `${i.have} ${i.itemName}`).join(' · ')}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {(() => {
              const r = (tanningStatus?.recipes || []).find((x: any) => x.id === tanningRecipeId)
              if (!r) return null
              const cap = Math.min(
                tanningStatus?.hidesPerVat ?? 10,
                ...r.inputs.map((i: any) => Math.floor(i.have / i.perHide))
              )
              return (
                <>
                  <div className="modal-counter">
                    <button className="btn" onClick={() => setTanningHideCount(Math.max(1, tanningHideCount - 1))}>-</button>
                    <span className="modal-count gold-text">
                      {tanningHideCount} hide{tanningHideCount > 1 ? 's' : ''} → {tanningHideCount * r.yieldPerHide} {r.outputItemName}
                    </span>
                    <button
                      className="btn"
                      onClick={() => setTanningHideCount(Math.min(tanningStatus?.hidesPerVat ?? 10, tanningHideCount + 1))}
                      disabled={tanningHideCount >= (tanningStatus?.hidesPerVat ?? 10)}
                    >+</button>
                    <button
                      className="btn"
                      onClick={() => setTanningHideCount(Math.max(1, cap))}
                      disabled={cap < 1}
                    >Max</button>
                  </div>
                  <p className="muted-text" style={{ fontSize: '13px' }}>
                    Needs {r.inputs.map((i: any) => `${i.perHide * tanningHideCount}× ${i.itemName}`).join(', ')}
                  </p>
                </>
              )
            })()}

            {tanningError && (
              <p style={{ color: 'var(--color-red-glow)', fontSize: '13px' }}>{tanningError}</p>
            )}

            <div className="modal-actions">
              <button className="btn btn-gold" onClick={handleTanningLoad} disabled={!tanningRecipeId}>
                Start Soaking
              </button>
              <button className="btn" onClick={() => setShowTanningModal(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {fightSpotId !== null && (() => {
        const spot = locationData?.fightingSpots?.find(s => s.id === fightSpotId)
        if (!spot) return null
        return (
          <FightMenu
            spot={spot}
            onClose={() => setFightSpotId(null)}
            onStart={(creatureId) => {
              setFightSpotId(null)
              setGameViewAction({ type: 'combat', id: spot.id, text: creatureId ? String(creatureId) : undefined })
            }}
          />
        )
      })()}

      {showHuntingMenu && (
        <HuntingMenu
          onClose={() => setShowHuntingMenu(false)}
          onStartHunt={(animalId) => {
            setShowHuntingMenu(false)
            setGameViewAction({ type: 'hunting', id: animalId })
          }}
          playerHuntingLevel={playerData?.skills?.find((s: any) => s.name === 'Hunting')?.level || 1}
          onTrapsChanged={() => setSmithingStatusKey(k => k + 1)}
        />
      )}

      {openWorkstation && (
        <WorkstationPanel
          stationType={openWorkstation.type}
          title={openWorkstation.title}
          onClose={() => {
            setOpenWorkstation(null)
            // The Forge and Workshop links show whether the bench is complete,
            // and that comes from the smithing/carpentry status endpoints.
            // Without this the tag stays stale until something else refetches.
            setSmithingStatusKey(k => k + 1)
          }}
          onInventoryUpdate={onInventoryUpdate}
          lockedReason={openWorkstation.type === 'tanning' && (tanningStatus?.vatsInUse ?? 0) > 0
            ? 'Hides are soaking. The rack and barrel stay put until the vats are collected.'
            : null}
        />
      )}

      {showForagingMenu && (
        <ForagingMenu
          onClose={() => setShowForagingMenu(false)}
          onStartForage={(habitatId) => {
            setShowForagingMenu(false)
            setGameViewAction({ type: 'foraging', id: habitatId })
          }}
          playerForagingLevel={playerData?.skills?.find((s: any) => s.name === 'Foraging')?.level || 1}
        />
      )}

      {showFishingMenu && (
        <FishingMenu
          onClose={() => setShowFishingMenu(false)}
          onStartRod={(baitCategory) => {
            setShowFishingMenu(false)
            setGameViewAction({ type: 'fishing_rod', id: baitCategory ?? '' })
          }}
          onStartNet={() => {
            setShowFishingMenu(false)
            setGameViewAction({ type: 'fishing_net', id: '' })
          }}
          onStartCut={(species) => {
            setShowFishingMenu(false)
            setGameViewAction({ type: 'fishing_cut_bait', id: species })
          }}
        />
      )}

      {showFarmPanel && (
        <FarmPanel
          onClose={() => setShowFarmPanel(false)}
          onHelp={(section, slug) => { setShowFarmPanel(false); openManualAt(section, slug) }}
          onActionStarted={(secs, kind, family) => {
            setShowFarmPanel(false)
            setGameViewAction({ type: family === 'husbandry' ? 'husbandry' : 'farming', id: secs, text: kind })
          }}
          onStartRecipe={(recipeId) => {
            setShowFarmPanel(false)
            setGameViewAction({ type: 'recipe', id: recipeId })
          }}
          storeMode={storeMode}
          onToggleStoreMode={() => setStoreMode(v => !v)}
          storeAmount={storeAmount}
          onStoreAmountChange={setStoreAmount}
          storeRefresh={storeRefresh}
        />
      )}

      {showGuildPanel && (
        <GuildPanel
          key={guildTab}
          initialTab={guildTab}
          onStartBuild={(item) => setGameViewAction({ type: 'guild_build', id: item })}
          onClose={() => { closePanel(setGuildClosing, setShowGuildPanel); setGuildTab('overview') }}
          closing={guildClosing}
          playerUsername={player.username}
          onViewProfile={(id) => setProfilePlayerId(id)}
        />
      )}

      {showMessages && (
        <MessagesPanel
          key={messageTo ?? 'inbox'}
          onClose={() => { setMessageTo(null); closePanel(setMessagesClosing, setShowMessages) }}
          onUnreadChange={setUnreadMessages}
          closing={messagesClosing}
          writeTo={messageTo}
        />
      )}

      {showNews && (
        <NewsPanel
          onClose={() => closePanel(setNewsClosing, setShowNews)}
          isAdmin={playerData?.player?.is_admin || false}
          closing={newsClosing}
        />
      )}

      {showManual && (
        <Suspense fallback={null}>
        <ManualPanel
          onClose={() => closePanel(setManualClosing, setShowManual)}
          closing={manualClosing}
          initialSection={manualTarget?.section}
          initialSlug={manualTarget?.slug}
          targetSeq={manualTarget?.seq}
        />
        </Suspense>
      )}

      {showForum && (
        <Suspense fallback={null}>
        <ForumPanel
          onClose={() => closePanel(setForumClosing, setShowForum, 400)}
          onShareToChat={(text: string) => setChatDraft(text)}
          playerUsername={player.username}
          isAdmin={playerData?.player?.is_admin || false}
          isMod={playerData?.player?.is_mod || false}
          canModerate={playerData?.player?.can_moderate_forum || false}
          closing={forumClosing}
          onViewProfile={(id) => setProfilePlayerId(id)}
          openThreadId={forumOpenThreadId}
          onThreadOpened={() => setForumOpenThreadId(null)}
        />
        </Suspense>
      )}

      {showHighscores && (
        <HighscoresPanel
          onClose={() => closePanel(setHighscoresClosing, setShowHighscores)}
          closing={highscoresClosing}
        />
      )}

      {showEvents && (
        <EventsPanel
          onClose={() => closePanel(setEventsClosing, setShowEvents)}
          closing={eventsClosing}
        />
      )}

      {showAdmin && (
        <Suspense fallback={null}>
        <AdminPanel
          onClose={() => closePanel(setAdminClosing, setShowAdmin)}
          closing={adminClosing}
          isAdmin={playerData?.player?.is_admin || false}
          isMod={playerData?.player?.is_mod || false}
        />
        </Suspense>
      )}

      {showSettings && (
        <SettingsPanel
          key={settingsTab ?? 'default'}
          onClose={() => { closePanel(setSettingsClosing, setShowSettings); setSettingsTab(undefined) }}
          closing={settingsClosing}
          initialTab={settingsTab}
          onLogout={onLogout}
          switchTo={playerData?.player?.switch_to}
        />
      )}

      {showJournal && (
        <JournalPanel
          onClose={() => setShowJournal(false)}
          onOpenItem={name => { setShowJournal(false); openManualAt('item', name) }}
        />
      )}

      {showSupport && (
        <SupportPanel
          key={supportTab.n}
          initialTab={supportTab.tab}
          playerId={player.id}
          isGuest={player.is_guest ?? playerData?.player?.is_guest}
          onClose={() => setShowSupport(false)}
        />
      )}

      {profilePlayerId && (
        <PlayerProfile
          playerId={profilePlayerId}
          onClose={() => setProfilePlayerId(null)}
          selfName={player.username}
          onMessage={(name: string) => {
            setProfilePlayerId(null)
            // Already open: the new key remounts it on the letter. Closing it
            // first would let closePanel's timer shut it again after reopening.
            if (!showMessages) closeAllPanels()
            setMessageTo(name)
            setShowMessages(true)
          }}
          onWhisper={(name: string) => {
            setChatDraft(`${name}@`)
            setProfilePlayerId(null)
            window.dispatchEvent(new Event(CHAT_OPEN_EVENT))
          }}
          onTrade={(id: number) => {
            setProfilePlayerId(null)
            requestTrade(id)
          }}
        />
      )}

      {showStatsModal && (
        <div className="modal-overlay" {...backdropClose(() => setShowStatsModal(false))}>
          <div className="stats-popup" onClick={e => e.stopPropagation()}>
            <button className="modal-close-btn" onClick={() => setShowStatsModal(false)}>✕</button>
            <PlayerStats playerId={player.id} />
          </div>
        </div>
      )}

      {showQuestsModal && (
        <div className="modal-overlay" {...backdropClose(() => setShowQuestsModal(false))}>
          <div className="quests-popup" onClick={e => e.stopPropagation()}>
            <button className="modal-close-btn" onClick={() => setShowQuestsModal(false)}>✕</button>
            <QuestsView />
          </div>
        </div>
      )}

      {bestiary && (
        <div className="modal-overlay" {...backdropClose(() => setBestiary(null))}>
          <div className="quests-popup bestiary-popup" onClick={e => e.stopPropagation()}>
            <button className="modal-close-btn" onClick={() => setBestiary(null)}>✕</button>
            <BestiaryPanel initialCreatureId={bestiary.creatureId} />
          </div>
        </div>
      )}

      {showFriends && (
        <div className="modal-overlay" {...backdropClose(() => setShowFriends(false))}>
          <div className="quests-popup" onClick={e => e.stopPropagation()}>
            <button className="modal-close-btn" onClick={() => setShowFriends(false)}>✕</button>
            <FriendsPanel />
          </div>
        </div>
      )}
      {showFeatsModal && (
        <div className="modal-overlay" {...backdropClose(() => setShowFeatsModal(false))}>
          <div className="quests-popup" onClick={e => e.stopPropagation()}>
            <button className="modal-close-btn" onClick={() => setShowFeatsModal(false)}>✕</button>
            <FeatsPanel />
          </div>
        </div>
      )}
    </ErrorBoundary>
  )

  const rightPanelEl = (
    <RightPanel
      player={player}
      playerData={playerData}
      currentLocationId={locationData?.location?.id || null}
      locationName={locationData?.location?.name || ''}
      allLocations={locationData?.allLocations || []}
      connections={locationData?.connections || []}
      onTravel={handleTravel}
      onRoute={handleRoute}
      locationData={locationData}
      equipmentData={equipmentData}
      onEquipmentUpdate={onEquipmentUpdate}
      onInventoryUpdate={onInventoryUpdate}
    />
  )

  if (isMobile) {
    return (
      <>
        <MobileShell
          menuItems={mobileMenuItems}
          actionScene={guard('scene', gameViewEl)}
          locationPanel={guard('location', cloneElement(locationPanelEl, { layout: 'columns' }))}
          inventoryPanel={guard('pack', leftPanelEl)}
          equipmentPanel={guard('equipment', equipmentPanelEl)}
          skillsPanel={guard('skills', skillsPanelEl)}
          chatPanel={guard('chat', chatPanelEl)}
          miniMap={guard('map', miniMapEl)}
          mapSrc={mapSrc}
          onRoute={handleRoute}
          locationId={locationData?.location?.id ?? null}
          focusAction={focusAction}
        />
        <div className="mobile-modals">{sharedModals}</div>
      </>
    )
  }

  return (
    <div className="game-root">
      <TopNav
        player={player}
        unreadMessages={unreadMessages}
        unreadForum={unreadForum}
        runningEvents={runningEvents}
        onGuildClick={() => { closeAllPanels(); setShowGuildPanel(true) }}
        onMessagesClick={() => {
          if (showMessages) closePanel(setMessagesClosing, setShowMessages)
          else { closeAllPanels(); setShowMessages(true) }
        }}
        onForumClick={() => {
          if (showForum) closePanel(setForumClosing, setShowForum, 400)
          else { closeAllPanels(); setShowForum(true) }
        }}
        onNewsClick={() => {
          if (showNews) closePanel(setNewsClosing, setShowNews)
          else { closeAllPanels(); setShowNews(true) }
        }}
        onManualClick={() => {
          if (showManual) closePanel(setManualClosing, setShowManual)
          else { closeAllPanels(); setManualTarget(null); setShowManual(true) }
        }}
        onHighscoresClick={() => {
          if (showHighscores) closePanel(setHighscoresClosing, setShowHighscores)
          else { closeAllPanels(); setShowHighscores(true) }
        }}
        onEventsClick={() => {
          if (showEvents) closePanel(setEventsClosing, setShowEvents)
          else { closeAllPanels(); setShowEvents(true) }
        }}
        isAdmin={playerData?.player?.is_admin || false}
        isMod={playerData?.player?.is_mod || false}
        onAdminClick={() => {
          if (showAdmin) closePanel(setAdminClosing, setShowAdmin)
          else { closeAllPanels(); setShowAdmin(true) }
        }}
        onSettingsClick={() => {
          if (showSettings) closePanel(setSettingsClosing, setShowSettings)
          else { closeAllPanels(); setShowSettings(true) }
        }}
        onSupportClick={() => {
          if (showSupport) setShowSupport(false)
          else { closeAllPanels(); setSupportTab(p => ({ n: p.n + 1 })); setShowSupport(true) }
        }}
        onJournalClick={() => {
          if (showJournal) setShowJournal(false)
          else { closeAllPanels(); setShowJournal(true) }
        }}
      />
      <div className={`game-body${sideStack ? ' side-stacked' : ''}`}>
        {guard('pack', leftPanelEl)}
        <div className="game-center">
          <div className="game-scene-wrapper">
            {guard('scene', gameViewEl)}
            {!sideStack && guard('location', locationPanelEl)}
          </div>
          {guard('chat', chatPanelEl)}
        </div>
        {sideStack
          ? <div className="side-stack">{guard('location', locationPanelEl)}{guard('side', rightPanelEl)}</div>
          : guard('side', rightPanelEl)}
      </div>

      {sharedModals}
    </div>
  )
}