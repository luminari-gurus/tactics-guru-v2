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
