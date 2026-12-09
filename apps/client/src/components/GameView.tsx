import { useState, useEffect, useRef } from 'react'
import Badge from './Badge'
import PinnedFeat from './PinnedFeat'

import FireIndicator from './FireIndicator'
import { apiFetch } from '../lib/api'
import { serverNow } from '../lib/serverClock'
import { flyItemToPack, setItemAnimationEnabled } from '../lib/itemFly'
import { getSocket, setBotCheckShown, isIdleSignedOut, resumeFromIdle, IDLE_SIGNED_OUT_EVENT, IDLE_RESUMED_EVENT } from '../lib/socket'
import './GameView.css'
import LogPanel, { LogPanelButton } from './LogPanel'
import SceneDrawer from './SceneDrawer'
import { SCENE_BUTTONS_EVENT, sceneButtonsMode, type SceneButtonsMode } from '../lib/sceneButtons'
import './TravelLog.css'
import { scenePicturesOn, scenePictureSrc, SCENE_PICTURES_EVENT } from '../lib/scenePictures'
import { workPicturesOn, workPictureCandidates, WORK_PICTURES_EVENT } from '../lib/workPictures'
import BotCheckFab from './BotCheckFab'
import BellButton from './BellButton'
import CrierNotice from './CrierNotice'
import AwayNote from './AwayNote'
import TipCard from './TipCard'
import ChronicleNotice from './ChronicleNotice'
import FillingGem from './FillingGem'
import EventStandings, { type Standings } from './EventStandings'
import { ringFor } from '../lib/bell'
import { loadActionPresentation, sceneTextFor, cancelLabelFor, type PresentationMap } from '../lib/actionPresentation'
import FightView, { type FightLogLine } from './FightView'
import LevelUpUnlocks from './LevelUpUnlocks'
import { announceHp, describeSwing, fetchFightState, localizeFight, type CombatUpdate, type FightFood, type FightState, type Hp } from '../lib/combat'

/** A feat just earned, as the server pushes it (feat_earned, services/feats.ts). */
interface EarnedFeat { slug: string; name: string; description?: string; title: string | null; badge?: string | null; badgeKey?: string | null }

interface Node {
  id: number
  skill: string
  name: string
  required_level: number
  xp_reward: number
}

interface Connection {
  id: number
  to_location_id: number
  to_location_name: string
  base_travel_time: number
  travel_type: string
}

interface LocationData {
  location: {
    id: number
    name: string
    region: string
    type: string
    description: string
  } | null
  nodes: Node[]
  connections: Connection[]
  /** The benches a player may set up here (locations.bench_types). */
  benches?: { type: string; public: boolean }[]
}

interface ActionResult {
  itemName: string
  xpAwarded: number
  skillName?: string
  eventXp?: number
  /** Extra XP for working beside a guildmate (server services/guildCompanions.ts). */
  guildXp?: number
  remainingQuantity?: number
}

/** A world event's extra XP, beside the normal amount: "(+10 event)". */
function eventXpTag(eventXp?: number, guildXp?: number) {
  const ev = eventXp && eventXp > 0 ? `+${eventXp.toLocaleString()} event` : null
  const gu = guildXp && guildXp > 0 ? `+${guildXp.toLocaleString()} beside your guild` : null
  if (!ev && !gu) return null
  return <span className="last-result-event"> ({[ev, gu].filter(Boolean).join(', ')})</span>
}

interface XpInfo {
  totalXp: number
  level: number
  xpToNext: number
  leveledUp: boolean
}

interface GameViewProps {
  locationData: LocationData | null
  playerData: any
  onPlayerDataUpdate: () => void
  travelStatus: { message: string; seconds: number; keepResult?: boolean } | null
  /** The next road of a journey of several (server services/gameTick.ts continueRoute). */
  onContinueTravel?: (status: { message: string; seconds: number }) => void
  onClearTravel: () => void
  onTravel: (toLocationId: number, toLocationName: string, travelTime: number) => void
  // Matches GameLayout: `id` is a node id, a recipe id, or a key like 'ambren'.
  externalAction: { type: string; id: number | string; text?: string } | null
  onExternalActionHandled: () => void
  externalMessage: { text: string; type: 'success' | 'info' | 'error' } | null
  onExternalMessageHandled: () => void
  actionLimit: number | null
  onTrapsChanged?: () => void
  onActionLimitChange: (limit: number | null) => void
  onInventoryUpdate: () => void
  /** Worn gear changed from inside the game view (the fight's weapon column). */
  onEquipmentUpdate?: () => void
  rememberPendingAction: (fn: () => void) => void
  /** Run what a bot check interrupted; `resumedWork` when answering it resumed a frozen action. */
  runPendingAction: (resumedWork?: boolean) => void
  onShareToChat?: (text: string) => void
  onLocationDataUpdate?: () => void
  onForceBotCheck?: () => void
  /** The veins open here (App.tsx), to name the ore a vein is worked for its picture. */
  veins?: { id: number; ore_name: string }[]
}

interface LogEntry {
  id: number
  message: string
  type: 'success' | 'info' | 'error' | 'level'
  /** Stays LASTING_LOG_MS with a close button: worth reading, often written while a panel covers the scene. */
  lasting?: boolean
}

/** How long a lasting log line stays before it clears itself. */
const LASTING_LOG_MS = 60_000

// Where the Action Limit bar is offered. `recipe` covers every bench craft the
// shared executor runs — Caliwen crafting, and the Farming and Husbandry
// processing tabs — which already send actionLimit but had nowhere to set it.
const PROCESSING_ACTIONS = ['smelting', 'sawing', 'recipe']
// Every town with a bench in it. Phoenwick was missed when Cooking shipped,
// which is the same per-location opt-in the loot log warns about: the next
// skill to arrive always forgets one of these lists. Anywhere a workstation can
// stand belongs here.
const PROCESSING_LOCATIONS = ['Emberra', 'Verdale', 'Caliwen', 'Novita', 'Phoenwick']

// Scene text and cancel labels used to live here as three maps and two
// `currentAction === '...'` chains with no default branch, so a new action type
// rendered no flavour text and no cancel button and failed silently. They are
// rows now: see lib/actionPresentation.ts and the action_presentation table.

/** What the result card shows after an action completes (a kill's pay among them). */
/** The stone being filled at a rift, as the server describes it. */
interface FillStone {
  name: string
  /** What it becomes when full, so the picture fills toward it (FillingGem). */
  chargedName?: string
  filled: number
  capacity: number
  secondsToFull: number
  secondsTotal: number
}

/**
 * When the running action's bar ends. Filling pours in 60-second cycles but
 * its bar runs to the stone being full, which the row keeps in action_data.
 */
function actionEndsAt(action: { action_type: string; action_data?: string | null; completes_at: string }): string {
  if (action.action_type === 'talar_fill' && action.action_data && !isNaN(Date.parse(action.action_data))) return action.action_data
  return action.completes_at
}

/** A timer's label: seconds while short, minutes and seconds once long. */
function timerLabel(seconds: number): string {
  if (seconds < 120) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  return `${m}:${String(seconds % 60).padStart(2, '0')}`
}

type LastResult = {
  itemName: string
  xpAwarded: number
  totalXp: number
  level: number
  xpToNext: number
  xpAtLevel: number
  skillName: string
  remainingQuantity?: number
  quantity?: number
  ingredientsRemaining?: { name: string; quantity: number }[]
  outputTotal?: number
  ended?: 'limit' | 'materials' | 'unavailable'
  /** A world event's bonus, shown beside the normal XP. */
  eventXp?: number
  /** Extra XP for working beside a guildmate (server services/guildCompanions.ts). */
  guildXp?: number
  /** The server's own sentence for why it stopped, shown instead of a guess. */
  endedReason?: string
  drops?: { name: string; quantity: number; notable?: boolean; firstEver?: boolean }[]
  notable?: boolean
  firstDiscovery?: boolean
  firstEver?: boolean
  message?: string
  /** Every skill an action paid, where it paid more than one (a kill). */
  xpAwards?: { skill: string; xp: number }[]
  /** A card that is only its ended line: a fight that ended before any kill. */
  noDetails?: boolean
}

/**
 * The fight log and the last kill's pay, kept outside the component: GameView
 * is rebuilt when the layout switches (desktop and phone are different trees),
 * and both used to vanish mid-fight while the fight itself carried on. A page
 * reload still starts them empty. Kept per player, so a different login in the
 * same tab never inherits someone else's fight.
 */
const fightMemory: { playerId: number | null; log: FightLogLine[]; lastId: number; spoils: LastResult | null } = {
  playerId: null, log: [], lastId: 0, spoils: null,
}

/** Whose game this tab is showing (set at login). */
function signedInPlayerId(): number | null {
  try {
    return Number(JSON.parse(localStorage.getItem('talaran_player') ?? 'null')?.id) || null
  } catch {
    return null
  }
}

/** This player's remembered fight, or an empty one. */
function rememberedFight() {
  const id = signedInPlayerId()
  if (fightMemory.playerId !== id) Object.assign(fightMemory, { playerId: id, log: [], lastId: 0, spoils: null })
  return fightMemory
}

