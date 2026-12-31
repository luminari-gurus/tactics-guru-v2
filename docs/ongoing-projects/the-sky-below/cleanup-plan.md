# Replace High Ground in ordinary play

**Plan for [#1047](https://github.com/luminari-gurus/tactics-guru-v2/issues/1047) · 31 December 2026 · Based on `origin/main` at `08a5eaf5`**

**Open [the homepage](https://tactics-guru-v2.pages.dev/). The first screen should look new. Click Standalone battle. The bridge, weather and orders should already be there.** New Game and Continue should lead into the same world. Nobody should have to find a special link, change a setting or start over.

This is the active plan. [OpenSpec tasks](../../../openspec/changes/replace-high-ground/tasks.md) track implementation. [Art direction](README.md) sets the visual target. [Progress](progress.md) records what actually shipped. The original planning PR changed no runtime code. Follow the implementation receipts in the handoff for the review and deployment state.

## What needs fixing

On 31 December I checked the public site in a fresh Chromium context. The game reported build `08a5eaf5`. The battle PRs and desktop queue had already merged. Reapplying those branches would duplicate work.

| How the player enters | What the baseline actually showed | What must change |
| --- | --- | --- |
| Bare homepage | The original stepped menu loads Dawn and the wordmark. | Use the [doorway composition](doorway.png) on wide screens and the original vertical painting on phones. Remove the staircase from both the picture and commands. |
| Homepage → Standalone battle | `?game=battle&entry=new` opened Forest Ruins with the gold, teal, purple and pink legend. None of the five new images loaded. | Same link, new battle. Verify the rendered arches, active portrait, turn queue, order marks and weather control. |
| Homepage → New Game → return → Continue | Both arrived at `?game=dungeon` with the old frame. The sampled first floor was Grassland. | Style the map and controls on entry. Keep that floor, its party and its discovered cells intact through resume. |
| Direct study link | `?scene=battle&sky=1` loaded the valley, arch, ground, pine and Ranger strip. | Keep those assets. A direct URL can diagnose a build but cannot prove a player can reach it. |

The renderer currently ties **both** scenery and combat controls to a URL option. The new title and exploration designs still exist only as concepts. Each needs its own implementation.

## Start here

Open the first two focused PRs as soon as each is ready. They can proceed independently. Each must remove the implementation it replaces. Do not append `sky=1` to links, add a theme picker, preserve a second HUD for comparison or wait for survey votes. Compare screenshots from Git revisions. Revert the affected commit through review if rollback is needed.

### 1. Make the front door real

Work in [mainMenu.ts](../../../src/ui/mainMenu.ts), [mainMenu.css](../../../src/ui/mainMenu.css) and the existing [shared theme](../../../src/ui/theme/theme.css).

- Export an optimized landscape version of the doorway. Choose the right crop before download. Keep Dawn in portrait and the actual title lettering. Keep source paintings in docs. The menu must start without Phaser.
- Seat the title in the shadow of the arch. Leave the bridge visible. Align the four real choices on one edge and put the folded leaf beside the current choice. Remove the stepped mask, staggered buttons and grid wallpaper. Preserve focus, save status, secondary routes, recovery, replacement warnings and image failure behaviour.
- **Show it working** from `/` with empty storage and an existing save. Capture landscape, portrait, short landscape and missing art. Tab through the controls, cancel replacement and resume. Check the initial asset list and [menu tests](../../../tests/main-menu.spec.ts).

### 2. Make the existing battle the normal battle

Start with a failing test that clicks **Standalone battle** from `/`. Keep [route construction](../../../src/app/routes.ts) unchanged. Practice links require an exact parameter set. The Dungeon entry intent is consumed on navigation. Forwarding a design flag would leave holes in both.

| Remove | Retain in one normal path |
| --- | --- |
| Query reads in [skyBelow.ts](../../../src/phaser/skyBelow.ts) and [skyWeather.ts](../../../src/phaser/skyWeather.ts) | Resolve scenery from the map. Only the authored Forest Ruins gets these arches. Generated Desert stays dry. Give other maps the same commands, marks and legible ground while their regional art is built. |
| Parallel marks, rings, HP colours, bob and feedback branches in [BoardRenderer](../../../src/phaser/BoardRenderer.ts) | Reuse the painted materials, contact shadows, shape cues and High Shot poses. Current map geometry owns elevation, depth, occlusion and picking. Keep the default sprite when a pose is unavailable. |
| Conditional HUD setup and colour-name captions in [BattleScene](../../../src/phaser/BattleScene.ts) and [standalone startup](../../../src/app/startBattleApp.ts) | One set of [signals](../../../src/phaser/skySignals.ts) and a matching legend for Rail and Radial, including the merged desktop queue. Give danger and target validity separate positions. |
| The extra [study skin](https://github.com/luminari-gurus/tactics-guru-v2/blob/713d9685/src/ui/theme/skyBelow.css) layered over retired styles | Move the winning rules to their existing owners. Keep shared colours and type available before a battle and after it ends. Leave only scene-specific effects and cleanup in Phaser. |

Start Forest Ruins with weather active when motion is allowed. Respect live reduced motion and the visible weather control. Turning weather off keeps the new art and commands. Normal and Fast still use the accepted action clock. A missing painting must leave a playable board. A restart during loading must produce one set of decorations and controls.

**Show it working** with a real move, an invalid shot, cancel, a legal shot, restart and reload. In [dungeon.spec.ts](../../../tests/dungeon.spec.ts) replace the expectation of zero artwork requests on normal entry. Run the four study cases through normal play without the flag. Prove that repeated restarts and late image loads produce one current scene, and that no colour-name legend appears during startup. Inspect screenshots as well as network requests. Repeat on Desert and a map with no special backdrop. Include an old bookmark as a compatibility case only.

## Finish the rest without a second theme

Continue in this order. Split each group by surface or region where that keeps review small. Update [progress](progress.md) and #1047 with each PR, what it removes, the tested build, captures, failures and next unfinished item.

| Work | What a reviewer should see |
| --- | --- |
| **Shared controls and reading screens** — replace the overlapping rules in [tokens](../../../src/ui/theme/tokens.css), [controls](../../../src/ui/theme/controls.css), [frames](../../../src/ui/theme/terrain.css) and [battle layout](../../../src/style.css). | Dark ink, oyster text, silver selection and restrained clay warnings. One typographic hierarchy. Check settings, records, account, standings, log, dialogs and errors. Preserve explicit destructive verbs, contrast, focus return and 200% text. |
| **Exploration** — translate the [silverpoint study](silverpoint.png) into reusable strokes on [real Dungeon cells](../../../src/ui/dungeonMap.ts). | Local colour in sight, hatching in memory and untouched charcoal outside discovery. Preserve the scouted-marker exception without exposing hidden terrain. Check stairs, traps, gathering, loot, map scrolling, party controls and return from battle. Keep existing map-art preferences distinct from the UI. |
| **Run and progression** — take the same controls through party, gear, stash, feats, crafting, inventory, rewards, bestiary, victory, defeat and recovery. | A clear owner, consequence and next action on each screen. Confirm loss and capacity limits remain readable. Resume an old save and complete a floor without a return to the old frames. |
| **Scenery and abilities** — cover the remaining authored maps and [regional profiles](../../../src/content/battlefieldTypes.ts) in small families using the [eleven regional directions](README.md#give-every-region-its-own-physics). | Each place reads in a still. Only appropriate material responds to weather. A generated forest never inherits hardcoded bridge supports. Keep ability areas, hazards, danger, status and feedback distinguishable in grayscale. |
| **Remove the last remnants** — inspect CSS, Phaser constants, font imports, unused exports, stale legends, fixtures and tests. Update [DESIGN](../../DESIGN.md), [visual identity](../../visual-identity.md) and [menu guidance](../../main-menu.md). | No live theme fork, obsolete asset request or fallback to the old controls. Retire unused Jaro/Kufam files only after checking consumers. Preserve source records, required licences, history and legitimate gameplay terms such as high ground. |

## Verification and release

1. **Protect gameplay.** Keep routes, player data, combat rules, RNG, ranked identity, input and save formats unchanged. Keep the existing DOM controls and Phaser projection. Never paint a path, target or discovered cell that the rules disallow. Test focus, touch, 44 px actions, short Radial including 640 × 240, 200% text, delayed art and live motion changes.
2. **Account for the performance failures.** On the [measured build](review.md#measured-cost), GPU Chromium passed 18/18 for both versions. Software WebGL passed 1/18 for the study and 9/18 for the original. Forced Canvas passed 2/18. Cold code used 391,000 of 400,000 bytes. Profile the backdrop, overdraw and repeated light updates separately on matched inputs. Keep only measured improvements. Recheck idle, pan, zoom, movement and loading under the [existing budgets](../../../openspec/specs/battle-frame-performance/spec.md). Retain every failure and fix regressions in the affected increment. A slow renderer is no reason to retain an old visual system.
3. **Prove the whole journey.** Follow the [verification policy](../../verification-policy.md) for each increment. Extend the existing [menu](../../../tests/main-menu.spec.ts), [battle](../../../tests/dungeon.spec.ts), [exploration](../../../tests/dungeon-exploration.spec.ts) and [contrast](../../../tests/unit/visualIdentity.test.ts) checks. Run the affected Chromium and WebKit profiles with keyboard and touch, plus the required PR verification. Compare fresh and resumed Dungeon, standalone, tutorial, practice and three-encounter run. Playwright emulation suffices. Keep real failures visible.
4. **Prove delivery separately.** After each approved merge and normal deployment, open the bare [public URL](https://tactics-guru-v2.pages.dev/) in a fresh browser and again with previous progress. Follow the visible links. Record the served commit, final URLs, screenshots and a successful action. Check that the served revision contains the intended merge. If it does not, report the deployment as pending and investigate. A green PR or a preview alone cannot establish delivery.

Follow the [risk gate](../../pr-risk-gate.md). Commit, test, push and label each focused PR as it becomes ready. Stack only dependent changes. Use `Refs #1047` for increments. Keep the issue open for the unverified work. Feedback is useful whenever it arrives. There is no minimum player count or preference vote required to continue.
