# Talaran Alpha 1.27.1: Quicker Bites and Tidier Logs

> A round of fixes and finishing touches after 1.27, most of them from your forum posts. Eating in a fight is instant, your loot log can be shared to chat, islet game trails can finally be hunted, and a handful of small things work the way they always should have.

---

## ⚔️ Fighting

- [Fix] **Eating in a fight is instant.** Every click on a food is eaten at once, with no wait between bites, so you can eat as fast as you can click.
- [UI] **Running low on food in a fight?** At three bites or fewer, your food pulses red and the fight says how many are left.
- [Fix] **Game trails on the islets can be hunted.** The Hunting Grounds window opened empty; it now shows the animal the trail brought, and how many hunts are left on it.

## 🌀 Invasions

- [Content] **Every invader announces itself in its own words.** The warning before a tear, and the line when it opens, now belong to whatever leads the horde through, not the same line every time.
- [Fix] **A tear that opens at once is announced once.** It no longer sends a warning and an opening line together.
- [UI] **The Events window shows what came through an open tear**: each creature's portrait, level, and what it is.

## 🤝 Trading

- [Feature] **A new trade window.** Your offer and theirs sit on two tables, with an icon for everything on them. Tap an item in your pack to put it down, and tap it on the table to take it back. Choose how many go in with each tap, or the whole stack.
- [Feature] **Gold has its own controls.** Add 10, 100, or 1,000 at a time, put in everything you carry, or type an amount. Your purse shows beside it.
- [UI] **You can see when the other side changes their offer.** A line tells you, and whatever changed glows for a moment. Each side shows whether that trader is ready, and the foot of the window sums up what you give and what you get.
- [UI] **When a trade is done, a card lists what you received and what you gave.**
- [UI] **Trading on a phone:** "Add from your pack" folds the window into a bar at the bottom and opens your Items tab. Tap the bar to bring the window back.
- [Fix] **When the game refuses an item you offer, the trade window tells you why.** Before, nothing happened.

## 🎒 The Loot Log

- [Feature] **Share a loot log to chat.** A **Share** button now sits beside **Clear this** on each activity in your loot log. It posts that haul to the chat channel you have open, and anyone can hover over it, or tap it on a phone, to see the full card: every item and all the experience, just as you see it.
- [Fix] **Opening things has its own place in the loot log.** Bird nests, mussels, and chests each get their own heading, such as **Opening Rusty Chests**, with everything that came out and the experience added up. They no longer land under fishing or woodcutting.
- [UI] **The loot log is roomier**, and its totals fold away to a single line.
- [Feature] **Search the loot log** by activity or by anything it brought in.

## 🎒 Your Pack and Storage

- [Feature] **Filter your pack by kind in one tap.** The Sort drawer has chips for **Gear**, **Tools**, **Food**, **Provisions**, **Materials**, and **Seeds**.
- [Feature] **Not yet given.** A chip in the Sort drawer shows only what you carry that a museum still wants from you.
- [Feature] **The filter takes several words**, all of which must match, so "lanai log" finds Lanai logs and nothing else. Type **t2** or **tier 2** to see one tier.
- [Feature] **Two new sorts: Tier, and Value.** Value ranks each stack by what the whole stack is worth.
- [UI] **Category sort puts things in a sensible order**: gear, tools, food, provisions, materials, then seeds, lowest tier first within each.
- [UI] **A filtered pack says so.** The Sort button shows how many items are showing, and **Clear filter** sits in the drawer. In storage, the count and a **Clear** sit inside the search box.
- [UI] **Homestead, shop, and guild hall storage get the same chips, sorts, and searches.**
- [Feature] **Store all shown.** Turn on a filter in your homestead or shop storage, say the **Materials** chip, and one tap puts every stack it shows into storage.
- [Feature] **Lock an item.** **Lock** in an item's menu puts a small padlock on it. A locked item cannot be dropped or sold to a merchant, and **Store all shown** leaves it in your pack. You can still trade it, store it by hand, and use it. **Unlock** is in the same menu.
- [UI] **New things glow in your pack** until you point at them or tap them, so a find never gets lost in a full bag.
- [UI] **What your pack is worth, and how much its food heals.** Both sit at the foot of the Sort drawer, and in the Sort button's hover text.
- [UI] **A tidier item menu**, with the item's picture, how many you carry, and what they are worth at the top.

## 🌾 The Homestead

- [Fix] **Gather All picks up pens it skipped.** Equip your feed pail partway through and the cows join the round.
- [UI] **The farm shows the scythe beside the hoe**, each with what it is for. The scythe names the crops it cuts, such as **Wild Grain, Barley, and Flax**, and a ready field of one of them says when a scythe would bring in more.
- [Content] **"Storage", not "store."** Larder Ward, Sending, and the storage panel now say storage, so a store is always a shop.
- [Balance] **Provisions no longer stop tools from wearing.** A skill's provision briefly kept that skill's tools from wear; that is gone. Their other effects stay as they were.

## 📜 Quests

- [Feature] **Daily tasks you take on stay in your Quests menu.** Tell a tutor "I'll be back with them" and the task waits there, with your count, until you hand it in or the day ends.

## 💬 Chat, the Forum, and Profiles

- [Fix] **The emoji picker works on phones.** It opens across the chat box instead of squeezed into one column, and picking an emoji no longer pops up the keyboard.
- [UI] **Avatar frames sit on the edge of your picture**, half over it and half beyond, so nothing peeks out around them.
- [UI] **The forum's drop cap** is always a capital, lines up with the first two lines, and stays away from posts that open with a link.
- [UI] **"Report this player"** has moved to the bottom of a player's profile, out of the way of Whisper and Message.

---

## 🧰 Smaller Things

- [Fix] **A result you missed while the game was in the background now shows when you come back**, instead of the timer sitting at zero.
- [Feature] **The Manual's item list knows what you have given to a museum.** Logged in, everything you have given has a gold ring and a **Given** mark, and **Not yet given** lists only what is left, museum by museum.
- [Fix] **Islet finds count in the Records.** Artefacts, young animals, flowers, nests, chests dug up, and what washes up on the tideline were never written down as anyone's first. They are now, and the first in Talaran to find one is announced. Artefacts already found have been added, under whoever found each one first.
- [Fix] **The ferry's arrival no longer shows "+0 Wayfaring".** A passenger learns nothing of the sea; a boat of your own teaches you Wayfaring.
- [UI] **The museum's Patrons' Plaque is a brass plate in the museum's header**, no longer a tab you might take for an exhibit to fill.
- [UI] **One window, not two, when you come back idle.** If you were signed out for being idle while a bot check waited, the bot check says so, and answering it brings you back. No extra "Welcome back" to click first.
- [UI] **The bot check speaks from inside the world**: the hourglass stops until someone of flesh and blood answers.

---

*Thank you for playing, and for every post on the forum that turned into a fix here. Keep them coming.*