export default function GameView({
  locationData,
  playerData,
  onPlayerDataUpdate,
  travelStatus,
  onContinueTravel,
  onClearTravel,
  onTravel,
  externalAction,
  onExternalActionHandled,
  externalMessage,
  onExternalMessageHandled,
  actionLimit,
  onTrapsChanged,
  onActionLimitChange,
  onInventoryUpdate,
  onEquipmentUpdate,
  rememberPendingAction,
  runPendingAction,
  onShareToChat,
  onLocationDataUpdate,
  onForceBotCheck,
  veins
}: GameViewProps) {

  const [currentAction, setCurrentAction] = useState<string | null>(null)
  const [activeNodeId, setActiveNodeId] = useState<number | null>(null)
  const [timerSeconds, setTimerSeconds] = useState(0)
  const [timerMax, setTimerMax] = useState(0)
  const [log, setLog] = useState<LogEntry[]>([])
  const [botCheckPending, setBotCheckPending] = useState(false)
  // Read by the timer watchdog, which runs in a timeout and would otherwise see a stale value.
  const botCheckPendingRef = useRef(false)
  useEffect(() => { botCheckPendingRef.current = botCheckPending }, [botCheckPending])
  const botCheckInputRef = useRef<HTMLInputElement>(null)
  const [botCheckAnswer, setBotCheckAnswer] = useState('')
  // The question, drawn by the server (lib/botCheckImage.ts there) as a PNG data URL.
  const [botCheckImage, setBotCheckImage] = useState('')
  // Signed out for being idle while the check waited: the check says so, and a
  // right answer is coming back (lib/socket.ts; IdleReturn stays out of the way).
  const [idleAway, setIdleAway] = useState(isIdleSignedOut)
  useEffect(() => {
    setBotCheckShown(botCheckPending)
  }, [botCheckPending])
  useEffect(() => () => setBotCheckShown(false), [])
  useEffect(() => {
    const away = () => setIdleAway(true)
    const back = () => setIdleAway(false)
    window.addEventListener(IDLE_SIGNED_OUT_EVENT, away)
    window.addEventListener(IDLE_RESUMED_EVENT, back)
    return () => {
      window.removeEventListener(IDLE_SIGNED_OUT_EVENT, away)
      window.removeEventListener(IDLE_RESUMED_EVENT, back)
    }
  }, [])
  const [veinNotification, setVeinNotification] = useState<string | null>(null)
  const [farmKind, setFarmKind] = useState<string>('till')
  const [husbandryKind, setHusbandryKind] = useState<string>('feed')
  // What is being opened (server container_types.key), for the scene's wording.
  const [openingKind, setOpeningKind] = useState<string | null>(null)
  const [lastResult, setLastResult] = useState<LastResult | null>(null)
  // The log, bell, and bot check: in the drawer, or in the corners (Settings > Game Options; lib/sceneButtons.ts).
  const [sceneButtons, setSceneButtons] = useState<SceneButtonsMode>(sceneButtonsMode)
  useEffect(() => {
    const onMode = (e: Event) => setSceneButtons((e as CustomEvent<SceneButtonsMode>).detail)
    window.addEventListener(SCENE_BUTTONS_EVENT, onMode)
    return () => window.removeEventListener(SCENE_BUTTONS_EVENT, onMode)
  }, [])
  // What worn jewelry did on the last card (services/jewelry.ts): shown under it.
  const [jewelryLines, setJewelryLines] = useState<string[]>([])
  const [toolLines, setToolLines] = useState<string[]>([])
  // The stone in hand while filling at a rift (FillStone in services/talar.ts).
  const [fillStone, setFillStone] = useState<FillStone | null>(null)
  // Level-ups queue: one kill can raise Melee, Defense and Constitution at
  // once, and each gets its own popup in turn. Setting null closes the
  // current one and shows the next.
  const [levelUpQueue, setLevelUpQueue] = useState<{ name: string; level: number }[]>([])
  const levelUpSkill = levelUpQueue[0] ?? null
  const setLevelUpSkill = (next: { name: string; level: number } | null) => setLevelUpQueue(q => {
    if (!next) return q.slice(1)
    return q.some(x => x.name === next.name && x.level === next.level) ? q : [...q, next]
  })
  // Feats earned, each a pop-up of its own in turn, after any level-up
  // (Nathan, 2026-11-22: a feat deserves a moment, and to say what it gave).
  const [featQueue, setFeatQueue] = useState<EarnedFeat[]>([])
  const featShown = levelUpSkill ? null : featQueue[0] ?? null
  const [actionsCompleted, setActionsCompleted] = useState(0)
  // Journeys finished, for the loot log only (they are no action, so they must
  // not count against an action limit).
  const [journeysEnded, setJourneysEnded] = useState(0)

  // ── A fight (docs/combat-spec.md §9) ──────────────────────────────
  // Everything here is the server's: services/combatFights.ts pushes every
  // settle as combat_update, and the restore case re-reads /api/combat/state.
  const [fight, setFight] = useState<FightState | null>(null)
  const [fightHp, setFightHp] = useState<Hp | null>(null)
  const [fightFood, setFightFood] = useState<FightFood[]>([])
  // Bites sent and not yet answered, by item (eatInFight): taken off the
  // tiles at once, and off any food list the server sends meanwhile.
  const pendingEatsRef = useRef(new Map<number, number>())
  const withPendingEats = (food: FightFood[]) => food
    .map(f => ({ ...f, quantity: f.quantity - (pendingEatsRef.current.get(f.itemId) ?? 0) }))
    .filter(f => f.quantity > 0)
  // Starts from fightMemory, so a layout switch's rebuild keeps the log.
  const [fightLog, setFightLog] = useState<FightLogLine[]>(() => rememberedFight().log)
  const [fightBusy, setFightBusy] = useState(false)
  const fightLogIdRef = useRef(rememberedFight().lastId)
  // Kept outside the component so a layout switch keeps them (fightMemory).
  useEffect(() => {
    const m = rememberedFight()
    m.log = fightLog
    m.lastId = fightLogIdRef.current
  }, [fightLog])
  useEffect(() => {
    if (lastResult && Array.isArray(lastResult.xpAwards)) rememberedFight().spoils = lastResult
  }, [lastResult])
  const fightCreatureRef = useRef<string | null>(null)

  const [travelLogOpen, setTravelLogOpen] = useState(false)
  const [travelLogKey, setTravelLogKey] = useState(0)
  // Bumped ONLY when a journey turned something up, so the panel switches to
  // the travel tab exactly when it auto-opens, not after every uneventful walk.
  const [travelFindKey, setTravelFindKey] = useState(0)
  const [showTravelLogSetting, setShowTravelLogSetting] = useState(true)

  // ── Refs ──────────────────────────────────────────────────────────
  const logIdRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const currentActionRef = useRef<string | null>(null)
  const actionLimitRef = useRef<number | null>(null)
  // Whether a result card is up, for the socket handlers (registered once).
  const hasResultRef = useRef(false)

  // ── Keep ref in sync with state ───────────────────────────────────
  useEffect(() => {
    currentActionRef.current = currentAction
  }, [currentAction])

  useEffect(() => {
    hasResultRef.current = !!lastResult
  }, [lastResult])

  useEffect(() => {
    actionLimitRef.current = actionLimit
  }, [actionLimit])

  // ── Helpers ───────────────────────────────────────────────────────
  /** Lines into the fight log, oldest first; the view shows the newest. */
  const addFightLines = (lines: Omit<FightLogLine, 'id'>[]) => {
    if (!lines.length) return
    setFightLog(prev => [
      ...prev,
      ...lines.map(l => {
        fightLogIdRef.current += 1
        return { id: fightLogIdRef.current, ...l }
      }),
    ].slice(-40))
  }

  /** The fight as it stands now, and the food to eat, from the server. */
  const refreshFight = async () => {
    try {
      const d = await fetchFightState()
      setFight(d.fight ? localizeFight(d.fight) : null)
      setFightHp(d.hp)
      setFightFood(withPendingEats(d.food))
      announceHp(d.hp)
      if (d.fight?.creature) fightCreatureRef.current = d.fight.creature.name
      return d
    } catch {
      return null
    }
  }

  // `persist` keeps a line until the log is cleared; 'lasting' keeps it a
  // minute with a close button (a spell cast, which happens behind the
  // spellbook, was gone before the book was shut).
  const addLog = (message: string, type: LogEntry['type'] = 'info', persist: boolean | 'lasting' = false) => {
    logIdRef.current += 1
    const id = logIdRef.current
    const lasting = persist === 'lasting'
    setLog(prev => {
      if (prev.length > 0 && prev[prev.length - 1].message === message) return prev
      return [...prev.slice(-20), { id, message, type, lasting }]
    })

    if (persist !== true) {
      setTimeout(() => {
        setLog(prev => prev.filter(entry => entry.id !== id))
      }, lasting ? LASTING_LOG_MS : 5000)
    }
  }

  // Fighting. Same opening as every other start (checklist item 8), then the
  // fight's own state from the server's answer.
  const startFight = async (spotId: number, creatureId: number | null) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      rememberedFight().spoils = null
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ fight: FightState; hp: Hp }>('/api/combat/start', {
        method: 'POST',
        body: JSON.stringify(creatureId ? { spotId, creatureId } : { spotId }),
      })
      setCurrentAction('combat')
      setFight(localizeFight(res.fight))
      setFightHp(res.hp)
      announceHp(res.hp)
      fightCreatureRef.current = res.fight.creature?.name ?? null
      fightLogIdRef.current += 1
      // Unknown until it arrives: the first swing's push names it instead.
      setFightLog(res.fight.creature
        ? [{ id: fightLogIdRef.current, text: `A ${res.fight.creature.name} closes in.`, kind: 'info' }]
        : [])
      refreshFight()
    } catch (err) {
      const e = err as { status?: number; message?: string }
      if (e.status === 423) { rememberPendingAction(() => startFight(spotId, creatureId)); return }
      addLog(e.message || 'Could not start the fight.', 'error')
    }
  }

  // Eating never waits on the last bite (Nathan, 2026-12-02: it should be as
  // quick as the player can click). Each click is sent at once and taken off
  // the tile on the spot; the server settles every bite in its own locked
  // transaction (race:check "fight": five eats at once), and the fight is read
  // back once the last answer is in.
  const eatInFight = async (itemId: number) => {
    const tile = fightFood.find(f => f.itemId === itemId)
    if (!tile || tile.quantity < 1) return
    const pending = pendingEatsRef.current
    pending.set(itemId, (pending.get(itemId) ?? 0) + 1)
    setFightFood(food => food.map(f => (f.itemId === itemId ? { ...f, quantity: f.quantity - 1 } : f)).filter(f => f.quantity > 0))
    try {
      const res = await apiFetch<{ healed: number; itemName: string; hp: Hp; note?: string | null }>('/api/combat/eat', {
        method: 'POST',
        body: JSON.stringify({ itemId }),
      })
      setFightHp(res.hp)
      announceHp(res.hp)
      // A Hearty Amulet's word rides on the same line (services/jewelry.ts).
      addFightLines([{ text: `You eat the ${res.itemName} and mend ${res.healed}.${res.note ? ` ${res.note}` : ''}`, kind: 'info' }])
    } catch (err) {
      addFightLines([{ text: (err as { message?: string }).message || 'You could not eat that.', kind: 'info' }])
    } finally {
      const left = (pending.get(itemId) ?? 1) - 1
      if (left > 0) pending.set(itemId, left); else pending.delete(itemId)
      if (pending.size === 0) {
        onInventoryUpdate()
        refreshFight()
      }
    }
  }

  const fleeFight = async () => {
    setFightBusy(true)
    try {
      const res = await apiFetch<{ hp: Hp }>('/api/combat/flee', { method: 'POST' })
      if (res.hp) announceHp(res.hp)
    } catch (err) {
      addLog((err as { message?: string }).message || 'You could not get away.', 'error')
    } finally {
      setFightBusy(false)
      setCurrentAction(null)
      setFight(null)
      fightCreatureRef.current = null
      onPlayerDataUpdate()
    }
  }

  // Every skill reports through lastResult, so hooking it here covers gathering,
  // crafting, farming and anything added later without touching each one.
  useEffect(() => {
    const r = lastResult
    if (!r?.itemName && !(r?.drops || []).length) return
    // The card renders in a few places (desktop and mobile layouts), so find
    // whichever one is actually on screen rather than holding a ref to one.
    const card = document.querySelector<HTMLElement>('.scene-last-result')

    // Build the pile in order, then unload it TOP FIRST. Previously every flyer
    // held for a fixed time and so left in the order it arrived, which meant the
    // bottom of the stack slid out from under the others.
    //
    // Deduplicated by name, because a result may legitimately report the same
    // item BOTH ways: fishing sends the catch as itemName AND as its only drop,
    // so a single Perch used to fly twice. Skills whose drops are SECONDARY
    // (woodcutting's log plus a bird's nest) are unaffected, since those names
    // differ and both still fly.
    const pile: { name: string; firstTime: boolean }[] = []
    const seen = new Set<string>()
    const push = (name: string, firstTime: boolean) => {
      if (!name || seen.has(name)) return
      seen.add(name)
      pile.push({ name, firstTime })
    }
    if (r.itemName) push(r.itemName, !!r.firstEver || !!r.firstDiscovery)
    for (const d of (r.drops || [])) push(d.name, !!d.firstEver)

    const APPEAR_GAP = 260      // between one item landing on the pile and the next
    const SETTLE = 220          // beat after the last one lands, before unloading
    const DEPART_GAP = 200      // between departures

    const timers: number[] = []
    pile.forEach((entry, i) => {
      const appearAt = APPEAR_GAP * i
      // Last in, first out: the top of the pile leaves first.
      const departAt = APPEAR_GAP * (pile.length - 1) + SETTLE
        + DEPART_GAP * (pile.length - 1 - i)
      timers.push(window.setTimeout(() => {
        flyItemToPack({
          itemName: entry.name,
          fromEl: card,
          firstTime: entry.firstTime,
          stackIndex: i,
          holdMs: Math.max(0, departAt - appearAt),
        })
      }, appearAt))
    })

    return () => timers.forEach(clearTimeout)
  }, [lastResult])

  // Put the cursor in the bot check the moment it appears, however it was
  // triggered, so the player can type the answer straight away. autoFocus alone
  // was unreliable: on a forced check the FAB still holds focus when the modal
  // mounts, and the browser does not always hand it over.
  // A waiting bot check marks the browser tab "[B] Talaran: ...", so a player
  // on another tab sees it in the tab strip. Cleared when answered, and on
  // unmount (the layout switch remounts this view).
  useEffect(() => {
    if (!botCheckPending) return
    const base = document.title.replace(/^\[B\] /, '')
    document.title = `[B] ${base}`
    return () => { document.title = document.title.replace(/^\[B\] /, '') }
  }, [botCheckPending])

  useEffect(() => {
    if (!botCheckPending) return
    const t = window.setTimeout(() => {
      botCheckInputRef.current?.focus()
      botCheckInputRef.current?.select()
    }, 60)
    return () => clearTimeout(t)
  }, [botCheckPending])

  const startCountdown = (seconds: number, completesAt?: string) => {
    if (timerRef.current) clearInterval(timerRef.current)

    const endTime = completesAt
      ? new Date(completesAt).getTime()
      : Date.now() + seconds * 1000

    // completesAt is on the server's clock (lib/serverClock.ts); seconds alone
    // start from here.
    const clock = completesAt ? serverNow : Date.now
    const tick = () => {
      const remaining = Math.max(0, Math.round((endTime - clock()) / 1000))
      setTimerSeconds(remaining)
      if (remaining <= 0 && timerRef.current) {
        clearInterval(timerRef.current)
      }
    }

    tick()
    timerRef.current = setInterval(tick, 1000)
  }

  // ── Visibility resync ─────────────────────────────────────────────
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && playerData?.currentAction) {
        const action = playerData.currentAction
        const completesAt = new Date(actionEndsAt(action)).getTime()
        const secondsLeft = Math.max(0, Math.round((completesAt - serverNow()) / 1000))
        setTimerSeconds(secondsLeft)
      }
    }

    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [playerData])

  // ── Socket listeners ──────────────────────────────────────────────
  // Every handler this view adds is remembered and removed by reference on
  // cleanup. socket.off('action_complete') with no handler removes EVERY
  // listener for the event, App's included, so after the first remount (a
  // layout switch) App stopped refreshing the location on a swing, and a vein's
  // "(7)" in the location menu never counted down (2026-10-16).
  useEffect(() => {
    const bound: [string, (...args: any[]) => void][] = []
    const interval = setInterval(() => {
      const socket = getSocket()
      if (!socket) return
      clearInterval(interval)
      const on = (event: string, handler: (...args: any[]) => void) => {
        socket.on(event, handler)
        bound.push([event, handler])
      }

      on('action_complete', (data: { result: ActionResult; timerSeconds: number; nextCompletes: string; xpInfo: XpInfo }) => {
        // The newest card this page has had, so the watchdog replays only one it missed.
        const at = (data as { completedAt?: number }).completedAt
        if (at && at > lastCompletionAtRef.current) lastCompletionAtRef.current = at
        // The timer bell (lib/bell.ts) rings at the end of each countdown, or
        // as "work stops" when this was the last one (out of materials, the
        // node gone). At the Rift the countdown on screen runs to the stone
        // being full, not to each minute's pour, so only a full stone rings there.
        {
          const d = data as unknown as { actionType?: string; nextCompletes?: string | null; result?: { itemName?: string; ended?: string } }
          if (d.result?.ended) ringFor('stopped')
          else if (d.actionType !== 'talar_fill' || d.result?.itemName) {
            ringFor('countdown')
            // Nothing follows: a one-off job is done. A kill card carries no
            // next time either, but the fight goes on.
            if (!d.nextCompletes && d.actionType !== 'combat') ringFor('finished')
          }
        }
        const jewelry = (data.result as { jewelry?: string[] } | undefined)?.jewelry ?? []
        setJewelryLines(jewelry)
        // A bench tool that gave out on this craft (services/toolWear.ts).
        setToolLines((data.result as { toolNotes?: string[] } | undefined)?.toolNotes ?? [])

        // A kill: Melee's XP on the card, with Defense and Constitution beside
        // it (xpAwards). The fight itself carries on; combat_update draws it.
        const kill = data as unknown as {
          actionType?: string
          firstEver?: boolean
          result: {
            skillName?: string; xpAwarded?: number; message?: string; eventXp?: number
            xpAwards?: { skill: string; xp: number }[]
            drops?: { name: string; quantity: number; notable?: boolean; firstEver?: boolean }[]
          }
          xpInfo?: XpInfo & { xpAtLevel?: number }
        }
        if (kill.actionType === 'combat') {
          const r = kill.result
          setLastResult({
            firstEver: kill.firstEver,
            itemName: '',
            xpAwarded: r.xpAwarded || 0,
            totalXp: kill.xpInfo?.totalXp || 0,
            level: kill.xpInfo?.level || 1,
            xpToNext: kill.xpInfo?.xpToNext || 0,
            xpAtLevel: kill.xpInfo?.xpAtLevel || 0,
            skillName: r.skillName || 'Melee',
            // The fight view draws this card itself, so jewelry rides in its message.
            message: [r.message, ...jewelry].filter(Boolean).join(' '),
            xpAwards: r.xpAwards,
            drops: r.drops || [],
            eventXp: r.eventXp,
            guildXp: (r as { guildXp?: number }).guildXp,
          })
          if (data.xpInfo?.leveledUp) {
            setLevelUpSkill({ name: r.skillName || 'Melee', level: data.xpInfo.level })
          }
          onPlayerDataUpdate()
          onInventoryUpdate()
          setActionsCompleted(prev => prev + 1)
          return
        }

        // Hunting: its own result shape (no single itemName; success/miss + drops)
        if ((data.result as any)?.skillName === 'Hunting') {
          const r = data.result as any
          setLastResult({
            firstEver: (data as any).firstEver,
            itemName: null,
            xpAwarded: r.xpAwarded || 0,
            totalXp: data.xpInfo?.totalXp || 0,
            level: data.xpInfo?.level || 1,
            xpToNext: data.xpInfo?.xpToNext || 0,
            xpAtLevel: data.xpInfo?.xpAtLevel || 0,
            skillName: 'Hunting',
            huntSuccess: r.huntSuccess,
            animalName: r.animalName,
            arrowRecovered: r.arrowRecovered,
            arrowName: (r as { arrowName?: string }).arrowName,
            weakArrowLine: (r as { weakArrowLine?: string }).weakArrowLine,
            drops: r.drops || [],
            ended: r.ended,
            eventXp: r.eventXp,
            guildXp: (r as { guildXp?: number }).guildXp,
          } as any)

          if (data.xpInfo?.leveledUp) {
            setLevelUpSkill({ name: 'Hunting', level: data.xpInfo.level })
          }
          onPlayerDataUpdate()
          onInventoryUpdate()
          setActionsCompleted(prev => prev + 1)
          if (r.ended) {
            setCurrentAction(null)
            setActiveNodeId(null)
            setTimerSeconds(0)
            if (timerRef.current) clearInterval(timerRef.current)
          } else if (data.timerSeconds) {
            setTimerSeconds(data.timerSeconds)
            setTimerMax(data.timerSeconds)
            startCountdown(data.timerSeconds, data.nextCompletes)
          }
          return
        }

        // Talar: a pour at the rift (repeats until the last stone is full) and
        // the end of a vigil (once). A pour yields nothing until its stone is
        // full, so neither can go through the itemName gate below.
        const talar = data as unknown as {
          actionType?: string
          firstEver?: boolean
          timerSeconds?: number
          nextCompletes?: string
          result: { itemName?: string; quantity?: number; xpAwarded?: number; message?: string; eventXp?: number; stone?: FillStone | null }
          xpInfo?: XpInfo & { xpAtLevel?: number }
        }
        if (talar.actionType === 'talar_fill' || talar.actionType === 'spell_vigil') {
          const r = talar.result
          setLastResult({
            firstEver: talar.firstEver,
            itemName: r.itemName ?? '',
            quantity: r.quantity,
            xpAwarded: r.xpAwarded || 0,
            totalXp: talar.xpInfo?.totalXp || 0,
            level: talar.xpInfo?.level || 1,
            xpToNext: talar.xpInfo?.xpToNext || 0,
            xpAtLevel: talar.xpInfo?.xpAtLevel || 0,
            skillName: 'Talar',
            message: r.message,
            drops: r.itemName ? [{ name: r.itemName, quantity: 1 }] : [],
            eventXp: r.eventXp,
            guildXp: (r as { guildXp?: number }).guildXp,
          })
          if (talar.xpInfo?.leveledUp) setLevelUpSkill({ name: 'Talar', level: talar.xpInfo.level })
          onPlayerDataUpdate()
          onInventoryUpdate()
          setActionsCompleted(prev => prev + 1)
          if (talar.actionType === 'talar_fill') setFillStone(r.stone ?? null)
          if (talar.timerSeconds && talar.nextCompletes && r.stone) {
            setTimerMax(r.stone.secondsTotal)
            startCountdown(talar.timerSeconds, talar.nextCompletes)
          } else {
            setCurrentAction(null)
            setActiveNodeId(null)
            setTimerSeconds(0)
            if (timerRef.current) clearInterval(timerRef.current)
          }
          return
        }

        // Raising a guild hall (server services/guildHall.ts), and opening things: XP and a
        // line saying how far the material has got; no item comes out, so it
        // cannot use the itemName gate below. Repeats while the server sends a
        // next completion.
        const build = data as unknown as {
          actionType?: string
          firstEver?: boolean
          timerSeconds?: number
          nextCompletes?: string
          result: { xpAwarded?: number; message?: string; eventXp?: number; skillName?: string; drops?: { name: string; quantity: number; notable?: boolean; firstEver?: boolean }[] }
          xpInfo?: XpInfo & { xpAtLevel?: number }
        }
        // Opening things (server services/containers.ts) has the same shape:
        // XP, a line, and what was inside as drops, no single item.
        if (build.actionType === 'guild_build' || build.actionType === 'vessel_build' || build.actionType === 'container_open') {
          const r = build.result
          const skill = r.skillName || 'Carpentry'
          setLastResult({
            firstEver: build.firstEver,
            itemName: null,
            xpAwarded: r.xpAwarded || 0,
            totalXp: build.xpInfo?.totalXp || 0,
            level: build.xpInfo?.level || 1,
            xpToNext: build.xpInfo?.xpToNext || 0,
            xpAtLevel: build.xpInfo?.xpAtLevel || 0,
            skillName: skill,
            message: r.message,
            drops: r.drops ?? [],
            eventXp: r.eventXp,
            guildXp: (r as { guildXp?: number }).guildXp,
          })
          if (build.xpInfo?.leveledUp) setLevelUpSkill({ name: skill, level: build.xpInfo.level })
          onPlayerDataUpdate()
          onInventoryUpdate()
          setActionsCompleted(prev => prev + 1)
          if (build.timerSeconds && build.nextCompletes) {
            setTimerMax(build.timerSeconds)
            startCountdown(build.timerSeconds, build.nextCompletes)
          } else {
            setCurrentAction(null)
            setActiveNodeId(null)
            setTimerSeconds(0)
            if (timerRef.current) clearInterval(timerRef.current)
          }
          return
        }

        // Fishing: rod casts, net hauls and cutting bait.
        //
        // A snapped line and a cut fish both produce no item, so neither can go
        // through the itemName gate below. Fishing also repeats, so unlike
        // husbandry this branch must restart the countdown rather than clear it.
        if (String((data as any).actionType || '').startsWith('fishing_')) {
          const r = data.result as any
          setLastResult({
            firstEver: (data as any).firstEver,
            itemName: r.itemName ?? null,
            quantity: r.quantity,
            xpAwarded: r.xpAwarded || 0,
            totalXp: data.xpInfo?.totalXp || 0,
            level: data.xpInfo?.level || 1,
            xpToNext: data.xpInfo?.xpToNext || 0,
            xpAtLevel: (data.xpInfo as any)?.xpAtLevel || 0,
            skillName: 'Fishing',
            message: r.message,
            craftingXp: r.craftingXp,
            weightLb: r.weightLb,
            newRecord: r.newRecord,
            newHeaviest: r.newHeaviest,
            newLightest: r.newLightest,
            snapped: r.snapped,
            salvage: r.salvage,
            baitRemaining: r.baitRemaining,
            baitCategory: r.baitCategory,
            firstDiscovery: r.firstDiscovery,
            drops: r.drops || [],
            eventXp: r.eventXp,
            guildXp: (r as { guildXp?: number }).guildXp,
          } as any)

          if (data.xpInfo?.leveledUp) {
            setLevelUpSkill({ name: 'Fishing', level: data.xpInfo.level })
          }
          onPlayerDataUpdate()
          onInventoryUpdate()
          setActionsCompleted(prev => prev + 1)

          // No nextCompletes means the server stopped the loop: rod unequipped,
          // knife put away, or the last fish of the stack cut.
          if (data.timerSeconds && data.nextCompletes) {
            setTimerSeconds(data.timerSeconds)
            setTimerMax(data.timerSeconds)
            startCountdown(data.timerSeconds, data.nextCompletes)
          } else {
            setCurrentAction(null)
            setActiveNodeId(null)
            setTimerSeconds(0)
            if (timerRef.current) clearInterval(timerRef.current)
          }
          return
        }

        // Husbandry: same shape as farm work below — building a pen, feeding and
        // a truffle roll that comes up empty all produce no item, so they cannot
        // go through the itemName gate either.
        if (String((data as any).actionType || '').startsWith('husbandry_')) {
          const r = data.result as any
          const skillName = r.skillName || 'Husbandry'
          setLastResult({
            firstEver: (data as any).firstEver,
            itemName: r.itemName ?? null,
            quantity: r.quantity,
            xpAwarded: r.xpAwarded || 0,
            totalXp: data.xpInfo?.totalXp || 0,
            level: data.xpInfo?.level || 1,
            xpToNext: data.xpInfo?.xpToNext || 0,
            xpAtLevel: (data.xpInfo as any)?.xpAtLevel || 0,
            skillName,
            message: r.message,
            drops: r.drops || [],
            eventXp: r.eventXp,
            guildXp: (r as { guildXp?: number }).guildXp,
          })
          if (data.xpInfo?.leveledUp) {
            setLevelUpSkill({ name: skillName, level: data.xpInfo.level })
          }
          // Gathering from several pens goes on to the next one; everything
          // else here is one-shot.
          if (data.timerSeconds && data.nextCompletes) {
            setTimerSeconds(data.timerSeconds)
            setTimerMax(data.timerSeconds)
            startCountdown(data.timerSeconds, data.nextCompletes)
          } else {
            setCurrentAction(null)
            setActiveNodeId(null)
            setTimerSeconds(0)
            if (timerRef.current) clearInterval(timerRef.current)
          }
          onPlayerDataUpdate()
          onInventoryUpdate()
          setActionsCompleted(prev => prev + 1)
          return
        }

        // Farm work: one-shot jobs, and most of them produce no item at all
        // (raising a farmstead, fencing, tilling, sowing) — so they can't go
        // through the itemName gate below.
        if (String((data as any).actionType || '').startsWith('farm_')) {
          const r = data.result as any
          const skillName = r.skillName || 'Farming'
          setLastResult({
            firstEver: (data as any).firstEver,
            itemName: r.itemName ?? null,
            quantity: r.quantity,
            xpAwarded: r.xpAwarded || 0,
            totalXp: data.xpInfo?.totalXp || 0,
            level: data.xpInfo?.level || 1,
            xpToNext: data.xpInfo?.xpToNext || 0,
            xpAtLevel: (data.xpInfo as any)?.xpAtLevel || 0,
            skillName,
            message: r.message,
            drops: [],
            eventXp: r.eventXp,
            guildXp: (r as { guildXp?: number }).guildXp,
          })
          if (data.xpInfo?.leveledUp) {
            setLevelUpSkill({ name: skillName, level: data.xpInfo.level })
          }
          // Harvest All goes on to its next field; everything else here is one-shot.
          if (data.timerSeconds && data.nextCompletes) {
            setTimerSeconds(data.timerSeconds)
            setTimerMax(data.timerSeconds)
            startCountdown(data.timerSeconds, data.nextCompletes)
          } else {
            setCurrentAction(null)
            setActiveNodeId(null)
            setTimerSeconds(0)
            if (timerRef.current) clearInterval(timerRef.current)
          }
          return
        }

        if (data.result?.itemName) {
          // The server names the skill on every result (emitActionComplete in
          // services/gameTick.ts). Guessing from the running action read
          // Woodcutting for a Granite swing after a reload during a bot check.
          const skillName = data.result.skillName || ''

          setLastResult({
            firstEver: (data as any).firstEver,
            itemName: data.result.itemName,
            xpAwarded: data.result.xpAwarded || 0,
            totalXp: data.xpInfo?.totalXp || 0,
            level: data.xpInfo?.level || 1,
            xpToNext: data.xpInfo?.xpToNext || 0,
            xpAtLevel: data.xpInfo?.xpAtLevel || 0,
            skillName,
            remainingQuantity: data.result.remainingQuantity,
            quantity: (data.result as any).quantity,
            ingredientsRemaining: (data.result as any).ingredientsRemaining,
            outputTotal: (data.result as any).outputTotal,
            drops: (data.result as any).drops,
            notable: (data.result as any).notable,
            firstDiscovery: (data.result as any).firstDiscovery,
            message: (data.result as any).message,
            eventXp: data.result.eventXp,
            guildXp: (data.result as { guildXp?: number }).guildXp,
          })

          if (data.xpInfo?.leveledUp) {
            setLevelUpSkill({ name: skillName, level: data.xpInfo.level })
          }
        }
        onPlayerDataUpdate()
        onInventoryUpdate()
        setActionsCompleted(prev => prev + 1)
        if (data.timerSeconds) {
          setTimerSeconds(data.timerSeconds)
          setTimerMax(data.timerSeconds)
          startCountdown(data.timerSeconds, data.nextCompletes)
        } else {
          // No next completion: the server has finished the action (a kiln
          // collect, a last craft). Without this the countdown sat at 0 with
          // Stop showing and the card hidden behind it (forum, 2026-11-24).
          setCurrentAction(null)
          setActiveNodeId(null)
          setTimerSeconds(0)
          if (timerRef.current) clearInterval(timerRef.current)
        }
      })

      on('travel_complete', (data: { result: any; next?: unknown }) => {
        // A journey of several roads rings once, at its end (Nathan, 2026-12-04).
        if (!data?.next) ringFor('arrived')
        setJourneysEnded(n => n + 1)
        setJewelryLines(Array.isArray(data?.result?.jewelry) ? data.result.jewelry : [])
        setToolLines([])
        if (data?.result) {
          setLastResult({
            firstEver: (data as any).firstEver,
            itemName: null,
            xpAwarded: data.result.xpAwarded || 0,
            skillName: data.result.skillName,
            totalXp: data.result.totalXp || 0,
            level: data.result.level || 1,
            xpToNext: data.result.xpToNext || 0,
            xpAtLevel: data.result.xpAtLevel || 0,
            message: data.result.message || `You arrive at ${data.result.destination}.`,
            drops: data.result.drops || [],
          } as any)
        }
        // A journey of several roads goes straight on: the card stays and the
        // next road's timer runs (server services/gameTick.ts continueRoute).
        const next = (data as { next?: { destination: string; final: string; travelTime: number } }).next
        if (next && onContinueTravel) {
          if (timerRef.current) clearInterval(timerRef.current)
          onContinueTravel({
            message: next.destination === next.final
              ? `Traveling to ${next.final}...`
              : `Traveling to ${next.destination}, on the way to ${next.final}...`,
            seconds: next.travelTime,
          })
        } else {
          setCurrentAction(null)
          setTimerSeconds(0)
          setTimerMax(0)
          onClearTravel()
          if (timerRef.current) clearInterval(timerRef.current)
        }
        onPlayerDataUpdate()
        onInventoryUpdate()
        onLocationDataUpdate?.()

        // Travel log: refresh history; auto-open if this walk had events and the setting is on
        const hadEvents = data?.result?.events && data.result.events.length > 0
        setTravelLogKey(k => k + 1)
        if (hadEvents) {
          setTravelFindKey(k => k + 1)
          apiFetch<{ showTravelLog?: boolean }>('/api/settings')
            .then(d => { if (d.showTravelLog ?? true) setTravelLogOpen(true) })
            .catch(() => { })
        }
      })

      // Daily Step (server: services/spells.ts) moved the player and ended
      // whatever they were doing, as starting travel does. The spellbook says
      // where they went; the old result card no longer belongs here.
      on('stepped', () => {
        setLastResult(null)
        setCurrentAction(null)
        setTimerSeconds(0)
        setTimerMax(0)
        onClearTravel()
        if (timerRef.current) clearInterval(timerRef.current)
        onPlayerDataUpdate()
        onLocationDataUpdate?.()
      })

      on('force_refresh', () => window.location.reload())

      on('action_failed', (data: { error: string; info?: boolean }) => {
        // An action that stopped on its own wants the player back.
        ringFor('stopped')
        // A fight's end goes on the result card below, which stays; the same
        // sentence in the log as well printed it twice, one over the other.
        // The same goes for any informational stop with a card up to carry
        // it (a tool breaking): the floating line sat over the card.
        if (!(data.info && (currentActionRef.current === 'combat' || hasResultRef.current))) {
          addLog(data.error || 'Action stopped.', data.info ? 'info' : 'error')
        }
        // Carry the server's own sentence. Every informational stop used to be
        // labelled "Out of materials", so a hearth going cold, a tool being
        // unsocketed and a campfire burning out all read as running out of
        // ingredients.
        if (data.info) {
          // A fight that ends before its first kill has no card to put the
          // reason on, and a death's reason says where the pile lies, so it
          // gets a card of its own rather than five seconds in the log.
          const fightEnded = currentActionRef.current === 'combat'
          setLastResult(prev => prev
            ? { ...prev, ended: 'materials', endedReason: data.error }
            : fightEnded
              ? { itemName: '', xpAwarded: 0, totalXp: 0, level: 1, xpToNext: 0, xpAtLevel: 0, skillName: '', ended: 'materials', endedReason: data.error, noDetails: true }
              : prev)
        }
        setCurrentAction(null)
        setActiveNodeId(null)
        setTimerSeconds(0)
        if (timerRef.current) clearInterval(timerRef.current)
      })

      on('bot_check_required', (data: { image: string }) => {
        ringFor('botcheck')
        setBotCheckImage(data.image)
        setBotCheckPending(true)
      })

      // Answered on another device or tab: close it here too. Only the prompt
      // closes; anything this tab was about to start waits for the player,
      // who was not looking at it when the check was answered.
      on('bot_check_passed', () => {
        setBotCheckPending(false)
        setBotCheckAnswer('')
      })

      on('vein_discovered', (data: { oreName: string; quantity: number; privateWindow: number }) => {
        setVeinNotification(`You discovered a ${data.oreName} vein! You have ${data.privateWindow} minutes before it's announced.`)
        setTimeout(() => setVeinNotification(null), 10000)
      })

      // Two pushes share this name. With a veinId it went to everyone at the
      // location (services/mining.ts), so it is news, not a reason to stop
      // whatever this player is doing: someone else emptying a vein used to
      // blank a woodcutter's timer while the server carried on. Without one it
      // is this player's own vein run dry (the tick), and action_switched
      // follows when there is a rock to fall back to.
      on('vein_depleted', (data: { oreName: string; veinId?: number }) => {
        if (data.veinId !== undefined) {
          addLog(`The ${data.oreName} vein has been depleted.`, 'error')
          return
        }
        // Your own vein ran out under you: the work has stopped.
        ringFor('stopped')
        setCurrentAction(null)
        setActiveNodeId(null)
        setTimerSeconds(0)
        if (timerRef.current) clearInterval(timerRef.current)
      })

      on('action_switched', (data: { newActionType: string; nodeName: string; timerSeconds: number }) => {
        setCurrentAction(data.newActionType)
        setTimerMax(data.timerSeconds)
        // No completesAt available here, use seconds only
        startCountdown(data.timerSeconds)
        addLog(`Vein depleted. Returning to mining ${data.nodeName}.`, 'info')
      })

      on('quest_rewards', (data: { questName: string; items: { itemName: string; quantity: number }[]; xp: number; gold?: number; skill: string; xpAwards?: { skill: string; xp: number }[] }) => {
        // A record in the log, not an announcement. The rewards themselves are
        // shown at the foot of the conversation that earned them (NPCDialogue).
        // These used to persist forever, which meant a gold block sat in the
        // middle of the screen until the page was refreshed.
        for (const item of data.items) {
          addLog(`You received ${item.quantity}× ${item.itemName}.`, 'success')
        }
        if (data.gold && data.gold > 0) addLog(`You received ${data.gold.toLocaleString()} gold.`, 'success')
        for (const a of data.xpAwards ?? (data.xp > 0 ? [{ skill: data.skill, xp: data.xp }] : [])) {
          addLog(`+${a.xp.toLocaleString()} ${a.skill} experience.`, 'success')
        }
      })

      // Throttled server-side to once every few minutes per shop, so a busy
      // shop mentions itself occasionally rather than once per sale. The
      // figures live in the shop's History; this is only a nudge.
      on('shop_traded', (data: { message: string }) => {
        addLog(data.message, 'success')
      })

      on('trap_sprung', () => {
        addLog('Something has sprung one of your traps!')
        onTrapsChanged?.()
      })

      // Every settle of a fight: the swings since the last one, any kills,
      // where both sides stand, and whether it ended.
      // Defense and Constitution level from a kill, but the kill card speaks
      // for Melee alone, so their level-ups come from awardXp's push. So does
      // Wayfaring: the arrival card never carried a level-up, and errands pay it
      // through an NPC (Nathan, 2026-12-04: its popup never showed). Every
      // other skill's popup rides on its own result card.
      const onSkillXp = (p: { skillName: string; level: number; leveledUp: boolean }) => {
        if (p.leveledUp && (p.skillName === 'Defense' || p.skillName === 'Constitution' || p.skillName === 'Wayfaring')) {
          setLevelUpSkill({ name: p.skillName, level: p.level })
        }
      }
      on('skill_xp_changed', onSkillXp)

      // Talar paid for other people's use of your Kindle or Portal (services/spells.ts).
      on('talar_reward', (p: { message: string }) => {
        if (p?.message) addLog(p.message, 'success', 'lasting')
      })

      on('combat_update', (data: CombatUpdate) => {
        const lines: Omit<FightLogLine, 'id'>[] = []
        for (const e of data.events || []) {
          if (fightCreatureRef.current !== e.creature) {
            fightCreatureRef.current = e.creature
            lines.push({ text: `A ${e.creature} closes in.`, kind: 'info' })
          }
          lines.push({ text: describeSwing(e), kind: e.by === 'player' ? 'you' : 'foe', hit: e.hit && e.damage > 0 })
        }
        for (const k of data.kills || []) {
          lines.push({ text: `The ${k.creature} falls.`, kind: 'kill', creature: k.creature, at: Date.now() })
          for (const b of k.broken || []) lines.push({ text: `Your ${b} gives out.`, kind: 'foe' })
        }
        addFightLines(lines)
        // A kill can drop food, so the strip is read again; the fight it
        // returns is the same one, settled to now.
        if ((data.kills || []).length && data.fight) refreshFight()
        if (data.hp) {
          setFightHp(data.hp)
          announceHp(data.hp)
        }
        if (data.fight) {
          setFight(localizeFight(data.fight))
        } else if (data.ended) {
          ringFor(data.ended === 'died' ? 'fallen' : 'stopped')
          setFight(null)
          fightCreatureRef.current = null
          // A death moves the player to Talador; anything else leaves them
          // where they are, with the HP they kept.
          onPlayerDataUpdate()
          if (data.ended === 'died') onLocationDataUpdate?.()
        }
      })

      on('hp_changed', (data: { hp: Hp }) => {
        if (!data?.hp) return
        setFightHp(data.hp)
        announceHp(data.hp)
      })

      on('action_limit_reached', (data: { message: string }) => {
        ringFor('stopped')
        addLog(data.message, 'info')
        setLastResult(prev => prev ? { ...prev, ended: 'limit' } : prev)
        setCurrentAction(null)
        setActiveNodeId(null)
        setTimerSeconds(0)
        if (timerRef.current) clearInterval(timerRef.current)
      })

    }, 100)

    return () => {
      clearInterval(interval)
      const socket = getSocket()
      if (socket) for (const [event, handler] of bound) socket.off(event, handler)
    }
  }, [onPlayerDataUpdate])

  // The same prompt, delivered over HTTP rather than the socket. apiFetch
  // raises this whenever a request comes back 423, so a player whose socket is
  // down still gets the question the moment they try to do anything.
  useEffect(() => {
    const onBotCheck = (e: Event) => {
      const d = (e as CustomEvent<{ image: string }>).detail
      if (!d) return
      setBotCheckImage(d.image)
      setBotCheckPending(true)
    }
    window.addEventListener('talaran:bot-check', onBotCheck)
    return () => window.removeEventListener('talaran:bot-check', onBotCheck)
  }, [])

  // Rate limiting, raised by apiFetch on any 429.
  //
  // Worth surfacing loudly because the requests that trip it are mostly the
  // background refreshes on load, which catch quietly and render defaults. A
  // throttled player was left on an empty "you stand ready" page with nothing
  // explaining it, and refreshing only spent more of the budget.
  const rateLimitShownRef = useRef(0)
  useEffect(() => {
    const onLimited = (e: Event) => {
      const d = (e as CustomEvent<{ message: string; retryAfter: number }>).detail
      if (!d) return
      // One notice per few seconds: a single page load can trip this many times
      // over and the log should not fill with the same line.
      const now = Date.now()
      if (now - rateLimitShownRef.current < 5000) return
      rateLimitShownRef.current = now
      const wait = d.retryAfter > 0 ? ` Try again in about ${d.retryAfter}s.` : ''
      addLog(`${d.message}${wait}`, 'error')
    }
    // Generic notice channel, so a panel deep in the tree can put a line in the
    // log without threading a callback down to it.
    const onNotice = (e: Event) => {
      const d = (e as CustomEvent<{ message: string; type?: 'info' | 'error' | 'success'; lasting?: boolean }>).detail
      if (d?.message) addLog(d.message, d.type === 'error' || d.type === 'success' ? d.type : 'info', d.lasting ? 'lasting' : false)
    }
    // A feat: a line in the log, and its own pop-up once any level-up has been
    // seen (featQueue).
    const onFeat = (feat: EarnedFeat) => {
      addLog(`Feat earned: ${feat.name}.${feat.title ? ` You may now be called ${feat.title}.` : ''}`, 'success')
      setFeatQueue(q => q.some(f => f.slug === feat.slug) ? q : [...q, feat])
      window.dispatchEvent(new CustomEvent('talaran:feat-earned'))
    }
    // Someone stood a round at the tavern (server services/rounds.ts).
    const onRound = (d: { message?: string }) => { if (d?.message) addLog(d.message, 'success') }
    // A place in a tear's top three, paid when it closed (server services/invasions.ts).
    const onTearReward = (d: { place: number; gold: number; kills: number; location: string | null; held: boolean }) => {
      const where = d.location ? ` over ${d.location}` : ''
      const placed = d.place === 1 ? 'brought down more than anyone' : `brought down the ${d.place === 2 ? 'second' : 'third'} most`
      addLog(`The tear${where} ${d.held ? 'was held' : 'has closed'}. You ${placed}, ${d.kills.toLocaleString()} in all, and are paid ${d.gold.toLocaleString()} gold for it.`, 'success', 'lasting')
    }
    // A supporter badge, given for what they have given (server services/supporter.ts).
    const onSupporterBadge = (d: { name: string }) => {
      addLog(`Thank you for supporting Talaran. You may now wear the ${d.name} badge; choose it in your Feats.`, 'success', 'lasting')
    }
    // A pet found or given (server services/pets.ts).
    const onPetFound = (d: { name: string; emoji: string; source: string }) => {
      addLog(d.source === 'supporter'
        ? `${d.emoji} A ${d.name} has come to keep you company, with thanks for your support. Choose it in Settings, under Profile.`
        : `${d.emoji} You have found a pet: a ${d.name}! Choose it in Settings, under Profile, to have it walk beside your name.`, 'success', 'lasting')
    }
    // A gift from the store (server services/store.ts giftItem).
    const onStoreGift = (d: { from: string; item: string }) => {
      addLog(`${d.from} has given you ${d.item}. It is in the Support panel.`, 'success', 'lasting')
      window.dispatchEvent(new CustomEvent('talaran:store-changed'))
    }
    const socket = getSocket()
    socket?.on('feat_earned', onFeat)
    socket?.on('round_stood', onRound)
    socket?.on('invasion_reward', onTearReward)
    socket?.on('supporter_badge', onSupporterBadge)
    socket?.on('pet_found', onPetFound)
    socket?.on('store_gift', onStoreGift)

    window.addEventListener('talaran:notice', onNotice)

    window.addEventListener('talaran:rate-limited', onLimited)
    return () => {
      socket?.off('feat_earned', onFeat)
      socket?.off('round_stood', onRound)
      socket?.off('invasion_reward', onTearReward)
      socket?.off('supporter_badge', onSupporterBadge)
      socket?.off('pet_found', onPetFound)
      socket?.off('store_gift', onStoreGift)
      window.removeEventListener('talaran:notice', onNotice)
      window.removeEventListener('talaran:rate-limited', onLimited)
    }
    // addLog is recreated every render but only closes over stable setters, so
    // depending on it would re-register this listener constantly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ── Travel timer ──────────────────────────────────────────────────
  useEffect(() => {
    if (!travelStatus?.seconds) return
    // The next road of a longer journey keeps the last road's card up.
    if (!travelStatus.keepResult) setLastResult(null)
    setCurrentAction('traveling')
    setActiveNodeId(null)
    setTimerMax(travelStatus.seconds)
    // No completesAt for travel status, use seconds only
    startCountdown(travelStatus.seconds)
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [travelStatus])

  // ── Timer watchdog ────────────────────────────────────────────────
  // A bar that has sat at zero for STUCK_MS with no result means this page
  // missed what the server did (a sleeping tab, a dropped event; forum,
  // 2026-11-28, "Sticky Timer"). Ask the server for the real state and redraw
  // from it, whatever the cause. A fight draws its own view, and a bot check
  // freezes the bar on purpose, so neither is watched. The server's tick holds
  // a row it is resolving five minutes out as a lease: a completion that far
  // past the action's own length is being resolved now, so look again later.
  const STUCK_MS = 10_000
  const [watchdogPass, setWatchdogPass] = useState(0)
  // The completedAt of the newest action_complete this page has handled.
  const lastCompletionAtRef = useRef(0)
  useEffect(() => {
    if (!currentAction || currentAction === 'combat' || timerSeconds > 0 || botCheckPending) return
    const t = setTimeout(async () => {
      try {
        const me = await apiFetch<{ currentAction: { completes_at: string; last_timer_seconds?: number | null; bot_check_pending?: boolean; action_type: string } | null }>('/api/player/me')
        const a = me.currentAction
        if (!a) {
          // The server finished or stopped it and this page never heard (a
          // phone that put the game in the background). If it finished, the
          // card it missed is still on the server for a few minutes: hand it
          // to the same listeners the live push would have reached, so the
          // result shows (Nathan, 2026-12-02), then settle the page as before.
          try {
            const missed = await apiFetch<{ at: number | null; payload: unknown }>('/api/actions/last-result')
            if (missed.at && missed.payload && missed.at > lastCompletionAtRef.current) {
              const socket = getSocket()
              for (const listener of socket?.listeners('action_complete') ?? []) listener(missed.payload)
            }
          } catch { /* no card to show; the page still settles */ }
          setCurrentAction(null)
          setActiveNodeId(null)
          if (timerRef.current) clearInterval(timerRef.current)
          onPlayerDataUpdate()
          onInventoryUpdate()
          return
        }
        if (a.bot_check_pending) {
          // The check is waiting but this page never heard of it: a tab left in
          // the background whose socket slept through the push. Raise it here,
          // so the tab shows [B] while the player is elsewhere (forum,
          // 2026-12-03: "the [B] has disappeared in my tab").
          if (!botCheckPendingRef.current) {
            try {
              const d = await apiFetch<{ image?: string; none?: boolean }>('/api/actions/bot-check/new', { method: 'POST' })
              if (d.image) { setBotCheckImage(d.image); setBotCheckPending(true) }
            } catch { /* asked again on the next pass, or on return */ }
          }
          onPlayerDataUpdate()
          return
        }
        const left = (new Date(a.completes_at).getTime() - serverNow()) / 1000
        const length = Number(a.last_timer_seconds) || 0
        if (left > 0 && left <= length + 30) {
          // Already on its next round: draw that one, and catch up on what it paid.
          setTimerMax(length || Math.ceil(left))
          startCountdown(Math.ceil(left), a.completes_at)
          onPlayerDataUpdate()
          onInventoryUpdate()
          return
        }
      } catch { /* offline: try again next pass */ }
      setWatchdogPass(n => n + 1)
    }, STUCK_MS)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentAction, timerSeconds, botCheckPending, watchdogPass])

  // ── Restore timer on refresh ──────────────────────────────────────
  // Restored from player data fetched AFTER this view mounted, never from the
  // copy it mounted with. Switching between the desktop and phone layouts
  // remounts this view while App still holds the player data from page load,
  // so the action started since was missing (the scene sat empty until the
  // server next pushed something) or a finished one came back.
  const mountedWith = useRef(playerData)
  useEffect(() => {
    onPlayerDataUpdate()
    // Once, on mount: the refresh is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (playerData === mountedWith.current) return
    if (!playerData?.currentAction) return
    if (currentAction) return
    if (playerData.currentAction.bot_check_pending) return

    const action = playerData.currentAction
    const now = serverNow()
    const completesAt = new Date(action.completes_at).getTime()
    const secondsLeft = Math.max(0, Math.round((completesAt - now) / 1000))

    // The server row carries action_limit and actions_completed, and always has.
    // Without reading them a refresh mid-run showed no progress at all: the input
    // is uncontrolled so it came back empty, and the counter restarted at zero.
    if (action.action_limit && action.action_limit > 0) {
      onActionLimitChange?.(action.action_limit)
      const input = document.getElementById('action-limit-input') as HTMLInputElement
      if (input) input.value = String(action.action_limit)
    }
    setActionsCompleted(action.actions_completed || 0)

    switch (action.action_type) {
      case 'woodcutting':
        setCurrentAction('woodcutting')
        setActiveNodeId(action.resource_node_id)
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'mining_rock':
        setCurrentAction('mining_rock')
        setActiveNodeId(action.resource_node_id)
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'mining_vein':
        setCurrentAction('mining_vein')
        setActiveNodeId(action.action_data)
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'smelting':
        setCurrentAction('smelting')
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      // Restored on load like everything else. Without this entry the action
      // kept running server-side while the client showed the idle town, which
      // is the exact bug the first skill in the game had.
      case 'cooking_build_hearth':
        setCurrentAction('build_hearth')
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'kiln_collect':
        setCurrentAction('kiln_collect')
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'sawing':
        setCurrentAction('sawing')
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'hunting':
        setCurrentAction('hunting')
        setActiveNodeId(Number(action.action_data))
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'farm_establish':
      case 'farm_upgrade':
      case 'farm_build_plot':
      case 'farm_till':
      case 'farm_sow':
      case 'farm_harvest':
      case 'farm_harvest_all':
      case 'farm_till_all':
      case 'farm_sow_all':
      case 'farm_uproot':
      case 'farm_manure':
      case 'farm_tend':
        setCurrentAction('farming')
        setFarmKind(action.action_type.replace('farm_', ''))
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      // Its own case rather than joining the block above, because the scene key
      // is not derivable from the action name the way 'farm_*' ones are.
      //
      // EVERY timed action needs a case here. Without one the server keeps
      // counting down and the client comes back from a refresh believing it is
      // idle, so the player is told they are busy with nothing on screen.
      case 'shop_establish':
      case 'shop_upgrade':
        setCurrentAction('farming')
        setFarmKind(action.action_type === 'shop_upgrade' ? 'upgrade_shop' : 'build_shop')
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'husbandry_build_pen':
      case 'husbandry_demolish_pen':
      case 'husbandry_feed':
      case 'husbandry_feed_all':
      case 'husbandry_muck':
      case 'husbandry_muck_all':
      case 'husbandry_collect':
      case 'husbandry_collect_all':
      case 'husbandry_slaughter':
      case 'husbandry_slaughter_all':
      case 'husbandry_tame':
        setCurrentAction('husbandry')
        setHusbandryKind(action.action_type.replace('husbandry_', ''))
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'foraging':
        setCurrentAction('foraging')
        setActiveNodeId(Number(action.action_data))
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'talar_fill': {
        // The bar runs to the stone being full (actionEndsAt), and the stone
        // itself comes from the fill state.
        const endsAt = actionEndsAt(action)
        const toFull = Math.max(0, Math.round((new Date(endsAt).getTime() - serverNow()) / 1000))
        setCurrentAction('talar_fill')
        setTimerMax(action.last_timer_seconds || toFull || 5)
        startCountdown(toFull, endsAt)
        apiFetch<{ stone: FillStone | null }>('/api/talar/fill').then(d => setFillStone(d.stone)).catch(() => { })
        break
      }

      case 'spell_vigil':
        setCurrentAction('spell_vigil')
        setTimerMax(action.last_timer_seconds || secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'guild_build':
        setCurrentAction('guild_build')
        setTimerMax(action.last_timer_seconds || secondsLeft || 20)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'vessel_build':
        setCurrentAction('vessel_build')
        setTimerMax(action.last_timer_seconds || secondsLeft || 20)
        startCountdown(secondsLeft, action.completes_at)
        break

      // Opening things: the kind (for the wording) is not in the row, so the
      // scene says the plain line until the next open.
      case 'container_open':
        setCurrentAction('container_open')
        setOpeningKind(null)
        setTimerMax(action.last_timer_seconds || secondsLeft || 10)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'fishing_rod':
      case 'fishing_net':
      case 'fishing_cut_bait':
        setCurrentAction(action.action_type)
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        break

      case 'recipe':
        setCurrentAction('recipe')
        setTimerMax(secondsLeft || 5)
        startCountdown(secondsLeft, action.completes_at)
        // recipeLabel is only set by startRecipe, so after a refresh the scene
        // had no idea WHICH recipe was running: no flavour text, a generic
        // "Stop Crafting", and no fire for a cook. Recovered from the action's
        // own data, which is the recipe id.
        if (action.action_data) {
          apiFetch<{ recipes: { id: number; name: string; skill: string; flavorText: string | null }[] }>('/api/recipes')
            .then(d => {
              const r = d.recipes.find(x => x.id === Number(action.action_data))
              if (r) setRecipeLabel({ name: r.name, skill: r.skill, flavorText: r.flavorText })
            })
            .catch(() => { /* the scene still works without a label */ })
        }
        break

      // A fight has no timer to restore: it is re-read, settled to now.
      // The log and the last kill's pay come back from fightMemory after a
      // layout switch; a fresh page has neither.
      case 'combat': {
        setCurrentAction('combat')
        const m = rememberedFight()
        setFightLog(m.log)
        if (m.spoils) setLastResult(m.spoils)
        refreshFight()
        break
      }

      case 'traveling':
        break
    }
  }, [playerData])

  // Filling a gem at a rift (services/talar.ts). Same start shape as foraging:
  // stop what is running, clear the last result card, then start.
  const startTalarFill = async (itemId: number | null) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number; timerMax: number; fullAt: string; stone: FillStone }>('/api/talar/fill/start', {
        method: 'POST',
        body: JSON.stringify({ itemId }),
      })
      setCurrentAction('talar_fill')
      setFillStone(res.stone)
      setTimerMax(res.timerMax)
      startCountdown(res.timerSeconds, res.fullAt)
      onInventoryUpdate()
    } catch (err) {
      const e = err as { status?: number; message?: string }
      if (e.status === 423) { rememberPendingAction(() => startTalarFill(itemId)); return }
      addLog(e.message || 'The light will not take.', 'error')
    }
  }

  // Raising the guild hall (server services/guildHall.ts): set one piece of
  // `item` in every 20 seconds while the hall wants it and the pack has it.
  // `data` is the material, or "item|hall:<id>" for a hand on another guild's hall (building for hire).
  const startGuildBuild = async (data: string) => {
    const m = /^(.*)\|hall:(\d+)$/.exec(data)
    const item = m ? m[1] : data
    const hall = m ? Number(m[2]) : undefined
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number }>('/api/guild-hall/build', {
        method: 'POST',
        body: JSON.stringify({ item, hall }),
      })
      setCurrentAction('guild_build')
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds)
    } catch (err) {
      const e = err as { status?: number; message?: string }
      if (e.status === 423) { rememberPendingAction(() => startGuildBuild(data)); return }
      addLog(e.message || 'The work would not start.', 'error')
    }
  }

  // A boat on the slip (server services/boats.ts): `data` is "boat|item", or
  // "boat|item|ownerId" for a hand working on someone else's hull (building
  // for hire). Sets 1 to 5 of the item into the hull every 20 seconds while
  // the piece wants it and the pack or the slip has it.
  const startBoatBuild = async (data: string) => {
    const [boat, item, owner] = data.split('|')
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number }>('/api/boats/build', {
        method: 'POST',
        body: JSON.stringify({ boat, item, owner: owner ? Number(owner) : undefined }),
      })
      setCurrentAction('vessel_build')
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds)
    } catch (err) {
      const e = err as { status?: number; message?: string }
      if (e.status === 423) { rememberPendingAction(() => startBoatBuild(data)); return }
      addLog(e.message || 'The work would not start.', 'error')
    }
  }

  // A vigil at a church (services/spells.ts): one sitting that ends in
  // learning a spell. Same start shape as filling.
  const startVigil = async (key: string) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number }>('/api/talar/spells/vigil', {
        method: 'POST',
        body: JSON.stringify({ key }),
      })
      setCurrentAction('spell_vigil')
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds)
    } catch (err) {
      const e = err as { status?: number; message?: string }
      if (e.status === 423) { rememberPendingAction(() => startVigil(key)); return }
      addLog(e.message || 'You cannot keep that vigil.', 'error')
    }
  }

  // ── External action handler ───────────────────────────────────────
  // Opening things (server services/containers.ts): the same opening as every
  // other start (checklist item 8).
  const startOpening = async (itemId: number) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)
      const res = await apiFetch<{ timerSeconds: number; completesAt: string; kind: string }>('/api/inventory/open', {
        method: 'POST',
        body: JSON.stringify({ itemId }),
      })
      setOpeningKind(res.kind)
      setCurrentAction('container_open')
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (caught) {
      const err = caught as { status?: number; message?: string }
      if (err.status === 423) {
        rememberPendingAction(() => startOpening(itemId))
        return
      }
      addLog(err.message || 'It will not open.', 'error')
    }
  }

  useEffect(() => {
    if (!externalAction) return

    if (externalAction.type === 'woodcutting') {
      const node = locationData?.nodes.find(n => n.id === externalAction.id)
      if (node) startAction(node)
    } else if (externalAction.type === 'mining_rock') {
      const node = locationData?.nodes.find(n => n.id === externalAction.id)
      if (node) startMiningRock(node)
    } else if (externalAction.type === 'mining_vein') {
      startMiningVein({ id: externalAction.id, ore_name: '', remaining_quantity: 0 })
    } else if (externalAction.type === 'smelting') {
      startSmelting(externalAction.id as string)
    } else if (externalAction.type === 'farming') {
      // Same start-of-action cleanup every other skill does: clear the previous
      // result card and any stale timer before the new job begins.
      setLastResult(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      setCurrentAction('farming')
      setFarmKind(externalAction.text || 'till')
      setTimerMax(externalAction.id as number)
      startCountdown(externalAction.id as number)
    } else if (externalAction.type === 'husbandry') {
      // Same start-of-action cleanup every other skill does (checklist item 8):
      // clear the previous result card and any stale timer first.
      setLastResult(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      setCurrentAction('husbandry')
      setHusbandryKind(externalAction.text || 'feed')
      setTimerMax(externalAction.id as number)
      startCountdown(externalAction.id as number)
    } else if (externalAction.type === 'build_hearth') {
      // The POST already happened in LocationPanel, same as husbandry work.
      // This only starts the countdown so the player can see it running.
      setLastResult(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      // Its own action type, not borrowed from 'crafting'. Scene text and the
      // cancel button are both keyed on currentAction, so reusing another
      // skill's name meant the build ran with neither.
      setCurrentAction('build_hearth')
      setTimerMax(externalAction.id as number)
      startCountdown(externalAction.id as number)
    } else if (externalAction.type === 'kiln_collecting') {
      setCurrentAction('kiln_collect')
      setTimerMax(externalAction.id as number)
      startCountdown(externalAction.id as number)
    } else if (externalAction.type === 'sawing') {
      startSawing(externalAction.id as string)
    } else if (externalAction.type === 'set_action_limit') {
      onActionLimitChange(externalAction.id === 0 ? null : externalAction.id as number)
    } else if (externalAction.type === 'hunting') {
      startHunt(externalAction.id as number)
    } else if (externalAction.type === 'foraging') {
      startForage(externalAction.id as number)
    } else if (externalAction.type === 'talar_fill') {
      // id 0: resume the stone already open.
      startTalarFill((externalAction.id as number) || null)
    } else if (externalAction.type === 'spell_vigil') {
      startVigil(String(externalAction.id))
    } else if (externalAction.type === 'guild_build') {
      startGuildBuild(String(externalAction.id))
    } else if (externalAction.type === 'vessel_build') {
      startBoatBuild(String(externalAction.id))
    } else if (externalAction.type === 'fishing_rod') {
      // id carries the bait category, or an empty string for an unbaited cast.
      startRodFishing((externalAction.id as string) || null)
    } else if (externalAction.type === 'fishing_net') {
      startNetFishing()
    } else if (externalAction.type === 'fishing_cut_bait') {
      startCutBait(externalAction.id as string)
    } else if (externalAction.type === 'container_open') {
      startOpening(externalAction.id as number)
    } else if (externalAction.type === 'recipe') {
      startRecipe(externalAction.id as number)
    } else if (externalAction.type === 'combat') {
      // id is the spot; text, at a chosen spot, the creature picked.
      startFight(externalAction.id as number, externalAction.text ? Number(externalAction.text) : null)
    }

    onExternalActionHandled()
  }, [externalAction])

  useEffect(() => {
    if (!externalMessage) return
    const timer = setTimeout(() => onExternalMessageHandled(), 5000)
    return () => clearTimeout(timer)
  }, [externalMessage])

  useEffect(() => {
    apiFetch<{ showTravelLog?: boolean; showItemAnimation?: boolean }>('/api/settings')
      .then(d => {
        setShowTravelLogSetting(d.showTravelLog ?? true)
        setItemAnimationEnabled(d.showItemAnimation ?? true)
      })
      .catch(() => { })
  }, [])

  // ── Actions ───────────────────────────────────────────────────────
  const startAction = async (node: Node) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number; completesAt: string }>(
        '/api/actions/woodcutting/start',
        { method: 'POST', body: JSON.stringify({ nodeId: node.id }) }
      )
      setCurrentAction('woodcutting')
      setActiveNodeId(node.id)
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (err: any) {
      if (err.status === 423) { rememberPendingAction(() => startAction(node)); return }
      addLog(err.message || 'Could not start action.', 'error')
    }
  }

  const stopAction = async () => {
    try {
      await apiFetch('/api/actions/stop', { method: 'POST' })
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      setLastResult(null)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)
    } catch (err: any) {
      addLog(err.message || 'Could not stop action.', 'error')
    }
  }

  const handleBotCheck = async () => {
    try {
      const res = await apiFetch<{ resumed?: boolean; timerSeconds?: number; completesAt?: string; actionType?: string; nodeId?: number }>(
        '/api/actions/bot-check',
        {
          method: 'POST',
          body: JSON.stringify({ answer: parseInt(botCheckAnswer) })
        }
      )
      // Signed out meanwhile: the right answer is coming back. Before the
      // prompt closes, so IdleReturn never sees a closed check while still out.
      resumeFromIdle()
      setBotCheckPending(false)
      setBotCheckAnswer('')
      if (res.resumed) {
        // The action was frozen at completion; the game tick will finish it and
        // emit action_complete, resuming exactly where the player left off.
        // No line for passing (Nathan, 2026-11-05): the check closing says it,
        // and on a phone the line sat over the scene text.
        // A journey clicked while the check waited still goes (GameLayout).
        runPendingAction(true)
      } else if (res.timerSeconds && res.completesAt) {
        // Legacy resume path, kept for safety.
        if (res.actionType) setCurrentAction(res.actionType)
        if (res.nodeId != null) setActiveNodeId(res.nodeId)
        setTimerMax(res.timerSeconds)
        startCountdown(res.timerSeconds, res.completesAt)
      } else {
        runPendingAction()
      }
    } catch (err: any) {
      addLog(err.message || 'Incorrect answer. Try again.', 'error')
      setBotCheckAnswer('')
    }
  }

  const startMiningRock = async (node: Node) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number; completesAt: string }>('/api/mining/rock/start', {
        method: 'POST',
        body: JSON.stringify({ nodeId: node.id }),
      })
      setCurrentAction('mining_rock')
      setActiveNodeId(node.id)
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (err: any) {
      if (err.status === 423) { rememberPendingAction(() => startMiningRock(node)); return }
      addLog(err.message || 'Could not start mining.', 'error')
    }
  }

  const startMiningVein = async (vein: any) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number; completesAt: string }>('/api/mining/vein/start', {
        method: 'POST',
        body: JSON.stringify({ veinId: vein.id }),
      })
      setCurrentAction('mining_vein')
      setActiveNodeId(vein.id)
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (err: any) {
      if (err.status === 423) { rememberPendingAction(() => startMiningVein(vein)); return }
      addLog(err.message || 'Could not start mining vein.', 'error')
    }
  }

  const startSmelting = async (metalType: string) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setTimerSeconds(0)
      setActionsCompleted(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)
      const limitInput = document.getElementById('action-limit-input') as HTMLInputElement
      const currentLimit = limitInput?.value && parseInt(limitInput.value) > 0 ? parseInt(limitInput.value) : null
      const res = await apiFetch<{ timerSeconds: number; completesAt: string }>('/api/smithing/smelt/start', {
        method: 'POST',
        body: JSON.stringify({
          metalType,
          actionLimit: currentLimit,
        }),
      })
      setCurrentAction('smelting')
      setLog([])
      setActionsCompleted(0)
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (err: any) {
      if (err.status === 423) { rememberPendingAction(() => startSmelting(metalType)); return }
      addLog(err.message || 'Could not start smelting.', 'error')
    }
  }

  const startSawing = async (sawKey: string) => {
    try {
      if (currentAction) {
        await apiFetch('/api/actions/stop', { method: 'POST' })
      }
      setLastResult(null)
      setCurrentAction(null)
      setTimerSeconds(0)
      setActionsCompleted(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const limitInput = document.getElementById('action-limit-input') as HTMLInputElement
      const currentLimit = limitInput?.value && parseInt(limitInput.value) > 0 ? parseInt(limitInput.value) : null

      const res = await apiFetch<{ timerSeconds: number; completesAt: string }>('/api/carpentry/saw/start', {
        method: 'POST',
        body: JSON.stringify({ sawKey, actionLimit: currentLimit }),
      })
      setCurrentAction('sawing')
      setLog([])
      setActionsCompleted(0)
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (err: any) {
      if (err.status === 423) { rememberPendingAction(() => startSawing(sawKey)); return }
      addLog(err.message || 'Could not start sawing.', 'error')
    }
  }

  // Label for the scene text — crafting is generic, so the server tells us what
  // we're actually making rather than hard-coding a string per action type.
  const [recipeLabel, setRecipeLabel] = useState<{ name: string; skill: string; flavorText: string | null } | null>(null)

  // Per-skill fallbacks, matching the scene text these actions had before crafting went generic
  const RECIPE_FLAVOR_BY_SKILL: Record<string, string> = {
    Smithing: 'You are working the forge.',
    Carpentry: 'You are working at the sawhorse.',
    Crafting: 'You are working the leather.',
    Farming: 'You are working the crop.',
  }

  const startRecipe = async (recipeId: number) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      // Every other start path resets this; recipes did not, so the count from
      // whatever the player did earlier carried over and "N remaining" was
      // instantly clamped to 0 for the whole run.
      setActionsCompleted(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number; completesAt: string; recipeName: string; skill: string; flavorText: string | null }>('/api/recipes/start', {
        method: 'POST',
        body: JSON.stringify({ recipeId, actionLimit }),
      })
      setRecipeLabel({ name: res.recipeName, skill: res.skill, flavorText: res.flavorText })
      setCurrentAction('recipe')
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (err: any) {
      if (err.status === 423) { rememberPendingAction(() => startRecipe(recipeId)); return }
      addLog(err.message || 'Could not start that.', 'error')
    }
  }

  const startHunt = async (animalId: number) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number; completesAt: string }>('/api/hunting/start', {
        method: 'POST',
        body: JSON.stringify({ animalId }),
      })
      setCurrentAction('hunting')
      setActiveNodeId(animalId)
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (err: any) {
      if (err.status === 423) { rememberPendingAction(() => startHunt(animalId)); return }
      addLog(err.message || 'Could not start hunting.', 'error')
    }
  }

  const startForage = async (habitatId: number) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number; completesAt: string }>('/api/foraging/start', {
        method: 'POST',
        body: JSON.stringify({ habitatId }),
      })
      setCurrentAction('foraging')
      setActiveNodeId(habitatId)
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (err: any) {
      if (err.status === 423) { rememberPendingAction(() => startForage(habitatId)); return }
      addLog(err.message || 'Could not start foraging.', 'error')
    }
  }

  // Fishing. Three entry points, one shape: stop whatever is running, clear the
  // previous result card (checklist item 8), then start.
  const startFishingAction = async (
    endpoint: string,
    body: Record<string, unknown>,
    actionType: string,
    failure: string,
  ) => {
    try {
      if (currentAction) await apiFetch('/api/actions/stop', { method: 'POST' })
      setLastResult(null)
      setCurrentAction(null)
      setActiveNodeId(null)
      setTimerSeconds(0)
      onClearTravel()
      if (timerRef.current) clearInterval(timerRef.current)

      const res = await apiFetch<{ timerSeconds: number; completesAt: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      })
      setCurrentAction(actionType)
      setTimerMax(res.timerSeconds)
      startCountdown(res.timerSeconds, res.completesAt)
    } catch (err: any) {
      if (err.status === 423) {
        rememberPendingAction(() => startFishingAction(endpoint, body, actionType, failure))
        return
      }
      addLog(err.message || failure, 'error')
    }
  }

  const startRodFishing = (baitCategory: string | null) =>
    startFishingAction('/api/fishing/start', { baitCategory }, 'fishing_rod', 'Could not start fishing.')

  const startNetFishing = () =>
    startFishingAction('/api/fishing/net/start', {}, 'fishing_net', 'Could not cast the net.')

  const startCutBait = (species: string) =>
    startFishingAction('/api/fishing/cut', { species }, 'fishing_cut_bait', 'Could not cut bait.')


  // What the scene says and what the stop button reads, from the server.
  // Empty until it arrives, which is safe: the helpers fall back to a plain
  // sentence and a working Stop.
  const [presentation, setPresentation] = useState<PresentationMap>({})
  useEffect(() => { loadActionPresentation().then(setPresentation) }, [])

  /**
   * The sub-kind of the action in flight, where there is one.
   *
   * farming and husbandry each send a single action_type with a dozen kinds
   * behind it, and the kind is what decides the wording.
   */
  const actionKind = currentAction === 'farming' ? farmKind
    : currentAction === 'husbandry' ? husbandryKind
    : currentAction === 'container_open' ? openingKind
    : null

  // Five minutes with nothing running: the one-time Manual tip (server
  // services/tips.ts), asked for once a visit; the server gives it once ever.
  useEffect(() => {
    if (currentAction || sessionStorage.getItem('talaran-tip-manual')) return
    const t = setTimeout(() => {
      try { sessionStorage.setItem('talaran-tip-manual', '1') } catch { /* asked again next visit */ }
      apiFetch('/api/tips/offer', { method: 'POST', body: JSON.stringify({ key: 'manual' }) }).catch(() => { /* not this time */ })
    }, 5 * 60_000)
    return () => clearTimeout(t)
  }, [currentAction])

  // ── Derived values ────────────────────────────────────────────────
  const woodcuttingNodes = locationData?.nodes.filter(n => n.skill === 'woodcutting') || []
  const miningNodes = locationData?.nodes.filter(n => n.skill === 'mining') || []
  const locationName = locationData?.location?.name || 'Unknown'
  const locationDesc = locationData?.location?.description || ''

  // The place's picture behind the scene (lib/scenePictures.ts): loaded first,
  // then shown, so a missing one never flashes a broken frame, and a place
  // without one keeps the theme's background.
  const [picturesOn, setPicturesOn] = useState(scenePicturesOn)
  useEffect(() => {
    const on = (e: Event) => setPicturesOn(!!(e as CustomEvent<boolean>).detail)
    window.addEventListener(SCENE_PICTURES_EVENT, on)
    return () => window.removeEventListener(SCENE_PICTURES_EVENT, on)
  }, [])
  // While work runs, a picture of that work stands in front of the place's
  // (lib/workPictures.ts): the thing worked, then the skill; the first that
  // loads is shown, and work with none keeps the place's picture or the theme.
  const [workOn, setWorkOn] = useState(workPicturesOn)
  useEffect(() => {
    const on = (e: Event) => setWorkOn(!!(e as CustomEvent<boolean>).detail)
    window.addEventListener(WORK_PICTURES_EVENT, on)
    return () => window.removeEventListener(WORK_PICTURES_EVENT, on)
  }, [])
  const workThing = (() => {
    if (currentAction === 'woodcutting' || currentAction === 'mining_rock') {
      return locationData?.nodes.find(n => n.id === activeNodeId)?.name || null
    }
    if (currentAction === 'mining_vein') {
      return veins?.find(v => v.id === Number(activeNodeId))?.ore_name || null
    }
    if (currentAction === 'foraging') {
      return ((locationData as { foragingHabitats?: { id: number; name: string }[] } | null)?.foragingHabitats)
        ?.find(h => h.id === activeNodeId)?.name || null
    }
    if (currentAction === 'fishing_rod' || currentAction === 'fishing_net') return locationData?.location?.name || null
    return null
  })()
  const placeSrc = picturesOn ? scenePictureSrc(locationData?.location?.region, locationData?.location?.name) : null
  const sceneCandidates = [
    ...(workOn ? workPictureCandidates(currentAction, workThing) : []),
    ...(placeSrc ? [placeSrc] : []),
  ]
  const sceneKey = sceneCandidates.join('|')
  const [sceneShown, setSceneShown] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const tryFrom = (i: number) => {
      const src = sceneKey ? sceneKey.split('|')[i] : undefined
      if (!src) { if (live) setSceneShown(null); return }
      const img = new Image()
      img.onload = () => { if (live) setSceneShown(src) }
      img.onerror = () => tryFrom(i + 1)
      img.src = src
    }
    Promise.resolve().then(() => tryFrom(0))
    return () => { live = false }
  }, [sceneKey])
  const connections = locationData?.connections || []
  const timerPercent = timerMax > 0 ? (timerSeconds / timerMax) * 100 : 0
  // Hunting phase narration — splits the single hunt timer into track → stalk → strike thirds
  const huntPhaseText = (() => {
    if (currentAction !== 'hunting' || timerMax <= 0) return 'You begin the hunt...'
    const animal = (locationData as any)?.huntableAnimals?.find((a: any) => a.id === activeNodeId)
    const name = animal?.name || 'your quarry'
    const progress = (timerMax - timerSeconds) / timerMax  // 0 → 1 as the hunt proceeds
    if (progress < 1 / 3) return `You pick up a ${name}'s trail...`
    if (progress < 2 / 3) return `You stalk the ${name}, keeping downwind...`
    return `You draw your bow on the ${name}...`
  })()

  /**
   * Scene text that is computed rather than stored, and so wins over the row.
   *
   * Four cases, and only four: the live travel message, the hunt's phase, the
   * habitat's own line, and a recipe's flavour_text. Everything else reads from
   * action_presentation.
   */
  const liveSceneText: string | null = (() => {
    if (currentAction === 'traveling') return travelStatus?.message || null
    if (currentAction === 'hunting') return huntPhaseText
    if (currentAction === 'foraging') {
      return (locationData as any)?.foragingHabitats
        ?.find((h: any) => h.id === activeNodeId)?.scene_text || null
    }
    if (currentAction === 'recipe') {
      return recipeLabel?.flavorText
        || (recipeLabel && RECIPE_FLAVOR_BY_SKILL[recipeLabel.skill])
        || 'You are working at the bench.'
    }
    return null
  })()

  // ── Render ────────────────────────────────────────────────────────
  const renderResultDetails = (r: any) => {
    // Fishing: the catch is a weight, not just an item, and a snapped line
    // produces nothing at all.
    if (r.skillName === 'Fishing') {
      return (
        <>
          {r.snapped ? (
            <p className="last-result-item">{r.message}</p>
          ) : (
            <>
              <p className="last-result-item">{r.message}</p>
              {r.newHeaviest && (
                <p className="last-result-drop">
                  <span className="drop-sparkle">✦</span> The largest you have ever landed.
                </p>
              )}
              {r.newLightest && (
                <p className="last-result-drop">
                  <span className="drop-sparkle">✦</span> The smallest you have ever landed.
                </p>
              )}
              {/* A rod catch is already fully described by the message above
                  ("You land a Perch. It weighs 2.31 lb"), so listing it again
                  as a gained line just says the same thing twice. Net hauls
                  have no weight and a message that names no fish, so their
                  drops list is the only place the catch is reported. */}
              {r.weightLb === undefined && !r.salvage && r.drops && r.drops.map((d: any, i: number) => (
                <p key={`fd-${i}`} className="last-result-gained">
                  You gained {d.quantity > 1 ? `${d.quantity}× ` : ''}{d.name}.
                </p>
              ))}
            </>
          )}

          {r.xpAwarded > 0 ? (
            <>
              <p className="last-result-xp">
                +{r.xpAwarded} {r.skillName} experience{eventXpTag(r.eventXp, r.guildXp)}, {r.totalXp.toLocaleString()} total.
              </p>
              {r.craftingXp > 0 && (
                <p className="last-result-xp">+{r.craftingXp} Crafting experience.</p>
              )}
              <p className="last-result-next">
                {Math.ceil(r.xpToNext / r.xpAwarded).toLocaleString()} actions ({r.xpToNext.toLocaleString()} xp) to level {r.level + 1} ({
                  (() => {
                    const xpIntoLevel = r.totalXp - r.xpAtLevel
                    const xpNeededForLevel = xpIntoLevel + r.xpToNext
                    return ((xpIntoLevel / xpNeededForLevel) * 100).toFixed(2)
                  })()
                }%)
              </p>
            </>
          ) : (
            <p className="last-result-remaining muted-text">No experience from a lost line.</p>
          )}

          {r.baitCategory && (
            <p className="last-result-remaining muted-text">
              {r.baitRemaining} {r.baitCategory} bait left in the pouch.
            </p>
          )}
        </>
      )
    }

    // A kill: three skills paid, drops beneath (services/combatFights.ts).
    if (Array.isArray(r.xpAwards) && r.skillName === 'Melee') {
      const parts = (r.xpAwards as { skill: string; xp: number }[])
        .filter(a => a.xp > 0)
        .map(a => `+${a.xp} ${a.skill}`)
      return (
        <>
          <p className="last-result-item">{r.message}</p>
          <p className="last-result-xp">{parts.join(', ')} experience{eventXpTag(r.eventXp, r.guildXp)}.</p>
          {r.drops && (r.drops as { name: string; quantity: number; notable?: boolean }[]).map((d, i) => (
            d.notable ? (
              <p key={`cd-${i}`} className="last-result-drop">
                <span className="drop-sparkle">✦</span> You found {d.quantity > 1 ? `${d.quantity}× ` : ''}<span className="drop-name">{d.name}</span>!
              </p>
            ) : (
              <p key={`cd-${i}`} className="last-result-gained">
                You gained {d.quantity > 1 ? `${d.quantity}× ` : ''}{d.name}.
              </p>
            )
          ))}
        </>
      )
    }

    // Hunting: success/miss layout (no single itemName)
    if (r.skillName === 'Hunting') {
      return (
        <>
          <p className="last-result-item">
            {r.huntSuccess
              ? `You felled the ${r.animalName}!`
              : `The ${r.animalName} got away, but you learned from the attempt.`}
          </p>
          {/* Too weak an arrow for this animal, in the world's words (services/hunting.ts). */}
          {r.weakArrowLine && <p className="last-result-gained">{r.weakArrowLine}</p>}
          <p className="last-result-xp">+{r.xpAwarded} {r.skillName} experience{eventXpTag(r.eventXp, r.guildXp)}, {r.totalXp.toLocaleString()} total.</p>
          <p className="last-result-next">
            {Math.ceil(r.xpToNext / r.xpAwarded).toLocaleString()} actions ({r.xpToNext.toLocaleString()} xp) to level {r.level + 1} ({
              (() => {
                const xpIntoLevel = r.totalXp - r.xpAtLevel
                const xpNeededForLevel = xpIntoLevel + r.xpToNext
                return ((xpIntoLevel / xpNeededForLevel) * 100).toFixed(2)
              })()
            }%)
          </p>
          {r.drops && r.drops.map((d: any, i: number) => (
            d.notable ? (
              <p key={`hd-${i}`} className="last-result-drop">
                <span className="drop-sparkle">✦</span> You found {d.quantity > 1 ? `${d.quantity}× ` : ''}<span className="drop-name">{d.name}</span>!
              </p>
            ) : (
              <p key={`hd-${i}`} className="last-result-gained">
                You gained {d.quantity > 1 ? `${d.quantity}× ` : ''}{d.name}.
              </p>
            )
          ))}
          <p className="last-result-remaining muted-text">
            {r.arrowRecovered
              ? `You recovered your ${r.arrowName ?? 'arrow'}.`
              : `Your ${r.arrowName ?? 'arrow'} was lost.`}
          </p>
          {r.ended === 'materials' && (
            <p className="last-result-ended-title gold-text">You've run out of arrows.</p>
          )}
        </>
      )
    }

    if (r.message) {
      return (
        <>
          <p className="last-result-item">{r.message}</p>
          {r.itemName && (
            <p className="last-result-drop">You gathered {r.quantity ?? 1} × {r.itemName}.</p>
          )}
          <p className="last-result-xp">+{r.xpAwarded} {r.skillName} experience{eventXpTag(r.eventXp, r.guildXp)}, {r.totalXp.toLocaleString()} total.</p>
        </>
      )
    }

    return (
      <>
        <p className="last-result-item">
          {(r.notable || r.firstDiscovery) && <span className="drop-sparkle">✦ </span>}
          {r.firstDiscovery && <span className="discovery-tag">New discovery! </span>}
          You gained {r.quantity ?? 1} × {r.itemName}!
        </p>
        <p className="last-result-xp">+{r.xpAwarded} {r.skillName} experience{eventXpTag(r.eventXp, r.guildXp)}, {r.totalXp.toLocaleString()} total.</p>
        <p className="last-result-next">
          {Math.ceil(r.xpToNext / r.xpAwarded).toLocaleString()} actions ({r.xpToNext.toLocaleString()} xp) to level {r.level + 1} ({
            (() => {
              const xpIntoLevel = r.totalXp - r.xpAtLevel
              const xpNeededForLevel = xpIntoLevel + r.xpToNext
              return ((xpIntoLevel / xpNeededForLevel) * 100).toFixed(2)
            })()
          }%)
        </p>
        {r.ingredientsRemaining && r.ingredientsRemaining.map((ing: any, i: number) => (
          <p key={i} className="last-result-remaining">You have {ing.quantity} {ing.name}</p>
        ))}
        {r.outputTotal !== undefined && (
          <p className="last-result-remaining">You have {r.outputTotal} {r.itemName}</p>
        )}
        {r.remainingQuantity !== undefined && (
          <p className="last-result-remaining">{r.remainingQuantity} ore remaining in vein</p>
        )}
        {r.drops && r.drops.map((d: any, i: number) => (
          d.notable ? (
            <p key={`drop-${i}`} className="last-result-drop">
              <span className="drop-sparkle">✦</span> You found {d.quantity > 1 ? `${d.quantity}× ` : ''}<span className="drop-name">{d.name}</span>!
            </p>
          ) : (
            <p key={`drop-${i}`} className="last-result-gained">
              You also gained {d.quantity > 1 ? `${d.quantity}× ` : ''}{d.name}.
            </p>
          )
        ))}
      </>
    )
  }

  return (
    // The work's or the place's picture is the panel's own background
    // (lib/workPictures.ts, lib/scenePictures.ts),
    // so it fills everything inside a theme's frame and the frame's corners,
    // a border image, are drawn over it. Inline, so it outranks any theme's.
    <div className={`game-view panel ${sceneShown ? 'has-picture' : ''}`}
      style={sceneShown ? { background: `var(--scene-wash), url("${sceneShown}") center / cover no-repeat` } : undefined}>
      <div className="game-view-main">
        <div className={`game-scene scene-buttons-${sceneButtons}`}>

          {!currentAction && (
            <div className="scene-idle">
              <p className="scene-description">{locationDesc || 'You stand ready.'}</p>
              <EventStandings standings={(locationData as { eventStandings?: Standings | null } | null)?.eventStandings} />
              {lastResult?.ended && (
                <div className="scene-last-result action-ended-summary">
                  <p className="last-result-ended-title gold-text">
                    {lastResult.ended === 'limit'
                      ? 'Action limit reached'
                      : lastResult.endedReason || 'Out of materials'}
                  </p>
                  {!lastResult.noDetails && renderResultDetails(lastResult)}
                </div>
              )}
              {lastResult && !lastResult.ended && (
                <div className="scene-last-result">
                  {lastResult.itemName === null ? (
                    <>
                      <p className="last-result-item">{(lastResult as any).message || 'You arrive.'}</p>
                      {/* A journey that paid nothing (the ferry: a passenger is not
                          sailing) says so in its message and shows no XP lines,
                          not "+0" and "∞ actions" (forum, 2026-12-03). */}
                      {lastResult.xpAwarded > 0 && (
                        <>
                          <p className="last-result-xp">
                            +{lastResult.xpAwarded} {lastResult.skillName} experience{eventXpTag(lastResult.eventXp, lastResult.guildXp)}, {lastResult.totalXp.toLocaleString()} total.
                          </p>
                          <p className="last-result-next">
                            {Math.ceil(lastResult.xpToNext / lastResult.xpAwarded).toLocaleString()} actions ({lastResult.xpToNext.toLocaleString()} xp) to level {lastResult.level + 1} ({
                              (() => {
                                const into = lastResult.totalXp - lastResult.xpAtLevel
                                const need = into + lastResult.xpToNext
                                return ((into / need) * 100).toFixed(2)
                              })()
                            }%)
                          </p>
                        </>
                      )}
                      {lastResult.drops && lastResult.drops.map((d: any, i: number) => (
                        <p key={`found-${i}`} className="last-result-drop">
                          <span className="drop-sparkle">✦</span> You found {d.quantity > 1 ? `${d.quantity}× ` : ''}<span className="drop-name">{d.name}</span> along the way!
                        </p>
                      ))}
                    </>
                  ) : (
                    renderResultDetails(lastResult)
                  )}
                </div>
              )}
            </div>
          )}

          {currentAction === 'combat' && (
            // Its own container: full height, no transform, so the fight lays
            // itself out to fit (FightView.css) and a kill's pay shows inside
            // it rather than in a card pushed off the bottom.
            <div className="scene-fight-overlay">
              <FightView
                fight={fight}
                hp={fightHp}
                log={fightLog}
                food={fightFood}
                spoils={lastResult && Array.isArray(lastResult.xpAwards) ? lastResult : null}
                fleeLabel={cancelLabelFor(presentation, currentAction, null)}
                busy={fightBusy}
                onEat={eatInFight}
                onFlee={fleeFight}
                onEquipped={onEquipmentUpdate}
              />
            </div>
          )}

          {currentAction && currentAction !== 'combat' && !botCheckPending && (
            <div className="scene-action-overlay">
              {/* The fire, while a cook is running. It is the one thing that can
                  stop a cook without the player doing anything, so it belongs in
                  sight. No other bench burns wood, so no other bench shows it. */}
              {currentAction === 'recipe' && recipeLabel?.skill === 'Cooking' && (
                <FireIndicator />
              )}
              <p className="scene-action-text gold-text">
                {sceneTextFor(presentation, currentAction, actionKind, liveSceneText)}
              </p>
              {/* The stone in hand at the rift: it has left the pack, so it
                  is shown here, where the work is (Nathan, 2026-10-27). */}
              {currentAction === 'talar_fill' && fillStone && (
                <div className="scene-fill-stone">
                  <FillingGem
                    cutName={fillStone.name}
                    chargedName={fillStone.chargedName}
                    fraction={fillStone.filled / Math.max(1, fillStone.capacity)}
                    className="scene-fill-stone-icon"
                  />
                  <div className="scene-fill-stone-body">
                    <span className="scene-fill-stone-name">{fillStone.name}</span>
                    <div className="scene-fill-stone-bar">
                      <div className="scene-fill-stone-fill" style={{ width: `${Math.min(100, (fillStone.filled / Math.max(1, fillStone.capacity)) * 100)}%` }} />
                    </div>
                    <span className="scene-fill-stone-count tabular-num">{fillStone.filled} / {fillStone.capacity} Talar</span>
                  </div>
                </div>
              )}
              <div className="scene-timer">
                <div className="scene-timer-bar">
                  <div
                    key={timerMax}
                    className={`scene-timer-fill ${currentAction.startsWith('mining') ? 'mining' : ''}`}
                    style={{ transform: `scaleX(${Math.max(0, Math.min(100, timerPercent)) / 100})`, transition: timerSeconds === timerMax ? 'none' : 'transform 1s linear' }}
                  />
                </div>
                <span className="scene-timer-label">{timerLabel(timerSeconds)}</span>
              </div>

              {/* One button for every action type, including the ones that do
                  not exist yet. The recipe executor names its skill, since
                  "Stop Cooking" beats "Stop Crafting" at a hearth. */}
              <button className="btn btn-red scene-cancel-btn" onClick={stopAction}>
                {currentAction === 'recipe' && recipeLabel
                  ? `Stop ${recipeLabel.skill}`
                  : cancelLabelFor(presentation, currentAction, actionKind)}
              </button>
              {lastResult && (
                <div className="scene-last-result">
                  {renderResultDetails(lastResult)}
                  {jewelryLines.map(line => <p key={line} className="last-result-jewelry">{line}</p>)}
                  {toolLines.map(line => <p key={line} className="last-result-tool">{line}</p>)}
                </div>
              )}
            </div>
          )}

          {((currentAction && PROCESSING_ACTIONS.includes(currentAction)) || (!currentAction && (PROCESSING_LOCATIONS.includes(locationData?.location?.name) || (locationData?.benches?.length ?? 0) > 0))) && (
            <div className="action-limit-bar">
              <div className="action-limit-controls">
                <label className="muted-text" style={{ fontSize: '12px' }}>Action Limit:</label>
                <input
                  id="action-limit-input"
                  type="number"
                  min="1"
                  placeholder="∞"
                  className="action-limit-field"
                  disabled={!!currentAction}
                  // Controlled by the limit actions really use. Uncontrolled, the
                  // box came back empty (∞) whenever it was redrawn while the
                  // stored limit kept its old number, and recipe crafts went on
                  // stopping at it (forum, 2026-11-03).
                  value={actionLimit && actionLimit > 0 ? actionLimit : ''}
                  onChange={e => {
                    const v = e.target.value ? parseInt(e.target.value) : null
                    if (onActionLimitChange) onActionLimitChange(v && v > 0 ? v : null)
                  }}
                  style={{
                    width: '50px',
                    fontSize: '13px',
                    padding: '2px 6px',
                    opacity: currentAction ? 0.5 : 1,
                    cursor: currentAction ? 'not-allowed' : 'text',
                  }}
                />
              </div>
              {actionLimit && actionLimit > 0 && (
                <span className="scene-actions-remaining muted-text">
                  {Math.max(0, actionLimit - actionsCompleted)} actions remaining
                </span>
              )}
            </div>
          )}

          {veinNotification && (
            <div className="scene-vein-notification">
              <span>⛏ {veinNotification}</span>
              <button onClick={() => setVeinNotification(null)}>✕</button>
            </div>
          )}

          {externalMessage && (
            <div className={`scene-external-message scene-external-${externalMessage.type}`}>
              <span>{externalMessage.text}</span>
              <button onClick={onExternalMessageHandled}>✕</button>
            </div>
          )}

          {log.length > 0 && (
            <div className="scene-log">
              {[...log].reverse().slice(0, 3).map(entry => (
                <p key={entry.id} className={`scene-log-entry log-${entry.type}${entry.lasting ? ' is-lasting' : ''}`}>
                  {entry.message}
                  {entry.lasting && (
                    <button className="scene-log-close" aria-label="Dismiss"
                      onClick={() => setLog(prev => prev.filter(x => x.id !== entry.id))}>✕</button>
                  )}
                </p>
              ))}
            </div>
          )}

          <LogPanel
            open={travelLogOpen}
            onOpen={() => setTravelLogOpen(true)}
            onClose={() => setTravelLogOpen(false)}
            travelRefreshKey={travelLogKey}
            lootRefreshKey={actionsCompleted + journeysEnded}
            forceTravelTab={travelFindKey}
            iconless={sceneButtons === 'drawer'}
          />

          {/* The log, bell, and bot check in the corners, when the player keeps
              them there; otherwise in the drawer, below, outside the scene. */}
          {sceneButtons === 'corners' && (
            <>
              {onForceBotCheck && <BotCheckFab onClick={onForceBotCheck} />}
              <BellButton />
            </>
          )}
          <CrierNotice />
          <ChronicleNotice />
          {/* Last: it waits behind the Crier's and Wenna's cards, which share its place. */}
          <AwayNote />
          {/* Behind every other card: a tip waits its turn (TipCard.tsx). */}
          <TipCard />

        </div>
      </div>

      {/* The drawer hangs from the panel, not the scene, so its tray can run to
          the frame's own edge (the scene stops at the panel's padding and
          clips what passes it). SceneDrawer.tsx; the bell in the middle. */}
      {sceneButtons === 'drawer' && (
        <SceneDrawer>
          {!travelLogOpen && <LogPanelButton onOpen={() => setTravelLogOpen(true)} />}
          <BellButton />
          {onForceBotCheck && <BotCheckFab onClick={onForceBotCheck} />}
        </SceneDrawer>
      )}

      {levelUpSkill && (
        <div className="levelup-popup">
          <div className="levelup-inner">
            <button className="levelup-close" onClick={() => setLevelUpSkill(null)}>✕</button>
            <div className="levelup-rays" />
            <p className="levelup-title">Level Up!</p>
            <div className="levelup-icon-wrap">
              <img
                src={`/images/skills/${levelUpSkill.name.replace(/ /g, '_')}Skill.png`}
                alt={levelUpSkill.name}
                className="levelup-icon"
                onError={e => { e.currentTarget.style.display = 'none' }}
              />
            </div>
            <p className="levelup-skill">{levelUpSkill.name}</p>
            <p className="levelup-level">Level <span className="levelup-level-num">{levelUpSkill.level}</span></p>
            <LevelUpUnlocks key={`${levelUpSkill.name}-${levelUpSkill.level}`} skill={levelUpSkill.name} level={levelUpSkill.level} />
            <button
              className="levelup-share"
              onClick={() => {
                onShareToChat?.(`I just reached ${levelUpSkill.name} level ${levelUpSkill.level}! 🎉`)
                setLevelUpSkill(null)
              }}
            >
              Share
            </button>
          </div>
        </div>
      )}

      {featShown && (
        <div className="levelup-popup">
          <div className="levelup-inner feat-popup">
            <button className="levelup-close" onClick={() => setFeatQueue(q => q.slice(1))}>✕</button>
            <div className="levelup-rays" />
            <p className="levelup-title">Feat Earned!</p>
            {featShown.badgeKey || featShown.badge ? (
              <div className="levelup-icon-wrap feat-popup-badge">
                <Badge badgeKey={featShown.badgeKey} glyph={featShown.badge} size={56} title={featShown.name} />
              </div>
            ) : null}
            <p className="levelup-skill">{featShown.name}</p>
            {featShown.description && <p className="feat-popup-desc">{featShown.description}</p>}
            {(featShown.title || featShown.badgeKey || featShown.badge) && (
              <div className="feat-popup-gains">
                <p className="feat-popup-gains-head">Yours now</p>
                {featShown.title && <p>The title <span className="gold-text">{featShown.title}</span>, to wear from the Feats panel</p>}
                {(featShown.badgeKey || featShown.badge) && <p>Its badge, to wear beside your name</p>}
              </div>
            )}
            <button
              className="levelup-share"
              onClick={() => {
                onShareToChat?.(`I just earned the feat ${featShown.name}!`)
                setFeatQueue(q => q.slice(1))
              }}
            >
              Share
            </button>
          </div>
        </div>
      )}

      <PinnedFeat />

      {/* Bot check lives at the top of the tree, not inside the scene. It used to
          render as an absolutely-positioned scene element at z-index 2, which any
          open panel (z-index 500) painted straight over — so a player who tripped
          a check from inside the Homestead had to close the panel, answer, and
          navigate back in. As a fixed overlay above panels it simply appears. */}
      {botCheckPending && (
        <div className="botcheck-overlay">
          <div className="bot-check">
            {/* In the world's own words, beside the hourglass that calls it
                (forum, 2026-12-02); still plain about what to do. */}
            <p className="bot-check-question gold-text">The Hourglass Stops</p>
            <p className="bot-check-lore">The sand will not run again until one of flesh and blood answers. What does the sum come to?</p>
            {idleAway && <p className="bot-check-away">You were idle for 30 minutes, so you were signed out of the world. Answer, and you are back. Nothing was lost.</p>}
            {botCheckImage && <img className="bot-check-image" src={botCheckImage} alt="A sum to work out" draggable={false} />}
            <button className="bot-check-redraw" onClick={async () => {
              // Hard to read? A fresh picture (server routes/actions.ts, bot-check/new).
              try {
                const r = await apiFetch<{ image?: string }>('/api/actions/bot-check/new', { method: 'POST' })
                if (r.image) { setBotCheckImage(r.image); setBotCheckAnswer('') }
              } catch { /* the old picture stays */ }
            }}>Can't read it? Another sum</button>
            <div className="bot-check-input-row">
              <input
                className="chat-input"
                type="number"
                value={botCheckAnswer}
                onChange={e => setBotCheckAnswer(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleBotCheck()}
                placeholder="Your answer..."
                ref={botCheckInputRef}
                autoFocus
              />
              <button className="btn btn-gold" onClick={handleBotCheck}>Confirm</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}