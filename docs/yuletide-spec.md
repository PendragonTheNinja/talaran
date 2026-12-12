# Yuletide and the festival island: spec

*Drafted 2026-12-12 with Nathan. Status: DRAFT for review; nothing is built. Names in [brackets] are placeholders until Nathan picks them.*

The festival island is one island that opens for a holiday and closes after it. It is re-dressed for each holiday (names, descriptions, pictures, actions, and drops), and only Yuletide is built now. On it, most skills can be trained at **+25% XP**, the work yields **holiday goods** instead of ordinary ones, and those goods make festive tools, feast food, and year-stamped collectibles.

Inspiration: Syrnia's holiday events, as a kind of thing to have (a yearly rare in a series, things made from rare finds, a tree to dress). Nothing of Syrnia's own is copied: no striped or spotted fish series, no rabbit-fur stockings.

---

## 1. Decided

| Decision | Detail |
|---|---|
| The event is called **Yuletide** | The theme of the same name already exists. |
| **Dates** | Open around **December 18th, 2026**, closed around **January 2nd, 2027**. Staff open and close it (§3). |
| **+25% XP** | On every award earned on the island, through `awardXp` (CLAUDE.md §4 rule 17). |
| **Skills on the island this year** | Woodcutting, Mining, Smithing, Carpentry, Fishing, Foraging, Hunting, Cooking, Crafting, Wayfaring, and Combat (Melee, Defense, Constitution). **Not this year:** Farming, Husbandry, Talar. |
| **Festive tools: one tier better, only on the island** | Anywhere else, all year, a festive tool works as **tier 1**. On the island while Yuletide runs, it works as **one tier above the tier the player's own level in that skill allows**. (Mining 12: tier 1 allowed, the tool works as tier 2. Mining 50: tier 5 allowed, works as tier 6. Mining 100: works as "tier 10".) Measured against the skill level, never against tools owned. |
| **Collectibles are tradeable, and every one is marked with its year** | "Yuletide Snowglobe (2026)", "Yule Stocking (2026)": a new item row each year, never a reused one, so a 2026 piece is always told from a 2027 one. Their value is meant to grow over the years they do not return. |
| **No festive weapons or armor** | Tools only (§5). |
| **Festive goods stay usable all year** | Tools, dishes, and the feast work after the island closes; only the island and its bonuses close. |
| **A rare Yuletide pet** | Found only by work on the island, or by killing holiday invaders sent through a tear anywhere. |

---

## 2. The rules that make it hold together

### 2.1 Work on the island is at your own level

Island actions are **not level-gated, and their tier is the player's own.** A Yule fir is tier 5 to a Woodcutting 50 player and tier 1 to a Woodcutting 1 player.

- **XP per action** is what the XP law pays at the player's level for the action's policy and timer (`docs/xp-rebalance.md`: target at level × policy × timer / 3600), then +25% from the event. So the island is worth the same to everyone, whatever their level, and never worth less than their normal work.
- **Speed** uses the existing rules unchanged: levels count from the work's level (`lib/actionTimers.ts`), and the tool's tier against the work's tier (`toolTierSpeedFactor`: 10% faster per tier above, at most 30%; a tool below the work's tier is slower, `calculateTimer`).
- **So the festive tool is always exactly 10% faster than a normal tool of your own tier on the island**, at every level, including 100. A higher normal tool still beats a lower one as it does everywhere.

### 2.2 Nothing on the island feeds the normal economy

- Island work yields **holiday goods only**: no ordinary logs, ore, fish, or hides.
- **No ordinary gold finds** on the island (no `GOLD_FIND_ACTIONS` gold there).
- Holiday goods **do not sell to merchants** (no themed merchant claims them; `unmappedItems` must list them as deliberate).
- So a level-100 player's tier-10 festive pickaxe digs fast only where nothing it produces reaches the market.

### 2.3 How a tool's tier is read

`workingTier` (`lib/tiers.ts`) is the one place a tool's tier is read, so the festive rule lives there: a festive tool (`items.festive_season = 'yuletide'`, or similar) works as tier 1, except **on a festival-island location while that season's event runs**, where it works as the player's allowed tier in the tool's skill, plus one. `workingTier` needs to know where the player stands and their level, so its callers (gathering, hunting, fishing timers) must pass that context.

---

## 3. The island

### 3.1 How it opens and closes

- A new world event kind, **`festival`**, with no pool and no end other than its time or staff closing it. Staff open it from the admin Events tab like a tear or the merchant.
- While closed, the island's locations are unreachable: the festival ferry does not sail, and anyone left on the island when it closes is sent home to their port (§3.2; their running action ends, as travel ends one).
- **Daily Step never reaches the island.** Daily Step now walks crossings too (`landGraph` with `crossings`), so the festival region must be left out of its targets, like islets.

### 3.2 Getting there

