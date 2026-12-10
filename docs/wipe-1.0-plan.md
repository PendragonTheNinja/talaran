# The 1.0 wipe: plan

*2026-11-30. Decisions made (below); the script is `pnpm wipe:1.0`. The wipe runs immediately before the permanent server opens on December 11th, 2026 (Nathan, 2026-11-29).*

## The idea in one paragraph

**Accounts stay; progress goes.** Every registered player keeps their name, password, email, avatar, settings, and everything they paid for. Everything they earned by playing (levels, items, gold, homesteads, shops, quests, feats, pets found, records, and museum gifts) is cleared, and each account starts again exactly as a brand-new character would, standing in the starting town with nothing in their pack, as every new character does (Quank hands out the first tools). The world loses its alpha history too (firsts, islet names, the Chronicle's days), so 1.0's players make all of it afresh. A full backup is taken first and kept for good.

---

## Kept

| What | Where | Why |
|---|---|---|
| The account: name, password, email, created date | `players` | Players keep their name. Account age still counts for Crier polls. |
| Avatar picture | `players.avatar_url`, files in `uploads/avatars` | Theirs, not progress. |
| Settings: theme, bell, chat, combat, privacy | `player_settings`, `player_palettes`, `push_subscriptions` | Preferences, not progress. |
| **Talers, every purchase and refund** | `taler_purchases`, `taler_ledger`, `taler_adjustments`, `store_gifts` | Real money. These rows may never be deleted (`ON DELETE RESTRICT`, CLAUDE.md §4.12). |
| **Everything bought with Talers** | `player_unlocks`, `players.name_change_tokens` | Paid for. Frames, backdrops, signs, awning, emotes, bell pack, titles, holiday pets, name colors. |
| Worn cosmetics | `players.avatar_frame`, `profile_backdrop`, `name_color` | They own them; no reason to make them choose again. |
| Supporter badges and supporter pets | `player_feats` rows of the supporter steps, `player_pets` with `source = 'supporter'` | Earned by giving. `syncSupporter` re-checks both anyway. |
| Staff roles and permissions | `players.is_admin`, `is_mod`, `mod_permissions` | |
| Moderation history | bans, mutes, `warnings`, `strike_count`, `filter_flags`, `filter_warnings` | A wipe is not an amnesty. |
| The forum, private messages, news posts | `forum_*`, `messages`, `news_posts` | Community and bug reports, not progress. **Every public thread moves into the Alpha Archive** (below); nothing is deleted. |
| Guilds and guild forums | `guilds`, `guild_members`, `guild_applications`, `guild_invites`, `guild_forum_*` | Name, tag, members, ranks, and the guild forum stay. Halls, storehouses, purses, and their histories are cleared. |
| Crier polls and their answers | `crier_*` | Feedback history. |
| Content and staff logs | `content_changes`, `manual_pages`, every content table | The world itself is not touched. |

## Cleared

Everything a character earned or built, and the world's record of it:

- **Skills and stats:** `player_skills`, `player_stats`, `skill_snapshots` (highscore history), Talar reservoir and spells.
- **Belongings:** inventory, equipment, loadouts, liquids, bait, tool wear, the open Talar gem, death loadouts, ground items.
- **Gold:** `players.gold` to 0 and every `gold_ledger` row, so the ledger still sums to the purse (CLAUDE.md §4.7).
- **Property:** homesteads, fields, pens, animals, storage, shops, listings, buy orders, shop history, hires and partners, workstations, kilns, vats, brews, tally boards and licences, boats and voyages, portals.
- **Progress:** quests, errands, daily tasks, feats (except the supporter steps), pets found while playing, bestiary kills, fishing and foraging discoveries, exploration, records, hints, buffs, travel log, ship's log, and the one-time tips each player has seen (`player_tips`), with tips turned back on for anyone who switched them off, so every account meets them afresh (Nathan, 2026-12-10).
- **The world's history:** item firsts, road firsts, skill milestone firsts, museum gifts (cases empty again; the Patrons plaque reads from Talers, so it stays), the Chronicle's days and deeds, islet names and proposals (decided 2026-11-29), ore veins, world events and their shares, invasion rewards, loot logs, chat history, trades.
- **Guests:** every guest account is deleted outright (a guest cannot hold Talers, so nothing blocks it).

Each kept account is then reset to a new character's values (`players` column defaults: starting town, full health, no gold, one tally licence, the welcome screen shown again) and given `setUpNewPlayerWithin`, the same set-up registration uses, so the wipe can never hand out a different kit from a real new player's.

---

## Decided (Nathan, 2026-11-30)

1. **Alpha Pioneer.** A badge and title of its own, kept through the wipe, for every non-guest account that **did at least an hour of actions** in the alpha, not merely stayed logged in. The game does not record time spent working, so the line is experience: **at least 2,000 XP earned in all** (`player_stats.total_xp_earned`). The XP law pays at least 2,000 for every hour of work (2,000 an hour is the slowest rate, at level 1), so anyone who worked an hour has it, and an account that only sat logged in does not. The feat is `alpha-pioneer` (hidden, granted only by the wipe, never earned in play); its badge art is `images/badges/alpha-pioneer.png`, the glyph standing in until then.
2. **Guilds stay**: name, tag, members, ranks, and the guild forum. Every hall, storehouse, and purse is emptied.
3. **The Chronicle is cleared.** The backup keeps the alpha's days.
4. **Everyone gets their free name change again.** Alpha free changes are re-marked `free_alpha` so they stop counting; the history staff see is kept.
5. **Pets found in the alpha are cleared.** Supporter pets and bought holiday pets stay.
6. **Time played is reset** to zero.
7. **Crier's Chits are kept.**
10. **Every account confirms its email again** (Nathan, 2026-11-30): the alpha's accounts were marked verified without a link. Until confirmed, an account plays but cannot trade, sell, post, or buy; the bar at the top of the game sends the link.
8. **Everything bought with Talers stays**, the shop sign and awning included: the choice now lives on the player (`players.shop_sign` / `shop_awning`, migration `20261201100000`), so the first shop raised in 1.0 wears it.
9. **The hour: December 11th, 2026, 3:00 PM Eastern (EST), which is 20:00 UTC** (Nathan, 2026-12-06).
11. **The Alpha Archive** (Nathan, 2026-12-06): the wipe moves every thread in a public forum category into one new read-only category, "Alpha Archive", last in the list: locked ("Kept from the alpha."), its old category before its title ("[Bug Reports] Bucket vanishes"). Staff-only categories stay where they are; guild forums and news posts are untouched; posts, votes, and read marks go with their threads. Moving a thread back out with the forum's Move tool takes the prefix off and lifts the archive's lock (`lib/alphaArchive.ts`); a thread locked for its own reason before the wipe stays locked. Rehearsed 2026-12-06 on a copy: the dry run reported and changed nothing, the real run moved and locked every public thread, the Staff Forum stayed, and moving two back out worked.

Before 1.0, separately: **an idle logout**, since the game never logs anyone out today (Nathan, 2026-11-30).

---

## Telling players

| When | Where | What |
|---|---|---|
| Now | Welcome screen (already says alpha progress is wiped) | Check the wording names the date. |
| 7 days before | News post, and a server line in chat | The date, the hour, what is kept (name, Talers, purchases, supporter rewards) and what is not. |
| 3 days, 1 day before | Server line in chat | The same, short. |
| Last hour | A countdown bar at the top of the game (beside the update bar), and chat at 30, 10, and 1 minute | "The alpha closes in 10 minutes." |
| Opening | News post (the 1.0 patch notes), chat | Welcome to 1.0. |

**The countdown bar is built** (2026-11-30): Admin > Players, "Countdown Bar" (admins): a message ("The alpha closes"), the moment, and how long before it the bar shows. Every open page shows "The alpha closes in 42:10" across the top, set, moved, or cleared live; chat gets a server line at 30, 10, and 1 minute (`services/countdown.ts`, `routes/countdown.ts`, `CountdownBar.tsx`, migration `20261201150000`). It is general: use it for any restart.

---

## How it runs

**Built (2026-11-30):** `apps/server/src/scripts/wipe1_0.ts`, run as `pnpm wipe:1.0` from `apps/server`, with migration `20261201110000_wipe_prep` (the Alpha Pioneer feat, and `free_alpha` for name changes).

- **A dry run by default.** It does the whole wipe inside a transaction, prints what it cleared and its checks, then rolls back. The real run is the same code ending in a commit, so the dry run shows exactly what will happen.
- **Every table that refers to a player is named** in the script as KEEP, CLEAR, or SPECIAL. A table added later that nobody has decided about stops the run and is named. So does a table the script names that no longer exists, or a clear that would cascade into a kept table.
- **Refusals:** any other connection to the database (stop the game server first); a real run without `--backup <file>`, or with a backup more than a day old.
- **Checks before it commits:** every kept account's rows in every KEEP table unchanged; every Taler balance unchanged to the coin; every account with every skill at zero, one stats row, and an empty pack; no gold anywhere and an empty gold ledger; no quests, property, animals, firsts, museum gifts, islet names, Chronicle, ground items, or guild halls left. Any failure rolls back everything.
- **What it gives back:** each kept account reset to a new character's values in Talador, set up by `setUpNewPlayerWithin` (the same set-up registration uses), with no Chronicle arrival noted. Worn titles, badges, pets, and showcases are trimmed to what the account still owns.

**Rehearsed (2026-11-30)** on a scratch database with six accounts and a guest: the dry run changed nothing; the four refusals each refused; the real run committed and every check held; the game loaded on the result; an alpha free name change was usable at once; `race:check` held all 106 scenarios; and restoring the backup brought back the exact state from before.

### On the day

After the wipe, before staff-only mode is turned off: staff move any alpha thread that should carry on in 1.0 (an open bug report, a live idea) out of the Alpha Archive with the forum's Move tool. It comes back unlocked and without its prefix. The dry run says how many threads the archive step will move, by category.


```bash
pm2 stop talaran
cd /var/www/talaran && git pull && npx pnpm@10.33.0 install --frozen-lockfile
cd apps/server
pg_dump "$DATABASE_URL" > ~/talaran-alpha-final-$(date +%F).sql     # keep this file forever, off the box too
tar czf ~/talaran-avatars-$(date +%F).tgz uploads/avatars
npm run migrate
npx pnpm@10.33.0 wipe:1.0                                            # the dry run: read it
npx pnpm@10.33.0 wipe:1.0 --backup ~/talaran-alpha-final-$(date +%F).sql --yes-wipe-the-alpha
npx pnpm@10.33.0 values:derive -- --write && npx pnpm@10.33.0 combat:derive
npm run build                                                        # the server runs dist/: without this it restarts on the old code
cd ../client && npm run build && cd ../..
pm2 start talaran
```

Rehearse it at least twice on a copy of the live database first (once a few days before, once the day before).

**If something goes wrong:** a failed run changes nothing. A bad result after a good run is undone by restoring the dump into an emptied database.

## Not affected

The content (items, places, creatures, recipes, quests, dialogue), the Manual, news, the forum, and every setting in the admin panel.
