# Talaran for Android (Google Play)

The app is a **Trusted Web Activity**: talaran.net running full screen in Chrome,
with no browser bar, under its own icon. It holds no game code. Every deploy of
the site reaches the app at once; the app itself only needs a new build when its
own shell changes (version, icons, colors, start address).

- Package: `net.talaran.app` (permanent once the first upload is made)
- Opens: `https://talaran.net/?app=android`
- Built from Bubblewrap 1.28's template (`twa-manifest.json` is the record of
  its settings); targets Android 16 (API 36), runs on Android 7 (API 24) and up.
- Notifications: the site's web push is shown as the app's own notifications
  (notification delegation). Android 13+ asks the player's permission the first
  time the game asks for notifications.

## What the game does differently inside the app

`apps/client/src/lib/appShell.ts` marks the tab (the `?app=android` start address,
or Chrome's `android-app://net.talaran.app` referrer) in sessionStorage, never
localStorage, because the app shares Chrome's storage for the site and the mark
must not follow the player into their browser.

Inside the app, **Talers are not sold** (Support panel, Talers tab; the public
`/store` page) and nothing says where they are sold. Google Play's payments policy
requires digital goods bought inside an app to go through Google Play Billing;
pointing players elsewhere to buy is refused outside the regions that allow it.
Everything a player already owns works in the app as anywhere. Selling Talers in
the app would mean adding Google Play Billing (see "Later" below).

## One-time setup

### 1. The upload key (on your machine, once)

Google re-signs the app with its own key (Play App Signing); this key only proves
an upload came from you. If it is ever lost, Google can replace it, but keep a copy.

```bash
sudo apt install -y openjdk-17-jre-headless
keytool -genkeypair -v -keystore ~/talaran-upload-key.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 ~/talaran-upload-key.jks > ~/talaran-upload-key.b64
```

Keep `talaran-upload-key.jks` and its passwords somewhere safe (a password
manager). Never commit it: `apps/android/.gitignore` refuses `*.jks`.

### 2. GitHub secrets

Repository Settings > Secrets and variables > Actions > New repository secret:

| Secret | Value |
|---|---|
| `ANDROID_UPLOAD_KEYSTORE_BASE64` | the contents of `~/talaran-upload-key.b64` |
| `ANDROID_UPLOAD_STORE_PASSWORD` | the keystore password |
| `ANDROID_UPLOAD_KEY_ALIAS` | `upload` |
| `ANDROID_UPLOAD_KEY_PASSWORD` | the key password (the same as the keystore's, unless you chose another) |

### 3. Build

GitHub > Actions > **Android app** > Run workflow (it also runs on any push that
changes `apps/android/`). The run's **talaran-android** artifact holds:

- `app-release.aab`: the bundle to upload to Play (signed once the secrets exist)
- `app-release.apk`: the same, as an installable APK
- `app-debug.apk`: installs on any phone for a quick look (the address bar shows
  until step 6 is done, since it is not signed with a key the site lists)

The run log prints the upload key's SHA-256 fingerprint.

### 4. Play Console

1. Create a developer account at play.google.com/console ($25, once). An
   **organization** account (needs a D-U-N-S number) skips the closed-test rule
   below; a **personal** account does not.
2. Create app: name **Talaran**, Game, Free.
3. Testing > Closed testing: create a track, upload `app-release.aab`, add
   testers by email (a Google Group is easiest). Personal accounts need **at
   least 12 testers opted in for 14 days in a row** before production access can
   be applied for.
4. Fill in the store listing and app content from the sections below.

### 5. Digital Asset Links (removes the browser bar)

Play Console > Test and release > App integrity > App signing shows two SHA-256
fingerprints: the **app signing key** (Google's) and the **upload key** (yours).
Both go in `apps/client/public/.well-known/assetlinks.json`. Until then it lists
only the **test build's** key (`65:E5:DE:FD:…:71:07`, the debug key of the session
that built `talaran-debug.apk` on 2026-12-05), so that APK shows no address bar.
**Replace it with the two real fingerprints before launch:** a debug key's
password is public, so leaving it listed would let anyone holding that file pass
an app off as Talaran's. The finished file:

```json
[{
  "relation": ["delegate_permission/common.handle_all_urls"],
  "target": {
    "namespace": "android_app",
    "package_name": "net.talaran.app",
    "sha256_cert_fingerprints": ["<APP SIGNING SHA-256>", "<UPLOAD SHA-256>"]
  }
}]
```

Deploy the site, then check it is served as JSON (nginx must not refuse dot-folders):

```bash
curl -si https://talaran.net/.well-known/assetlinks.json | head -5
```

Google's checker: `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://talaran.net&relation=delegate_permission/common.handle_all_urls`

### 6. A new version of the app

Only when the shell changes: raise `versionCode` (and `versionName`) in
`app/build.gradle` and `appVersionCode`/`appVersionName` in `twa-manifest.json`,
push, and upload the new bundle. Play refuses a `versionCode` it has seen.

## Store listing

Files in `store/`:

- `icon-512.png`: app icon, 512×512, full bleed (Play rounds it)
- `feature-graphic.png`: 1024×500, drawn by
  `OG_FOOT='Sixteen skills · Two islands · talaran.net' node scripts/og-image.mjs ../android/store/feature-graphic.png 1024 500`
  (from `apps/client`)
- `phone/*.jpg`: six phone screenshots, 1080×1920 (Stonehold): chopping, the
  pack, the island map, a fight, the homestead, the museum

**App name:** Talaran

**Short description** (80 characters at most):

> A medieval skilling MMO: sixteen skills, two islands, and a world to work.

**Full description:**

> Talaran is a medieval skilling MMO. Sixteen skills, two islands, and a world full of other players working it alongside you.
>
> You start on Taiar with an empty pack. Chop Lanai in the northern woods, mine granite for Ambren ore, smelt it at the forge, and hammer out the tools you'll need next. Fish the coast, forage the hedgerows, hunt deer, and trap rabbits, then cook what you catch. Build a homestead with fields and pens, raise cattle and chickens, and tan your own hides. When you're ready, sail to Antura and land on islets nobody has named yet. The players vote the names in.
>
> Work runs on timers. Start a job and it keeps going while you chat, read the forum, or put the phone down for a while.
>
> Fight nearly 40 creatures out of folklore: Hodags in the deep wood, Draugr in the ruins, a Nuckelavee in the shallows. When a tear opens, invaders pour through and the whole island turns out to fight them.
>
> Give your finds to each island's museum. Run your own shop for other players. Join a guild, keep pets, and chase world firsts.
>
> Free to play, with no ads. Your account is the same one you play on at talaran.net, on any computer or phone.

**Category:** Game > Role Playing. **Tags:** Role playing, Simulation, Casual,
Multiplayer, Medieval.

**Contact:** an email address (required, shown publicly) and `https://talaran.net`.

**Privacy policy:** `https://talaran.net/privacy`

## App content answers

- **App access:** all features need an account. Reviewers can play as a guest
  from the first screen; or give them a reviewer account's name and password.
- **Ads:** No.
- **Content rating** (IARC questionnaire): Game. Fantasy violence against
  creatures, not realistic, no blood or gore; no sexual content, drugs, or
  gambling; players can talk to each other (chat, messages, forum), with a
  language filter, ignore, and staff reports; no sharing of real location; no
  digital purchases inside the app.
- **Target audience:** 13 and over (chat with strangers). Not designed for children.
- **Data safety** (what the site collects, since the app is the site):
  - Collected: email address (account management, communications); user IDs
    (account functionality); in-app messages and other user-generated content
    (chat, messages, forum: app functionality); app interactions and in-game
    activity (app functionality, analytics, fraud prevention); crash logs (app
    performance); device or other IDs (the anti-cheat device token: fraud
    prevention, security); approximate location (country from the connection,
    fraud prevention); purchase history (Talers bought on the website).
  - Shared with third parties: none (hosting, email, and payments are service
    providers, which do not count as sharing).
  - Encrypted in transit: yes. Optional or required: required, except crash logs.
  - **Data deletion:** users can delete their account in the app (Settings >
    Account > Delete my account) and request it on the web at
    `https://talaran.net/delete-account` (give that address where the form asks).
    Deletion is carried out 30 days after it is asked for (the account is locked
    meanwhile, and can be restored on request from its email address).
    Data kept after deletion: game records under an anonymous name (not personal),
    purchase records (legal and accounting), and moderation records (security
    and fraud prevention).
- **Government apps, financial features, health, news:** No to each.

## Account deletion

Built (`services/accountDeletion.ts`, migrations `20261205100000` and
`20261205110000`): the password, the character's name typed out, a tick, and a
last confirmation. The account is locked at once and an email confirms it; 30
days later its email, password, avatar, logins, device and behavior logs,
friends, ignores, notes, past names, and inbox are removed and it is renamed
`Departed-<id>`. Staff can restore it before then. Game records stay. The public
page is `/delete-account`.

## Later

- **Selling Talers in the app** means Google Play Billing: the Digital Goods API
  and Payment Request API in the page, and a server route that checks each
  purchase token with the Google Play Developer API before crediting Talers,
  beside the Paddle webhook. Google takes 15% of the first $1M a year.
