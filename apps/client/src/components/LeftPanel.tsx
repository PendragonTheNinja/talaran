import { useState, useEffect, useRef } from 'react'
import { useIsMobile } from '../lib/useIsMobile'
import { getItemIcon, getQualityColor } from '../lib/items'
import { apiFetch } from '../lib/api'
import { offerToTrade } from '../lib/tradeOffer'
import './LeftPanel.css'
import EquipmentPanel, { type CombatProfile } from './EquipmentPanel'
import ConfirmModal from './ConfirmModal'
import { sortItems, filterActive, ITEM_KINDS, type ItemKind, type ItemSortMode } from '../lib/itemSort'
import './PropertyStorage.css'
import StatsTabs from './StatsTabs'
import { useItemTooltip } from './ItemTooltip'
import { announceHp, type Hp } from '../lib/combat'
import FillingGem from './FillingGem'
import LoadoutsModal from './LoadoutsModal'
import { announceTalar, CHARGED_QUALITIES, type Talar } from '../lib/talar'
import ErrorLine from './ErrorLine'
import UiIcon from './UiIcon'
import { PACK_ROWS_EVENT, packRows } from '../lib/packRows'

interface InventoryItem {
  id: number
  item_id: number
  name: string
  type: string
  subtype: string | null
  quality: string | null
  tier: number
  description: string
  buff_effect?: string | null
  buff_skill?: string | null
  buff_magnitude?: number | null
  buff_seconds?: number | null
  /** HP a meal mends. Food that heals and does nothing else can be eaten any time (combat-spec §10). */
  heal_amount?: number | null
  /** Worth of one, in gold (items.value): the Value sort and the pack's total. */
  value?: number | null
  /** Locked against a slip (server services/itemLocks.ts): no dropping, no selling. */
  locked?: boolean
  /** Talar a gem holds (charged gems are absorbed from the pack). */
  talar?: number | null
  /** Can be opened, one at a time (server services/containers.ts): a Bird Nest, a River Mussel. */
  opens?: boolean
  quantity: number
  slot?: string
  /** Open liquid containers are not real inventory rows — see routes/inventory. */
  synthetic?: boolean
  capacity?: number
  iconName?: string
  /** A gem filling at the Rift: the charged stone it is becoming (FillingGem). */
  fillIconName?: string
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

interface LeftPanelProps {
  inventoryData: InventoryItem[]
  equipmentData: EquipmentData | null
  onEquipmentUpdate: () => void
  onInventoryUpdate: () => void
  onDropItem: (itemId: number, quantity: number) => void
  /** Opens the Manual on this item's page ("Manual" in the right-click menu). */
  onOpenManualItem?: (itemName: string) => void
  dropMode?: boolean
  dropAmount?: number
  storeMode?: boolean
  storeAmount?: number
  onStoreItem?: (itemId: number, quantity: number) => void
  tradeMode?: boolean
  tradeId?: number
  onToggleDropMode?: () => void
  onDropAmountChange?: (amount: number) => void
  /** Current and max HP, from the server. */
  hp?: { current: number; max: number }
  talar?: Talar
  combat?: CombatProfile | null
}

type SortMode = ItemSortMode

type SortDir = 'asc' | 'desc'

export const SORT_OPTIONS: {
  mode: SortMode; label: string; asc: string; desc: string; defaultDir: SortDir
}[] = [
  { mode: 'category', label: 'Category', asc: 'Gear, tools, food, then materials', desc: 'Materials first, gear last', defaultDir: 'asc' },
  { mode: 'name', label: 'Name', asc: 'A to Z', desc: 'Z to A', defaultDir: 'asc' },
  { mode: 'quantity', label: 'Quantity', asc: 'Smallest stacks first', desc: 'Largest stacks first', defaultDir: 'desc' },
  { mode: 'recent', label: 'Recently gained', asc: 'Oldest first', desc: 'Newest first', defaultDir: 'desc' },
  { mode: 'tier', label: 'Tier', asc: 'Lowest tier first', desc: 'Highest tier first', defaultDir: 'desc' },
  { mode: 'value', label: 'Value', asc: 'Least valuable stacks first', desc: 'Most valuable stacks first', defaultDir: 'desc' },
]


/** Inventory row ids already seen on this device (the new-item glow). */
const PACK_SEEN_KEY = 'talaran_pack_seen'

export default function LeftPanel({ inventoryData, equipmentData, onEquipmentUpdate, onInventoryUpdate, onDropItem, dropMode, onToggleDropMode, dropAmount, onDropAmountChange, tradeMode, tradeId, storeMode, storeAmount, onStoreItem, onOpenManualItem, hp, talar, combat }: LeftPanelProps) {
  const [error, setError] = useState<string | null>(null)
  // Rows of the pack shown at once (Settings > Game Options, this device; lib/packRows.ts).
  const [rows, setRows] = useState(packRows)
  useEffect(() => {
    const onRows = (e: Event) => setRows((e as CustomEvent<number>).detail)
    window.addEventListener(PACK_ROWS_EVENT, onRows)
    return () => window.removeEventListener(PACK_ROWS_EVENT, onRows)
  }, [])
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item: InventoryItem; mode?: 'drop' | 'trade' } | null>(null)
  // Set when eating would replace a running buff, so the player is warned first.
  const [confirmEat, setConfirmEat] = useState<{ item: string; running: string } | null>(null)
  // A charged gem that will not all fit: asked first, with what would be lost.
  const [confirmAbsorb, setConfirmAbsorb] = useState<{ item: InventoryItem; message: string; acceptWaste: boolean } | null>(null)
  // Set when a log is clicked with a tinderbox in hand.
  const [confirmFire, setConfirmFire] = useState<{ item: string; cost: number } | null>(null)
  const [dropQuantity, setDropQuantity] = useState(1)
  const [showDropQuantity, setShowDropQuantity] = useState(false)

