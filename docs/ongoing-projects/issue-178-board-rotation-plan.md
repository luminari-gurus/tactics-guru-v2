# Issue #178 — Review isometric board rotation

[Issue #178](https://github.com/luminari-gurus/tactics-guru-v2/issues/178) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/178#issuecomment-8219636089) · [Overlap picking plan (#146)](issue-146-occluded-map-picking/plan.md) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `ca3f1d26` · Development branch: `work/issue-178-board-rotation`

Status: implemented. The browser confirmed the gap on Forest Ruins, and the terrain fade closes it. The decision is recorded in [Battle foundation](../battle-foundation.md#board-rotation-stays-deferred-178).

**Correction made while building.** The probe below counts a tile as hidden when its centre is covered. Most of those tiles are still more than half visible, so fading terrain for all of them would be distracting. The shipped rule fades terrain only for a tile whose middle is fully covered: 6 tiles on 2 of 456 distinct boards, both authored forest maps that many runs use.

## Recommendation

**Keep board rotation deferred, and fix the one gap the review found.** Rotation would not remove hidden tiles, and it is a large renderer change. A small extension of the existing terrain fade solves the remaining problem directly.

The issue allows this: "document an equivalent/retained-defer decision if rotation is not selected."

## Outcome

A player can see and choose any tile they can act on, including tiles behind raised terrain. The decision not to rotate the board is recorded with its evidence and with what would reopen it.

## Non-goals

- No rotation, second projection or saved view angle.
- No change to picking, rules, map generation or saves.
- No change to how trees and landmarks fade.

## Review

### What rotation did in the legacy game

`rotate_battle_grid(±1)` turned the view a quarter turn, giving four angles. It used Q and E, and a ↻ button on mobile. It changed only the view. If rotation is ever built, that is the contract to use.

### How many tiles are hidden now

A throwaway probe checked 832 generated and dungeon boards with 111,642 walkable tiles. A tile counts as hidden when nearer raised terrain covers the centre of its top.

| Measure | Result |
| --- | --- |
| Hidden walkable tiles | 346 (0.3%) |
| Boards with at least one | 103 (12%) |
| Most on one board | 5 |
| Hidden tiles that overlap picking (#146) cannot reach | 0 |
| Starting positions that are hidden | 0 of 4,448 |

### Would rotating help?

| View | Hidden tiles |
| --- | --- |
| Current | 346 |
| One quarter turn | 346 |
| Two | 307 |
| Three | 302 |
| Best angle chosen separately for every board | 175 |

Even a player who always found the best angle would still have about half of the hidden tiles, and would have to keep turning the board to find it.

Limits of the probe: it tested only the centre of each tile, ignored trees and landmarks, and used sampled dungeon boards.

### What already helps

- **Picking:** clicking or tapping again cycles through overlapping tiles, with an "Overlap 1/2" hint (#146).
- **Keyboard:** arrow keys select any tile.
- **Units:** raised terrain fades when it covers a living unit.

### The gap

`updateTerrainOcclusion` in `src/phaser/BoardRenderer.ts` fades terrain for **units only**. A tile's highlight is drawn below nearer raised terrain. So when an empty hidden tile is reachable, targeted or selected, its highlight should be covered. The player can select it, but cannot see that it is an option. This follows from the draw order and is the first thing to confirm in a browser.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Rotation | Drop (stay deferred) | It leaves about half of the hidden tiles at best. It would touch projection, draw order, picking, effects, health bars, the action ring, keyboard directions and their tests. |
| Fade terrain over highlighted tiles | Keep | Without it, a legal move can be invisible. |
| Fade terrain over every hidden tile, always | Drop | Tiles the player cannot act on do not need it, and permanent fading makes raised ground harder to read. |
| New picking rules | Drop | Every hidden tile can already be picked. |
| Written decision | Keep | The issue requires it, and without it the question will be raised again. |

## Work

One PR, using `Closes #178`.

1. **Confirm the gap.** Take a board from the probe conditions (a flat walkable tile directly behind a height-2 tile) and capture it in the browser with that tile reachable and then selected.
2. **If the highlight is hidden:** in `src/phaser/BoardRenderer.ts`, also fade raised terrain that covers the centre of a tile with a reachable, target or selected highlight. Use the existing fade strength and face test. Move the "does this terrain cover this point" check into `src/geometry/boardPresentation.ts` so it can be unit tested, and use it for units too.
3. **If the highlight is already visible:** make no renderer change, and say so in the decision.
4. **Record the decision** in `docs/battle-foundation.md`: the result, the two tables above, the legacy contract and the reopening conditions. Link to it from the "Deferred" row in `docs/phaser4-restart-plan.md`.

```bash
npx vitest run tests/unit/boardPresentation.test.ts tests/unit/picking.test.ts tests/unit/iso.test.ts tests/unit/boardCamera.test.ts && npm run typecheck && npm run build
npm run test:regression -- tests/dungeon.spec.ts -g "visible behind overlapping"
```

Add one browser case beside the two existing "visible behind overlapping" tests in `tests/dungeon.spec.ts`. It should select a hidden tile by keyboard and by repeated tap, check that the covering terrain fades, and check that it returns to normal afterwards. The existing `fadedTerrain` report supports this.

## Reopen rotation if

- a map type ships in which more than 1% of walkable tiles are hidden, or any starting position is, or
- players report that they cannot find or read tiles after this fix.

## Proof

| Acceptance criterion | How this plan answers it |
| --- | --- |
| Confirm legacy controls and choose a contract | Legacy contract recorded above. Chosen contract: one fixed view, with rotation deferred. |
| Domain coordinates, movement, targeting, RNG and saves unchanged | Only drawing changes. No file under `src/domain` is touched. |
| Projection, depth, picking, overlays, text and keyboard stay coherent | Projection, depth and picking are not touched. The fix makes overlays agree with picking. |
| Camera and selection preserved; touch, mouse and keyboard | No camera or selection change. The browser case covers keyboard and tap; existing camera tests must pass. |
| Elevated and hidden fixtures, pan and zoom, active unit, narrow layouts | The new case runs on the regression suite's desktop and touch profiles, next to the existing terrain-visibility tests. "All supported angles" means the one fixed view. |

## Coordination

- Independent of #173, #174, #175 and #641. It changes no save format.

## Decision for the owner

**Accept the deferral?** The plan assumes yes. If rotation is wanted for its feel and not for hidden tiles, it should be a separate, larger issue starting from the legacy contract above.
