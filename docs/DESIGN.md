# Tactics Guru visual design

The Sky Below follows one idea through ordinary play. The distant bridge at
the title becomes the playable ground at Forest Ruins. A fold of silver marks
the next choice. The same light reaches the ground under the party as it walks.

[Visual identity](visual-identity.md) sets the shared rules. The
[direction](ongoing-projects/the-sky-below/README.md) explains why they fit
this world. [Implementation evidence](ongoing-projects/the-sky-below/progress.md)
distinguishes tested revisions, review branches and delivery to players.

## Quick answer: how should the title look?

Use the [original wordmark](../public/menu/title.webp) in the shade. Let
the painting carry the scale of the world. Group four actions on one edge.
Leave the road and castle visible. The [menu guide](main-menu.md) covers the
native controls, recovery states and image fallback.

## How to use the documents

This guide owns shared visual defaults. Specialist documents own the art,
geometry, interaction and content contracts. Keep the
[accepted battle hierarchy](ongoing-projects/issue-108-battle-controls-design/design.md)
and the current [responsive shell](../src/style.css). Keep saved runs usable
when a picture fails, when the user changes controls and when motion is reduced.
Treat the lettering studies below as source history.

## Reference study

These three files are preserved unchanged under `docs/art/design-references/` so
the guidance remains usable without this chat. All are 2172×724 PNGs with alpha
transparency. Dark surroundings in an image viewer are not a prescribed black
title-screen background. They show lettering and ornaments, not complete screens.
The exact fonts and production process cannot be established from these images.

### Concept 1: ceremonial lettering and compass

![Rough concept 1: ornate gold Tactics Guru lettering with a compass above and flourishes at the sides](art/design-references/title-concept-01.png)

Keep the engraved gold/ivory material, strong dark silhouette, prominent initial
letters and navigation motif. The compass suggests journeys and tactical direction.
Reserve this density of flourishes for spacious title or promotional compositions.
Thin points, many bevels and side ornaments will compete with letters at small sizes.
The compass is an identity motif, not a promise of an in-game navigation feature.

### Concept 2: softer lettering and a single underline

![Rough concept 2: softer mixed-case Tactics Guru lettering with ivory faces, gold edges and a star-centered underline](art/design-references/title-concept-02.png)

Keep the broad light letter faces, softer curves and simple underline with one star.
This is useful material and warmth guidance. Its mixed-case treatment is an alternate
concept, not a second font to mix into the same wordmark. Avoid reproducing its long
underline when it would force a mobile title to shrink.

### Concept 3: restrained capitals and a separator

![Rough concept 3: clean capital Tactics Guru lettering with gold edges and one star between the words](art/design-references/title-concept-03.png)

Use this as the **default structural direction**: strong serif capitals, generous
letter interiors, warm faces, narrow gold edges and one optional star separator.
It is the clearest starting point for a simplified or stacked title. Borrow warmth
from concept 2 and use concept 1's compass only where there is enough space. This
selection defines a design brief; none of these rough PNGs is a finished logo.

### Source record

Supplied with this design request on 2026-10-17; original attachment names were
`image-1.png`, `image-2.png` and `image-3.png`. Copies retain the original bytes;
no crop, recoloring, resampling or background removal was performed. Original font,
tool, prompt and licensing provenance were not supplied; do not invent them or
treat reference retention as approval to ship the images.

- Concept 1: 1,205,958 bytes; SHA-256 `1999b3672cc2fa7001b1479a50c0a0dd78b601175eb694ad060f1abf9f630688`.
- Concept 2: 1,304,848 bytes; SHA-256 `e1354e99f841fc585591e04f3883d66b8e8d2a6d96c7328c58b9b424d4095297`.
- Concept 3: 980,249 bytes; SHA-256 `1afa0eccefe817b3843323d2c7ec75857a7578af0fd7762abac98a9bcb5fdd93`.

## Visual character

