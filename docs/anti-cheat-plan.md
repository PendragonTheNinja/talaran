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
2. **Built 2026-11-30: the connection log.** `player_connections` (`services/connections.ts`, migration `20261201130000`): one row per player, device, and address, counted, with prefix, country, browser, and whether the account was made there; written on every login (before the ban check, so a banned owner's new device shows), register, guest, claim, and socket connection. The device is `lib/device.ts` on the client. Raw addresses are cleared after 90 days, prefixes kept. Kept by the wipe. Email normalising moves to step 4, where it is read.
3. **Registration cap and known households.** *Before launch.*
4. **Links view and Possible multis.** *Before launch.*
5. **Playing at once and wealth flow.** Ground pickups need a log of who dropped what (a new row on pickup). *Before launch.*
6. **Server-side behaviour log:** eats in fights, bot-check answer times, action starts with page visibility. *Before launch.*
7. **Client input telemetry:** trusted flag, timing, position, movement, batched once a minute over the socket. *Before launch.*
8. **Watch list and Behaviour view.** Can follow launch; the data is already being kept.
9. **Varied bot checks.**
10. **ASN header** (Nathan, in Cloudflare) and the network-type flag.

## For Nathan to do

- **The privacy policy** already says IP address and browser information are collected for abuse prevention and bot detection. It should also say how long they are kept (raw IPs 90 days, then only the prefix) and that click and key timing is recorded (never what is typed). Legal text is yours to word.
- **Email verification is built and on** (Nathan, 2026-11-30; `services/emailVerification.ts`): every new, claimed, or re-addressed account gets a link, and until it is opened `requireTrusted` holds back trading, shops, the forums, and the store. It needs `RESEND_API_KEY` on the box (it is off without one, so no account is ever shut out by a mail that cannot be sent); `ENFORCE_EMAIL_VERIFICATION=false` is the kill switch.
- **The Cloudflare Transform Rule** for the ASN header (step 10).
