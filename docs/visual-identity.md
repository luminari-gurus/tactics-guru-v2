# Visual identity: High Ground (#962)

In Tactics Guru, height wins fights. Raised tiles block and reveal, and High Shot
deals +2 damage from above. The interface follows the same rule: **height is state**.
Panels are slabs of terrain cut from the board, commands are raised tiles, and the
thing you have chosen stands highest.

![High Ground across four screens](qa/issue-962/overview.jpg)

## What makes it Tactics Guru

| Detail | Where it comes from |
| --- | --- |
| Slabs with stepped corners and a two-tone cliff along the lower edge | The side faces of raised board tiles |
| Tiles that rise when ready, drop when pressed and lie flat when disabled | Board elevation |
| A dotted route ending in a diamond waypoint, under titles and on chosen commands | The planned path of a move |
| The main menu climbing in four steps, with the title painting cut into the same steps | The castle on its cliff in the title art |
| The radial menu as one 2:1 diamond lifted out of the field | A single board tile |
| Diamond radio buttons, disclosure marks and background grid | The isometric grid |
| Turn order as tiles linked by waypoints | A route read left to right |
| Health laid in blocks | Lost health reads as missing ground, not only as a colour change |

Type is **Jaro** for titles, commands and headline numbers, and **Kufam** for
instructions, tables and small text. Jaro is cut in blunt slabs that match the
stepped corners. Kufam stays open at small sizes. Both are self-hosted Latin
subsets (48 KB together) under the SIL Open Font License; the licences sit beside
the files in `src/ui/theme/fonts/`.

## Colour meanings

Each signal has one meaning on every screen, and always comes with a shape, a
position or a word. `tests/unit/visualIdentity.test.ts` checks contrast: 4.5:1 for
text, 3:1 for marks and focus rings.

| Token | Meaning | Also shown by |
| --- | --- | --- |
| `--fog-*`, `--mist` | The ground everything stands on, and text on it | |
| `--turf`, `--turf-low`, `--chalk` | Panels, sunken groups, and the face of a control | Cliff edge, inner shadow |
| `--dawn` | The active unit or your current choice | Extra height, route marks, `Now` |
| `--tide` | Movement, navigation and allies | `Move`, `Ally`, arrows |
| `--madder` | Harm, enemies, errors and permanent loss | `Enemy`, warning diamond, the command's words |
| `--ivy` | Health | HP numbers |
| `--heather` | Abilities, feats and magic | Ability name |

## Control states

| State | Height | Other cue |
| --- | --- | --- |
| Normal | 4px | Chalk face |
| Hover | 6px | White face |
| Focused | 6px | 3px ring outside a contrasting gap: chalk on fog, ink on slabs |
| Pressed | 0 | Shadow along the top edge |
| Selected | 6px | Dawn face and route marks |
| Disabled | 0 | Diagonal hatching, like remembered terrain on the dungeon map |
| Error | unchanged | Madder border on the field, warning diamond and text in the notice |

The cliff turns transparent during a press but keeps its hit area, so a press on the
lower edge still counts. Forced-colours mode restores native borders.

## Using the shared styles

Import `src/ui/theme/theme.css` and put `terrain` on the root of a screen.

- `slab`: a panel. Dialogs with `terrain` become slabs by themselves.
- `hollow`: a sunken group inside a slab.
- `routed`: a heading with the plotted route beneath it.
- `fog-ground`: the page background with the faint grid.
- `tile`: gives a link the look of a button.

The theme sits in a cascade layer, so a screen's own stylesheet always wins. Set
`--side` to give a command its meaning. Never put `clip-path` on a focusable
element: it would cut off the focus ring. Tiles clip their pseudo-elements instead.

## Directions compared

All three were rendered on the same main menu and the same busy battle: Forest Elite,
round 2, three heroes and three goblins.

![Three directions on the main menu and the busy battle](qa/issue-962/directions.jpg)

- **High Ground (chosen).** Built from the board, so it explains itself in play. The
  sage panels keep the brightest colours for the active unit and the current choice.
- **Pennant Row.** Heraldic cloth in azure, gules and bone, with swallowtail ends. It
  is bold, but the tails eat label width and cut off focus rings, and heraldry would
  suit any fantasy game.
- **Chalk Plan.** A strategist's slate in dashed chalk. It has charm, but when every
  edge is dashed the control states blur together, and small text suffers.

## Coverage

Before and after images were taken from identical saves in Playwright's Chromium at
1280×800, an emulated Pixel 7 portrait, and 915×412 landscape.

| Group | Screens | Evidence |
| --- | --- | --- |
| Main menu | Fresh, saved game, recovery command, extra modes | [menu](qa/issue-962/menu.jpg) |
| Saves and recovery | Replace a save, dungeon save recovery | [saves](qa/issue-962/saves.jpg) |
| Settings | Gameplay, audio, cutscenes, combat pace, privacy | [settings](qa/issue-962/settings.jpg) |
| Accounts | Signed-out form; signed-in alias and deletion use the same shared controls | [records](qa/issue-962/records.jpg) |
| Records and leaderboards | Device journeys, bests, bestiary, global tables | [records](qa/issue-962/records.jpg) |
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

To photograph every group again:

```sh
IDENTITY_OUT=tmp/identity/now npx --no-install playwright test -c playwright.identity.config.ts
```
