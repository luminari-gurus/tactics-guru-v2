# The Sky Below

The first light falls across the arch, the map and the battlefield. Look for the same
folded silver leaf beside New Game and the active order. A clear silhouette carries a
decision even with the colour turned down. [Direction](ongoing-projects/the-sky-below/README.md)
and [current evidence](ongoing-projects/the-sky-below/progress.md) track the work through review.

## What makes it Tactics Guru

Use the original wordmark. Keep the doorway open to the valley on wide screens. In
portrait leave room for the castle over the wordmark. The four real HTML actions
occupy one edge. [Menu behaviour](main-menu.md) covers fallback and recovery.

The board sits above a landscape. The inner edge of a path picks up the light.
Corners identify the actor, short strokes identify movement, an inset line identifies
the selected square. Each valid or invalid target carries a check or cross on its right.
A danger triangle can coexist on the left. The two never trade places. Allies have a
flat foot mark and circular portraits. Enemies have a pointed foot mark and a cut
beneath their portrait. See [the capture](ongoing-projects/the-sky-below/evidence/replacement/normalBattle.webp).

## Colour meanings

Use [the shared palette](../src/ui/theme/tokens.css) and [board pigments](../src/phaser/skySignals.ts).
The contrast suite in [visualIdentity.test.ts](../tests/unit/visualIdentity.test.ts)
checks each opaque pair, the darkest text over a light selection and the actor strip
over a white background. Recheck the composited picture whenever transparency changes.

| Role | Material | Meaning |
| --- | --- | --- |
| Backing | Shadow `#271F22`, cloth `#332B2D`, raised `#3C3335` | Land text on an opaque field |
| Reading | Oyster `#F5EFDF`, silver `#C3CBC2` | First and second reading levels |
| Unavailable | Ash `#ABA19C` | Native disabled state and a dashed line |
| Harm | Clay `#F4A58B`, oxide `#8B3726` | Name what will be lost and cut the leading edge |
| Health | Lichen `#ABB28B` | Always pair with numbers or length |

## Control states

Use a light face and underline for a selected tab. Use the folded leaf beside an
active order. A two-tone outline belongs to keyboard focus, independent of either.
A press changes the contact line without moving the hit area. Use 48 px minimum
for main menu commands and 44 px for touch actions. Native radios and checkboxes
sit inside full-height labels. Keep forced colours and reduced motion usable.
Every permanent action names the consequence before confirmation. Escape or Cancel
returns to the invoker without committing anything.

## Using the shared styles

Import [theme.css](../src/ui/theme/theme.css). Use `.terrain` at the screen root,
`.slab` for an opaque reading surface, `.hollow` for a related group and
`.tile-harm` on the final destructive control. The font family for headings and
orders is Georgia with local serif fallbacks. Controls and prose use Segoe UI
with system fallbacks and tabular numbers. No scene owns these styles.

The [screen inventory](../tests/visual-identity.probe.ts) runs against fixed data,
including mock services. It checks destructive edges, narrow text and focus alongside
the separate [gameplay verification](verification-policy.md).

```sh
IDENTITY_OUT=tmp/identity/now npx --no-install playwright test -c playwright.identity.config.ts
```

## Directions compared

The [earlier study](qa/issue-962/overview.jpg) connected elevation with raised
buttons. It competed with the paintings and obscured the ordinary route into the
new battle. The old screenshots below are an archive. Compare Git revisions for
before/after views.

## Coverage from #962 (historical)

Before and after images were taken from identical saves in Playwright's Chromium at
1280×800, an emulated Pixel 7 portrait, and 915×412 landscape.

| Group | Screens | Evidence |
| --- | --- | --- |
| Main menu | Fresh, saved game, recovery command, extra modes | [menu](qa/issue-962/menu.jpg) |
| Saves and recovery | Replace a save, dungeon save recovery | [saves](qa/issue-962/saves.jpg) |
| Settings | Gameplay, audio, cutscenes, combat pace, privacy | [settings](qa/issue-962/settings.jpg) |
| Accounts | Signed-out form | [records](qa/issue-962/records.jpg) |
| Signed-in accounts | Alias form and its error, profile deletion, change alias | [accounts](qa/issue-962/accounts.jpg) |
| Records | Device journeys, bests, bestiary | [records](qa/issue-962/records.jpg) |
| Leaderboards | Top 20, your results, recent finishes | [accounts](qa/issue-962/accounts.jpg) |
| Results | Dungeon defeat summary | [records](qa/issue-962/records.jpg) |
| Dungeon map | Map frame, compass, party, progress, travel guide | [dungeon](qa/issue-962/dungeon.jpg) |
| Character sheets | Stats, progression, equipment | [dungeon](qa/issue-962/dungeon.jpg) |
| Inventory and rewards | Reward choice, owned items, discard review, materials | [items](qa/issue-962/items.jpg) |
| Feats | Hero choice and feat picker | [items](qa/issue-962/items.jpg) |
| Battle HUD, rail | Turn order, actor, actions, target, tools, tips | [battle](qa/issue-962/battle.jpg) |
| Battle HUD, radial | Closed and open menu, dock | [battle](qa/issue-962/battle.jpg) |
| Battle dialogs | End turn, log | [dialogs](qa/issue-962/dialogs.jpg) |
| Three-encounter run | Rewards, party, owned items | [other](qa/issue-962/other.jpg) |
| Map inspection | Controls, invalid seed | [other](qa/issue-962/other.jpg) |
| Narrow and enlarged | 320px with 200% text | [large](qa/issue-962/large.jpg) |

Board drawing inside the canvas, unit art, map tile colours and cutscenes are game
art, not interface, and keep their existing look. The hidden Q*bert prototype and the
diagnostic scenes are not player-facing.

The signed-in screens use a fake session and invented results served by the test. No
request leaves the machine.

## Reviewing the screens together

Use the current inventory above. Retain older pictures as build-specific evidence.