- A **free festival ferry** from **Talador** and **Wendhaven** while the event runs, a **short crossing of about one minute** (`ferry_seconds` 60), sailing only while the event is open.
- **The island remembers the port you sailed from** (Nathan, 2026-12-12): the ferry home goes only to that port, so the island is never a quick way between Talador and Wendhaven. Kept per player (one row, set on boarding); a player with none (a fall, staff moving them) goes home to Talador.
- **When the island closes,** everyone still on it is sent home to the port they came from.
- A ferry passenger earns no Wayfaring (`docs/sailing-spec.md` §4), as now.

### 3.3 Places (Yuletide dressing)

| Place | What is there |
|---|---|
| **[Festival town]**, the landing | The ferry, a tavern (feasts, §6.2), public benches (smithy, carpentry, cooking, crafting) that lend their tools and never wear them, **the Yule tree** (§7.3), and the season vendor if built (§8). |
| **[The fir wood]** | Woodcutting: Yule firs. Foraging: holly, winterberries, mistletoe. |
| **[The frozen mere]** | Fishing through the ice. |
| **[The ice caves]** | Mining: [rime ore]. |
| **[The white hills]** | Hunting: the Yule Goat and [another]. Wayfaring: sled runs. |
| **[The troll hollow]** | Combat: a fighting spot for the season's creatures. |

Roads between them are walked as everywhere, paying Wayfaring at the normal foot rate (+25%).

### 3.4 Death on the island

As everywhere: a fall respawns the player in Talador, the pile stays on the island, private for its usual minutes. The free ferry is the way back. No special rule.

---

## 4. The actions, by skill

Every action pays XP for the player's own level (§2.1). Timers follow each skill's normal timers at the player's tier. Item names are placeholders.

| Skill | Action | Yields |
|---|---|---|
| **Woodcutting** | Fell Yule firs | **Yule fir logs**; now and then a **Yule log** (smithy fuel). |
| **Carpentry** | Shape a Yule tool rod; build toys | **Yule tool rods** (from logs, no sawing step); **toys** (wooden horse, sled) for the tree or the stockings. |
| **Mining** | Dig in the ice caves | **[Rime ore]**. |
| **Smithing** | Smelt and forge | **[Rimesteel] bars** (smelted with Yule logs, no Charc), **sleigh bells**, and the **festive tools** (§5). |
| **Fishing** | Fish through the ice | Holiday fish for the feast. |
| **Foraging** | Gather in the fir wood | Holly, winterberries, mistletoe, pine cones. |
| **Hunting** | Track the Yule Goat | **Goat fur** (stocking cuffs), **goat meat** (the feast). |
| **Cooking** | Cook at the hearth | **Festive dishes** (§6.1) and the **Yule Feast** (§6.2). |
| **Crafting** | Make ornaments, stitch stockings | **Ornaments** (for the tree), **stocking parts**, and the **Yule stocking** (§7.2). |
| **Wayfaring** | Sled runs, walking the island | Foot XP +25%; finds on the road as on any road (holiday finds rows, `road_finds` with the festival region). |
| **Combat** | Fight in the troll hollow; holiday tears anywhere | Holiday drops; the pet roll. |

---

## 5. Festive tools

- **Which tools:** hatchet, pickaxe, fishing rod, and bow (the four island gathering tools). Weapons and armor: **not this year** (open, §10).
- **How they are made:** **[rimesteel] bars + a Yule tool rod**, at the island's smithy (or any smithy). One recipe per tool, Smithing, no level requirement, XP at the player's level.
- **Their tier:** `items.tier` 1 (it is obtainable at level 1). Working tier per §2.3.
- **Wear:** as a tier 1 tool everywhere (`tool_durability_tiers`), including on the island. Public benches on the island lend tools, so nobody is stranded by a break (the circularity rule).
- **All year:** usable anywhere as a tier 1 tool; at their best again next Yuletide.
- **Tradeable.**

---

## 6. Food

### 6.1 Festive dishes (provisions)

Provisions at the strength of a normal provision of the player's own tier, with one twist: **each serves two skills at once** (for example, Wassail for Woodcutting and Mining; decided 2026-12-12). Usable all year.

Needs: a provision today names one skill (`items.buff_skill`). A second (`buff_skill_2`, or a list) is a schema change, and `buffTimerBonus` must read it.

### 6.2 The Yule Feast

Cooked from several island ingredients (fish, goat meat, winterberries). Stood at a tavern like a round of Ale (`services/rounds.ts`): **three or more connected players there** (`ROUND_MIN_PLAYERS`), one Feast for each. Everyone gets **every skill 1% faster for 12 hours** (Ale gives 6), in the **same slot as Ale** (`player_round_buffs`, they do not stack). Usable all year, at any tavern.

---

## 7. Collectibles

All tradeable, none useful in work.

### 7.1 The snowglobe of the year

- One rare per Yuletide: **"Yuletide Snowglobe (2026)"**. A rare find from **any** action on the island.
- **Each year's globe holds a scene from that year in Talaran**, taken from what Wenna's Chronicle recorded (2026: perhaps the first ferry to Antura, or the islets being named). Its description says so. Never made again.
- **Rate (open):** about one per **25 hours** of island work for one player, so a dedicated player finds one or two in a season and the rest come through trade.

