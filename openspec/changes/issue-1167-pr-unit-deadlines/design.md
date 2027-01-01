# Design

## Context

Both heavy Dungeon files ran during the concurrent leaderboard integration and three other Vitest workers. A late sprite comparison also exceeded five seconds. The historical receipts lack host CPU counters.

## Decisions

Keep file isolation. Run the two long Dungeon files together after the regular pool and before single-worker ranked replays. Native Buffer equality still checks every byte. Guard the boundary after asynchronous Party polls so an expired journey cannot act on the next synthetic document.

## Risks and checks

A separate group can increase elapsed time. Check exact file membership and deadlines, compare complete case IDs and measure the whole command on VM 01 twice. Keep the original failure visible and record load without collecting process arguments.

## Evidence before scheduling

[Attempts 1 and 2](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53122362397) both tested 165d06e52e240b4453392c204074ad5b7243a2cd on VM 01 with Node 24.22.2. Tooling took 23.2 vs 13.7 seconds, leaderboard 85.8 vs 44.4 and units 395.1 vs 298.1. The first build took 3.1 seconds and the second 2.6. The second command passed in 361.9 seconds. The first failed six cases and stopped before types and journeys. The late Ember comparison began 245 seconds into unit execution after leaderboard finished. Competition with that job alone cannot explain the entire slowdown.

A disposable copy of the L3 journey in WSL on 17c7e736 delayed the Shield confirmation poll past the unchanged five-second timeout. A sentinel installed the next synthetic document and checked 400 ms later whether the old journey had returned from its wait. A plain busy loop alone was timing-dependent. Holding the poll condition false until 350 ms after 4.85 seconds of synchronous delay reproduced the overlap. The base failed both checks. With the lifetime guard, the forced deadline still failed and the sentinel passed. This demonstrates a failure mechanism, without attributing the historical Shield assertion to it.

## Qualification on tactics-browser-01

Two manual PR verification jobs on bcc68bff, with ordinary caches and the same six available CPUs, ran in series. Each passed 3,073 unit tests, both builds, tooling, leaderboard, both type checks and all five core journeys without retry. Active job durations exclude queue time.

| Run | Active job | Command | Units | One-minute load range |
| --- | ---: | ---: | ---: | ---: |
| [53130800883](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53130800883) | 390 s | 372.0 s | 328.0 s | 3.37–7.06 |
| [53131119056](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53131119056) | 391 s | 373.0 s | 329.9 s | 3.18–6.86 |

The two journey files started 230.6 and 233.1 seconds into the unit timelines, after the leaderboard process exited. Level-up healing took 2.01 and 1.97 seconds. The four affected Party tests stayed below 2.2, 7.0, 14.8 and 15.2 seconds respectively. The sprite comparison took 53 and 51 ms. Free memory stayed above 4.5 GB. Host load is a sample, not proof of a specific cause for the old slowdown.

The sorted test-relative path and full test name pairs (tab-separated, newline terminated) from both units.json files and the [preceding PR selection](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53128696807) have SHA-256 2fe7907c36177ce2cb905189563b03e78778c7e61a010ee3f13ac3e14dfb94d8. Before/after Vitest discovery on 17c7e736 also matched. Compared with that successful prior selection, the narrower scheduling cost about 27 seconds in units. Both commands retained over 100 seconds of margin. Shared host workload was not independently controlled.
