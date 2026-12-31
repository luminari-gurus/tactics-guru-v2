# The Sky Below

**An art direction plan for Tactics Guru** · 30 December 2026 · Proposal against `114a063d` · [Playable work and evidence](progress.md)

*The bridge you can barely see from the title screen is the ground beneath your boots in battle.*

**[Play the Forest Ruins study](https://9119454e.tactics-guru-v2.pages.dev/?scene=battle&sky=1)** · [Compare and review](review.md)

For the original concepts, open [the three visual studies](plates.html) locally, switch between Title, Exploration and Battle, then try Hide interface or Grayscale. In Exploration, Grid study reveals the structure under the drawing.

[Depth](#give-the-battlefield-a-world-underneath-it) · [Weather](#make-the-weather-touch-something) · [Animation](#motion-direction) · [Interface](#a-quieter-interface-with-a-signature-of-its-own) · [Colour](#colour-comes-from-material-and-purpose) · [Screens](#carry-the-idea-through-a-run) · [First playable study](#build-one-encounter-before-commissioning-a-world) · [Review](#decide-whether-it-is-better)

![Battle concept. Three heroes and three goblins meet on a rain-wet aqueduct. Far below the playable surface, the arches catch the sun and a gust lifts silver leaves out of the gorge.](aqueduct.png)

*Forest Ruins, after the shower.* [Art sources and prompts](art-notes.md) · [Current High Ground screens](../../qa/issue-962/overview.jpg)

## The first ten seconds

A leaf drops past the Ranger. It disappears over the near edge. A moment later it comes back up, silver side first.

That little reversal is the whole pitch. The player feels the drop without a camera dive. You can tell which side of the ruin catches the wind. You see the Ranger standing in light, a clear path across wet stone and three enemies on the far bank. The first legal order never waits for the weather.

Follow the leaf through the game. It hangs from the ivy in the title arch. On the map its pale underside marks the party. In battle its **single folded silhouette** sits beside the order you're considering. Once you commit, it folds shut. At a glance you should know where you are, whose turn it is and what you are about to do.

This is a proposal for illustration, layout, staging and motion. The paintings establish mood and composition. Tile shapes, hero placement, equipment, camera fit and combat outcomes must come from the game. The name belongs to this study. The game keeps its name and wordmark.

## What went wrong, and what earns a second life

[High Ground](../../visual-identity.md) made the controls look like pieces of the board. In the [menu](../../qa/issue-962/menu.jpg), a blunt staircase cuts through a delicately painted valley. In [battle](../../qa/issue-962/battle.jpg), the cliff is often deeper under a button than the ground feels under a hero. The pale green rail, bright orange selection and white buttons pull the eye away from the party.

Keep the exact HP, unmistakable focus, press feedback, explicit loss warnings, paired symbols and words, readable turn order and explicit confirmation. Give elevation back to the world. Retire stepped masks, chunky button sides, Jaro, the wallpaper grid, dotted dividers on every heading, segmented UI bricks and the multi-colour command key. A different palette on those same shapes would still read as retro.

### Three lessons from the supplied Final Fantasy Tactics stills

| Reference | What carries the picture | Our answer |
| --- | --- | --- |
| Title | One silhouette and a small place to make a choice. The image does most of the talking. | Stand inside the ivy arch. Frame the existing lettering in shadow and let the eye travel through the doorway to the tiny pennant on the bridge. |
| Travel | Geography remains visible while the map names one important place. | Draw only what the party knows in silverpoint and dry charcoal. Let the most recently seen patch of ground retain local colour. The player slowly makes the drawing. |
| Battle | A tower, a road, a strong drop, blue air in shadow and fine rain give a small area convincing scale. The units own the middle. | Look down through arches onto a second forest hundreds of feet below. Give the shadow, wet paving, spray and cloth a single changing sky. Keep the centre free for orders. |

Take scale, hierarchy and atmosphere from the references. Leave their characters, logo treatment, hand cursor, parchment geography, icon set and panel arrangements alone. Motion below is an original proposal based on the brief. Still images cannot establish timing.

**Where we can go further** — let a player recognise the same place at three scales, read the height advantage before opening the numbers, and recognise a particular spell by what it does to the air and material around it. Judge those claims in a playable encounter.

## Give the battlefield a world underneath it

Start with [Forest Ruins](../../../src/content/forestRuins.ts) in **Dungeon**. It already has the right ingredients. Treat the ruin as the remains of an aqueduct across the gorge in Dawn. A collapsed span explains why the fight stops at the ridge. Only the arched supports, spray and valley continue past it.

### One encounter, drawn from the actual cells

Use these zero-based landmarks as art review pins. [Dungeon's adaptation](../../../src/content/dungeonEncounters.ts) gives us a useful test that a flat concept painting cannot pass.

- **Left** — The Ranger starts at (2,8) on the raised path. At (1,8) the Fighter stands one level lower. Give the bank a torn turf lip, roots and one cast shadow that lands on the lower path. The two boots should explain the height difference even with the grid hidden for review.
- **Crown** — Nine high stones at x 4–6, y 3–5 form one broken platform. Run a long masonry joint across all three exposed faces. Give the single lower approach at (4,2) a worn tread. That step belongs to Dungeon. Painting it into the shared background would invent a route in the standalone map.
- **Near edge** — The water at (6–8,8) and (7,9) catches a broken reflection of the cloud gap. End reflections at the true bank. Spray below the lip is separate scenery. A player should never mistake it for another water tile.
- **Opposite bank** — Frame the archer on the second stone rise and the lower enemies against a quieter value. Use the actual roster for each mode. Replace the green ellipse trees with wind-pruned pine silhouettes, split trunks and an open branch line above the units. Test the gap behind the high ruin first.

### Build the shot from the bottom of the valley up

| Plane | Art direction | Behaviour when the player moves the camera |
| --- | --- | --- |
| Far air | A broad painted mass of pearl cloud, dim peaks and a glimpse of a distant arch. Leave room for the eye to rest. Eliminate the flat navy corners. | Overscan the viewport. Start with 5% of pan travel and almost no zoom. Extend the same paint beyond every legal camera limit. |
| Forest below | Two overlapping silhouette bands. Lose fine branches and saturation with distance. Let the bridge disappear into cloud and emerge once. | Start at 20% and 35% of travel. Keep a gap between tree crowns and the playing surface, including through holes. |
| Foundations | Large, uneven spans of warm limestone disappear off the bottom of the picture. A dark soffit, reflected cool light inside the arch and one wet seam do more for the drop than doubling every step. | Lock to the board transform. Anchor supports to exposed runs of solid perimeter cells. Draw behind the actual faces. Clip at voids, breaks and the top edge. No walkable-looking caps, pick surfaces or camera padding. |
| Playable relief | Keep distinct top, light face and shadow face. Add contact occlusion at a wall foot, soft directional cast shadows, stone courses across neighbours and grass bending over a lip. Carry one broad patch of sunlight over several materials. | Exact projection and painter order. Every ledge, foot, shadow, overlay and faded obstruction shares the cell's transform. Keep all legal edges visible. |
| Air and figures | A few streaks behind the trees, ripples **on** water, breath near a shoulder, a few large soft droplets outside the play area. The sharpest value changes belong to faces, feet and intent. | Mask foreground effects away from playable tops, silhouettes, text and controls. No weather layer above aim marks or the HUD. |

Paint **one light field**. Choose a direction in board space, e.g. from upper left in the forest. A cloud opening changes the distant cloud value first, then the reflected sky in the pool, then the exposed caps. Cooler bounce from the gorge lifts the bottom of a shadowed arch. A dry wall stays matte. Wet stones pick up a short pale edge on the lit side only. A cloud shadow can cross a whole bank. A tile must never blink independently.

On high ground, show *more of the vertical face that already exists*. Use contrast, overlap and the drop beneath the front edge for scale. If every cell becomes a tall pillar, the illusion falls apart and picking gets worse. Bake or render orthographic 3D studies of arches, stairs and props as depth-separated art if that gives cleaner joints and shadows. Keep the playable camera fixed to the existing isometric view for the first pass.

## Make the weather touch something

**Forest Ruins, the tail of a shower.** For the first playable test, pin these three lighting states to a review clock. Values are mixing targets for painted light and air. Preserve the local colour of skin, cloth, hazards and marks throughout.

| Beat | Sky seen through the arch | Shadowed masonry | What moves |
| --- | --- | --- | --- |
| Rain, 0–8 s | Rain grey `#A2AAA5` | Wet umber `#4A4440` | Fine slanted rain vanishes behind cornices. One drip falls from the lip. Rings spread in exposed water, never under shelter. |
| Break, 8–14 s | Pearl `#D6D0C5` | Reflected stone `#696157` | Wind turns the pennant first. Near pine tips follow. The cloud seam opens, spray curls back through an arch and two or three leaves turn silver. |
| Afterlight, 14–28 s | Pale apricot `#EACDAA` | Drying clay `#756350` | A strip of sun crosses the upper courses. Wet seams remain dark after the grass warms. Let the frame go almost still. |

These beats are independent of decisions. Vary the quiet interval between gusts so the player cannot count down to a turn. When targeting, suppress near particles immediately and hold the current light gently. During an impact, spend the strongest motion on the action. Ease back to the atmosphere after feedback. If the opening is skipped or weather disabled, the composed still must carry the same depth.

### Give every region its own physics

[All eleven Dungeon biomes](../../../src/map/biomes.ts) get a horizon, a material response and a distinct rhythm. Start with Forest and the dry counterexample of Desert. An artist should be able to identify either in grayscale with the characters removed.

| Region | Beyond the edge | A small event worth waiting for |
| --- | --- | --- |
| Forest | The bridge and deep cloud forest | Runoff breaks upward into silver-backed leaves. |
| Grassland | Long fields folding into chalk ravines | One travelling crease crosses the grass, pauses at stone and reappears on the far side. |
| Desert | Wind-carved pale shelves, a dusty red distance | A skim of sand briefly fills a lee-side groove. Heat bends the far ridge only. |
| Wetlands | The sky reflected below dark reed islands | A drop rolls off a bending reed. The widening rings briefly cut the reflected sky into ribbons. |
| Underdeep Caverns | A shaft of daylight falls past galleries of dark stone | A falling drop catches the light at two depths, then disappears. Crystals bend the light onto the adjacent face. |
| Quarry | Cut benches, distant rigging and suspended dust | A cable shadow crosses tool marks. A chip falls the full height of a cut. Spike teeth stay sharp and still. |
| Graveyard | Dark yews at different depths in ground mist | A cypress shakes water from its tips onto one carving. Keep the mist below the feet. |
| Ember Wastes | Soot layers seen against a pale mineral sky | Ash rises at a fissure and sinks on its cold side. Distinguish blocked lava from hazardous, traversable flow by the actual terrain record. |
| Winter Tundra | A blue-grey glacier beneath white lee slopes | A soft cornice sheds powder. Snow takes a diffuse shadow, ice a narrow reflected edge. |
| Storm Coast | Dark sea stacks visible between swell crests | A wave hits far below. A breath later, spindrift blows *up* the wall. |
| Shattered Citadel | Vaults beneath the floor and the reverse of the title arch | A torn hanging interrupts a window beam. Its shadow crosses a chipped crest. |

Let each region keep its colours. The signature is how **light reveals height**. Repeating a leaf storm, teal shadow tint or arch in every region would erase the geography.

### Motion direction

Use weight, anticipation and a clean rest. Keep unselected characters planted. Commission contact, wind-up and recovery poses with the existing [silhouettes and foot anchors](../../art/unit-art-guide.md). Introduce the Ranger first. Keep a single-frame fallback. Never stretch a still portrait to fake breathing.

| Moment | Choreography |
| --- | --- |
| Point, focus, press | Show focus on the input frame. Let the two halves of the leaf turn over in 90–120 ms. Press darkens the contact line. The hit area never moves. |
| Walk and climb | Plant a boot on contact, let the trailing cloth catch up, shorten the shadow under a climb. Use the existing 70 ms per step. Combine a run of steps into one stride rhythm. Stop squarely on the destination. |
| High Shot | From 0 to 18% draw the bow and pull the scarf taut. From 18 to 45% a pale fletching cuts the rain. At 45% show the accepted result. The string rebounds and a struck surface sheds a fleck of its own material. A miss carries through into empty air. Rest by 100%. |
| Guarded Strike | Weight settles behind the front knee. A short blade reflection crosses the target, then the shield sets. Leave the actual Guarded badge in place only if granted. |
| Magic Missile | Draw a tight bead of compressed light at the staff. Show it in a nearby wet face a beat before impact. Collapse to a pinpoint on a block. Keep the actual damage or block text. |
| Turn handoff | The next portrait comes to rest in the actor position. Move the visual emphasis once, with stable scroll and focus. Skip the travel if the player has already acted. |
| Discovery, reward, defeat | Freshly seen land takes colour from the lantern. At victory resolve one last drop into a ring behind the reward. At defeat let the bright sky leave the arch. Show the result, recovery and next action immediately. Respect cutscene settings and skip. |

Map these beats onto [existing presentation timing](../../../src/phaser/combatPace.ts) and [accepted events](../../../src/phaser/abilityPresentation.ts). High Shot is 560 ms at Normal, with contact at 252 ms. Fast halves both values. Preserve each action's own holds, including Scorching Ray. Use a short pose hold within that budget for a critical. No global pause, repeated shake, white screen or extra wait for confetti. Idle life belongs to a cloth edge or light on metal. Retire the whole-body bob when its replacement is readable.

**Reduced motion** uses a settled sky, still foliage, instant poses and the existing stationary result timing. No pan drift, pulses, parallax, flash or travelling UI. Honour live preference changes. Offer a separate atmosphere setting so someone can keep action animation with a still field. Pause offscreen and behind blocking dialogs, discard elapsed time on return and release emitters, listeners and masks on scene change.

## A quieter interface with a signature of its own

![A landscape study expands the game's existing Dawn composition to create a shaded left alcove. The bridge catches the sun in the middle distance.](doorway.png)

### Put one decision in the light

Draw the **folded leaf** once. Cut a long shallow curve and a shorter return out of the same almond shape. Leave an open slit like a vein. At 18 px, it should read from the silhouette. Use the pale face and darker reverse to show the turn. It points at one choice. On the field the actor gets a broken outline, so the leaf never has to point at two things at once. Ambient leaves turn softly outside the board and cannot look like selectable marks.

Keep the [wordmark](../../../public/menu/title.webp). Its gold belongs to that object and to actual metal in the painting. For names, principal orders and titles, use a book serif with broad, open counters, mixed case and a confident italic reserved for short narrative lines. Start with Georgia in the studies. Test a self-hosted Alegreya cut against it with the real wordmark and portraits before adding a font. For rules, stats and controls test a humanist sans with tabular figures, using Segoe UI/system in the study. Test Source Sans 3 for consistent metrics across platforms. Keep local fallbacks and verify licensing and glyph coverage before shipping any new font.

Try 28–36 px names, 20–24 px principal commands, 16–18 px body and 14 px secondary text at desktop size. Keep numerals aligned and use a clear minus sign. Test “Goblin Snarehand”, “Remove primary save”, “1 / 11”, “−12”, “0 / 8” and the longest real feat explanations at 200%. Reflow before truncating. Use native buttons, a full-row hit box and one fine baseline. Leave visible space between groups. The illustration can have rough edges. The text surface must be steady.

### Colour comes from material and purpose

**Default to two values and one decision.** Put oyster lettering on a strip of dark, warm cloth, or write in the same dark ink on a pale slip. Silver catches the chosen edge. Use the reverse of the same material for a focused review. Let wood, moss, cold sky, banners and skin carry the colour of the scene. A button has no colour category just because it casts a spell.

| Proposed pair | Use | Contrast on these opaque fills |
| --- | --- | ---: |
| Oyster `#F5EFDF` on ink `#271F22` | Main text, or reversed for a reading surface | 14.02∶1 |
| Silver `#C3CBC2` on ink | Secondary copy and the folded edge | 9.68∶1 |
| Ash `#ABA19C` on ink | Unavailable action plus its reason | 6.37∶1 |
| Iron oxide `#8B3726` on oyster | Danger, errors and the explicit permanent-loss warning | 6.85∶1 |
| Cut clay `#F4A58B` on ink | Same warning on dark, paired with a cut or X | 8.12∶1 |
| Lichen `#ABB28B` on ink | HP fill with length and numerals | 7.26∶1 |

These are proposed pairs measured from sRGB values. They say nothing about text over clouds. Keep an opaque reading core with feathering outside the type. On mixed terrain draw a dark keyline and a light inner mark together. Test composited **worst frames** over snow, shadow, water, lava and a sunbreak. Keep at least 4.5∶1 for text and 3∶1 for essential marks and focus. Give keyboard focus a two-sided ring separate from selection. Keep system colours and native outlines under forced colours.

### Prevent another palette relapse

The [CSS palette](../../../src/ui/theme/tokens.css) is only half of it. [BoardRenderer](../../../src/phaser/BoardRenderer.ts) supplies turquoise movement, lavender reach, candy-pink targets and bright side rings itself. [HP arcs](../../../src/phaser/healthBar.ts), spell effects, [the initial canvas](../../../src/phaser/start.ts), map keys, HUD captions and copy that literally says “Purple dots” need the same review.

1. Make one small set of **semantic** swatches feed both CSS variables and Phaser integers. Pair it with a table of symbols and the corresponding text legend. Scope neutral frames separately from authored materials. Inventory static styles, dynamic fills, inline SVG, shadows, focus, disabled and loading/error states. Migrate each legend with its marks.
2. Ban new hardcoded signal colours in shared UI and combat overlays outside that source. Remove full-area navy, pale pea-green slabs, orange selection blocks, cyan/purple/pink range washes, glowing gradient controls and colour-coded command borders. A blue cloak, a forest in spring or firelight on steel is fine. Give each exception a material and a reason.
3. Extend [contrast tests](../../../tests/unit/visualIdentity.test.ts) with CSS/renderer parity, dark/light states, missing-asset fallbacks and grayscale review. Look at the assembled screen with portraits and terrain. If the empty rail is the first thing you see at thumbnail size, send it back.

### A readable battle without the rainbow

| Player question | Mark on the board | Text or second cue |
| --- | --- | --- |
| Who acts? Who is hostile? | Open corners around the active tile. Shallow curve for a friend, pointed chevron for an enemy. | One numbered actor portrait. Round portraits for allies, square portraits with a cut under enemies. Keep names and side labels available. |
| Where can I move? | Short paired edge ticks at reachable tops. Press a continuous pale stroke through the chosen path. | Exact cost, destination, height and restriction from movement preview. |
| What if I stood there? | Hollow origin ring. Two small dots for reach and a plus on a legal hypothetical target. | Name the hypothetical origin. Keep the real actor in place. Retain keyboard and prepared touch previews. |
| Can I hit this unit? | Check or X on the front lip. A second inner edge selects one target. | Target, chance, damage, height effect when applicable, invalid reason and explicit review. |
| What could hurt me? | Warning triangle at the threatened hero. Keep distinct bounded patterns for spikes, fire, ice, cloud and area effects. | Keep the danger summary, ally risk, affected cells and status names. Cosmetic mist never fills an active Solid Fog shape. |
| How much life remains? | A short proportional arc with a dark track under the feet. Retain threshold cues with ticks and a low-HP break. | HP and max in the actor view. Keep separate Guarded, Snared and other state badges. |

Resolve collisions in favour of the current target, then persistent hazards and status, then planning. Put obscured facts in the same accessible preview. Clear stale marks on cancel, modal entry, handoff or replacement. No signal can depend on an animated sparkle, hover alone or changing the hue.

## Carry the idea through a run

### Title and return

Landscape uses one uninterrupted painting. Keep the castle and distant bridge in the brighter right two thirds. Nest the actual title and four left-aligned choices in the shade. Secondary routes read as smaller links along the floor of the arch. In portrait, retain the [original vertical Dawn](../../../public/menu/dawn.webp) with the castle above the fold and the title and choices in the dark valley. Preserve all [entry and recovery states](../../main-menu.md), including an unavailable Continue, readable HTML fallback and save replacement review.

Try a single match cut. The line of light below Continue aligns with the first stroke of the drawn map. A fresh load can start directly on the destination with the stroke already there. Never hold input, start Phaser at the menu or change navigation to sell the idea.

### Exploration

![Exploration concept. The party's small pool of light breathes colour into a map drawn in silver on charcoal. A bridge can still be seen in the places left behind.](silverpoint.png)

The travel reference's most useful idea is that **a map can be a beautiful possession**. Our map starts nearly empty. Imagine someone taking a rubbing of the land with a silver stylus. Fixed ivy and winged seeds occupy the margins. The cells reveal a drawing as the party walks.

- **Here** — A steady lantern restores the colour of damp moss and chalk to the visible footprint. Shape a bank or tree group across neighbouring cells only when both are visible. Keep impassable faces distinct. The folded leaf sits above the player cell.
- **Remembered** — Distant ground dries to fine, directional hatching. Keep known stairs and cleared sites according to the current marker priorities. Never bake a living enemy, route hint or unexplored connection into the illustration.
- **Unknown** — Leave the charcoal untouched. A scouted trap or cache may already have a permitted mark here. Show just that mark, without leaking terrain. Changing art styles, reloading and going back upstairs must disclose exactly the same information.
- **Contact** — A fine leader names the focused encounter in the nearest clear margin. Keep its kind, direction, danger and step confirmation. When space runs out, put the same copy next to the directional controls. No dependence on hover.

Use the [map's actual cell and marker logic](../../../src/ui/dungeonMap.ts), [sight rules](../../dungeon-exploration-visibility.md) and [coordinate-stable patches](../../../src/ui/dungeonFloorTreatment.ts). Build modular edge, corner and wall engravings, clipped to known cells, with denser marks at walls. The study is enlarged for inspection. At real floor scale drop internal detail before losing a boundary, trap or stair. Keep Simple and Legacy 8-bit preferences and deterministic failure handling. The separate [map inspection prototype](../../overworld-map.md) remains a diagnostic surface. This design adds no travel graph.

### Battle composition

- **Desktop** — Keep about four fifths of the picture clear of persistent controls. Follow the layout proposed in [#1043](https://github.com/luminari-gurus/tactics-guru-v2/issues/1043) for fine-pointer landscape at 760 × 501 and above. Actor 1 occupies the upper left once with portrait, stats, health, effects and move/action budgets. Run living portraits from 2 downwards, retain the round seam, names on focus and hover, assistive labels and independently scrollable overflow. Leave the Rail or Radial dock to orders. Coordinate with that issue separately. Its layout can land independently of this skin.
- **Radial** — Leave north Attack, east Special, south Inspect and west Move. Use a thin cut in the selected sector and one lit label. Preserve aim thresholds, hub cancellation, hold, tap, submenus and Plan move. The pointer must still land where the finger expects.
- **Portrait and short touch landscape** — Keep the current compact queue and actor treatment in the available dock, with contextual commands within thumb reach. Keep the phone centre open. Trade distant scenery and secondary descriptions for room before shrinking units, clipping the preview or covering corner cells. Respect safe areas, 48 px menu targets and at least 44 px touch targets for actions. Keep the expanded details reachable.
- **Targeting** — Put the target's name and actual preview directly above Review and Cancel, distinct from the actor. Reserve space through hover changes. No moving the camera under a pointer. Preserve keyboard selection, pan/zoom, overlap cycling, long-press cancel, explicit confirmation, focus return and accessible result history.

### The rest of the interface

| Surface | What changes | What stays obvious |
| --- | --- | --- |
| Party, equipment, feats, lessons and bestiary | Give one portrait the weight of a book illustration. Align names and measurements on one quiet surface. Use two aligned columns only for a real comparison. | Slot, owner, requirements, equipped state, durability, learned effect, costs and full descriptions. |
| Items, loot, rewards and results | Place a single illustration or inventory silhouette beside the actual decision. Fold away secondary details under a labelled control. Use negative space between choices. | What changes, what is lost, capacity, decline, skip and return. Victory art yields to the first useful action. |
| Dialogs, saves, failure and recovery | A pale, opaque slip over a darkened world. Destructive commands receive a cut triangle and a verb naming the loss. | Safe default, explicit warning before replacement, Escape, focus trap, restore and recovery paths. |
| Settings, records, accounts, standings and combat log | A quiet ruled page, tabular numerals, restrained emphasis on the selected row. Put the character into the page edges and headings. | Sort order, filters, long names, active tab, sign-in state, pending, empty, offline and error states. |

Test these **without illustrations** as well. Drop artwork on failure and keep the same order, contrast and usable interactions. Never fall back to a different theme.

## Build one encounter before commissioning a world

**First prototype** — make Forest Ruins playable in this style and produce a dry Desert still. Compare both with the existing game at identical scale. Keep the new presentation opt-in for review until the tactical and art questions below are answered.

**Where the studies take liberties** — the battle picture simplifies the nine-stone crown, positions figures for composition and hides the pennant under the desktop actor view. Transfer the crown from actual geometry, keep the updraft visible beyond the queue and test the pennant in the far gap above the ruins. The illustrated map shows more detail than will fit on many phones. Judge the real cell size before commissioning the rest. The studies are desktop stills. The touch layouts and motion described here still need a playable test.

### How to make the depth real

1. **Start with the existing Phaser 4 camera.** [Projection](../../../src/geometry/iso.ts) uses 80 × 40 diamonds, 24 px per level and a 12 px base before scale. Preserve the top centres, the exact pickable faces, the 16 px fit margin and [overlap rules](../../../src/geometry/picking.ts). Extend beneath the visible base with non-interactive supports. Keep the [rotation decision](../issue-178-board-rotation-plan.md) intact.
2. **Separate scenery from rules.** Feed [board presentation](../../../src/geometry/boardPresentation.ts) and [the renderer](../../../src/phaser/BoardRenderer.ts) a small visual description keyed by the resolved map or biome. Derive edge runs, joint placement and shelter masks once. Never sample the combat, encounter or generation random streams. No weather in saves, commands, replay, ranked verification, hit chance or sight. A separate repeatable visual seed and a freezeable local clock make identical shots reviewable.
3. **Keep the depth order honest.** Share camera transforms with anything touching a tile. Draw ambient planes behind groups, surface light below marks, occupants in the existing order and sparse foreground outside protected areas. Include new props and shadows in the same fade decisions as their owners. Recheck [canopy bounds](../../../src/geometry/canopy.ts), the effective opacity of layered occluders, hidden high tiles, voids, moving feet and off-centre zoom. Derive layout reservations from actual DOM bounds. Never fit to the decorative valley.
4. **Test the ceiling before switching renderers.** Use a small orthographic 3D blockout of the same cells as a comparison for mass, light direction and cast shadows. If the layered version loses depth when zoomed or repeatedly breaks at irregular edges, try one true mesh scene alongside it. Compare the same pointer locations, sprite anchors, phone fit, lighting, asset cost and frame times. Switch only with a visible win and equivalent input, lifecycle and fallback behaviour. A renderer change is a separate decision.
5. **Make the art replaceable.** For the first scene commission a sky, two distant forest bands, an arch with two ends and a broken span, a wet/dry stone set with edge masks, three pine silhouettes, a cloth and spray sequence and the Ranger poses. Keep painted highlights out of tiling materials when they would fight the moving light. Record source, rights, dimensions, pivots, masks, hashes and exports following [the media rules](../../media-gen/README.md). Load only the current region. Keep the full paintings here in docs.
6. **Budget the still before the storm.** Use shared textures, pooled particles and a bounded number of layer draws. Avoid per-tile work every frame, screen-wide live blur and separate animation loops. The full version has light, parallax, masks and sparse near weather. If pressured, drop near weather, then extra parallax, then use the precomposed sky and still shadows. A failed layer decode or Canvas fallback must leave every unit and action legible.

### Small reviewable increments

| Order | Deliverable | Evidence before expanding |
| --- | --- | --- |
| 1 | Capture today's Forest Ruins and Desert with fixed inputs. Try a still sky, structural arches and contact shadows on one forest board. | Same crop with and without HUD, close and fitted views, all corners selectable. Check that the raised path and crown read without numbers. |
| 2 | Introduce the decision colours and marks in the study, including hero, queue, Rail, Radial, legends and feedback. | One real move, a legal High Shot, a blocked preview and cancel. Read each in grayscale. Review the new hierarchy beside the current build. |
| 3 | Add one shower, changing light and Ranger poses in separate small changes. | Record the ten-second opening and a whole turn at Normal, Fast and reduced motion. Compare dry Desert to catch effects that only work against green. **Pause expansion for player review here.** |
| 4 | Carry the chosen direction into title and recovery, then exploration, then the reading surfaces in separate PRs. | Start, resume, discover, scout, enter a battle, take a reward and return. Include dialogs, long names, account states and a failed art load. |
| 5 | Add region families and ability families in bounded batches. Update [DESIGN](../../DESIGN.md) and [visual identity](../../visual-identity.md) when the chosen work ships. | Each region has a distinct still and one response. Review generated extremes and a complete Dungeon floor. Retain before/after shots and any failures. |

Keep PRs independently reversible. Track implementation and remaining acceptance in GitHub Issues. If a region fails, fall back to its still without changing a saved run. If the interface fails, keep the successful scene work separable.

### Decide whether it is better

- **Recognition** — Withhold the name and pitch. Show the doorway, the drawn map and the battle out of order among alternatives. Ask which belong together and where the fight takes place. Listen for the bridge, air, height, light or the turning leaf. If people only recognise a familiar genre or a brown menu, redraw the signature.
- **Readability** — Counterbalance current and proposed captures from the same encounter. After five seconds ask who acts, who follows, which figure stands higher and what the focused order does. Then hand over control and have players find a legal tile, identify a blocked shot, preview a threat and cancel. Log time, errors and any false paths created by scenery.
- **Preference** — Recruit a small mixed group including people who disliked High Ground. Ask separately which looks more cohesive with the portraits, which feels deeper, and which they would play for an hour. As a proposed first review threshold, aim for at least four of five choosing the new presentation on cohesion and depth, with no worse median task time or error count. Record dissent and repeat after changes. Five opinions guide iteration. They cannot prove superiority to another game.
- **Acceptance** — On desktop check 1280 × 800, 1280 × 720 and 1280 × 580, including the long queue and long statuses. Exercise both control styles, 200% text, keyboard, touch portrait and short landscape, resize, reload, reduced motion, mid-effect interruption and missing art. Verify identical commands, final state and replay with atmosphere on and off. Reject a build for a hidden legal target, misleading effect, blocked touch, invisible focus or information leak.
- **Performance** — Measure a production build against the [existing limits](../../../scripts/measure-fit-evaluate.ts). Cold usable ≤ 2,500 ms, transferred code ≤ 400,000 bytes, cold assets ≤ 1,500,000 bytes, initial and final idle median ≤ 16.7 ms and p95 ≤ 20 ms, pan/zoom/move p95 ≤ 33.4 ms. Investigate repeated loads over 1,000 ms as warnings. Measure a storm during a turn as well as idle. Report both the starting cost and the change.
- **Proof** — Follow the [verification policy](../../verification-policy.md) and [risk gate](../../pr-risk-gate.md) on each increment. Map shared consumers across Dungeon, standalone and run. Use affected units and full legal Dungeon browser journeys on the relevant Chromium and WebKit profiles. Playwright device emulation is sufficient. Bind captures to the build, map, input sequence, camera, visual clock and settings.

The test worth keeping is the quietest one. Turn off the rain, remove the interface and shrink the image. The Ranger should still be standing on a bridge above a very long fall.
