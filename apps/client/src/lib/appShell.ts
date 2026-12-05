/**
 * Is the page running inside the Google Play app (apps/android, a Trusted Web
 * Activity around talaran.net)?
 *
 * The app opens /?app=android, and Chrome gives the first page a referrer of
 * android-app://net.talaran.app. Either marks the tab. The mark is kept in
 * sessionStorage, never localStorage: a Trusted Web Activity shares Chrome's
 * storage for the site, so a lasting mark would follow the player into the
 * ordinary browser and hide things there too.
 *
 * What changes inside the app (Google Play's payments policy; Nathan,
 * 2026-12-05): Talers are not sold there and nothing points to where they are.
 * What a player already owns works everywhere.
 */

const KEY = 'talaran-app-shell'
const PACKAGE = 'net.talaran.app'

let shell: 'android' | null = null

/** Call once at start-up, before anything asks. */
export function markAppShell(): void {
    try {
        const fromUrl = new URLSearchParams(window.location.search).get('app') === 'android'
        const fromReferrer = document.referrer.startsWith(`android-app://${PACKAGE}`)
        if (fromUrl || fromReferrer) sessionStorage.setItem(KEY, 'android')
        shell = sessionStorage.getItem(KEY) === 'android' ? 'android' : null
    } catch {
        shell = null
    }
    // The marker has done its work; keep it out of the address the player sees and shares.
    if (new URLSearchParams(window.location.search).has('app')) {
        const url = new URL(window.location.href)
        url.searchParams.delete('app')
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    }
}

/** True inside the Google Play app. */
export function inAndroidApp(): boolean {
    return shell === 'android'
}
