# Find where WebKit loses time during a saved move

[Issue #1152](https://github.com/luminari-gurus/tactics-guru-v2/issues/1152) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/1152#issuecomment-8267152972) · [Planning base](https://github.com/luminari-gurus/tactics-guru-v2/commit/370eea1def8c89f5c9cd3ab1228218e8f7b51a2c)

## Outcome

Identify which part of a warm, accepted move costs more than a frame and bring movement p95 within **33.4 ms** without losing a save, changing input behavior or hiding a slow interval. The [original comparison](https://github.com/luminari-gurus/tactics-guru-v2/issues/1152) on VM 02 measured WebKit p95 of 53/53 ms on desktop, 46/53 in portrait and 77/145 in landscape on `ecdb5b2c`. With #1149 it measured 54/53, 46/48 and 57/56. Idle p95 was 17 ms and dispatch p95 was 1 ms. These observations leave the cause open.

## Files and investigation

1. Reproduce the [existing warm-floor case](../../tests/dungeon-exploration.spec.ts#L1665) on idle self-hosted capacity. Use the same VM, browser binaries, rendering backend, power and cache conditions for both builds. Record the base and candidate SHA, lockfile and build hashes, runtime versions, load and profile. Run each command separately and copy out its artifacts before the next run.
2. On a diagnostic build only, time the click through [submitMapStep](../../src/app/startDungeonApp.ts#L131), [DungeonSession](../../src/app/DungeonSession.ts#L682) and [stepDungeon](../../src/domain/dungeon.ts#L1080). Separate the wait for [both writer locks](../../src/persistence/dungeonStorage.ts#L644) from validation, encoding, storage and publication. Correlate each sample by revision.
3. Follow `publishSpatial` through `report` and `onChange` to [renderDungeon](../../src/ui/dungeon.ts), snapshot serialization and [DungeonMap](../../src/ui/dungeonMap.ts#L236). Compare dirty-cell updates, layout and scrolling with the frame trace. Check how much time the [sampling loop](../../tests/dungeon-exploration.spec.ts#L718) spends reading the snapshot. An inexpensive click alone says little about this work.
4. Recheck the suspected cost by changing one measured operation in isolation. If encoding dominates, look for repeated work on the exact same revision. If rendering dominates, narrow only redundant changes to unchanged cells or layout. Fix the demonstrated cause in its owner and test its correctness boundary. Remove temporary probes before measuring the candidate.

## Non-goals and ablation

Keep the existing test, browser matrix, lock order, durable write before publication, refusal behavior, focus and visible cells. No permanent profiler, new caching layer, delayed saves, frame filtering or budget increase. The test warms a real battle and adopts a constructed five-floor save through recovery. Its 36 × 36 map has 1,296 cells, below the 4,096-cell threshold for sparse rendering. It does not measure a naturally earned fifth floor.

## Proof

```sh
npm run build
npx --no-install playwright test -c playwright.exploration.config.ts -g 'warm maximum-size floor step' --workers=1 --retries=0 --repeat-each=2
npx --no-install playwright test -c playwright.regression.config.ts -g 'warm maximum-size floor step' --workers=1 --retries=0 --repeat-each=2
```

- For each build retain all twelve results across desktop, portrait and landscape on both engines. Keep `warm-maximum-floor-step-performance.json`, screenshots and failures alongside the [additional Linux and Windows observations](https://github.com/luminari-gurus/tactics-guru-v2/issues/1152#issuecomment-8265995244).
- Require 40 idle intervals, 20 accepted dispatch samples and every interval across 40 further accepted moves. Check the exact positions and revisions, final +60, primary equal to the published state, same document and single connected canvas, visible focused map and no page errors. Both dispatch and movement-frame p95 must pass per run. Report incomplete or failing samples separately.
- Apply the [verification policy](../verification-policy.md) to the actual repair. For save changes exercise stale writers, quota refusal and reload. For map changes cover focus, scrolling, markers and touch. Include `npm run measure:fit`, typechecks, the affected legal Dungeon journeys, current-head PR verification, independent review and the [risk gate](../pr-risk-gate.md).
- If the evidence cannot distinguish runner load from application cost, publish the comparison with the unresolved interval and keep #1152 open.

## Implementation and measurements

On VM 02 the [timing probes](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53053010840) showed fast input, locks, validation and DOM updates on the desktop, followed by a much longer wait for the next rendered frame. A [first candidate](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53052116896) that removed stacked lighting shadows passed locally but regressed on that VM. It was removed.

[Separating controls, cells and status](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53055496346) and [checking the real marker geometry](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53056059093) isolated two sources of repaint. Changing the set of generated tile overlays was expensive. Redrawing the remote text summary in the same frame also widened the work. Keep the overlay in place on revealed tiles and update its paint. Update player position, map accessibility, saved revision, button state and hit targets immediately. Allow 100 ms of quiet before announcing the secondary cell and discovery totals. Immediate feedback replaces a queued announcement, and disposal cancels it.

### Uninstrumented WebKit frame p95 in milliseconds

| Build on VM 02 | Desktop | Portrait | Landscape |
| --- | --- | --- | --- |
| Control 9d70f0b2 | 52 / 53 | 46 / 48 | 56 / 58 |
| Discarded fb1dc51a | 54 / 68 | 57 / 57 | 72 / 65 |
| [Stable overlays afd3636c](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53056246782) | 22 / 23 | 24 / 25 | 22 / **50** |

Each sample completed 60 accepted moves. The second landscape recording retained five consecutive intervals of 49, 60, 50, 39 and 56 ms. Its idle p95 was 17 ms and dispatch p95 was 1 ms. No cause has been established for that burst. All six Chromium cases passed. Preserve the failure when comparing further measurements.

The separate local Linux run passed all 12 cases on afd3636c. WebKit measured 20 / 19, 18 / 17 and 18 / 17 ms. The first exploratory baseline also had an incomplete Chromium landscape navigation while the preview was being rebuilt. A fresh isolated control completed all six Chromium cases and failed the WebKit desktop limit once at 35 ms. The VM comparison above uses its own control and build receipts.
