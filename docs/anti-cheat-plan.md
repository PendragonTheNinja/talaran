# Anti-cheat: plan

*2026-11-30. Decided with Nathan the same day. Step 1 is built; the rest is the build order for 1.0 (December 11th) and after.*

## The aim

**One account per person** (the Rules, §1), and no unattended play: no macros, no scripts, and above all **no auto-eating in a fight**. We catch as much as can be caught. A VPN beats an IP check and a private window beats a device ID; no single signal is proof, so every signal is recorded and **staff judge**. Nothing here bans or mutes anyone on its own (the language filter's rule, CLAUDE.md §2).

What a cheater cannot hide is the reason they cheat. A second account exists to move value to the first, and a macro exists to play without a person. So the two strongest tools here are the **wealth flow** between linked accounts and **timing that no person produces**.

**Data that was never recorded cannot be found later.** Everything that logs (steps 2, 5, 6, 7) must be live when 1.0 opens.

---

## Decided

1. **Idle logout** (built): 30 minutes with no click, key, or scroll AND no work running signs the player out of the world; "I'm back" puts them back. A running action is not idle; the bot check polices it.
2. **Time played counts every connected minute** (Nathan, 2026-11-30): the idle logout caps an idle stretch at 30 minutes, which is enough.
3. **The bot check's wait grows with time played** (built): 30 minutes, one more minute for every 66 h 40 m played, 60 minutes at 2,000 hours. Long on purpose: each minute should feel earned.
4. **One account per device**, with **known households**: staff can mark accounts as sharing a home (with a note), which stops them being flagged as links and lets the device hold more.
5. **Everything on the list below**, and more where it helps.

---

## The signals

### Who is who (multi-accounts)

| Signal | How | Strength |
|---|---|---|
| Device ID | A random token the browser keeps (localStorage and a cookie), sent on login, register, guest, claim, and the socket handshake | Strong; beaten by a private window or another browser |
| IP address | `CF-Connecting-IP`, with the /24 (IPv4) or /56 (IPv6) beside it | Medium: households and campuses share, VPNs hide |
| Country | `CF-IPCountry` (`T1` is Tor) | Context |
| Browser | User agent, screen size, time zone, language, a light hash of them | Weak alone, useful with the rest |
| Email | Lowercased; Gmail dots and `+tags` removed; disposable domains flagged | Strong when it matches |
| Playing at once | Two accounts connected at the same time from one device or IP, in overlapping minutes | **Strongest sign of multi-logging** |
| Wealth flow | Value moved between two accounts: trades, shop sales far from value, a drop picked up by the other account, hires, guild hall deposit then withdrawal | **What a multi is for** |
| Network type | ASN from a Cloudflare Transform Rule (a header Nathan adds in the dashboard); hosting and VPN networks flagged | Context |

### Who is a person (macros and scripts)

| Signal | How | Why |
|---|---|---|
| Untrusted input | `event.isTrusted` on every click and key | A script's `dispatchEvent` is never trusted |
| Click timing | Intervals between clicks per kind of click; their spread | People vary; a macro's spread is near zero |
| Click position | Where on the button each click lands | A macro hits the same pixel |
| Movement | Pointer moves between clicks | A macro clicks without moving |
| Requests with no input | An action started, food eaten, or a check answered with no input on any page in the second before | A script calling the API directly |
| Hidden page | The server already knows if a page is on screen (`lib/pageVisibility.ts`) | Nobody clicks food in a hidden tab |
| **Eating in a fight** | Every eat: health before, health max, time since the hit that lowered it, page visible, input before it | **An auto-healer eats at one threshold with one reaction time** |
| Bot check answers | Time from question to answer, and keys pressed while answering | Answers in under a second, every time, are not a person |
| Long days | Hours with work running per day; longest stretch without a 10-minute break | 20-hour days |

Only timing is kept from key presses, never which keys (and never chat text). Raw input samples are kept 7 days; hourly summaries longer.

### Staff tools

- **Links** on the admin player page: every account sharing a device, IP, email, or browser, by strength, with the wealth moved between them and the minutes played at once.
- **Possible multis**: every linked group, ranked.
- **Watch list**: accounts whose timing, eating, or hours stand out, each with the numbers that put it there.
- **Behaviour** on the admin player page: click-timing spread, eating in fights, bot-check answer times, and hours by day.
- **Known household**: mark linked accounts as one home, with a note.
- **Staff can pin an account's bot check back to 30 minutes.**

### Harder to automate

- **Varied bot checks**: the sum drawn as an image on the server (sharp is already here), and "tap the item" checks with icons, so a script must read pictures.

---

## Build order

1. **Built 2026-11-30:** idle logout and the bot check's earned wait.
2. **Built 2026-11-30: the connection log.** `player_connections` (`services/connections.ts`, migration `20261201130000`): one row per player, device, and address, counted, with prefix, country, browser, network number, and whether the account was made there; written on every login (before the ban check, so a banned owner's new device shows), register, guest, claim, and socket connection. The device is `lib/device.ts` on the client. Raw addresses are cleared after 90 days, prefixes kept.
3. **Built 2026-11-30: at the door** (`services/accountLinks.ts`). A device may make `DEVICE_ACCOUNT_LIMIT` (2) accounts; the third is refused (`deviceRefusalWithin`, under an advisory lock on the device inside the account's own transaction, so five sign-ups at once make two). A known household's devices may hold its `max_accounts` (4 by default, raised a step at a time by staff). A sign-up with no device token is refused. The same inbox spelled another way (Gmail dots, `+tags`, googlemail.com) counts as taken, at register, claim, and email change; common throwaway inbox domains are refused.
4. **Built 2026-11-30: links and Possible Multis.** `linksFor` (device, inbox, IP, network; strongest first), `possibleMultis` (accounts joined by device, inbox, or IP, grouped; households left out).
5. **Built 2026-11-30: playing at once and wealth flow.** `player_sessions` (each game connection's start and end; left-open ones closed at boot from `last_seen`), `minutesAtOnce`; `wealthBetween` (completed trades, deals with each other's shops, drops picked up by the other via `ground_pickups`, Talers gifted). Guild halls are not counted yet.
6. **Built 2026-11-30: the behaviour log** (`services/behaviour.ts`, `behaviour_events`): every action or journey started (in `botCheckGate`), every meal with health before it, and every bot-check answer with how long it took (`players.bot_check_issued_at`), each with whether the page was on screen and the page's input age (`X-Talaran-Input`, from `lib/inputTelemetry.ts` through `apiFetch`).
7. **Built 2026-11-30: click and key timing** (`lib/inputTelemetry.ts` on the client, `services/inputTelemetry.ts`, `input_hourly`): script-made events, gaps between clicks (count, total, sum of squares, shortest), same-pixel clicks, mouse clicks without movement, keys; one summary a minute, summed by the hour.
8. **Built 2026-11-30: the Watch tab and a player's Anti-cheat section** (`routes/adminAntiCheat.ts`, `AdminAntiCheat.tsx`, `services/watchList.ts`, permission `can_investigate`): the watch list with each flag's reason (`FLAG_RULES`), Possible Multis, and on a player's page their bot-check wait and pin, links with time at once and value moved, household controls, the week's behaviour, and connections.
9. **Built 2026-11-30: the bot check is a picture** (`lib/botCheckImage.ts`): the sum is drawn from hand-made stroke paths (no font on the server), each glyph scaled, tilted, and nudged at random, with lines and specks across it, rendered by sharp to a PNG of about 7 KB, sent with the push and the 423 alike. Numbers never travel. A "tap the item" kind is not built: item icons have readable names, so it would be weaker than the picture.
10. **ASN:** recorded when the header is there (`X-Talaran-ASN`); Nathan adds the Cloudflare Transform Rule.

Evidence kept (`EVIDENCE_DAYS` in `services/connections.ts`): sessions 90 days, behaviour 30, input summaries 180, pickups 90, raw IPs 90. All but the pickups are KEEP in the wipe.

## For Nathan to do

- **The privacy policy** already says IP address and browser information are collected for abuse prevention and bot detection. It should also say how long they are kept (raw IPs 90 days, then only the prefix) and that click and key timing is recorded (never what is typed). Legal text is yours to word.
- **Email verification is built and on** (Nathan, 2026-11-30; `services/emailVerification.ts`): every new, claimed, or re-addressed account gets a link, and until it is opened `requireTrusted` holds back trading, shops, the forums, and the store. It needs `RESEND_API_KEY` on the box (it is off without one, so no account is ever shut out by a mail that cannot be sent); `ENFORCE_EMAIL_VERIFICATION=false` is the kill switch.
- **The Cloudflare Transform Rule** for the network number: Rules > Transform Rules > Modify Request Header, set `X-Talaran-ASN` to the dynamic value `ip.src.asnum` for all requests. Until then the column stays empty.
- **Give `can_investigate`** to any moderator who should see the Watch tab (Players > a moderator > Mod Permissions). Admins have it already.

---

## Staff tools (built 2026-11-30, migration `20261201160000`)

Asked for by Nathan the same day, all before launch. Admin > Staff (`AdminStaff.tsx`, `routes/adminStaff.ts`) and a Staff section on every player's page (`PlayerStaffSection.tsx`).

- **The staff log** (`staff_actions`, `services/staffLog.ts`): every staff action, who, to whom, what. The admin routes write explicit rows; every other staff router is wrapped by `logMutations(area)` at its mount in `index.ts`, which records any successful non-GET with its body (passwords and tokens left out). **A new staff route goes behind `logMutations` or calls `logStaffAction`.**
- **Grant XP fixed:** through `staffSetXpWithin` in `services/xp.ts` (up through `awardXp` with `staffGrant`, which takes no bonuses and is not counted as work in lifetime XP or `xp_hourly`; down relative and locked). Levels 1 to 100, up or down. **Give Item fixed:** one upsert, logged in the same transaction.
- **Notes** (`staff_notes`): private, every staff member sees them; removing one hides it and is logged.
- **Ban evasion** (`checkBanEvasion` in `services/connections.ts`): any login, connection, registration, or claim on a device or IP used by a banned account raises an alert, once a day per pair; known households left out.
- **Staff-only mode** (`services/serverFlags.ts`, `server_flags`): checked in `checkSession`, so every request and socket; login, registration, and guest starts refuse with the message; staff in. Kept across restarts and loaded before the server listens. Admin > Staff > Server.
- **Impossible XP** (`xp_hourly`, written in `awardXp`): an hour in one skill above `IMPOSSIBLE_XP_FACTOR` (3) times `activeXpPerHour` at the player's level raises an alert. Quest rewards pass `countsForRate: false`. The rate is `lib/xpRates.ts`, the one copy (farming re-exports it).
- **Item census** (`item_census`, `services/itemCensus.ts`): every item counted daily across packs, worn slots, storage, shop shelves, the ground, guild storehouses, and build stock; a day's rise of at least 20 units and 1,000 gold, and 3 times the item's usual daily rise (with 3 days of history), raises an alert. Biggest risers and "who holds an item" in Admin > Staff > Item Census.
- **Reports** (`player_reports`, `services/reports.ts`, `routes/reports.ts`, `ReportPlayer.tsx` on profiles): six reasons, an optional note, the target's last 20 public chat lines taken by the server; one open report per reporter per target, 10 a day; alert on each; closed with an outcome in Admin > Staff > Reports.
- **Trade hold** (`players.trade_hold_at`, `services/tradeHold.ts`): `holdGate` in front of trades, shops, the guild hall, hires, the ground's drop, and the store's gift refuses a held account (403, `trade_hold`); open trades are cancelled when it starts. Staff with `can_ban`.
- **Mule and real-money watch** (`services/muleWatch.ts`): trades, shop deals, and drops picked up report their net value after commit; 2,000 or more one way into an account under 3 days old, or between linked accounts, raises an alert.
- **The decoy** (`/api/actions/finish-now`, on `window.talaran.finishAction` in `lib/api.ts`): nothing calls it; anything that does is reading the code to script, and raises an alert.
- **Item removal** (`removeItems`): pack first, then storage, locked and relative, with a required reason in the staff log and an optional message to the player. Admins.
- **Health** (`services/serverHealth.ts`): players and connections, tick timing and skips (reported by `gameTick.ts`), overdue actions, event-loop lag, database pool, errors logged (counted in `lib/logger.ts`), memory, uptime. Admins.
- **Alerts** (`staff_alerts`, `services/staffAlerts.ts`): one list for slurs, ban evasion, impossible XP, census jumps, the decoy, reports, and one-way value; deduplicated by key; pushed to staff online (socket room `staff`, `StaffAlertToast.tsx`); marked handled in Admin > Staff > Alerts.

