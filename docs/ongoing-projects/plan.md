# Issue #928 — Restore reliable PR verification within the existing time budget

[Issue #928](https://github.com/luminari-gurus/tactics-guru-v2/issues/928) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/928#issuecomment-8011359884) · [Build-time background](build-times.md) · [Previous handoff (#758)](issue-758-dungeon-revive-kit-copy-plan.md)

Assignee: `moshehbenavraham` · Planning base: `17f6fd93c72e7a28ea65291aa607c7f8e3adf4ee` · Development branch: `work/issue-928-reuse-encounter-geometry`

Status: implemented and verified in [PR #948](https://github.com/luminari-gurus/tactics-guru-v2/pull/948), ready for human review. Remaining: merge, then archive the OpenSpec change and decide where to track the separate journey timeout below.

Working checkout: `~/projects/tactics-guru-928` in WSL (a native clone, much faster than the OneDrive mount). Spec: [`openspec/changes/issue-928-reuse-encounter-geometry`](../../openspec/changes/issue-928-reuse-encounter-geometry/proposal.md).

## Outcome

`npm run verify:pr` finishes well inside its existing eight-minute budget again, with every current assertion, isolation boundary, required check and time limit unchanged.

## Cause

The `units` stage grew. The other stages did not, apart from run-to-run variation.

| Passing run | Units | Leaderboard | Journeys | Gate total (limit 480s) |
| --- | --- | --- | --- | --- |
| [51050741213](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/51050741213), Dec 22 11:54 UTC | 229s | 56s | 40s | 282s |
| [51329811526](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/51329811526), Dec 23 12:16 UTC | 398s | 56s | 40s | 451s |
| [51453153711](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/51453153711), #922, now on main | 393s | 81s | 55s | 461s |

- Between the first two runs, summed test-file time rose from 781s to 1,340s across four workers. Essentially all of it is in the ranked Dungeon replay tests; other files moved by about a second or less.
- CPU profiles of three slow cases (replacement, victory, v1 replay) spend 62–64% of their time in `resolveDungeonEncounterGeometry`. Every accepted battle command calls `readDungeon`, which rebuilds the battle, which generates and fully validates the same battlefield again.
- For a given battle seed and encounter selection the result never changes, and the returned map and descriptor are already frozen. The new tests replay many more commands, so they exposed the repeated work. Live battles and the replay worker use the same path.

## Implementation

One PR, two files.

1. [`src/domain/dungeon.ts`](../../src/domain/dungeon.ts): in `resolveDungeonEncounterGeometry`, remember the last successful `resolveBattlefield` result, keyed by `canonical({ seed: battleSeed, selection })` (with one entry, hashing the key adds work and saves nothing). The content catalog is derived from the selection, so the key covers every input. Keep everything after it running on each call: the `sameBattlefield` comparison with the saved descriptor, the enemy projection and the living-hero spawn filter. Do not remember failures.
2. [`tests/unit/dungeonEncounterGeometry.test.ts`](../../tests/unit/dungeonEncounterGeometry.test.ts): extend the existing cases. Repeated queries for one encounter resolve once; a different seed or slot resolves again. With the result already remembered, a tampered `mapHash` still returns null and a changed party still changes the hero spawns.

## Ablation

- **Kept:** one remembered result. Only one battle is active at a time, and a prototype with a single entry performed like one with a 16-entry cache, so there is no eviction policy, capacity setting or new module.
- **Dropped:** caching at the other two `resolveBattlefield` calls. Floor creation runs once per floor, and save admission already skips repeats through `admittedEncounters`.
- **Dropped:** rewriting `routeDistances`. It is the hottest function, but enemy AI depends on its ordering and the repeated calls are the actual problem.
- **Dropped:** sharing prepared fixtures between test files, or cutting replays from the tests. Both weaken isolation or assertions and leave the repeated work in the app and replay worker.
- **Rejected by the issue:** more workers, a longer budget, retries, or moving tests out of the gate.

**Non-goals:** the draft diagnostic in #930, the mobile fixture layout in #945, runner checkout and network delays, save formats, ranked rulesets, and any gameplay change.

## Proof

A throwaway prototype on the planning base, not committed, passed its 43 selected tests and the domain typecheck. Local file times, with the baseline and prototype measured in separate runs:

| Test file | Baseline | Prototype |
| --- | --- | --- |
| `rankedDungeonChoices` | 57.5s | 19.1s |
| `rankedDungeonVictory` | 51.6s | 16.5s |
| `rankedDungeonV3` | 46.5s | 17.0s |

### Result

[Run 51457125559](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/51457125559) passed for PR head `55c7a61f` (tested as GitHub's merge commit `12537279`) on the same runner in **283s**, against 461s for run 51453153711. Later commits on the PR change documentation only.

| Stage or file | Before | After |
| --- | --- | --- |
| Units | 394s | 225s |
| Leaderboard | 81s | 39s |
| Journeys | 55s | 46s |
| `rankedDungeonReplacement` | 132s | 39s |
| `rankedDungeonDefeat` | 108s | 31s |
| `rankedDungeonRecovery` | 97s | 29s |
| `rankedDungeonReplay` | 75s | 20s |
| `rankedDungeonChoices` | 72s | 20s |

Summed test-file time fell from 1353s to 789s. All 2,731 baseline tests still ran and passed, plus one new case. The local gate passed at the same commit in 166s on a different machine.

### Checks

1. Focused: `npx vitest run tests/unit/dungeonEncounterGeometry.test.ts tests/unit/dungeon.test.ts tests/unit/dungeonBattle.test.ts tests/unit/rankedDungeon`. The pinned replay state hashes must not change.
   Done: 344 tests in 17 files passed (this list plus `dungeonEncounters.test.ts`), with both typecheck scopes and lint. The new reuse case failed before the change.
2. Aggregate: `npm run verify:pr`, which covers all units, the leaderboard and replay worker, both TypeScript scopes, builds and the five core journeys.
3. Hosted: one complete exact-head `PR verification` run under the ordinary gate. Compare its stages and per-file times with run 51453153711, confirm that no existing test was removed or skipped, and post the comparison on #928.

| Acceptance criterion | Covered by |
| --- | --- |
| Identify avoidable overhead using comparable timings | Cause and Result above |
| Preserve assertions, isolation, checks and budgets | No gate, config or existing-assertion changes |
| Complete exact-head verification before merging #906 | Already met: [run 50350017113](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/50350017113) passed at `235f7350`, and #906 merged on Dec 18. The PR adds a fresh run. |

## Estimate

**20–30 minutes** of agent time: a few minutes for the change and tests, the rest waiting for one local and one hosted gate run. Runner queue time and human review are separate.

## The separate journey timeout

- [Run 51450376821](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/51450376821) also failed because the desktop battle-resume journey exceeded its own 30s limit in `selectOption`. That is a different limit from the gate budget, and this change does not address it. The saved trace shows the action was only the one running when time ran out, after 268ms. Browser setup had already used 18.3s of the 30s, 13.9s of it creating the browser context. The WebKit case spent 30.9s in setup and never reached its test body. The time went to browser startup on the runner, not to battle code. Why the runner stalled is not established.
- The risk is still live. The same desktop case took 25.9s of its 30s limit in the passing run above, 23.5s in run 51050741213 and 14.1s in run 51453153711. [Run 50142089065](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/50142089065) on Dec 17 failed it with `Core graphics setup exceeded 15000ms`.
- `graphics-setup.json` in the run artifacts shows the slow step: creating the first WebGL context took 13.5s in the passing run above and 11.4s in run 51050741213, against about 1.5s in runs 51453153711 and 51450376821. The probe is in [`tests/helpers/coreGraphics.ts`](../../tests/helpers/coreGraphics.ts).
- Next step: find out why the first browser and WebGL start is sometimes slow on `tactics-browser-01` before changing anything. Do not raise the 30s limit or add retries.
- The PR uses `Refs #928`; whether to track this in #928 or its own issue is a maintainer decision.