  // Synthetic tiles (open liquid containers) are not inventory rows and are
  // pinned after the real items, so they must not be indexed by the slot loop.
  // They previously were, which meant with 16+ real items the tile sat past the
  // end of the grid and never rendered at all.
  const isMobile = useIsMobile()
  const panelRef = useRef<HTMLElement>(null)
  const [sortOpen, setSortOpen] = useState(false)
  const [showLoadouts, setShowLoadouts] = useState(false)
  // Kept mounted through the exit animation, the same way GameLayout's panels do
  // it. Unmounting on close meant the drawer only ever animated on the way in.
  const [sortClosing, setSortClosing] = useState(false)
  const [sortAnchor, setSortAnchor] = useState<{ top: number; left: number } | null>(null)
  const [sortMode, setSortMode] = useState<SortMode>(() => {
    try { return (localStorage.getItem('inventorySort') as SortMode) || 'category' }
    catch { return 'category' }
  })
  const [sortDir, setSortDir] = useState<SortDir>(() => {
    try {
      const saved = localStorage.getItem('inventorySortDir')
      if (saved === 'asc' || saved === 'desc') return saved
    } catch { /* private mode */ }
    return 'asc'
  })
  const [filterText, setFilterText] = useState('')
  // A kind chip, and "Not yet given" (to any museum): filters beside the words
  // (lib/itemSort.ts). Neither is remembered, like the words.
  const [kindFilter, setKindFilter] = useState<ItemKind | null>(null)
  const [notGiven, setNotGiven] = useState(false)
  // Names of items a museum case wants that this player has not given. Read
  // when the chip is first turned on, and again each time it is (a donation
  // since then would otherwise still show).
  const [wanted, setWanted] = useState<Set<string> | null>(null)
  const toggleNotGiven = () => {
    if (notGiven) { setNotGiven(false); return }
    setNotGiven(true)
    apiFetch<{ items: { item: string; given: boolean }[] }>('/api/museum/ledger')
      .then(r => setWanted(new Set((r.items ?? []).filter(x => !x.given).map(x => x.item))))
      .catch(() => { setNotGiven(false); setError('Could not read the museum ledger.') })
  }
  const clearFilters = () => { setFilterText(''); setKindFilter(null); setNotGiven(false) }

