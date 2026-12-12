# Yuletide and the festival island: spec

*Drafted 2026-12-12 with Nathan. Status: DRAFT for review; nothing is built. Names in [brackets] are still open.*

The festival island, **Revelisle** (Nathan, 2026-12-12; one name for every holiday, only its places are re-dressed), is one island that opens for a holiday and closes after it. It is re-dressed for each holiday (names, descriptions, pictures, actions, and drops), and only Yuletide is built now. On it, most skills can be trained at **+25% XP**, the work yields **holiday goods** instead of ordinary ones, and those goods make festive tools, feast food, and year-stamped collectibles.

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
| **Hollyport**, the landing | The ferry, a tavern (feasts, §6.2), public benches (smithy, carpentry, cooking, crafting) that lend their tools and never wear them, **the Yule tree** (§7.3), and the season vendor if built (§8). |
| **The Hushfirs** | Woodcutting: Yule firs. Foraging: holly, winterberries, mistletoe. |
| **Glassmere** | Fishing through the ice. |
| **Hoarfrost Deep** | Mining: rime ore. |
| **Jinglebrook Rise** | Hunting: the Yule Goat and ptarmigan. Wayfaring: sled runs. |
| **Grumblegulch** | Combat: a fighting spot for the season's creatures (§9.1). |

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
| **Mining** | Dig in the ice caves | **Rime ore**. |
| **Smithing** | Smelt and forge | **Rimesteel bars** (smelted with Yule logs, no Charc), **sleigh bells**, and the **festive tools** (§5). |
| **Fishing** | Fish through the ice | Holiday fish for the feast. |
| **Foraging** | Gather in the fir wood | Holly, winterberries, mistletoe, pine cones. |
| **Hunting** | Track the Yule Goat and ptarmigan | **Goat fur** (stocking cuffs) and **goat meat** (the feast); **ptarmigan down** (ornaments, stockings) and **ptarmigan** (the feast). |
| **Cooking** | Cook at the hearth | **Festive dishes** (§6.1) and the **Yule Feast** (§6.2). |
| **Crafting** | Make ornaments, stitch stockings | **Ornaments** (for the tree), **stocking parts**, and the **Yule stocking** (§7.2). |
| **Wayfaring** | Sled runs, walking the island | Foot XP +25%; finds on the road as on any road (holiday finds rows, `road_finds` with the festival region). |
| **Combat** | Fight in the troll hollow; holiday tears anywhere | Holiday drops; the pet roll. |

---

## 5. Festive tools

- **Which tools:** hatchet, pickaxe, fishing rod, and bow (the four island gathering tools). Weapons and armor: **not this year** (open, §10).
- **How they are made:** **rimesteel bars + a Yule tool rod**, at the island's smithy (or any smithy). One recipe per tool, Smithing, no level requirement, XP at the player's level.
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

- One per Yuletide: **"Yuletide Snowglobe (2026)"**, made, not found (Nathan, 2026-12-12):
  - **A clear-ice orb**, the rare part: any action on the island may turn one up. Tradeable, so a lucky woodcutter can sell one to a crafter.
  - **This year's carved scene**, by Carpentry: a recipe that exists only this season ("Carved Scene: [the 2026 scene]").
  - **Fresh snow**, by Foraging.
  - **Crafting** puts the three together.
- **Each year's globe holds a scene from that year in Talaran**, taken from what Wenna's Chronicle recorded. Its description says so. Never made again. The 2026 scene is open (§10).
- **The orb's rate (open):** about one per **25 hours** of island work for one player, so a dedicated player makes one or two in a season and the rest come through trade.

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

## 8. The season vendor and [Yule Marks]

Agreed in principle (Nathan, 2026-12-12); the name and the prices are open.

**What it is for:** spare holiday goods always have somewhere to go, so every action is worth something until the last day; a steady road beside the luck of the orb and the pet; and nothing on the island ever turns into gold.

### 8.1 The currency

