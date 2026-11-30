# Launch operations

*2026-11-30. What to set up and run around the 1.0 launch (December 11th, 2026), beside `docs/wipe-1.0-plan.md`.*

## 1. An uptime monitor (Nathan sets this up; about ten minutes)

The admin Health tab only works while the server is up. Something outside it has to notice when it is not.

`https://talaran.net/health` answers `200 {"status":"ok"}` only when the server is up, the database answers within two seconds, and the game tick has run in the last 30 seconds. Otherwise it answers `503` with the reason, and Cloudflare answers a 52x if the server is gone entirely. So a monitor needs only to watch for anything that is not a 200.

**UptimeRobot (free):**
1. Sign up at uptimerobot.com.
2. **Add New Monitor**: type **HTTP(s)**, name `Talaran`, URL `https://talaran.net/health`, interval **5 minutes** (the free plan's shortest).
3. Under **Alert Contacts**, tick your email. Install the UptimeRobot app on your phone and log in; tick it too, for a push.
4. Save. It should show **Up** within five minutes. To prove the alert reaches you, point a second monitor at `https://talaran.net/health-test-not-here` (a 404) and wait for the alert, then delete it.

Better Stack (betterstack.com, free tier, 3-minute checks) works the same way if you prefer it: a monitor on the same URL, "alert when the URL becomes unavailable".

Optional, also on their side: a second monitor on `https://talaran.net/` (the page itself), which catches nginx or Cloudflare trouble that leaves the API fine.

## 2. Backups: the stamp the game reads

The nightly backup (`ops/backup/talaran-backup.sh`) now also copies its `last-success` stamp to `apps/server/backup-last-success`, which the game reads (`services/backupWatch.ts`); older than 48 hours, missing, or unreadable raises a staff alert ("Backups stopped") and shows on the Health tab as "Last backup".

On the box, once: check which copy of the script cron runs (`crontab -l` as root). If it runs `/var/www/talaran/ops/backup/talaran-backup.sh`, `git pull` is enough. If it runs a copy elsewhere, copy the new script over it. Then run it once by hand (`sudo /path/to/talaran-backup.sh`) and confirm `apps/server/backup-last-success` exists and the Health tab shows a time.

## 3. Email: the sending limit

Every new account, every alpha account after the wipe, and every password reset sends a mail. Check the plan's daily limit in the Resend dashboard and raise it for December if it is near what launch day needs. A failed send raises a staff alert ("Email not sent"), once an hour; a 429 in it means the limit.

## 4. The load test (`pnpm load:test`, `apps/server/src/scripts/loadTest.ts`)

Simulated players, over real HTTP and sockets, against the real server, in stages, with a report of where it bends. **Never against the live database.** Run it on a machine like the live one: ideally a spare Hetzner server of the same size for an hour, or the box itself in a quiet hour against a copy (it takes CPU from the live game while it runs).

```bash
cd apps/server
createdb talaran_loadtest                        # once; the name must contain "loadtest"
# give it the game's content: a restore of a live dump, or CLAUDE.md §3 "Fresh database"
pg_restore --no-owner -d talaran_loadtest < some-live-dump.dump
LOADTEST_DATABASE_URL=postgres://.../talaran_loadtest pnpm load:test -- --levels 100,300,600,1000 --minutes 3
```

Options: `--levels` (players at each stage), `--minutes` (how long each stage holds), `--chat` (world lines a player per hour, default 6). It writes `loadtest-report.md` and `loadtest-server.log` beside it, and deletes every player it made. A stage is marked **bent** when answers slow past a second at the 95th percentile, more than 1% of requests fail, actions fall overdue, the tick skips, requests queue for the database, or fewer than 80% of the expected completions arrive.

### First results (2026-11-30, the development sandbox, not the live box)

Two-minute stages, every player chopping and reloading as the page does, ts-node rather than compiled code, Postgres on the same machine:

| Players | Requests/s | Slowest answers (p95) | Failures | Game tick p95 / max | Overdue actions |
|---|---|---|---|---|---|
| 50 | 3 | 18 ms | 0 | 242 / 243 ms | 0 |
| 200 | 18 | 15 ms | 0 | 358 / 521 ms | 0 |
| 500 | 42 | 27 ms | 0 | 549 / 688 ms | 0 |
| 1,000 | 84 | 42 ms | 0 | 1,153 / 1,702 ms | 0 |

Requests stay fast at every stage; the database never queued. The limit in sight is the **game tick**: it resolves finished actions one after another, and its time grows with how many finish per tick. At 1,000 players on 45-second chops its slowest run was 1.7 of its 2 seconds, so somewhere around **1,200 to 1,500 players doing fast actions at once** it would start running late (actions finishing a little after their timers, then more). Shorter actions (the 20-second floor) bring that point closer; longer ones push it out. If the live box's run shows the same shape, the fix is to resolve finished actions a few at a time instead of one at a time; it is a change to the heart of the game, so it should be made only if the numbers say it is needed, and proven with race:check.

## 5. The new player's first minutes (`apps/client/e2e/new-player.mjs`)

A real browser makes two new accounts (desktop and phone) and walks the first minutes: home page, register, the welcome, Quank, the starter kit, world chat, the Manual, Settings, the Quests menu, log out, log back in. It fails on any page error, server error, or missing step, with a screenshot of each step in `apps/client/e2e/out/`.

```bash
cd apps/client
npx -y playwright@1 install chromium              # once
node e2e/new-player.mjs                           # against the dev client on :5173
WALKTHROUGH_URL=https://talaran.net node e2e/new-player.mjs
```

Against live it makes two accounts named `Walk…`: run it while staff-only mode is OFF (or from a staff account's browser), and remove them afterwards.

Its first runs found one real problem, fixed the same day: the sign-in rate limit counted successful logins and sign-ups, so one address (a household, a school, a stream's audience) was locked out of logging in after about ten. Now only failed attempts count toward it (ten failures still lock the address for 15 minutes), and making accounts has its own allowance of 20 an hour per address (`registerLimit` in `middleware/rateLimit.ts`).

## 6. On the day, in order

1. A week before: the news post and chat lines (`docs/wipe-1.0-plan.md`, "Telling players"); set the countdown bar (Admin > Players > Countdown Bar).
2. Raise the guest trial cap for launch week (Admin > Staff > Server).
3. At the hour: staff-only mode ON (Admin > Staff > Server), then the wipe exactly as `docs/wipe-1.0-plan.md` "On the day" says.
4. Start the server; staff look around; run the walkthrough against live from a staff browser, or by hand.
5. Staff-only mode OFF. Watch Admin > Staff > Health and Alerts for the first hours.
6. After launch week: the guest cap back to its default.