The strongest contrast belongs to a decision, a face or a piece of clear sky.
Anchor each person with contact shadow. Pools catch light before the stone.
Materials change with the location. Keep decorative details out of the type.
At a glance the board must answer who acts, where they can stand and what
they risk. [Compare the regional boards](ongoing-projects/the-sky-below/evidence/replacement/regions-final.webp).

## Typography

Use Georgia and locally available serif fallbacks for headings, next actions
and the queue. Use Segoe UI and system sans-serif for rules, buttons, small
statistics and reasons. Use tabular figures for comparisons. Keep body text
wrappable. At 200% text let dialogs scroll as a whole when the inner list
would become too short. Use native control labels and visible keyboard focus.

## Color and materials

### Shared interface palette

Use [tokens.css](../src/ui/theme/tokens.css). Ink and warm cloth underlie
oyster text, silver secondary copy and ash unavailable actions. Mark selection
with a folded leaf or light face. A clay edge and a precise verb identify a
permanent loss. Use the [shared controls](../src/ui/theme/controls.css) and
[reading surfaces](../src/ui/theme/terrain.css) across routes. The
[contrast tests](../tests/unit/visualIdentity.test.ts) compare actual values
including the actor strip over a white tile.

### Title material palette

Keep metallic highlights within the lettering and the painted heraldry.
A view with no artwork must still show a readable game name and all routes.

### World and tactical colors