  // New stacks glow until hovered or tapped (Nathan, 2026-12-03), so a find
  // does not vanish into a full grid. Keyed by inventory row id, which is new
  // for every new stack; kept on this device so a refresh does not relight
  // everything. The first time, everything already carried counts as seen.
  const packIds = (data: InventoryItem[]) => data.filter(i => !i.synthetic).map(i => Number(i.id))
  const [seenIds, setSeenIds] = useState<Set<number> | null>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PACK_SEEN_KEY) || 'null')
      if (Array.isArray(saved)) return new Set(saved.map(Number))
    } catch { /* private window or bad data */ }
    // Nothing remembered on this device: what is carried counts as seen,
    // once the pack has loaded (null until then).
    return inventoryData.length ? new Set(packIds(inventoryData)) : null
  })
  // When the pack changes, keep only stacks still carried, so the list never
  // grows. Adjusted during render, React's way to follow a prop.
  const [seenFor, setSeenFor] = useState(inventoryData)
  if (seenFor !== inventoryData) {
    setSeenFor(inventoryData)
    const carried = packIds(inventoryData)
    const base = seenIds ?? new Set(carried)
    setSeenIds(new Set(carried.filter(id => base.has(id))))
  }
  useEffect(() => {
    if (!seenIds) return
    try { localStorage.setItem(PACK_SEEN_KEY, JSON.stringify([...seenIds])) } catch { /* not saved */ }
  }, [seenIds])
  const markSeen = (id: number) => {
    if (!seenIds || seenIds.has(id)) return
    setSeenIds(prev => new Set(prev ?? []).add(id))
  }

  const toggleLock = async (item: InventoryItem) => {
    try {
      await apiFetch('/api/inventory/lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId: item.item_id, locked: !item.locked }),
      })
      onInventoryUpdate()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the lock.')
    }
  }
  const filterInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    try {
      localStorage.setItem('inventorySort', sortMode)
      localStorage.setItem('inventorySortDir', sortDir)
    } catch { /* private mode */ }
  }, [sortMode, sortDir])

  const SORT_ANIM_MS = 180

  const closeSort = () => {
    if (sortClosing) return
    setSortClosing(true)
    window.setTimeout(() => {
      setSortOpen(false)
      setSortClosing(false)
    }, SORT_ANIM_MS)
  }

  /** Click a mode to select it; click the selected one again to reverse it. */
  const chooseSort = (mode: SortMode) => {
    if (mode === sortMode) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
      return
    }
    setSortMode(mode)
    setSortDir(SORT_OPTIONS.find(o => o.mode === mode)?.defaultDir ?? 'asc')
  }

  // Desktop: the drawer slides out from the right edge of the inventory column,
  // so it never covers the grid the player is looking at. `.left-panel` clips
  // overflow-x and scrolls, so an absolutely positioned child would be cut off —
  // hence a fixed element anchored to the column's measured edge.
  useEffect(() => {
    if (isMobile || !sortOpen) return
    const place = () => {
      const rect = panelRef.current?.getBoundingClientRect()
      if (rect) setSortAnchor({ top: rect.top + 8, left: rect.right })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [isMobile, sortOpen])

  // Cursor straight into the filter box, so the popover can be used by typing.
  //
  // An existing filter is SELECTED rather than just focused. The filter sticks
  // around after the popover closes, so reopening it almost always means
  // replacing the old term, not adding to it. Selecting makes the first
  // keystroke overwrite instead of forcing a backspace for every character.
  useEffect(() => {
    if (!sortOpen) return
    const t = window.setTimeout(() => {
      const input = filterInputRef.current
      if (!input) return
      input.focus()
      if (input.value) input.select()
    }, 40)
    return () => clearTimeout(t)
  }, [sortOpen])

  const packItems = inventoryData.filter(i => !i.synthetic)
  const keepNotGiven = notGiven ? (i: { name: string }) => !!wanted?.has(i.name) : undefined
  const realItems = sortItems(packItems, sortMode, sortDir, filterText, { kind: kindFilter, keep: keepNotGiven })
  const filtering = filterActive(filterText, { kind: kindFilter, keep: keepNotGiven })
  // What the pack holds, in gold and in healing: the whole pack, not the filter.
  const packWorth = packItems.reduce((n, i) => n + Number(i.value ?? 0) * Number(i.quantity ?? 0), 0)
  const packHealing = packItems.reduce((n, i) => n + (Number(i.heal_amount) > 0 && !i.buff_effect ? Number(i.heal_amount) * Number(i.quantity) : 0), 0)
  const packTotals = `Worth ${packWorth.toLocaleString()} gold · Food heals ${packHealing.toLocaleString()} HP`
  // Pinned tiles ignore both sort and filter: they are not items.
  const pinnedItems = inventoryData.filter(i => i.synthetic)
  // Empty cells fill the rows chosen, and never fewer than the four rows it always had.
  const INVENTORY_SLOTS = Math.max(16, rows * 4, realItems.length)

  // The tooltip itself is shared with every other surface that shows an item.
  const { hoverProps, tooltipEl, hideTooltip, placeBeside } = useItemTooltip()

  const handleEquip = async (item: InventoryItem, toTrophy = false) => {
    if (!toTrophy && !item.slot) {
      setError('This item cannot be equipped')
      setTimeout(() => setError(null), 3000)
      return
    }
    try {
      // Awaited, and in order. These were fired without awaiting, so a slow
      // equipment read could land after a fast inventory read and leave the
      // panel describing the slot as it was before the swap. That is what makes
      // an item look as though it has vanished: the pack says gone, the slot
      // says something else is there, and both are stale in different ways.
      await apiFetch('/api/equipment/equip', {
        method: 'POST',
        body: JSON.stringify(toTrophy ? { itemId: item.item_id, slot: 'trophy' } : { itemId: item.item_id }),
      })
      await onEquipmentUpdate()
      await onInventoryUpdate()
    } catch (err: any) {
      setError(err.message || 'Could not equip item')
      setTimeout(() => setError(null), 3000)
    }
  }

  /**
   * Eat a provision, warning first if one is already running.
   *
   * The warning fires even when it is the same dish: a second Miner's Pasty
   * restarts the four hours rather than adding to them, and a player topping up
   * would otherwise assume the timer stacked.
   */
  const eatProvision = async (itemName: string) => {
    try {
      const { buff } = await apiFetch<{ buff: { sourceItem: string } | null }>('/api/buffs')
      if (buff) {
        setConfirmEat({ item: itemName, running: buff.sourceItem })
        return
      }
    } catch {
      // If the check fails, fall through and let the server decide.
    }
    await doEat(itemName)
  }

  /**
   * Set a campfire down where you stand.
   *
   * Instant, like eating: building a bench is a timed job because it is a
   * building, but setting light to a bundle of kindling is not.
   */
  /**
   * Anything with a wood quality is firewood. Checking the quality rather than
   * the name means a new tree species burns without a code change.
   */
  const isFirewood = (item: InventoryItem) =>
    !!item.quality && ['poor', 'fine', 'excellent'].includes(item.quality) && item.name.endsWith('Log')

  /**
   * Ask the server what it costs before offering the choice, rather than the
   * client keeping its own copy of the quality table and drifting from it.
   */
  const askLightCampfire = async (itemName: string) => {
    try {
      const { cost } = await apiFetch<{ cost: number | null }>(
        `/api/workstations/campfire/cost?itemName=${encodeURIComponent(itemName)}`,
      )
      if (!cost) {
        window.dispatchEvent(new CustomEvent('talaran:notice', {
          detail: { message: 'That will not burn.', type: 'error' },
        }))
        return
      }
      setConfirmFire({ item: itemName, cost })
    } catch (err: any) {
      window.dispatchEvent(new CustomEvent('talaran:notice', {
        detail: { message: err.message || 'It will not light.', type: 'error' },
      }))
    }
  }

  const lightCampfire = async (itemName: string) => {
    try {
      const res = await apiFetch<{ message: string }>('/api/workstations/campfire', {
        method: 'POST',
        body: JSON.stringify({ itemName }),
      })
      window.dispatchEvent(new CustomEvent('talaran:notice', { detail: { message: res.message } }))
      // The location menu shows the fire while it burns, and it is a different
      // component in a different column, so tell it directly rather than
      // waiting for whatever refresh happens to come next.
      window.dispatchEvent(new CustomEvent('talaran:campfire-lit'))
      onInventoryUpdate()
    } catch (err: any) {
      window.dispatchEvent(new CustomEvent('talaran:notice', {
        detail: { message: err.message || 'It will not light.', type: 'error' },
      }))
    }
  }

  /**
   * Open a stack, one at a time on a short timer. A timed action, so the game
   * view starts it (GameLayout listens for this, as the Bestiary's opener does).
   */
  const openAll = (item: InventoryItem) => {
    window.dispatchEvent(new CustomEvent('talaran:start-action', { detail: { type: 'container_open', id: item.item_id } }))
  }

  /** Food that mends and nothing else: eaten through the fight's own door, in a fight or out. */
  const isMendingFood = (item: InventoryItem) => Number(item.heal_amount) > 0 && !item.buff_effect

  const eatMeal = async (item: InventoryItem) => {
    try {
      const res = await apiFetch<{ healed: number; itemName: string; hp: Hp }>('/api/combat/eat', {
        method: 'POST',
        body: JSON.stringify({ itemId: item.item_id }),
      })
      announceHp(res.hp)
      window.dispatchEvent(new CustomEvent('talaran:notice', {
        detail: { message: `You eat the ${res.itemName} and mend ${res.healed}.`, type: 'success' },
      }))
      onInventoryUpdate()
    } catch (err) {
      window.dispatchEvent(new CustomEvent('talaran:notice', {
        detail: { message: (err as { message?: string }).message || 'You cannot eat that.', type: 'error' },
      }))
    }
  }

  /** A charged gem: tapping it pours its light into the reservoir (services/talar.ts). */
  const isChargedGem = (item: InventoryItem) => item.type === 'gem' && CHARGED_QUALITIES.includes(item.quality ?? '')

  /**
   * Ask before a charged gem is taken in, always (forum, 2026-11): a stone is
   * an hour and a half at the Rift, and one stray tap on a phone spent it.
   * The one question also says what would spill, worked out from the
   * reservoir the bar shows, so an overflow is never a second popup. The
   * server still decides: if the reservoir moved since, it refuses and the
   * player is asked again with its numbers.
   */
  const askAbsorbGem = (item: InventoryItem) => {
    const holds = Number(item.talar ?? 0)
    const room = talar ? Math.max(0, Math.floor(talar.max - talar.current)) : null
    const waste = room === null ? 0 : Math.max(0, holds - room)
    const ask = `Take the light of the ${item.name} into yourself?`
    const message = holds <= 0 ? ask
      : waste === 0 ? `${ask} It holds ${holds} Talar.`
      : room === 0 ? `${ask} You are full, so all ${holds} Talar would be lost.`
      : `${ask} It holds ${holds} Talar and you have room for ${room}. The other ${waste} would be lost.`
    setConfirmAbsorb({ item, message, acceptWaste: waste > 0 })
  }

  const absorbGem = async (item: InventoryItem, acceptWaste = false) => {
    try {
      const res = await apiFetch<{ itemName: string; poured: number; wasted: number; talar: Talar }>('/api/talar/absorb', {
        method: 'POST',
        body: JSON.stringify({ itemId: item.item_id, acceptWaste }),
      })
      announceTalar(res.talar)
      window.dispatchEvent(new CustomEvent('talaran:notice', {
        detail: {
          message: `The light leaves the ${res.itemName} and settles in you. +${res.poured} Talar.`
            + (res.wasted ? ` The other ${res.wasted} spills away.` : ''),
          type: 'success',
        },
      }))
      onInventoryUpdate()
    } catch (err) {
      // The server says how much would be lost; the player decides.
      const e = err as { status?: number; message?: string; body?: { waste?: number } }
      if (e.status === 409 && e.body?.waste) {
        setConfirmAbsorb({ item, message: `${e.message} Take it in anyway?`, acceptWaste: true })
        return
      }
      window.dispatchEvent(new CustomEvent('talaran:notice', {
        detail: { message: (err as { message?: string }).message || 'Nothing happens.', type: 'error' },
      }))
    }
  }

  const doEat = async (itemName: string) => {
    try {
      const res = await apiFetch<{ message: string }>('/api/buffs/eat', {
        method: 'POST',
        body: JSON.stringify({ itemName }),
      })
      window.dispatchEvent(new CustomEvent('talaran:notice', { detail: { message: res.message } }))
      onInventoryUpdate()
    } catch (err: any) {
      window.dispatchEvent(new CustomEvent('talaran:notice', {
        detail: { message: err.message || 'You cannot eat that.', type: 'error' },
      }))
    }
  }

  /**
   * The effect in words. The stored magnitude means something different per
   * effect, so a bare number would say nothing: seconds are a percentage off a
   * timer, rare is a percentage better chance, double is a percentage of
   * actions, travel is a percentage off the road.
   */
  const handleContextMenu = (e: React.MouseEvent, item: InventoryItem) => {
    e.preventDefault()
    // A long press on a phone opens the menu and the item's tooltip together.
    // Laid out as a pair, menu then tooltip, centred on the press and kept on
    // screen, so neither covers the other (Nathan, 2026-12-01). With a mouse
    // the tooltip closes as the pointer leaves the item, so this changes
    // nothing there but where the menu opens.
    const MENU_W = 170, GAP = 6, EDGE = 8
    const tipW = Math.min(240, window.innerWidth - MENU_W - GAP - 2 * EDGE)
    const pairW = MENU_W + GAP + tipW
    const left = Math.max(EDGE, Math.min(e.clientX - pairW / 2, window.innerWidth - pairW - EDGE))
    const top = Math.max(EDGE, Math.min(e.clientY, window.innerHeight - 320))
    const coarse = window.matchMedia?.('(pointer: coarse)').matches
    if (coarse) placeBeside({ left: left + MENU_W + GAP, top }, tipW)
    setContextMenu(coarse ? { x: left, y: top, item } : { x: e.clientX, y: e.clientY, item })
    setDropQuantity(1)
    setShowDropQuantity(false)
  }



  return (
    <aside className="left-panel panel" ref={panelRef}>

      {/* Inventory */}
      <div className={`inventory-grid panel-inset ${dropMode ? 'drop-mode-active' : ''} ${tradeMode ? 'trade-mode-active' : ''} ${storeMode ? 'store-mode-active' : ''}`}
        style={{ '--pack-rows': rows } as React.CSSProperties}>        {Array.from({ length: INVENTORY_SLOTS }).map((_, i) => {
        const item = realItems[i]
        const qualityColor = item ? getQualityColor(item.quality) : null

        return (
          <div
            key={i}
            className={`inventory-slot ${item ? 'occupied' : ''} ${item?.synthetic ? 'open-container' : ''} ${item && seenIds && !seenIds.has(Number(item.id)) ? 'pack-new' : ''}`}
            onPointerEnter={() => item && markSeen(Number(item.id))}
            onPointerDown={() => item && markSeen(Number(item.id))}
            data-item-name={item ? item.name : undefined}
            title=""
            style={item && qualityColor ? { borderColor: qualityColor } : {}}
            onClick={() => {
              // An open container has no inventory row, so none of the modes
              // apply to it — that is the "partials don't travel" rule showing
              // up as the tile simply not responding.
              if (item?.synthetic) return
              if (tradeMode && tradeId) {
                // At the trade window's Offer amount; a refusal shows in that
                // window (lib/tradeOffer.ts).
                void offerToTrade(tradeId, item)
                return
              }
              if (storeMode && onStoreItem) {
                const qty = Math.min(storeAmount || 1, item.quantity)
                onStoreItem(item.item_id, qty)
                return
              }
              if (dropMode) {
                if (item.locked) { setError(`${item.name} is locked. Unlock it from its menu to drop it.`); return }
                const qty = Math.min(dropAmount || 1, item.quantity)
                onDropItem(item.item_id, qty)
              } else if (isFirewood(item)) {
                askLightCampfire(item.name)
              } else if (isMendingFood(item)) {
                eatMeal(item)
              } else if (isChargedGem(item)) {
                askAbsorbGem(item)
              } else if (item.opens) {
                openAll(item)
              } else if (item.subtype === 'provision') {
                // Provisions are eaten, not worn. Falling through to handleEquip
                // told the player a pasty "cannot be equipped", which is true and
                // useless.
                eatProvision(item.name)
              } else {
                handleEquip(item)
              }
            }}
            onContextMenu={e => item && !item.synthetic && handleContextMenu(e, item)}
            {...hoverProps(item, item?.slot
              ? 'Left-click to equip · Right-click for options'
              : 'Right-click for options')}
          >
            {item && (
              <>
                <img
                  src={getItemIcon(item.iconName || item.name)}
                  alt={item.name}
                  className="inventory-item-icon"
                  onLoad={e => {
                    e.currentTarget.style.display = ''
                    e.currentTarget.nextElementSibling?.setAttribute('style', 'display: none')
                  }}
                  onError={e => {
                    e.currentTarget.style.display = 'none'
                    e.currentTarget.nextElementSibling?.removeAttribute('style')
                  }}
                />
                <span className="inventory-item-text" style={{ display: 'none' }}>{item.name.split(' ')[0]}</span>
                {item.locked && <UiIcon className="pack-lock" name="lock" fallback="🔒" />}
                {item.synthetic && item.capacity ? (
                  <span className="inventory-item-qty open-container-qty">{item.quantity}/{item.capacity}</span>
                ) : item.quantity > 1 ? (
                  <span className="inventory-item-qty">{item.quantity}</span>
                ) : null}
              </>
            )}
          </div>
        )
      })}

      {/* Pinned after the real slots: an open container is a bucket in use, not
          a bucket held, so it never occupies an inventory slot and never sorts
          in among the items. */}
      {pinnedItems.map(item => (
        <div
          key={item.id}
          className="inventory-slot occupied open-container"
          {...hoverProps(item)}
        >
          {item.fillIconName ? (
            <FillingGem
              cutName={item.iconName || item.name}
              chargedName={item.fillIconName}
              fraction={item.quantity / Math.max(1, item.capacity ?? 1)}
              className="inventory-item-icon"
            />
          ) : (
            <>
              <img
                src={getItemIcon(item.iconName || item.name)}
                alt={item.name}
                className="inventory-item-icon"
                onLoad={e => {
                  e.currentTarget.style.display = ''
                  e.currentTarget.nextElementSibling?.setAttribute('style', 'display: none')
                }}
                onError={e => {
                  e.currentTarget.style.display = 'none'
                  e.currentTarget.nextElementSibling?.removeAttribute('style')
                }}
              />
              <span className="inventory-item-text" style={{ display: 'none' }}>{item.name.split(' ')[0]}</span>
            </>
          )}
          <span className="inventory-item-qty open-container-qty">{item.quantity}/{item.capacity}</span>
        </div>
      ))}
      </div>

      <div className="drop-controls">
        <button
          className={`drop-mode-btn ${dropMode ? 'active' : ''}`}
          onClick={() => onToggleDropMode?.()}
          title={dropMode ? 'Drop Mode ON — tap items to drop' : 'Toggle Drop Mode'}
        >
          <UiIcon className="btn-icon" name="drop" fallback="🗑" /> {dropMode ? 'ON' : 'Drop'}
        </button>
        <div className="sort-control">
          <button
            className={`drop-mode-btn ${sortOpen || filtering ? 'active' : ''}`}
            onClick={() => { if (sortOpen) closeSort(); else setSortOpen(true) }}
            title={`${filtering ? `Showing ${realItems.length} of ${packItems.length}. ` : ''}${packTotals}`}
          >
            <UiIcon className="btn-icon" name="sort" fallback="⇅" /> Sort{filtering ? ` (${realItems.length})` : ''}
          </button>

          {sortOpen && (
            <>
              {/* Click-away layer, so the drawer closes like a context menu. */}
              <div className="sort-dismiss" onClick={closeSort} />
              <div
                className={`sort-popover ${isMobile ? 'mobile' : 'drawer'} ${sortClosing ? 'closing' : ''}`}
                style={!isMobile && sortAnchor
                  ? { top: sortAnchor.top, left: sortAnchor.left }
                  : undefined}
              >
                <input
                  ref={filterInputRef}
                  className="sort-filter-input"
                  value={filterText}
                  onChange={e => setFilterText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Escape') { clearFilters(); closeSort() } }}
                  placeholder="Filter, or t2 for a tier…"
                />
                <div className="kind-chips sort-kind-chips">
                  {ITEM_KINDS.map(k => (
                    <button
                      key={k.kind}
                      type="button"
                      className={`kind-chip ${kindFilter === k.kind ? 'active' : ''}`}
                      onClick={() => setKindFilter(kindFilter === k.kind ? null : k.kind)}
                    >
                      {k.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`kind-chip ${notGiven ? 'active' : ''}`}
                    onClick={toggleNotGiven}
                    title="Items a museum still wants from you"
                  >
                    Not yet given
                  </button>
                </div>
                {SORT_OPTIONS.map(opt => {
                  const active = sortMode === opt.mode
                  const dir = active ? sortDir : opt.defaultDir
                  return (
                    <button
                      key={opt.mode}
                      className={`sort-option ${active ? 'active' : ''}`}
                      onClick={() => chooseSort(opt.mode)}
                      title={active ? 'Tap again to reverse' : opt.mode}
                    >
                      <span className="sort-option-label">
                        {opt.label}
                        {active && <span className="sort-arrow">{dir === 'asc' ? '▲' : '▼'}</span>}
                      </span>
                      <span className="sort-option-hint">{dir === 'asc' ? opt.asc : opt.desc}</span>
                    </button>
                  )
                })}
                <p className="sort-totals">{packTotals}</p>
                {filtering && (
                  <button className="sort-option clear" onClick={clearFilters}>
                    Clear filter
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {/* Loadouts (Nathan, 2026-11-07): named sets to wear in one tap. */}
        <button className="drop-mode-btn" onClick={() => setShowLoadouts(true)} title="Save and wear sets of gear">
          <UiIcon className="btn-icon" name="loadouts" fallback="⚔" /> Loadouts
        </button>
        {showLoadouts && (
          <LoadoutsModal
            onClose={() => setShowLoadouts(false)}
            onChanged={() => { onEquipmentUpdate(); onInventoryUpdate() }}
          />
        )}

        {/* Trading: how much one tap offers lives in the trade window now
            (TradeWindow.tsx, lib/tradeOffer.ts; Nathan, 2026-12-03). */}

        {dropMode && (
          <label className="drop-amount-label">
            Qty
            <input
              type="number"
              min={1}
              value={dropAmount}
              onChange={e => onDropAmountChange?.(Math.max(1, parseInt(e.target.value) || 1))}
              className="context-menu-qty-input"
              style={{ width: '52px' }}
            />
          </label>
        )}
      </div>

      <ErrorLine message={error} className="equipment-error" as="div" />

      <div className="divider" />

      {/* Equipment — lives under the inventory */}
      <EquipmentPanel
        equipmentData={equipmentData}
        onEquipmentUpdate={onEquipmentUpdate}
        onInventoryUpdate={onInventoryUpdate}
        hp={hp}
        talar={talar}
        combat={combat}
        inventory={inventoryData}
        onEquipItem={item => handleEquip(item as InventoryItem)}
      />

      {/* Combat Stats and Provisions, one tab each (they used to stack, and
          provisions in the pack pushed the stats out of sight). */}
      <StatsTabs combat={combat} onInventoryUpdate={onInventoryUpdate} />

      <div className="divider" />

      {confirmFire && (
        <ConfirmModal
          message={`Light a campfire here? It will take ${confirmFire.cost} ${confirmFire.item.toLowerCase()}${confirmFire.cost === 1 ? '' : 's'} and burn for about half an hour. Only plain roasting can be done on it.`}
          confirmLabel="Light It"
          onConfirm={() => {
            const it = confirmFire.item
            setConfirmFire(null)
            lightCampfire(it)
          }}
          onCancel={() => setConfirmFire(null)}
        />
      )}

      {confirmAbsorb && (
        <ConfirmModal
          message={confirmAbsorb.message}
          confirmLabel="Take It In"
          onConfirm={() => {
            const { item: it, acceptWaste } = confirmAbsorb
            setConfirmAbsorb(null)
            absorbGem(it, acceptWaste)
          }}
          onCancel={() => setConfirmAbsorb(null)}
        />
      )}

      {confirmEat && (
        <ConfirmModal
          message={confirmEat.item === confirmEat.running
            ? `You already have a ${confirmEat.running.toLowerCase()} working. Eating another restarts it rather than adding to the time. Go ahead?`
            : `You already have a ${confirmEat.running.toLowerCase()} working. Eating a ${confirmEat.item.toLowerCase()} will replace it, and the old one is lost. Go ahead?`}
          confirmLabel="Eat It"
          onConfirm={() => {
            const item = confirmEat.item
            setConfirmEat(null)
            doEat(item)
          }}
          onCancel={() => setConfirmEat(null)}
        />
      )}

      {/* Context Menu */}
      {
        contextMenu && (
          <>
            <div
              className="context-menu-overlay"
              onClick={() => { setContextMenu(null); setShowDropQuantity(false) }}
            />
            <div
              className="context-menu"
              style={{ left: contextMenu.x, top: contextMenu.y }}
            >
              <div className="context-menu-head">
                <img src={getItemIcon(contextMenu.item.iconName || contextMenu.item.name)} alt="" className="context-menu-icon" />
                <div className="context-menu-head-text">
                  <div className="context-menu-title">{contextMenu.item.name}</div>
                  <div className="context-menu-sub">
                    {contextMenu.item.quantity > 1 ? `${contextMenu.item.quantity.toLocaleString()} carried` : 'One carried'}
                    {contextMenu.item.value ? ` · ${(Number(contextMenu.item.value) * contextMenu.item.quantity).toLocaleString()} gold` : ''}
                    {contextMenu.item.locked ? ' · Locked' : ''}
                  </div>
                </div>
              </div>
              <div className="context-menu-divider" />
              {onOpenManualItem && (
                <button className="context-menu-item" onClick={() => {
                  const name = contextMenu.item.name
                  setContextMenu(null)
                  onOpenManualItem(name)
                }}>
                  Manual
                </button>
              )}
              {/* Food that mends is eaten for health (combat-spec §10);
                  provisions for their buff, below. */}
              {isMendingFood(contextMenu.item) && (
                <button className="context-menu-item" onClick={() => {
                  const item = contextMenu.item
                  setContextMenu(null)
                  eatMeal(item)
                }}>
                  Eat
                </button>
              )}
              {/* A charged stone: the same as clicking it, offered here too (forum, 2026-11-03). */}
              {isChargedGem(contextMenu.item) && (
                <button className="context-menu-item" onClick={() => {
                  const item = contextMenu.item
                  setContextMenu(null)
                  askAbsorbGem(item)
                }}>
                  Take the Light
                </button>
              )}
              {contextMenu.item.opens && (
                <button className="context-menu-item" onClick={() => {
                  const item = contextMenu.item
                  setContextMenu(null)
                  openAll(item)
                }}>
                  {contextMenu.item.quantity > 1 ? 'Open All' : 'Open'}
                </button>
              )}
              {isFirewood(contextMenu.item) && (
                <button className="context-menu-item" onClick={() => {
                  const name = contextMenu.item.name
                  setContextMenu(null)
                  askLightCampfire(name)
                }}>
                  Light a Campfire
                </button>
              )}
              {contextMenu.item.subtype === 'provision' && (
                <button className="context-menu-item" onClick={() => {
                  const name = contextMenu.item.name
                  setContextMenu(null)
                  eatProvision(name)
                }}>
                  Eat
                </button>
              )}
              {contextMenu.item.slot && (
                <button className="context-menu-item" onClick={() => {
                  handleEquip(contextMenu.item)
                  setContextMenu(null)
                }}>
                  {/* This item is in the pack, so the action is always to put it on
                      (swapping out whatever is worn there). It said "Unequip"
                      whenever the slot was already filled (forum, 2026-11-11). */}
                  Equip
                </button>
              )}
              {/* Any item may stand in the trophy slot, for show: it does
                  nothing there and is kept through a death (Nathan, 2026-12-01). */}
              {!contextMenu.item.synthetic && contextMenu.item.slot !== 'trophy' && (
                <button className="context-menu-item" onClick={() => {
                  handleEquip(contextMenu.item, true)
                  setContextMenu(null)
                }}>
                  Equip to Trophy
                </button>
              )}
              {/* A lock guards against a slip (server services/itemLocks.ts):
                  no dropping, no selling to a merchant, passed by when storing
                  all. Trading, storing one, and using it are untouched. */}
              {!contextMenu.item.synthetic && (
                <button className="context-menu-item" onClick={() => {
                  const item = contextMenu.item
                  setContextMenu(null)
                  void toggleLock(item)
                }}>
                  {contextMenu.item.locked ? 'Unlock' : 'Lock'}
                </button>
              )}
              <div className="context-menu-divider" />
              {!contextMenu.item.locked && (
                <button className="context-menu-item danger" onClick={() => {
                  setShowDropQuantity(true)
                  setDropQuantity(1)
                }}>
                  Drop
                </button>
              )}
              {showDropQuantity && !contextMenu.item.locked && (
                <div className="context-menu-drop-qty">
                  {contextMenu.item.quantity > 1 && (
                    <input
                      type="number"
                      min={1}
                      max={contextMenu.item.quantity}
                      value={dropQuantity}
                      onChange={e => setDropQuantity(Math.min(contextMenu.item.quantity, Math.max(1, parseInt(e.target.value) || 1)))}
                      className="context-menu-qty-input"
                      autoFocus
                    />
                  )}
                  <button className="context-menu-item confirm" onClick={() => {
                    if (contextMenu?.mode === 'trade' && tradeId) {
                      void offerToTrade(tradeId, contextMenu.item, dropQuantity)
                    } else {
                      onDropItem(contextMenu!.item.item_id, dropQuantity)
                    }
                    setContextMenu(null)
                    setShowDropQuantity(false)
                  }}>
                    {contextMenu?.mode === 'trade'
                      ? `Add to Trade (${dropQuantity})`
                      /* Show the count only when there is a choice to make. This
                         used to also consult items.stackable, which never meant
                         anything: everything stacks, so quantity is the whole test. */
                      : `Confirm Drop ${contextMenu && contextMenu.item.quantity > 1 ? `(${dropQuantity})` : ''}`}
                  </button>
                </div>
              )}
              <button className="context-menu-item cancel" onClick={() => setContextMenu(null)}>
                Cancel
              </button>
            </div>
          </>
        )
      }

      {tooltipEl}


    </aside >
  )
}