### 7.2 The Yule stocking

- Assembled by Crafting from parts that come from several skills: a **fur cuff** (goat fur, Hunting), the **sock** (linen or wool, Crafting), a **sleigh bell** (Smithing), and **embroidery** (Crafting).
- Year-stamped: **"Yule Stocking (2026)"**.

### 7.3 The Yule tree (shared)

- A great tree in the festival town. Players hang **ornaments** they made (Crafting) on it, one action per ornament (a hand-in, not a timed action).
- It lights up in **stages** (open: five) as the shared count grows. The count is one row with a conditional update, the event-pool pattern.
- **When fully dressed:** everyone who hung at least one ornament gets a **gift** (open: what), and the **Yuletide pet's chance is doubled** for the rest of the season.
- **The target (open):** sized to the playerbase, for example 5,000 ornaments. Adjustable live from the admin Events tab.

### 7.4 The Holiday Hall

A museum exhibit with a case row for each year's collectibles (snowglobe, stocking). Proposed in Taiar's museum (`items.island` null), matched by name (`lib/museumPlacement.ts`).

---

## 8. The season vendor (open, recommended)

A vendor in the festival town who takes holiday goods for **Yuletide tokens**, which **cannot be traded** (as Crier's Chits). Tokens buy what the season offers: a festive tool's head ready-made, extra ornaments, a title. Gold never enters it, so nobody can sell their way to gold. **Not decided** (§10).

---

## 9. The Yuletide pet

- A `pets` row of kind **`holiday`** tied to the season (it needs a `season` key, since `kind: 'holiday'` today means a bought store pet, `pet:<key>`).
- Rolled after each paid action **on the island**, and on each **kill of a holiday invader** anywhere. `player_pets`' unique pair is the gate, as for every pet.
- **The rate** (Nathan, 2026-12-12): on average **one pet for a player who works one skill on the island 8 hours a day for the whole event** (16 days, about 128 hours). Rolled by time, not per action, so a long action and a short one are worth the same per hour: the chance per action is its timer in seconds over 128 × 3600. On those odds about two in three such players find it; fewer hours, proportionally fewer.
- Doubled for the rest of the season when the tree is fully dressed (§7.3).

### 9.1 Holiday invaders

Staff may send a holiday tear anywhere, as any tear (`services/invasions.ts`): new creatures with a `realm` of their own ([snow trolls]), dropping holiday goods and rolling the pet. Their art is new.

---

## 10. Open questions

1. **Names:** the island, its places, [rime ore] and [rimesteel], the season's creatures.
2. **The season vendor and its currency** (§8).
3. **How a snowglobe is made** (§7.1), its rate, and its 2026 scene.
4. **The tree:** stages, target, and the full-tree gift. Decided once every action and drop rate is in (Nathan, 2026-12-12).

---

## 11. What it needs in code

- **World event kind `festival`** (`services/worldEvents.ts`, `services/worldEventsAdmin.ts`): open, close, region-wide +25% in `awardXp`, shown as `eventXp` on the card.
- **A festival region** (`islands` row, `locations.region`), excluded from Daily Step (`stepTargets`) and from anything else that walks every island.
- **The ferry** that sails only while the event is open; the send-home on close.
- **Level-scaled actions** (§2.1): island nodes and recipes whose tier and XP come from the player's level. This is new; every action today has fixed XP.
- **`workingTier` with context** (§2.3).
- **Provisions with two skills** (§6.1), if kept.
- **The feast** as a second round item in `services/rounds.ts`.
- **The tree** (one shared counter and stages, a hand-in route, race:check scenario).
- **The pet** (`pets.season`, the roll limited to the island and holiday invaders).
- **The vendor and tokens** (§8), if built: a token ledger like `crier_chit_ledger`, race:check scenario.
- **Every new table with a player link** joins the 1.0 wipe's lists (`scripts/wipe1_0.ts`, for reference) and account deletion's lists (`services/accountDeletion.ts`).
- **New content tables** registered in `lib/contentTables.ts`.
- **Tips:** one on first landing.

## 12. Art (Nathan)

The island map, a picture for each place, work pictures (`/images/work/<Skill>/<Thing>.webp`), and icons for every new item, the creatures, and the pet. Everything falls back to a name until its picture exists, so missing art never blocks a step.

## 13. Build order (after this spec is agreed)

1. The island, its places and roads, the festival ferry, the `festival` event kind, open and close, Daily Step's exclusion.
2. The +25% and level-scaled actions, with one skill end to end (Woodcutting).
3. The other skills' actions; the festive tool chain and the tool rule.
4. Food: festive dishes and the Yule Feast.
5. Collectibles: the snowglobe, the stocking, the tree, the Holiday Hall.
6. The pet and the holiday invaders.
7. The vendor, if built.

Each step is tested in the sandbox and handed over for Nathan to try before the next.
