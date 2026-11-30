# The 1.0 wipe: plan

*Draft, 2026-11-30, for Nathan to mark up. Nothing here is built yet. The wipe runs immediately before the permanent server opens on December 11th, 2026 (Nathan, 2026-11-29).*

## The idea in one paragraph

**Accounts stay; progress goes.** Every registered player keeps their name, password, email, avatar, settings, and everything they paid for. Everything they earned by playing (levels, items, gold, homesteads, shops, quests, feats, pets found, records, and museum gifts) is cleared, and each account starts again exactly as a brand-new character would, standing in the starting town with the starter kit. The world loses its alpha history too (firsts, islet names, the Chronicle's days), so 1.0's players make all of it afresh. A full backup is taken first and kept for good.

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
| The forum, private messages, news posts | `forum_*`, `messages`, `news_posts` | Community and bug reports, not progress. |
| Crier polls and their answers | `crier_*` | Feedback history. |
| Content and staff logs | `content_changes`, `manual_pages`, every content table | The world itself is not touched. |

## Cleared

Everything a character earned or built, and the world's record of it:

- **Skills and stats:** `player_skills`, `player_stats`, `skill_snapshots` (highscore history), Talar reservoir and spells.
- **Belongings:** inventory, equipment, loadouts, liquids, bait, tool wear, the open Talar gem, death loadouts, ground items.
- **Gold:** `players.gold` to 0 and every `gold_ledger` row, so the ledger still sums to the purse (CLAUDE.md §4.7).
- **Property:** homesteads, fields, pens, animals, storage, shops, listings, buy orders, shop history, hires and partners, workstations, kilns, vats, brews, tally boards and licences, boats and voyages, portals.
- **Progress:** quests, errands, daily tasks, feats (except the supporter steps), pets found while playing, bestiary kills, fishing and foraging discoveries, exploration, records, hints, buffs, travel log, ship's log.
- **The world's history:** item firsts, road firsts, skill milestone firsts, museum gifts (cases empty again; the Patrons plaque reads from Talers, so it stays), the Chronicle's days and deeds, islet names and proposals (decided 2026-11-29), ore veins, world events and their shares, invasion rewards, loot logs, chat history, trades.
- **Guests:** every guest account is deleted outright (a guest cannot hold Talers, so nothing blocks it).

Each kept account is then reset to a new character's values (`players` column defaults: starting town, full health, no gold, one tally licence, the welcome screen shown again) and given `setUpNewPlayerWithin`, the same set-up registration uses, so the wipe can never hand out a different kit from a real new player's.

---

## Your call

My recommendation first in each.

1. **An alpha thank-you.** Every non-guest account with at least **one hour played** in the alpha gets a feat that survives the wipe: badge and title "Alpha Pioneer" (or your wording). It costs one feat row and one line in the script, and it is the only lasting proof anyone was here first. *Recommend yes.* Threshold: one hour, or something else?
2. **Guilds.** Keep each guild (name, tag, members, ranks, guild forum) but empty its hall, storehouse, and funds, since those hold items and gold. *Recommend keep, emptied.* The alternative is clearing guilds entirely so names can be claimed afresh.
3. **The Chronicle.** Clear Wenna's alpha days so 1.0 starts at day one. The backup keeps them, and they could become a read-only "Alpha Chronicle" page later. *Recommend clear.*
4. **The free name change.** Give everyone their free change again, so a fresh start can come with a fresh name. Bought name-change tokens are kept either way. The change history staff see is kept too: the script re-marks alpha free changes (`player_name_changes.paid_with`) so they no longer count, rather than deleting them. *Recommend yes.*
5. **Pets found in the alpha.** Cleared with the rest of the progress (supporter and holiday pets stay). *Recommend clear;* keeping them would make 1.0's rarest find already owned by alpha players.
6. **Playtime.** Reset `total_seconds_played` to 0 (it shows on profiles as time played). Crier polls also read it, so for the first three hours nobody can answer a poll. *Recommend reset.*
7. **Crier's Chits.** Keep them: they buy nothing yet, and they were earned by giving feedback, not by playing. *Recommend keep.*
8. **Shop sign and awning.** They live on the shop, so they vanish with it. I can move the choice onto the player, so a rebuilt shop wears it again. *Recommend yes;* a small change, done before the wipe.
9. **The hour.** The wipe and the opening as one window: stop the server, back up, wipe, check, start. About 30 to 45 minutes. What time on December 11th, and in which time zone do you want it announced?

---

## Telling players

| When | Where | What |
|---|---|---|
| Now | Welcome screen (already says alpha progress is wiped) | Check the wording names the date. |
| 7 days before | News post, and a server line in chat | The date, the hour, what is kept (name, Talers, purchases, supporter rewards) and what is not. |
| 3 days, 1 day before | Server line in chat | The same, short. |
| Last hour | A countdown bar at the top of the game (beside the update bar), and chat at 30, 10, and 1 minute | "The alpha closes in 10 minutes." |
| Opening | News post (the 1.0 patch notes), chat | Welcome to 1.0. |

The countdown bar is the only new code here: a date in the database that the client shows, so it can be set without a deploy.

---

## How it runs

1. **The script**, `pnpm wipe:1.0` in `apps/server`, built after your answers above.
   - **Dry run by default:** it prints, table by table, how many rows it would delete or change, and touches nothing.
   - `--yes-wipe-the-alpha` does it, inside **one transaction**: any failure rolls back everything.
   - It refuses to run while the game server is up (it checks for a recent tick), and refuses a database without a backup file of today beside it.
   - It ends by checking itself: every kept account has its skills and starter kit, no player has gold or items, the gold ledger sums to zero, Taler balances are unchanged to the coin, and `reconcileGold()` is empty. Any failure rolls back.
2. **Rehearsals:** at least twice on a copy of the live database (one a few days before, one the day before), plus `race:check` against the result, logging in as `Pendragon` and two test accounts.
3. **On the day:**
   1. Announce, then `pm2 stop talaran`.
   2. `pg_dump` the whole database to a file named for the date, and copy `uploads/avatars`. Keep both off the box as well, for good.
   3. Deploy any last code (`git pull`, `npm run migrate`, build).
   4. Dry run, read the counts, then the real run.
   5. `pm2 start talaran`, log in, check, open.
4. **If something goes wrong:** the transaction means a failed run changes nothing; a bad result after a successful run is undone by restoring the dump.

## Not affected

The content (items, places, creatures, recipes, quests, dialogue), the Manual, news, the forum, and every setting in the admin panel.