Use the [projected pigments](../src/phaser/skySignals.ts) and
[cue guide](target-preview-overlays.md#current-cue-guide). Keep the right check
or cross separate from the left threat triangle. The rear zigzag marks
damaging terrain. A flat or pointed foot mark communicates side. An actor
has corner strokes and a portrait. A health arc shows remaining proportion
and uses lichen, oyster at half or lower and clay at a quarter or lower.

On the [exploration map](dungeon-exploration-visibility.md#floor-appearance),
show terrain only where the party has discovered it. Use scouted glyphs
without exposing hidden ground. Retain the player's independent tile-art
preference. In battle, height, walkability, area targeting, hazard costs,
occlusion and the order of turns come from the actual map and command.
Air moves only when allowed. Distant decoration never affects fit or picking.

## Logo construction and variants

The name is **Tactics Guru**. Preserve the transparent 3:1 master proportions
and optical spacing. Keep the name as text while the image is unavailable.
Use an empty alternative for a decorative backdrop. The star between the
two words carries no command or special meaning.

## Title-screen composition

Use [the doorway](../public/menu/doorway.webp) in landscape and
[Dawn](../public/menu/dawn.webp) in portrait. Select one background using
the browser's picture source. Keep the logo and actions clear of the focal
castle, leave secondary routes within reach, and let short viewports scroll.
Use the real wordmark above the first enabled choice. Keep the independent
disabled, recovery, new-game confirmation and continuation states visible.
The game engine loads after entering play.

## Interface and screen family

Use a 4px spacing base, normally 8px within groups, 12–16px between related blocks and
24–32px between major sections. Use thin visible boundaries and restrained 2px corners on controls. Keep decoration at headings and edges. Existing battle
geometry has more specific constraints and takes precedence over these general defaults.

- **Battle:** preserve actor → HP/status/budgets → actions → target/preview →
  Review/Cancel. Party inspection does not change the actor. Follow the accepted
  right rail/portrait dock, scrolling regions and drawable-board bounds; decorative
  headings yield space before actions or the battlefield. The title-screen logo
  should not consume the battle's information budget.
- **Run preparation, rewards and inventory:** reuse the same headings, panel surfaces
  and control roles. Show carried HP, item effect, ownership/equipment and the next
  action clearly. A reward choice needs a readable name, effect and selected state;
  decoration must not imply rarity, healing, revival or other rules absent from the
  [item](run-items.md) and [run](run-contract.md) contracts.
- **Overworld:** preserve a matching walkable/blocked legend, biome motifs, current
  art selection and honest fallback feedback. The map prototype is a distinct
  inspection surface, not an already implemented campaign-selection screen.
- **Dialogs and outcomes:** use short Georgia headings, system body text, backed
  surfaces and obvious primary/secondary actions. Keep native modal focus and input
  capture. Use the same reading surface for victory and defeat. Retain numerical
  results, save/recovery meaning and the route's real restart/continue behavior.
- **Icons:** use simple consistent silhouettes with roughly 1.5–2px strokes at
  20–24px when new icons are needed. Pair unfamiliar action/status symbols with text.
  Compass and star decorations are not interchangeable with selection, warning or
  success icons. Do not introduce an icon library solely for a handful of ornaments.

## Characters, terrain and combat presentation

Follow the [unit art guide](art/unit-art-guide.md) and paired
[sprite](art/unit-sprite-brief.md)/[portrait](art/unit-portrait-brief.md) briefs.
Keep compact readable sprite silhouettes, shared character identity, the local colours of cloth and leather, and illustrated portraits. Existing
64×80 sprite canvases, foot anchors and 96×96 portrait exports are content contracts;
a new UI layout does not authorize resizing or replacing canonical source art.

Use the [terrain production brief](content-contract.md#terrain-production-brief),
[texture guide](art/terrain-textures.md) and [terrain review](qa/issue-27-terrain-review.md).
Terrain is top-down diffuse surface material; the renderer owns isometric projection,
height and sides. Keep foliage/props separate, compare neighboring textures at runtime
scale and inspect repeated edges. A title illustration can have cinematic perspective;
that does not change the requirements for a tile texture.

Combat effects should explain the action: blade/shield for Guarded Strike, a clear
arrow for High Shot, an orb/trail/impact for Magic Missile. Preserve distinct shape
and motion, unit attachment and readable damage/status feedback from the
[ability presentation design](../openspec/changes/issue-106-ability-animations/design.md).
Health arcs, side marks, targets and labels must remain separable in crowded/elevated
views. Decorative animation never creates a result or independently unlocks the turn.
Reduced-motion presentation must still communicate outcomes and complete the actual
presentation lifecycle.

## Readability and acceptance

For each new or changed surface, check the actual rendered result:

- Text contrast at least 4.5:1 for routine copy; meaningful controls, boundaries and
  focus indicators at least 3:1 against adjacent colors. Keep logo highlights
  decorative and title lettering readable against every supported background crop.
- Native controls at least 44×44 CSS pixels, visible keyboard focus, logical tab
  order, focus return and modal containment. Explanations cannot require hovering
  or focusing a disabled button. Mirror pointer/touch actions with keyboard access.
- Convey selection, resources, health and errors with words, shapes, quantities or
  patterns as well as color. Preserve accessible title/control names and readable
  status updates; decorative ornaments do not enter the focus order.
- Review at 1280×720, 412×915, 915×412, 320×568 and 568×320, with 200% text, safe-area
  insets and reduced motion. Check long labels and fallback fonts. Title/menu and
  battle have different layout constraints; do not apply battle board-height rules
  to a title screen without a board.
- Capture loading, ready, hover/focus/pressed/disabled, recovery/error and relevant
  outcome states. For titles also check missing font/art, stacked/plain variants
  and alpha edges; for battle inspect moving and settled feedback at fit and zoom.

Use [the repository device policy](../AGENTS.md#device-testing-and-acceptance):
Playwright, including browser/device emulation, is sufficient unless physical-device
testing is explicitly requested for the task. Describe emulation accurately and keep
actual failures visible. A screenshot of one state is not interaction or full-screen
acceptance. Documentation and rough references do not constitute rendered acceptance.

## Production handoff and document map

For new artwork, preserve the brief/reference files and editable master; record
dimensions, alpha, exports, byte sizes, hashes, settings and known source information.
Keep unknown provenance explicit. Typeset exact title text separately when generation
does not preserve lettering. Review at intended display sizes before placing approved
exports in runtime assets. Follow the current catalog/base-path loading conventions;
documentation references under `docs/art/` are not automatically game assets.

Start with the topic below rather than treating every historical plan as a current
instruction. Update this guide when shared visual decisions change, and keep detailed
contracts and dated evidence in their owning documents.

### Battle interface and presentation

- [Accepted visual design and responsive rules](ongoing-projects/issue-108-battle-controls-design/design.md),
  [interactive mockups](ongoing-projects/issue-108-battle-controls-design/mockups.html),
  [placement sketches](ongoing-projects/issue-108-battle-controls-design/placement-options.svg)
  and [prototype captures](ongoing-projects/issue-108-battle-controls-design/previews/).
- [Responsive implementation design](../openspec/changes/issue-111-responsive-battle-controls/design.md),
  [controls specification](../openspec/specs/battle-controls/spec.md),
  [current battle CSS](../src/style.css), [HUD](../src/ui/hud.ts) and
  [runtime verification](qa/issue-111-battle-controls.md).
- [Ability presentation specification](../openspec/changes/issue-106-ability-animations/specs/battle-ability-presentation/spec.md)
  and [visual/lifecycle evidence](qa/issue-106-ability-animations.md).
- [Unit health display design](../openspec/changes/issue-121-unit-health-bars/design.md),
  [specification](../openspec/changes/issue-121-unit-health-bars/specs/unit-health-display/spec.md)
  and [screenshots/evidence](qa/issue-121-unit-health-bars.md).
- [Dialog focus evidence](qa/battle-dialog-focus.md),
  [device acceptance record](qa/device-acceptance-2026-10-17.md) and
  [current project handoff](ongoing-projects/the-sky-below/progress.md).

### Artwork and content

- [Unit art guide](art/unit-art-guide.md), [reference sheet](art/unit-art-reference.png),
  [sprite brief](art/unit-sprite-brief.md) and [portrait brief](art/unit-portrait-brief.md).
- [Terrain textures](art/terrain-textures.md), [source prompts](art/terrain-prompts-v1.json),
  [source/export manifest](art/terrain-manifest-v1.json),
  [texture contact sheet](art/terrain-contact-v1.png) and
  [asset dimensions/anchors registry](../src/content/assets.ts).
- [Content contract](content-contract.md), [first battle content](first-battle-content.md)
  and [authored encounters](authored-encounters.md).
- [Overworld map, biomes and fallback](overworld-map.md),
  [legacy art inventory](art/issue-98/README.md), [map art design](../openspec/changes/issue-98-map-art/design.md),
  [biome design](../openspec/changes/issue-99-map-biomes/design.md) and
  [current map CSS](../src/map/style.css).
- [Media generation workflow](media-gen/README.md) and
  [visual asset resources](media-gen/visuals-resources.md). These describe production
  tools; they do not require a runtime generation service.

### Behavior that the visuals must represent

- [Battle state and previews](battle-foundation.md), [grid movement](grid-movement.md),
  [turn flow and combat](turn-flow-combat.md), [signature abilities](signature-abilities.md)
  and [session specification](../openspec/specs/battle-session/spec.md).
- [Run contract](run-contract.md), [items and reward offers](run-items.md),
  [item-control design](../openspec/changes/issue-79-reward-item-controls/design.md),
  [run progression design](../openspec/changes/issue-80-run-progression/design.md),
  [current item CSS](../src/ui/runItems.css) and [run-flow CSS](../src/ui/runFlow.css).
- [Battle storage/recovery](battle-storage.md), [save format](battle-save-format.md),
  [audio specification](../openspec/specs/battle-audio/spec.md) and
  [audio verification](qa/issue-62-battle-audio.md).
- [Restart plan](phaser4-restart-plan.md) and [technical draft](tech_design.phaser4.draft.md)
  for historical architecture, loading budgets and constraints. Read alongside the
  current implementation and later feature records, not as proof of current visuals.
