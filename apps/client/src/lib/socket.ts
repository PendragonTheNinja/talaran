import { io, Socket } from 'socket.io-client'
import { deviceId } from './device'

const SERVER_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000'

let socket: Socket | null = null

/**
 * Fired on the window when the socket comes back after being lost, so a view
 * that only hears live events (chat) can reload what it missed meanwhile.
 */
export const SOCKET_RESYNC_EVENT = 'talaran:socket-resync'
/** connectSocket() made a new socket: onSocket listeners move to it. */
const SOCKET_REPLACED_EVENT = 'talaran:socket-replaced'

/**
 * Fired on the window when the server takes this player out of the world for
 * being idle (server services/idleLogout.ts). IdleReturn shows "Welcome back".
 */
export const IDLE_SIGNED_OUT_EVENT = 'talaran:idle-signed-out'

/** Fired on the window when the player is back from an idle sign-out (resumeFromIdle). */
export const IDLE_RESUMED_EVENT = 'talaran:idle-resumed'

/**
 * Whether the bot check is on screen (GameView keeps this). An idle sign-out
 * that finds it there says so inside the check, and answering it is coming
 * back: one window, not two (forum, AirWrecka, 2026-12-03). IdleReturn hears
 * BOT_CHECK_SHOWN_EVENT and shows "Welcome back" itself if the check goes
 * away while the player is still signed out.
 */
export const BOT_CHECK_SHOWN_EVENT = 'talaran:bot-check-shown'
let botCheckShown = false
export function setBotCheckShown(shown: boolean): void {
  if (shown === botCheckShown) return
  botCheckShown = shown
  window.dispatchEvent(new Event(BOT_CHECK_SHOWN_EVENT))
}
export function isBotCheckShown(): boolean {
  return botCheckShown
}

/**
 * Signed out for being idle: the socket stays closed until the player says
 * they are back (resumeFromIdle), so coming back on screen must not reopen it.
 */
let idleSignedOut = false

export function connectSocket(playerId: number): Socket {
  if (socket) socket.disconnect()
  socket = io(SERVER_URL, {
    // A callback, not an object: socket.io calls it on every (re)connection,
    // so a reconnect presents the token the player holds NOW. Read once, the
    // socket kept presenting the token it started with, and after a password
    // change issued a fresh one it could never reconnect.
    // The device token rides along (lib/device.ts, server services/connections.ts).
    auth: (cb) => cb({ token: localStorage.getItem('talaran_token'), device: deviceId() }),
  })
  idleSignedOut = false
  let connectedBefore = false
  socket.on('idle_logout', () => {
    idleSignedOut = true
    window.dispatchEvent(new Event(IDLE_SIGNED_OUT_EVENT))
  })
  socket.on('connect', () => {
    socket!.emit('join', playerId)
    reportVisibility()
    // A reconnect: everything said while it was down was never heard.
    if (connectedBefore) window.dispatchEvent(new Event(SOCKET_RESYNC_EVENT))
    connectedBefore = true
  })
  window.dispatchEvent(new Event(SOCKET_REPLACED_EVENT))
  return socket
}

/** How long a page must have been away before its socket is checked on return. */
const AWAY_CHECK_MS = 10_000
/** How long the server has to answer before the socket counts as dead. */
const ALIVE_TIMEOUT_MS = 4_000
let hiddenAt: number | null = null

/**
 * Back on screen after a while away (a phone that switched apps): make sure
 * the socket still works. A phone often hands back a socket that looks open
 * but is dead, and socket.io can take most of a minute to notice, so chat sat
 * frozen until a refresh (Nathan, 2026-11-07). Ask the server; no answer in
 * a few seconds, reconnect. A dropped socket is reconnected straight away.
 * Never a disconnect for its own sake: a live socket is left alone, because
 * losing it can end a fight.
 */
