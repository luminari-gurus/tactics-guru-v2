# The Sky Below · Implementation handoff

[Tracking issue #1047](https://github.com/luminari-gurus/tactics-guru-v2/issues/1047) · [Art direction](README.md) · [Offline comparison](plates.html)

## Review the combined build

**[Play the full candidate](https://6cf785c7.tactics-guru-v2.pages.dev/)** · [Live site](https://tactics-guru-v2.pages.dev/) · [Implementation plan](cleanup-plan.md) · [OpenSpec](../../../openspec/changes/replace-high-ground/tasks.md)

Start at the root. [The doorway](evidence/replacement/apex-home.webp) opens onto
[Forest Ruins](evidence/replacement/apex-battle.webp) via **Standalone battle**.
Choose Move, select a legal cell and confirm. The [result](evidence/replacement/apex-move.webp)
advanced from command two to three. The weather control lives under Battle tools.
Use New Game to see [a fresh floor](evidence/replacement/apex-fresh.webp), or
Continue to [resume a prior save](evidence/replacement/apex-existing.webp).
No theme selection is involved.

### Start with New Game

These two journeys used ordinary, random New Game starts in empty browser
profiles. The driver used the existing keyboard walking helper to reach an
encounter and the game’s own Confirm action. The second navigation began
at the same root and selected Continue. Nothing selected a theme or chose
a starting region.

| Served version | First floor | After a real action |
| --- | --- | --- |
| Public `78564ea5` | [Wetlands](evidence/replacement/realpub-begin.webp), 13 steps to [the first encounter](evidence/replacement/realpub-battle.webp). The new orders are present. Regional scenery is missing here. | Command 7 → 8, [identical resumed battle](evidence/replacement/realpub-continue.webp) |
| Review `ee48a5d6` | [Forest](evidence/replacement/real-begin.webp), 12 steps to [Woodland Crossing](evidence/replacement/real-battle.webp) with a rooted ledge, mist and weather control | Command 0 → 1, [identical resumed battle](evidence/replacement/real-continue.webp) |

The two rolls differ. For all regions on matching inputs use the contact sheets below.

### A full saved floor on the review deployment

The existing `@full-first-floor` automatic pickup test passed on the [combined
Cloudflare preview](https://6cf785c7.tactics-guru-v2.pages.dev/) in desktop Chromium.
The test uses a reproducible first floor (seed 44), Rail, Normal pace and routine
cutscenes off. It starts with the **New Game** button and dispatches real inputs.
No pre-filled battle, saved checkpoint or design flag was used. The Playwright
configuration pointed the extended suite at the hosted root without starting
the local web server. The run took three minutes.

| Wetlands encounter | Moves before / after pickup | Result |
| --- | --- | --- |
| [Normal](evidence/replacement/wetlands0.webp) | 17 / 18 | Victory, no remaining loot in the new pile |
| [Elite](evidence/replacement/wetlands1.webp) | 36 / 37 | Victory, no remaining loot in the new pile |
| [Lantern Hag](evidence/replacement/wetlands2.webp) | 44 / 45 | Victory, no remaining loot in the new pile |

The party descended, returned to floor one and retained three clears. Totals were
52 moves and eight defeated enemies. For local reproduction after a successful
build run `npx playwright test -c playwright.extended.config.ts dungeon.spec.ts --project desktop -g "auto-collects loot across a complete first floor"`.

### Production checkpoint · 31 December 2026

I opened the bare public address in a fresh browser after the merge of #1075.
The game reported clean build `5f8feefd`. [Title](evidence/replacement/prod-root.webp)
→ Standalone battle → [Forest Ruins](evidence/replacement/prod-Standalone.webp)
at `/?game=battle&entry=new` loaded the valley, arch, pine, ground and Ranger
strip. The panel had one weather control and the shape legend. Choosing (0,9)
and confirming advanced the encounter to [command 3](evidence/replacement/prod-moved.webp).
New Game and [Continue](evidence/replacement/prod-Continue.webp) used
`/?game=dungeon` and matched the Ember Wastes run at cell 24 after a step.
That deployment includes the new title and battle. The earlier Dungeon interface
is visible in the same capture. Keep 4.2 open until the remainder ships and the
normal public journey passes again.

After #1076 and its forced-colours follow-up, the public build
`1eb7a6a9` served the shared controls. In a new Chromium profile
[New Game](evidence/replacement/inkpublic-begin.webp) reached
[Winter Tundra](evidence/replacement/inkpublic-battle.webp) in 20 steps.
The action advanced command 3 to 4. [Continue](evidence/replacement/inkpublic-continue.webp)
restored the exact active battle. The regional backdrop was absent on that
deployment. The combined preview above is pinned before the forced-colours
follow-up. Its gameplay verification does not cover that later border change.

At `0ad4f004` (#1077), the public exploration map used engravings. A step
from cell 89 to 90 took discovery from 10 to 14. New Game, Continue and restoring
the stepped save in a separate fresh profile preserved the correct position
and sight. A separate random Quarry encounter resumed command 3.

At `2c5e7bf3` (#1078), another public [New Game](evidence/replacement/journeyResume-begin.webp)
reached a Forest patrol in 11 steps. [Continue](evidence/replacement/journeyResume-continue.webp)
preserved its accepted battle at command 1. The saved seed-44 automatic pickup
journey and three additional reward, capacity and equipment cases passed
against the public root. This build still lacks the later regional scenes
and weather. For current merge state see [#1047](https://github.com/luminari-gurus/tactics-guru-v2/issues/1047).

### Review order

The cumulative implementation is on `work/1047-finish` at `ee48a5d6`.
The verification branch contains only further evidence. Each PR below
owns its diff from the preceding increment. Check the live base on GitHub
when reviewing after a merge. If a parent is still under review, integrate
it before its child. Leave #1047 open through the public journey.

| PR | Review this change |
| --- | --- |
| [#1074](https://github.com/luminari-gurus/tactics-guru-v2/pull/1074) | Title composition and image selection |
| [#1075](https://github.com/luminari-gurus/tactics-guru-v2/pull/1075) | Ordinary battle, one set of orders and weather |
| [#1076](https://github.com/luminari-gurus/tactics-guru-v2/pull/1076) | Shared controls, frames, system type and colour |
| [#1077](https://github.com/luminari-gurus/tactics-guru-v2/pull/1077) | Exploration drawings and visibility boundaries |
| [#1078](https://github.com/luminari-gurus/tactics-guru-v2/pull/1078) | Wearer, equipment comparison, capacity and reward decisions |
| [#1079](https://github.com/luminari-gurus/tactics-guru-v2/pull/1079) | Measured framebuffer cost |
| [#1080](https://github.com/luminari-gurus/tactics-guru-v2/pull/1080) | Region selection and nine new landscapes |
| [#1083](https://github.com/luminari-gurus/tactics-guru-v2/pull/1083) | Baked cliff faces and paced uploads |
| [#1084](https://github.com/luminari-gurus/tactics-guru-v2/pull/1084) | Local weather and older Bestiary settings |
| [#1085](https://github.com/luminari-gurus/tactics-guru-v2/pull/1085) | Ability timing, target and hazard visibility |
| [#1087](https://github.com/luminari-gurus/tactics-guru-v2/pull/1087) | Last styling references, browser frame and design guide |

### Integration receipts

- [Browser record](evidence/replacement/review-journey.json) from a disposable
  Chromium profile. Production `ade8ac83` started a real game. Moving from cell
  109 to 110 revealed four more cells. The candidate `ee48a5d6` resumed that test
  save with its original run ID, floor, party, position and all 14 cells intact.
  A separate New Game and Continue pair also matched. No player data or account
  credentials were used. These are browser tests, with touch emulation where applicable.
- `npm run verify:pr` passed in 316.3 s on the combined runtime `f09da175`,
  including 2,952 unit cases, leaderboard integration, root and prefix builds,
  both type checks and all five core journeys. Only docs and the OpenSpec checklist
  changed between that runtime and the preview head. The earlier aggregate on
  `ce0ebf98` failed on the test type error recorded below.
- Reproduce the focused checks with `npx playwright test -c playwright.regression.config.ts main-menu.spec.ts dungeon.spec.ts dungeon-hazards.spec.ts -g 'Standalone battle loads|Regional horizon|Sky Below|hazard journey'`.
  The regional fixture tags select the desktop wheel checks.
  Use `playwright.device-acceptance.config.ts` for menu WebKit,
  `playwright.exploration.config.ts` for Dungeon WebKit and
  `playwright.ranked-finish-witness.config.ts` for the Fireball source fixture.
- [All frame trials and failures](evidence/ordinary/README.md) use the existing
  budgets. Browser readiness, merge and the public journey are separate checks.

### Still open on #1047

1. The full candidate cleared 18/18 GPU samples. The software shell passed
   1/18 on the initial run. The back-to-back software control and candidate
   both passed 0/18 on the busy host. A [quieter reverse-order run](evidence/ordinary/README.md#reverse-order-repeat-with-less-competing-work)
   passed 8/18 on the candidate and 7/18 on the control. The [idle-host recheck](evidence/ordinary/README.md#idle-host-recheck)
   passed 8/18 and 11/18 respectively. Work on the opening enemy move and zoom
   spikes. Preserve the raw traces and comparison protocol.
2. After the remaining reviewed merges deploy, confirm the public served revision
   contains the last runtime change. Recheck New Game, a full first floor and
   Continue using prior progress at the public root. Record the commit and
   captures here. Leave the two delivery tasks open until verified.

## Increment history

### 3.3 · Build and network inventory

Tested the title, Standalone, practice, map inspection and reading screens at `ce0ebf98` (11 Chromium menu cases, seven WebKit, 15 inventory probes). The first aggregate run failed on the preceding PR’s grayscale cleanup. [#1085](https://github.com/luminari-gurus/tactics-guru-v2/pull/1085) was corrected and merged into this branch before repeating verification. The corrected hazard path passed all six desktop and touch tests at `a4f4221e` and the full build passed 238 content checks. The final bundle at `f09da175` contains 753 files. A scan of all 49 delivered HTML, JS and CSS files found no study selector, retired legend, Jaro/Kufam references, Midnight, or previous browser frame colour. The three menu files are Dawn, Doorway and the wordmark. The earlier network checks found one backdrop per orientation on initial decode.

The [guide](../../DESIGN.md), [menu](../../main-menu.md), [shared controls](../../visual-identity.md), [exploration](../../dungeon-exploration-visibility.md) and [cue key](../../target-preview-overlays.md#current-cue-guide) describe the replacement. The map inspection tool and old saves keep the genuine Legacy 8-bit map preference. High ground remains a combat modifier. The one bookmark check proves an old link cannot switch presentation.

### 3.2 · Combat cues

[Grayscale High Shot](evidence/replacement/aim-normal.webp), [Quarry and Ember Wastes](evidence/replacement/grey.webp) and [timing records](evidence/replacement/paces.json) at `8ee7ec50`. Loaded the saved Forest elite encounter through Continue, moved to (5,7) and fired at (8,5) in three fresh contexts. The accepted states after two commands were deeply equal. The clock reported 560 ms Normal, 280 ms Fast and 180 ms with reduced motion. No early result label was observed. Terrain damage uses a rear zigzag on actual catalog hazards. [Cue guide](../../target-preview-overlays.md#current-cue-guide).

The initial type check preceded the last screenshot assertion. The bundle, 221 focused unit checks and browser tests passed but the Cloudflare preview failed on `1f350d9e`. Reproduced TS2339 locally with `npm run build` on that revision. At `a4f4221e` the screenshot cleanup uses the node's parent, and the full build including both type scopes passed. The dashboard did not expose the original failure log. A [grayscale overlap probe before](evidence/replacement/joined.webp) and [after](evidence/replacement/distinct.webp) shows the warning separated from the spell. Columns are bare, fog, thorns and ice on a selected valid target with danger. Rows use the real Phaser texture cache at 1×, 0.66× and 2.25× on a neutral field. This is a rendering fixture. Eleven Chromium and four WebKit cases exercised the shot, Frost Snare and hazard paths across the applicable profiles. Another eight Fireball checks covered acceptance, cancellation and Rail/Radial previews in both engines. The full first floor also passed again on `4a4e7546` after the practice and regional changes. The final build inventory and render measurements remain.

### 3.1 · Regional motion, authored boards and practice

[Ordinary regional boards](evidence/replacement/regions-final.webp) and [the three authored run maps at fit and 4×](evidence/replacement/authored.webp) on `ecca73db`. The latter used the encounter fixture in Vite dev. Lost paintings preserved reachability, no script errors and projection error below 0.001 px. The generated boards and motion checks passed 29 Chromium and 26 WebKit cases. Weather starts when motion is allowed. One visual clock governs rain, wind, water and shadows. Desert has sand drift and no rain. Wetlands ripples use actual water. Cloud light follows matching materials and leaves the damage marks alone.

A follow-up found Bestiary practice discarded its resolved source and the authored hobgoblin formation needed woodland art. The first new practice assertions failed in both engines. At `4a4e7546`, the catalog checks cover older authored generations and every discovered roster. Both type scopes, four Bestiary tests and all five practice profiles passed including reload, focus return and preserved storage. These changes affect presentation only. Next is the ability and hazard pass.

### 3.1 · Projected edges and surfaces

[Eleven edge treatments](evidence/replacement/stone.webp) and [the bridge](evidence/replacement/bridge.webp) at `a91ce37c`. After reviewing them I restored Grassland's path and kept ash visibly different from rubble in [these two maps](evidence/replacement/grassash.webp) at `6e5673c2`. Both type scopes, 29 Chromium and 26 WebKit cases passed. Both corrected maps passed again in both engines. [Offline export](art-notes.md#cut-stone) replaces the two live arch canvases. Only one optional upload runs per frame. [Opening movement measurements](evidence/ordinary/README.md#isolate-the-first-move) include a remaining local miss and the full #1079 preview results. Regional air, ability effects and final measurements follow.

### 3.1 · Horizons and cliff colours

[All eleven real generated maps](evidence/replacement/horizons.webp) on `00e44b25`. Current first-floor seeds are in [the browser cases](../../../tests/dungeon.spec.ts). The actual battlefield descriptor selects the painting. The two older authored boards share the forest and citadel views. [Source record](art-notes.md#regional-landscapes). Chromium and WebKit desktop each exercised the eleven generated encounters, checking the regional request, absence of misplaced arches, reachability, command count and corner projection through 4× zoom. Both type scopes and 16 focused units passed. This increment covers the distant plane. The generated edges, ground and regional motion still need work, particularly the bright blue water and flat board edges.

### 4.1 · Address the measured desktop slowdown before adding more paintings

[Side-by-side budgets and original captures](evidence/ordinary/README.md) compare production `c2157f43` with [the ordinary battle preview](https://ecd1ed81.tactics-guru-v2.pages.dev/) at `82a52a2f`. Local trial `c60a32b2` disables WebGL multisampling for battles only. The texture sampler stays smooth. The projection, rain, terrain light and input code are unchanged. Compare the reviewed result against both baselines, including the movement windows. This task stays open pending the new measurements.

### 2.3–2.4 · Ownership, capacity and consequences

Inventory now names the equipped hero in place of a misleading target selector. The preview compares the occupied slot with the proposed replacement. Kept gear can return to the stash. Every reward describes its effect before confirmation. [Review](evidence/replacement/rewardshot.webp), [held equipment](evidence/replacement/held.webp), [740 × 360](evidence/replacement/rewards-final.webp).

On the first pass both engines showed the new reward area running off a short screen. The revised layout on `c4b2b906` passed 23 Chromium and 17 WebKit cases across equipment, stash, lessons, long labels, materials, lost progress, capacity, discard, revive, log, bestiary, records and return. The mock inventory, feat and run probes passed 9 cases on `2664c501` before the narrow hero-label tweak. The saved automatic pickup journey cleared a complete first floor on the initial implementation before the layout fix. No change to item rules. Crafting here means the existing materials, inventory and codex. No new recipe system. Remaining work is the renderer, regions, effects, final inventory and deployment.

### 2.2 · Silverpoint exploration

At `6de508cf` open Dungeon tutorial from the title and step east. [The lantern moved](evidence/replacement/silver.webp), four of sixteen known cells fell into memory, and [switching the art](evidence/replacement/legacy.webp) kept position and sight. [Former floor style](evidence/replacement/old-map.webp) on a different floor at 713d9685. A seam in the first paper export led to a softer margin and a single cover texture. The desktop, portrait and landscape selections passed 24 Chromium and 11 WebKit checks including real traversal, marker visibility, scouting, armed sites, loot capacity, materials, art failure, keyboard, touch, stairs and save restoration. The shared controls change is required. Next is the progression and result flow.

### 2.1 · Shared controls and reading screens

On `1350c2dc` the shared theme owns type, focus, disabled states, selection, radio controls and permanent-loss warnings. The battle dock only owns its layout and order marks. The two old webfonts, alternative menu download and unused queue class have no runtime consumers. Original masters and font licences remain. [Settings, account, standings and records](evidence/replacement/reading.webp) and [log, defeat, item and feat review](evidence/replacement/progression.webp) use fixtures with fake services.

The 16 contrast and signal tests passed. The desktop inventory passed 14 cases before the unused asset removal, portrait and landscape passed 30 afterward (four profile exclusions across the inventory). The focused regression selection passed 21 Chromium and 17 WebKit checks. `npm run verify:pr` passed on 1350c2dc in 157 s. A 320 px capture revealed a split Continue at double text size. The spacing fix in `d6707216` keeps [the word intact](evidence/replacement/large-fixed.webp). [Forced colours](evidence/replacement/forced-fixed.webp) and Escape focus return were checked with Chromium. One landscape capture requested both paintings during the full interaction sequence. Six repeats requested only the correct pair. The test now measures initial requests after decode, before dialogs or full-page screenshots. Next is the real exploration map.

### 1.2–1.4 · Ordinary battles

[#1074](https://github.com/luminari-gurus/tactics-guru-v2/pull/1074) deployed. [Public root](evidence/replacement/live1-root.webp) on `c2157f43` loaded the doorway, New Game and Continue shared a run. Its standalone still showed the [old presentation](evidence/replacement/old-battle.webp) captured at baseline `713d9685`.

On local preview `a62c2788`, follow the same root links. `?game=battle&entry=new` showed 18 reachable cells. Moving to (0,9) cost one and [advanced to command 3](evidence/replacement/test1-moved.webp) as on the public build. New Game and Continue shared a Graveyard run at `?game=dungeon`. Tutorial used `?game=dungeon&tutorial=1`. [Start encounter](evidence/replacement/runfight.webp) followed `?game=run&entry=new`. Bestiary practice returned without save or record writes. [Unadorned test map](evidence/replacement/other.webp) loaded neither landscape. No routing changes. One [ordinary battle](evidence/replacement/normalBattle.webp) on `1909745b` includes the final link contrast fix (silver, checked in Chromium).

The homepage regression failed on the colour legend before the fix. Early assertions mistook the first preloaded portrait for the active one and expected rotation to keep an open menu. Both corrected. Focused Playwright runs passed Standalone restart with delayed arch (three Chromium and two WebKit profiles), Desert, raised destination under lost art, movement and shot, reduced motion and weather, controller changes and 640 × 240 Radial rotation, reopening and dismissal. Desktop-only and touch-only cases exclude other devices. Existing [combined danger/validity rendering](evidence/danger.png) still applies to the unchanged glyph body. `npm run verify:pr` passed on `a62c2788` in 159 s. The only subsequent runtime edit changed two dock colour variables. Server checks run again on the submitted head. Shared controls and exploration follow. Keep production and performance acceptance separate.

### 1.1 · The doorway

Tested `ec814ab1` at the local preview root against [713d9685](evidence/replacement/old-menu.webp). [Landscape](evidence/replacement/menu1280.webp), [portrait](evidence/replacement/menu390.webp), [short landscape](evidence/replacement/menu844.webp), [saved](evidence/replacement/saved.webp) and [lost artwork](evidence/replacement/lost.webp). Removed the stepped composition. Each orientation requested one painting and the wordmark. Tab reached New Game, Escape cancelled replacement and returned focus, Continue resumed at `?game=dungeon`. Focused menu checks passed on Chromium (14) and WebKit (10) including touch, recovery and image failure. The battle link still showed the old caption at this revision. Next is normal battle entry.

**Implementation plan — [Replace High Ground in ordinary play](cleanup-plan.md).** Use [OpenSpec `replace-high-ground`](../../../openspec/changes/replace-high-ground/tasks.md). The old `sky-below-battle-study` records the experiment. Its task 3.4 was never performed. It does not block implementation.

As of 31 December 2026 the [design](https://github.com/luminari-gurus/tactics-guru-v2/pull/1048), [valley](https://github.com/luminari-gurus/tactics-guru-v2/pull/1050), [orders](https://github.com/luminari-gurus/tactics-guru-v2/pull/1051), [weather](https://github.com/luminari-gurus/tactics-guru-v2/pull/1053), [Ranger poses](https://github.com/luminari-gurus/tactics-guru-v2/pull/1056), [measurements](https://github.com/luminari-gurus/tactics-guru-v2/pull/1061), [collector repair](https://github.com/luminari-gurus/tactics-guru-v2/pull/1059) and [desktop queue](https://github.com/luminari-gurus/tactics-guru-v2/pull/1045) are all on main. The public site still required the study flag on build `08a5eaf5`. Use the entries above to distinguish branch results from delivered changes.

## Historical study evidence

The following links, URL parameters and checks describe the original builds. For current acceptance use the [ordinary entry tests](cleanup-plan.md#verification-and-release).

The offline sheet was exercised in Playwright Chromium and WebKit at 1440 × 1050, 1280 × 720, 390 × 844 and 844 × 390. Three views, grayscale, hidden UI, enlargement and grid toggling passed. Checked 87 local references, image hashes, six opaque contrast pairs and whitespace. The sheet is a desktop study at every width. These results do not certify gameplay.

## 1 · The valley

Use `/battle?sky=still` for Forest Ruins, or append `&sky=still` to a Dungeon URL. The study applies only to Forest Ruins and generated Desert. Omit the option for the original. Art loads after the required content and cannot hold up a turn. The first increment keeps the old HUD and overlays deliberately for a controlled comparison.

| 1280 × 720 Chromium Rail, matched Dungeon checkpoints | Before | Still study |
| --- | --- | --- |
| Forest, `freshDungeon('forest-elite-visibility',41)`, slot 1 | [Before](evidence/base-forest-desktop.jpg) | [After](evidence/still-forest-desktop.jpg) |
| Desert, `savedBiomeEncounter('desert','normal')`, slot 0 | [Before](evidence/base-desert-desktop.jpg) | [After](evidence/still-desert-desktop.jpg) |

Each fixture used `startDungeonBattle(atEncounter(...))` and `openSavedDungeon`. Screens are production bundle captures on base `b94b9669` with and without the changes in this increment. Both retained the same 144 tiles, active actor, camera transform, reachable set, canopy bounds and corner error below 0.001 px. [Battle art and source records](battle-art.md).

Commands in the Linux validation checkout with matching app and test inputs, Node 24.22.3 and locked dependencies

- `npm run build:bundle` and `npm run typecheck` passed.
- `npx playwright test -c playwright.regression.config.ts dungeon.spec.ts -g "Sky Below"` and the same command with `playwright.exploration.config.ts` passed 3 Chromium and 3 WebKit profiles. They compare the real default and study, pick a raised destination, cancel, reload with decorative requests blocked and complete a legal move. Desktop also zooms before picking. Touch evidence is emulated.
- `openspec validate sky-below-battle-study --strict` passed. Early type errors, timeouts using the unavailable rectangle factory, a port collision and misplaced supports were corrected before these captures. The vertical drop now starts at the near face of the last cell. The dry board still has the existing sand and rock treatments.

Local `npm run verify:pr` passed all stages in 156 seconds for this increment, including five core journeys.

## 2 · Orders and intent

The URL option now also applies a scoped skin, semantic paint and a shape legend. Its active lifetime belongs to BattleScene. Orders still use the same selection and confirmation code. The original captures preceded #1045.

- [Desktop Rail](evidence/rail-forest-desktop.jpg) · [Legal shot in grayscale](evidence/rail-forest-desktop-grey.jpg) · [Touch landscape Radial](evidence/radial-forest-mobile-landscape-aim.jpg)
- Separate compatibility run with the source diff of #1045 at `fbc1330e` applied temporarily to the test checkout only — [Desktop with vertical queue](evidence/queue-forest-desktop.jpg) · [Radial](evidence/wheel-forest-desktop-aim.jpg). The left queue belongs to that PR.
- Screenshots exposed a low-contrast current turn, an order overlapping the caption on short screens and validity marks colliding with HP. The fixes separate the current portrait from its name, shorten the landscape wheel and move checks and crosses beside the unit. The combined view needed a separate contrast correction to make the actor number legible.
- `npm run test:unit -- tests/unit/visualIdentity.test.ts` passed 43 checks. The same focused Chromium and WebKit commands as step 1 now exercise three journeys on each profile. The real Ranger previews an unavailable target, cancels, moves to (5,7) and shoots at (8,5). The other journey opens and cancels Radial. These fixtures enter at an active encounter.

The first local `npm run verify:pr` passed in 184 seconds before the last queue and target adjustments. [#1051](https://github.com/luminari-gurus/tactics-guru-v2/pull/1051) review caught colliding danger and availability marks. [Isolated Phaser check](evidence/danger.png) renders `drawStudyMark` at 3× with danger + selected + valid and invalid target flags. Danger is now on the left, availability on the right, each on its own dark ground. Both typechecks and 43 palette tests passed after this fix. The combined flags are a rendering fixture, not a claim of playing a particular healing build.

## 3 · The shower

Use `/battle?sky=1` for motion, `/battle?sky=still` for the quiet version and `/battle` for the control. Append `&sky=1` to a Dungeon link for the same treatment. In Forest Ruins the weather button under Battle tools or More changes this encounter only. The system reduced-motion setting takes priority. Desert stays dry.

[Rain](evidence/shower-forest-desktop.jpg) · [Updraft](evidence/shower-forest-desktop-gust.jpg) · [Afterlight](evidence/shower-forest-desktop-sun.jpg)

The camera moves relative to the distant valley. Air and ripples use a single presentation clock sampled during idle. Foreground accents withdraw during planning. A 36-second cycle lets the rain die away and the pool catch light before the stone. The visual study uses fixed timing for comparison. No change to legal actions or saved data.

The first live reduced-motion switch left the button enabled in Chromium. The existing preference change handler and frame update now synchronize button and effect, including a live switch back. Both typechecks, 44 focused unit checks and 12 cases per browser engine passed in the focused matrix. These images were captured with the same Ranger fixture before the independent danger-symbol correction in #1051, with no danger overlay active.

This increment is [#1053](https://github.com/luminari-gurus/tactics-guru-v2/pull/1053), stacked on #1051. The 24 browser cases also passed with the final danger markers.

## 4 · High Shot

The shipped Ranger remains the idle pose. See [strip production and prompt](battle-art.md#ranger-high-shot). Inspect the [in-engine sequence](evidence/poses-engine.png) from left to right. Movement, picking and damage still come from the same commands. The action animation draws, releases at 18%, shows the result at the existing 45% threshold and restores the original art.

The two focused browser commands with `-g "Sky Below previews"` passed on three Chromium and three WebKit profiles including restored asset, tile, size, origin and anchor checks. `npm run typecheck` and `npm run test:unit -- tests/unit/visualIdentity.test.ts tests/unit/combatPace.test.ts` passed 49 unit checks. A controlled Playwright clock on the same Dungeon fixture produced five matching final active battles by deep equality. Normal 560 ms, Fast 280 ms, reduced 180 ms, normal with the draw image blocked, and reload 76 ms into normal playback. The first interruption probe read before the resumed scene had data. Waiting for player readiness fixed the probe. There was no second action on reload.

## 5 · Performance follow-up

The GPU study and control each passed 18/18 measured samples. The SwiftShader study passed 1/18 and its control 9/18. The Canvas experiment passed 2/18. Preserve [the full results](review.md#measured-cost) and record the next matched comparison on #1047.
