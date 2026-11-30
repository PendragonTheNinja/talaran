import { noteServerTime } from './serverClock'
import { inputAgeMs } from './inputTelemetry'

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000'

/** A server path as a full URL, for things the browser fetches itself (an <img src>). */
export function apiUrl(path: string): string {
  return `${BASE_URL}${path}`
}

function getToken(): string | null {
  return localStorage.getItem('talaran_token')
}

export async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const token = localStorage.getItem('talaran_token')

  const sentAt = Date.now()
  const res = await fetch(`${BASE_URL}${url}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      // How long since a real click or key (lib/inputTelemetry.ts; server services/behaviour.ts).
      'X-Talaran-Input': String(inputAgeMs()),
      ...options?.headers,
    },
  })
  noteServerTime(res.headers.get('x-server-time'), sentAt, Date.now())

  if (res.status === 401) {
    localStorage.removeItem('talaran_token')
    localStorage.removeItem('talaran_player')
    window.location.href = '/'
    throw new Error('Session expired. Please log in again.')
  }

  if (res.status === 429) {
    const data = await res.json().catch(() => ({}))
    // Rate limited. Announced globally rather than only thrown, because the
    // callers that hit this hardest are the background refreshes on page load:
    // they catch quietly and render defaults, which left a throttled player
    // staring at an empty "you stand ready" page with no idea why.
    const retryAfter = Number(res.headers.get('retry-after')) || 0
    window.dispatchEvent(new CustomEvent('talaran:rate-limited', {
      detail: { message: data.error || 'Too many requests. Please slow down.', retryAfter },
    }))
    const error: any = new Error(data.error || 'Too many requests. Please slow down.')
    error.status = 429
    error.retryAfter = retryAfter
    throw error
  }

  if (res.status === 423) {
    const data = await res.json().catch(() => ({}))
    // Locked pending a bot check. The question comes back with the refusal, so
    // this works even when the socket is down, which is the case that left a
    // player unable to do anything at all.
    // The question is a picture (server lib/botCheckImage.ts), never numbers.
    if (data.botCheck && typeof data.image === 'string') {
      window.dispatchEvent(new CustomEvent('talaran:bot-check', {
        detail: { image: data.image as string },
      }))
    }
    const error: any = new Error(data.error || 'Bot check required.')
    error.status = 423
    error.body = data
    throw error
  }

  if (res.status === 403) {
    const data = await res.json().catch(() => ({}))
    // A lapsed guest still holds a valid token, so the 401 path above would be
    // wrong: clearing it and redirecting drops them at a login form they never
    // filled in, along with the progress they might have claimed. Announce it
    // instead and let App show the claim panel over the game.
    if (data.reason === 'guest_expired') {
      window.dispatchEvent(new CustomEvent('talaran:guest-expired'))
    } else if (data.reason === 'guest' || data.reason === 'unverified' || data.reason === 'trade_hold') {
      // Surfaced centrally rather than at each call site. Dozens of endpoints
      // are gated and most of their catch blocks only log, so a guest hitting
      // one would see nothing happen at all. Announcing here covers every
      // gated route at once, including any added later.
      window.dispatchEvent(new CustomEvent('talaran:blocked', {
        detail: { message: data.error as string },
      }))
    }
    const error: any = new Error(data.error || 'Forbidden')
    error.status = 403
    error.body = data
    throw error
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    // Staff-only mode (server services/serverFlags.ts): the game is closed to
    // players for a while. StaffOnlyNotice covers the page with the message.
    if (res.status === 503 && data.reason === 'staff_only') {
      window.dispatchEvent(new CustomEvent('talaran:staff-only', { detail: { message: data.error as string } }))
    }
    const error: any = new Error(data.error || `Request failed: ${res.status}`)
    error.status = res.status
    error.body = data
    throw error
  }

  return res.json()
}
/**
 * A decoy (server routes/actions.ts, /finish-now; docs/anti-cheat-plan.md).
 * Nothing in the game calls it. It sits on window, where someone poking at
 * the page's code to script it will find it; calling it changes nothing and
 * tells staff. Do not wire it to anything.
 */
if (typeof window !== 'undefined') {
  ;(window as unknown as { talaran?: unknown }).talaran = {
    finishAction: () => apiFetch('/api/actions/finish-now', { method: 'POST' }),
  }
}