- **Cannot be traded, given, dropped, or stored.** A currency that could be traded would be a second gold.
- **One for each holiday**; Yuletide's buys Yuletide things.
- **Kept from year to year**, spent only at that holiday's vendor while Revelisle is open.
- **Every change is a ledger row** (as `crier_chit_ledger`), the balance a column held at `>= 0` by a CHECK, and the vendor gets a race:check scenario.

### 8.2 Earning

Hand holiday goods to the vendor in Hollyport. Each good has a fixed price in [Marks], the same for everyone, worked out from the time it takes to gather or make at an ordinary pace, so that **an hour of island work handed in is worth about 100 [Marks]**. A higher level gathers faster (timers fall with level) and so earns faster, as gold does everywhere else. Hanging an ornament on the tree pays a few as well.

### 8.3 What it sells (draft prices, at about 100 an hour)

| Item | Price | About | Why |
|---|---|---|---|
| A festive dish | 50 | 30 min | For a player who does not cook. |
| The Yule Feast | 300 | 3 h | For a group without a cook. |
| A bundle of 5 ornaments | 150 | 1.5 h | Anyone can help dress the tree. |
| A Yule tool rod | 200 | 2 h | Skips the Carpentry step. |
| A festive tool head (hatchet, pickaxe, rod, or bow) | 600 | 6 h | Skips the mining and smelting. |
| A goat-fur cuff (stocking part) | 400 | 4 h | For a player short on goat fur. |
| **Hollyport Wreath (2026)** | 2,000 | 20 h | A year-marked keepsake sold only for [Marks], so every player who puts in the time takes one home. Tradeable. |
| **The title "of Yuletide 2026"** | 1,000 | 10 h | Wearable by the name. |
| **The badge "Yuletide 2026"** | 1,500 | 15 h | For the profile showcase. |

One of everything (all four tool heads included) costs **8,000**: about two thirds of the roughly 12,800 a player working 8 hours a day for the whole event would earn if they handed everything in, and a casual player of a couple of hours a day (about 3,200) can still take the title and the wreath, or the badge and a tool head. **Never sold:** the orb or the snowglobe, the stocking itself, the pet, ordinary goods, or gold.

The prices are retuned once every action and drop rate is in (§13), the same pass that sets the tree.

## 9. The Yuletide pet

- A `pets` row of kind **`holiday`** tied to the season (it needs a `season` key, since `kind: 'holiday'` today means a bought store pet, `pet:<key>`).
- Rolled after each paid action **on the island**, and on each **kill of a holiday invader** anywhere. `player_pets`' unique pair is the gate, as for every pet.
- **The rate** (Nathan, 2026-12-12): on average **one pet for a player who works one skill on the island 8 hours a day for the whole event** (16 days, about 128 hours). Rolled by time, not per action, so a long action and a short one are worth the same per hour: the chance per action is its timer in seconds over 128 × 3600. On those odds about two in three such players find it; fewer hours, proportionally fewer.
- Doubled for the rest of the season when the tree is fully dressed (§7.3).

### 9.1 Holiday invaders

The season's creatures, from winter folklore: the **Mari Lwyd**, the **Yule Cat**, **Yule Lads**, **snow trolls**, and **frost imps**. No bosses: the game has none yet (Nathan, 2026-12-12).

- **At Grumblegulch** they are fought as at any fighting spot.
- **Staff may also send a holiday tear anywhere**, as any tear (`services/invasions.ts`): the same creatures with a `realm` of their own, dropping holiday goods and rolling the pet. Their art is new.
- **Open:** a creature's level is fixed today. To match the rest of the island, Grumblegulch's creatures would meet each fighter at their own combat level (stats from `lib/combatMath.ts` at that level), and a tear's would keep fixed levels. Matching levels is new work in the fight code.

---

## 10. Open questions

1. **The currency's name** (§8) and the catalogue's prices.
2. **The snowglobe's 2026 scene** (§7.1) and the orb's rate.
3. **Combat at your level** (§9.1): do Grumblegulch's creatures match the fighter's combat level, as every other island action matches the skill?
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