function checkOnReturn() {
  if (document.visibilityState !== 'visible') {
    hiddenAt = Date.now()
    return
  }
  const away = hiddenAt === null ? 0 : Date.now() - hiddenAt
  hiddenAt = null
  const s = socket
  if (!s || idleSignedOut || away < AWAY_CHECK_MS) return
  if (!s.connected) {
    s.connect()
    return
  }
  s.timeout(ALIVE_TIMEOUT_MS).emit('alive', (err: Error | null) => {
    if (err && socket === s) {
      s.disconnect()
      s.connect()
    } else if (!err) {
      // Still alive, but messages may have come and gone while the page
      // slept: let the views catch up.
      window.dispatchEvent(new Event(SOCKET_RESYNC_EVENT))
    }
  })
}


/**
 * Tell the server whether this tab is on screen, so push notifications go only
 * to a player who is not looking (server lib/pageVisibility.ts). Sent on every
 * connect and every change; a tab behind another one, or a phone with its
 * screen off, is not on screen.
 */
function reportVisibility() {
  socket?.emit('page_visibility', document.visibilityState === 'visible')
}

/** At most one activity report this often; the server's window is minutes. */
const ACTIVITY_EVERY_MS = 20_000
let lastActivitySent = 0

/**
 * Tell the server a person is here: a click, a key, or a scroll. Without it
 * the server signs the player out after thirty minutes with no work running
 * (services/idleLogout.ts), and an idle minute does not count as played.
 */
function reportActivity() {
  const s = socket
  if (!s || !s.connected || idleSignedOut) return
  const now = Date.now()
  if (now - lastActivitySent < ACTIVITY_EVERY_MS) return
  lastActivitySent = now
  s.emit('activity')
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', reportVisibility)
  document.addEventListener('visibilitychange', checkOnReturn)
  for (const type of ['pointerdown', 'keydown', 'wheel'] as const) {
    document.addEventListener(type, reportActivity, { capture: true, passive: true })
  }
}

/** Back from an idle sign-out: open the socket again (it rejoins and resyncs). */
export function resumeFromIdle(): void {
  if (!idleSignedOut) return
  idleSignedOut = false
  lastActivitySent = 0
  socket?.connect()
  window.dispatchEvent(new Event(IDLE_RESUMED_EVENT))
}

export function isIdleSignedOut(): boolean {
  return idleSignedOut
}

export function getSocket(): Socket | null {
  return socket
}

export function disconnectSocket(): void {
  if (socket) {
    socket.disconnect()
    socket = null
  }
}
/**
 * Listen for `event` once the socket exists, and return the cleanup.
 *
 * The game draws before the socket connects (App.tsx connects after the first
 * loads), so a component that mounts with the page and calls getSocket() in an
 * effect finds nothing, returns, and never listens: a portal cast here did not
 * appear until a refresh (2026-11-03). This waits for the socket, as GameView
 * and ChatPanel do by hand.
 */
export function onSocket(event: string, handler: (...args: never[]) => void): () => void {
  let bound: Socket | null = null
  const h = handler as (...args: unknown[]) => void
  const attach = () => {
    if (!socket) return false
    if (bound === socket) return true
    bound?.off(event, h)
    bound = socket
    bound.on(event, h)
    return true
  }
  let timer: ReturnType<typeof setInterval> | null = null
  if (!attach()) {
    timer = setInterval(() => { if (attach() && timer) { clearInterval(timer); timer = null } }, 100)
  }
  // connectSocket() builds a NEW socket (a guest upgrading, a reconnect after
  // idle): follow it, or the listener stays on the dead one (2026-12-03).
  const follow = () => { attach() }
  window.addEventListener(SOCKET_RESYNC_EVENT, follow)
  window.addEventListener(SOCKET_REPLACED_EVENT, follow)
  return () => {
    if (timer) clearInterval(timer)
    window.removeEventListener(SOCKET_RESYNC_EVENT, follow)
    window.removeEventListener(SOCKET_REPLACED_EVENT, follow)
    bound?.off(event, h)
  }
}
