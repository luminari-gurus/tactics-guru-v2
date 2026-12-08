# Issue #407 — Optional dungeon map generator

[GitHub issue #407](https://github.com/luminari-gurus/tactics-guru-v2/issues/407) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/407#issuecomment-7519550549) · [Development branch](https://github.com/luminari-gurus/tactics-guru-v2/tree/work/issue-407-dungeon-generator-setting)

Assignee `moshehbenavraham` · planning base `50655fda91212ac3c8ad9cd4caab48ceb2afa70d` · December 8, 2026

[Previous handoff for #700](issue-700-end-run-recovery-plan.md) · [Earlier handoff for #687](issue-687-first-victory-cutscene-plan.md)

## Implementation handoff

Implementation was authorized December 8, 2026. The [OpenSpec change](../../openspec/changes/issue-407-dungeon-generator-setting/proposal.md) captures the approved scope and its [task list](../../openspec/changes/issue-407-dungeon-generator-setting/tasks.md) tracks verification. The Settings control and both local start paths are implemented. The unsaved path reads the preference when play starts, keeping its preallocated run ID and seed. An unavailable or rejected write keeps the last saved choice and shows feedback. Unit and browser verification are in progress.

- Clean implementation source `291d18e9` passed 168 focused units across the spawn, Dungeon, and pinned ranked replay files on WSL Linux with Node 24.15.0. The unit cases cover both alternate layouts on ordinary and vault floors, save round trips, and equality of same-seed encounter plans and initial battle state.
- The Settings select uses the menu stylesheet for a 44-pixel control and wrapping label. The existing saved manual first-floor journey exercises Sector graph, with the saved automatic journey still using Rooms. The account fixture selects Arena before starting a ranked dungeon so it can check that ranked still starts on Rooms.
- Clean source `c530be52c556aa3ab7cc64db7b9e949fbc405dd9` passed the four selected Chromium menu cases and three selected WebKit menu cases with zero retries or skips. The build used root production preview, Node 24.15.0 and Playwright 1.64.1. The application-load manifest SHA-256 was `1405a2c63fa31b387254b10b8f39719b85d06aeee40283aa807e3ade9de1f485`.
- The desktop WebKit saved-manual first-floor journey passed on the same build. It cleared all three required encounters on Sector graph seed 44, reloaded, descended, and returned to the same Floor 1 descriptor. The retained floor hash is `sha256:668060b76f40c221e437a8b5280dd94fe414ecafe51217dcd5f912012ec226fc`.
- [PR #715](https://github.com/luminari-gurus/tactics-guru-v2/pull/715) is open with `enhancement` and `risk:medium`. The final account fixture and aggregate PR checks are in progress.
- `npm run verify:pr` passed all seven stages on `c530be52`, including 1,881 units and five core browser journeys. The prior implementation source `291d18e9` also passed the aggregate command.
- The initial account runs were blocked by occupied local port 4175. A loopback-only namespace triggered the account fixture's offline path. The normal-network retry on `c530be52` passed session renewal in all three profiles and each profile reached its ranked-layout assertion. The overall suite failed later on guest telemetry requests and a WebKit double-handled route. [PR #702](https://github.com/luminari-gurus/tactics-guru-v2/pull/702) fixed both fixture cases on main. This branch merges `6bb84b07` to pick up the fixes and reruns the affected checks. The merged #700 handoff is preserved in the archive above.
- The first merged Chromium menu pass had one desktop failure while the test tried to focus Continue ahead of the dialog's asynchronous focus restoration. The test now waits for Settings to regain focus before continuing. Product code and the planned interactions are the same.

## Outcome

Add a **Starting floor layout** selector under **Settings → Advanced**. Offer **Rooms (default)**, **Sector graph**, and **Arena**. The browser remembers the choice and applies it when starting the first floor of a new local Dungeon. The saved floor descriptor records the actual generator version, floor seed and map hash so the same floor can be reproduced on Continue or from a save export. Later floors follow the existing depth-based generator policy.

The issue permits a supported subset and a new-run boundary. Starting-floor variety gives the player a meaningful choice immediately and keeps the preference out of ongoing dungeon state. The new control is separate from Map art. Its help text states where it applies, including that ranked dungeons use their prescribed layouts.

## Why this issue

Reviewed 45 open issues and five open PRs, including unlabeled issues and GitHub project associations. #407 had no assignee, linked branch, active PR or formal blocker. [#97](https://github.com/luminari-gurus/tactics-guru-v2/issues/97) and [#184](https://github.com/luminari-gurus/tactics-guru-v2/issues/184) are complete. The standalone Map inspection route already exposes layout choices, and the Dungeon has versioned generators and a descriptor reader that can reconstruct all three proposed layouts. The player-facing control is the missing piece.

The recent ranked-finish and target-preview bugs already have [PR #713](https://github.com/luminari-gurus/tactics-guru-v2/pull/713) and [PR #714](https://github.com/luminari-gurus/tactics-guru-v2/pull/714). The [leaderboard flag removal](https://github.com/luminari-gurus/tactics-guru-v2/issues/676) depends on pilot verification. The [reported defeat clip](https://github.com/luminari-gurus/tactics-guru-v2/issues/711) currently responds with HTTP 200 and `video/mp4`; the reported in-game request failure needs further diagnosis. #407 offers a self-contained change with a clear acceptance path.

## Implementation

1. Add a labeled native select to [mainMenu.ts](../../src/ui/mainMenu.ts), inside an Advanced disclosure. Follow the small optional-storage pattern in [autoCollectLootPreference.ts](../../src/ui/autoCollectLootPreference.ts) in a single dungeon-layout preference module. Store one allowlisted generator ID. A missing or invalid value resolves to Rooms. On a write failure, restore the last readable selection and announce the failure. Changing the control only writes the preference, including when a saved run exists.
2. Thread the choice at the local creation boundary in [startDungeonApp.ts](../../src/app/startDungeonApp.ts) and [DungeonSession.ts](../../src/app/DungeonSession.ts). The initial playable local start, including Play unsaved, and a confirmed local replacement both use the selected layout. Read the preference when starting the run. Continue and recovery load the reviewed descriptor, and the ranked admission and isolated testing paths keep using their existing creation calls.
3. In [dungeon.ts](../../src/domain/dungeon.ts), give the local first-floor creation path an optional generator override. Route it through the existing `floorDescriptor`, `floorGeometry` and `FloorCache` to form the complete floor, including stairs and safe encounter or vault placement. Keep the current generator set, validation, seed derivation, and save envelope. Preserve the depth-derived choices when generating subsequent floors.
4. Document the selector and reproducibility fields in [docs/dungeon.md](../dungeon.md). Use the existing save and export metadata for the applied layout.

**Ablation.** A preference alone would never change a map, and a local creation override without the existing descriptor would break reproducibility. Those are the two functional pieces. The versioned descriptor also supplies the required metadata, so the plan skips new save fields, migration, a second generator registry, and a second metadata display. Legacy generators that exist only in Map inspection, switching a floor mid-run, and ranked customization are outside the selected scope.

## Proof

- **Available choices and reload.** Extend [main-menu.spec.ts](../../tests/main-menu.spec.ts) with a Settings-to-New Game witness. Check labels, keyboard focus on desktop and native touch on portrait and landscape. Select an alternate, reload Settings, start a local dungeon, save it through the normal path, and verify the generator version and map hash in the saved descriptor. Discover and run the focused cases in Chromium with `npm run test:regression` and in emulated WebKit with `playwright.device-acceptance.config.ts`.
- **Geometry and compatibility.** Extend [dungeon.test.ts](../../tests/unit/dungeon.test.ts) and use the existing [spawn coverage](../../tests/unit/dungeonSpawn.test.ts). Check default parity, repeatable seed/version/hash, each supported alternate, safe spawns and reachable stairs or encounters on both vault and ordinary floors, and a read/write round trip. With a different preference selected, Continue must retain the saved descriptor and positions. Confirmed New Game must apply the new preference. Exercise a legal first-floor journey through combat and descent, then return to the saved floor. Use the existing dungeon browser helpers and [WebKit exploration config](../../playwright.exploration.config.ts) for any focused dungeon-only witness.
- **RNG and ranked isolation.** For the same seed and slot, compare encounter plans and initial battle seed/RNG state across generator choices. The changed overworld layout can change the route the player takes. Generator selection itself draws no randomness from battle or reward streams. Run the pinned [ranked replay tests](../../tests/unit/rankedDungeonReplay.test.ts) and the affected ranked-start case in [the Records account harness](../../tests/tooling/records-account.test.mjs) with a nondefault preference.
- **PR readiness.** Run focused units with `npm run test:unit -- <paths>` and qualify the final source with `npm run verify:pr` plus the scoped production-preview browser and account cases above, under [the verification policy](../verification-policy.md). Record test selection, exact commit, build identity and any failures. Playwright emulation covers the device requirement.

## Estimate and open questions

Allow 2–3 hours of active Codex time for implementation, targeted browser and replay verification, and PR preparation. Runner queue time is separate.

No blocking questions. The plan assumes the setting controls the starting floor only, with Rooms as the default. Extending the choice to deeper floors would be a separate product decision.
