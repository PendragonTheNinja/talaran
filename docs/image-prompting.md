# Image prompting: Nano Banana 3

*2026-12-10. Built from Google's "The ultimate Nano Banana 3 prompting guide" (Google Cloud blog, 2026-12-09:
https://cloud.google.com/blog/products/ai-machine-learning/ultimate-prompting-guide-for-nano-banana).
Part 1 is about the model and fits any game; copy it into another repo as it stands. Part 2 is Talaran's house
style. `docs/art-list.md` lists what art is still wanted; this file is how to ask for it.*

**How to use it with Claude:** say what the picture is for ("a work picture for Hatch trees", "an item icon for
the Serph Pickaxe", "fix the shadow on this cutout"). Claude reads this file, picks the asset kind in Part 2,
builds the prompt in Nathan's five beats (Part 2) using Part 1's rules, and hands back:

1. the prompt, ready to paste;
2. the settings to choose in the tool (aspect ratio, size, thinking level, transparent output);
3. the follow-up edit prompts most likely to be needed.

---

## Part 1: How Nano Banana 3 wants to be asked

### What it can do (per the guide)

- **In:** text, several reference images (PNG, JPEG, WEBP, HEIC, HEIF), video (MP4, YouTube links), PDFs.
- **Out:** images, **transparent PNG cutouts** with real soft edges and shadows, multi-layer PNG stacks, and layered SVG with editable text.
- **Size:** made at 1K or 2K; upscaled to 2K, 4K, or 8K afterward. Upscaling needs no prompt and changes nothing generative.
- **Aspect ratios:** 14 presets (1:1, 4:5, 16:9, 9:16, 21:9, ultra-wide and tall banners) and custom ones such as 2:1.
- **Thinking level:** *minimal* for quick drafts, *medium* (the default) for most work, *high* for dense text, fine detail, complex layouts, and layers that must line up.
- **Every output carries SynthID and C2PA marks.** Not every tool exposes every feature: transparent output, layers, SVG, and thinking level depend on where the model is used. Check the tool before relying on one.

### The base formula

**Subject + Action + Location/context + Composition + Style/specs**, written as a scene in sentences, never a pile of keywords.

> A matte ceramic espresso cup trailing steam on a travertine counter, shot from a low angle, copy space on the right.

### The rules that matter most

1. **Say what you want, not what you don't.** "An empty cobblestone street", not "no cars". Keep negatives for clean exclusions ("no logos, no watermarks, no text") and removals ("remove the mug").
2. **Every edit ends with a keep clause.** "Keep the lighting, the camera angle, and the background unchanged. Change nothing else."
3. **Point at one thing.** By place ("the lamp on the left"), by reference number ("image 2"), or by a colored mark drawn on the picture ("circled in red").
4. **Switch the mode on in the tool AND say it in the prompt** (transparent background, layered SVG, upscale).
5. **Draft small, branch near the best, upscale last.** Work at 1K to 2K. Make variants one or two steps from the sharpest master, never from the end of a long chain, which softens. Upscale the approved one at the end.
6. **One change per turn** in a long session, each with its keep clause.
7. **Name every light source** ("lit only by the hearth; no ceiling lights") or the model adds its own.
8. **Exact colors are HEX values** (`#C86D49`), never "rust orange".
9. **Every word that should appear goes in quotes**, with its role ("the title 'Talaran' across the top"). Unquoted small text invites invented filler. Add "No other text."

### Realism: the photographer's brief

Name the camera, lens, film, and light, and the imperfect textures; then an avoid list.

> Shot on a medium-format 6x7 film camera, 105mm lens, warm 400-speed color negative film, natural window light. Visible pores, natural fabric weave, and creases. Avoid: airbrushed skin, HDR, CGI sheen, stock-photo posing.

Different moods from one subject: change only the light, surface, and film lines. Different framing of one approved subject: change only the focal length (24mm low and wide, 85mm close with shallow depth), keeping the rest.

### Formulas by job

| Job | Formula |
|---|---|
| **Edit by prompt** | Change + target + material and color (HEX) + keep clause |
| **Edit by sketch** | Annotated image + what each colored mark means + "remove all marks" + keep clause |
| **Edit by mask** | Base image + same-size mask + reference image + what fills the mask + keep clause. Mask the old object **and** its shadow and reflection, with a small margin. Base at 2K or less; upscale after. |
| **Transparent cutout** | Subject + "isolated on a transparent background" + border, margin, and edges + reconstruction or alignment rule |
| **Layers** | "Decompose this image" + clean inpainted background + every object named + "rebuild hidden parts" + "keep every layer at its exact original position and size". High thinking. Unnamed objects stay in the background. |
| **Layered SVG** | "Layered" + "editable text" + each quoted string with its role + named web fonts and HEX colors + "No other text" |
| **Brand or style lock** | Reference images labelled by role (subject, palette, props, place), each with what NOT to take from it |
| **Grounded infographic** | Source + what to pull + visual format. Check every date and figure. |

**Cutout details:** a floor or plinth in the prompt fights transparency, so say "no cast shadow" (add shadow later) or "a soft, semi-transparent contact shadow". Ask for "generous margin on all sides". Call out holes that must stay clear ("keep the space inside the handle transparent").

### When it goes wrong

| Problem | Fix |
|---|---|
| An edit changed what it shouldn't | Add or tighten the keep clause; still drifting, circle the area or use a mask |
| A shadow or ghost of the old object stays | Make the mask larger: past the outline, the shadow, and the reflection |
| A cutout or layer moved | Same aspect ratio as the original, "keep exact original position and size", high thinking |
| People look plastic or pasted in | Skin texture ("fine lines, pores, natural freckles, film grain"), vary pose and head angle, say how light falls on skin, hair, and eyes |
| Stray lights, logos, or lettering | Name every light; add "no logos, no extra text" |
| Detail goes soft over many edits | Go back to the sharpest master, branch from it, upscale last |

---

## Part 2: Talaran's house style

These are built from the prompts Nathan uses (2026-12-10), which supersede the older style lines in
`docs/art-list.md`. Every Talaran prompt has the same five beats, in this order:

1. **Medium and use:** "A [chunky / high-resolution / 16-bit] [medium] of [the subject], designed as / designed for [what it is] at [the size it is seen at]."
2. **The subject in full:** shape, pose, materials, and colors, concrete and specific ("dark warm-brown stitched leather", "vivid russet-red fox fur with snowy white tips").
3. **Rendering rules:** outline, shading, and palette, then a short "zero ..." list of exclusions (drop shadows, text, fine textures, glows). Exclusions are the one place negatives belong (Part 1).
4. **Framing:** "perfectly centered in a 1:1 square frame", plus how much of it the subject fills.
5. **Background:** a named solid color, by HEX.

### The background rule

The background is cut out afterward, so it is chosen to contrast with the subject:

- **Solid pure black (#000000)** for almost everything: items, creatures, UI icons, badges, pets. Gold, bronze, and bright enamel separate cleanly from it.
- **Solid plain white (#FFFFFF)** where the subject is dark or must have an empty middle: avatar frames (the center is cut away) and chat emoji drawn with a dark ink outline.

Nano Banana 3 can also give a **transparent PNG** directly (Part 1). Where the tool offers it, it is worth a try for a soft-edged subject such as fur; the solid background remains the dependable way.

### What every Talaran picture shares

Medieval fantasy; earthy, worn, used materials; warm metals; nothing glossy, neon, or modern. **No text in any picture** unless words are the point. **Nothing names what lies under the Rift** (CLAUDE.md §2 Talar): "the light", never "Tal" or "Aran". Files follow the game's own names: spaces become underscores, apostrophes are dropped (`Huntsman's Bow` is `Huntsmans_Bow.png`).

### By asset kind

| Kind | File | Size in game | Medium | Background |
|---|---|---|---|---|
| Item icon | `images/items/<Name>.png` | 128×128 | high-resolution photo-realistic render, sharp focused studio lighting, three-quarter view | black |
| Creature portrait | `images/bestiary/<Name>.png` | 128×128 (shown at most 104 px) | high-resolution photo-realistic render, full body snout to tail, an action stance, zero ground | black |
| UI icon | `images/ui/icons/<name>.png` | 128×128, read at 14 to 24 px | chunky bold painterly medieval icon, thick uniform dark ink outline, bold simplified highlights, one compact shape | black |
| Feat and pet badge | `images/badges/<key>.png` | read at 24 px | chunky 2D medieval cloisonné enamel, frameless bold silhouette filling the square, thick burnished-gold metallic outlines between flat color blocks | black |
| Pet sprite | `images/pets/<key>.png` | 32×32 frames | chunky authentic 16-bit retro RPG pixel art, limited 6-color flat palette, crisp pixel outline, strictly no anti-aliasing | black |
| Chat emoji | `images/emotes/<key>.png` | read at 20 px | simple bold game emoji, painterly medieval, thick uniform dark ink outline | white |
| Avatar frame | `images/frames/<key>.png` | 256×256 | photo-realistic, strict flat front orthographic view, border within the outer tenth, center empty | white |
| Work picture | `images/work/<Skill>/<Thing>.webp` | 16:9, 1600 px wide WebP | painterly semi-realistic scene, tools and materials in the lower third and at the sides, middle calm, no people | none (full scene) |

**Work pictures** are the one kind seen at full size, behind the scene's words (`lib/workPictures.ts`; CLAUDE.md §7). The game shades their edges and sets text in the middle, so a busy center is the one real failure. `<Thing>` is the node, habitat, ore, or fishing place. Make a tier 2 picture as an edit of its tier 1: "The same scene as image 1, now [the change]. Keep the camera angle, layout, and lighting unchanged."

**Pet sprite strips:** frames drift between images. Keep the best single frame and make the others by hand.

### Worked examples (Nathan's, as used)

**UI icon: Event Bell** (`alerts_bell.png`)
> A chunky, bold medieval UI button icon of a bronze handbell, painterly medieval game style, designed to read clearly as one compact shape at tiny display scale. A sturdy, heavily flared handbell made of metallic orange-gold bronze with a dark, worn wooden handle, angled slightly to show its metallic mouth with a tiny clapper just peeking from beneath the rim. Featuring rich, high-contrast glints on its flared edge and warm shadows. Thick, uniform dark ink outline, bold simplified metallic highlights, and zero intricate engravings, text, or drop shadows. Perfectly centered in a 1:1 square frame on a solid, pure black (#000000) background.

**Feat badge: The Mender, 50 invasions** (`the-mender.png`)
> A chunky 2D medieval cloisonné enamel UI icon of a torn sky swirl being stitched closed with gold thread, designed for crisp legibility at tiny 24px chat scale. A bold, frameless swirling vortex silhouette filling the square frame with no outer ring or border: thick curling bands of deep midnight-indigo and cosmic slate-blue enamel spiraling inward around a jagged diagonal void-black rift slashed cleanly across the center. Bridging across the dark tear are four oversized, chunky crisscross stitches of bright burnished gold metal thread pulling the edges of the swirl shut, with a short, bold gold sewing needle angled cleanly at the upper stitch. Crisp, thick antique-gold metallic enamel outlines separate each clean color block with subtle flat sheen and zero fine stars, wispy clouds, textures, drop shadows, or soft outer glows. Razor-sharp edges, perfectly centered in a 1:1 square frame isolated cleanly against a solid, pure black (#000000) background.

**Chat emoji: sleeping face**
> A simple, bold game emoji icon of a sleeping face with stylized sleep marks, painterly medieval style, designed to read clearly as one compact shape at 20 pixels tall. A peaceful round face painted in warm golden-ochre tones tilted gently to one side with serene closed downward-curved eyelids, soft rosy cheeks, and a tiny relaxed round mouth. Nestled tightly against the upper-right rim of the head are two chunky, hand-painted pale indigo-blue zigzag-shaped geometric sleep marks, one larger, one smaller, drawn purely as thick abstract three-segment crooked bolt shapes rather than typed font letters. Thick uniform dark ink outline around every element, bold clean brushwork, zero drop shadows, and no text, perfectly centered in a 1:1 square frame on a plain pure white background.

**Avatar frame: Holly** (`holly.png`)
> A high-resolution photo-realistic render of a festive Yuletide square picture frame border only, strict flat front orthographic view, designed as a 256×256 game UI avatar frame. The narrow square border stays tightly within the outer tenth of the image, formed as a dense, disciplined square wreath woven tightly from glossy dark forest-green serrated holly leaves punctuated evenly with compact clusters of bright scarlet-red holly berries tucked neatly along all four sides and corners. Grounded photo-realistic foliage texture kept strictly tidy along a clean square inner edge with no stray leaves or twigs intruding into the middle. The entire large square center and any outer margin are completely empty, solid plain white (#FFFFFF) with razor-sharp frame edges, zero drop shadows, zero wall background, and no text.

**Pet sprite and its badge: Stag Fawn** (`pets/stag-fawn.png`, `badges/pet-stag-fawn.png`)
> A chunky, authentic 16-bit retro RPG pixel-art sprite of a single stag fawn with tiny golden antler buds, designed for crisp legibility at 32×32 pixels. Full-body animal only standing gracefully in an alert three-quarter idle pose with zero props, ground, or background elements: a slender little deer with warm tawny-amber fur, three crisp cream-white spots along its back, pale cream belly and large alert ears, slender dark-hooved legs, and two tiny gleaming bright golden antler buds sprouting clearly from its crown. Built from crisp, chunky visible square pixels with a limited 6-color flat palette and a clean deep chestnut pixel outline, strictly no anti-aliasing, blur, painterly shading, or soft shadows, perfectly centered in a 1:1 square frame against a solid, pure black (#000000) background.

> A chunky 2D medieval cloisonné enamel UI icon of a stag fawn's head, designed for crisp legibility at tiny 24px chat scale. Frameless bold silhouette filling the square frame with no outer ring or border: a graceful forward-facing fawn head with large alert ears, rich warm tawny-amber enamel face, pale ivory-cream enamel muzzle, bright dark eyes, and two gleaming, prominent bright-gold enamel antler buds sprouting cleanly between its ears. Crisp, thick rich burnished-gold metallic enamel outlines separate each clean color block with subtle flat sheen and zero fine fur lines, textures, drop shadows, or soft glows. Razor-sharp edges, perfectly centered in a 1:1 square frame isolated cleanly against a solid, pure black (#000000) background.

**Item icon: Teumessian Boots** (`Teumessian_Boots.png`)
> A high-resolution photo-realistic render of a pair of Teumessian Boots, designed as a static inventory icon. Sleek, lightweight medieval travel boots crafted from supple, dark warm-brown stitched leather with slim flexible soles, narrow ankles, and simple brass-free leather side lacing built for speed. The folded upper cuffs and collars of both boots are richly trimmed with thick, plush, vivid russet-red fox fur accented with subtle snowy white tips catching the light. Presented paired and slightly overlapping in a three-quarter perspective, perfectly centered in a square frame against a solid, pure black background under sharp, focused studio lighting.

**Creature portrait: Crommyonian Sow** (`Crommyonian_Sow.png`)
> A high-resolution photo-realistic render of the mythical Crommyonian Sow, designed as a full-body square game bestiary portrait. The entire colossal, cart-sized wild feral sow is visible from scarred snout to trotter hooves in a low, furious charging stance with zero ground, dirt, or background elements. Its massive barrel body is covered in dense, coarse, bristling black hair and thick, crusty plates of dried dark grey mud along its flanks and belly, with a raised ridge of stiff dorsal bristles along its spine, wild bloodshot eyes, and huge, jagged, curved yellowed tusks thrusting viciously from its frothing jaws. Isolated and perfectly centered in a square frame against a solid, pure black background under sharp, focused studio lighting.

### Where Nano Banana 3 can help these further

- **Give the HEX of the background in every prompt** (two of the examples say "pure black" without it); the guide asks for exact colors by HEX.
- **Name the light for items and creatures** beyond "studio lighting" when a glint matters ("a single soft key light from the upper left, a thin rim light behind").
- **Sets stay consistent through a reference:** hand the newest approved piece of the same kind in as image 1 with "match the medium, outline weight, palette, and lighting of image 1; take nothing else from it."
- **Small icons:** a high thinking level helps a badge keep its outlines clean at 24 px.

### Checklist before handing a prompt over

1. The five beats are all there, in sentences, in order.
2. The size in game is named in the first sentence, so the model simplifies to match.
3. The background is the right one for the kind, with its HEX.
4. Every light source is named; "no text" unless words are wanted, and then every word is quoted.
5. Exclusions are a short "zero ..." list; everything else is said positively.
6. Any edit ends with a keep clause.
7. The file name and folder are given, by the game's naming rule.
