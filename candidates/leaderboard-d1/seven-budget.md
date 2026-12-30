# Seven-feat verification before lease renewal

Measured against main `dda71f60632be50b6eba39e1ab3e90d2555b1c15` with the
[local diagnostic](sevenBudget.test.mjs). Run
`"$MF_ROOT/node_modules/.bin/tsx" --test sevenBudget.test.mjs` after the
[offline setup](README.md#reproduce-from-this-directory).

## What runs in one delivery

The [ordinary reducer](../../src/domain/rankedDungeonReplay.ts) checks the
24-unit budget before each step, including each enemy command. The
[seven-board finish verifier](../../src/server/leaderboard/productionFeatFinish.ts)
splits only at the last eligible reload. Without one, it verifies the entire
recording in a single call. With one, the signed prefix is durable but
[openProductionCheckpoint](../../src/domain/rankedProductionFeatReplay.ts)
calls `fromStart` to replay it and compare the exact serialized checkpoint
before applying the suffix. [Delivery](verifier.mjs) awaits renewal only
after the synchronous verifier returns.

On the fictional seven-board run with four earned picks, twelve encounters,
eleven wins and three floors, the prefix accounted for **634** accepted
transitions. Only **98** remained. Reopening and finishing therefore covers
**732** transitions in the second call. These counts come from verifier
progress, counting cells, items, commands including enemies, reload markers
and one unit per feat pick. They exclude speculative combat probes, decoding,
signing and serialization. They describe accepted work, not CPU instructions.

One local sample on Node 26.12.1 and the README's pinned Miniflare/workerd
versions follows. Durations in milliseconds are observations, never test gates.

| Call | Node wall | Node thread CPU | Local workerd queue wall |
| --- | ---: | ---: | ---: |
| Prefix | 615.5 | 614.9 | 663.2 |
| Resume | 723.8 | 723.1 | 782.5 |
| No reload markers | 715.3 | 714.7 | unmeasured |
| Duplicate | unmeasured | unmeasured | 1.4 |

Node samples wrap synchronous verification after fixture creation. Queue
samples include local event dispatch and D1 I/O. The first event lacks a
producer to retain the checkpoint for inspection. The test restarts workerd
and explicitly delivers the continuation. A D1 trigger observes one successful
renewal per committed revision. Synthetic expiry at the first renewal in a
separate attempt discards the output. The duplicate leaves one matching result.
The measured calls did not exhaust 60 seconds. Workerd CPU, maximum-size
runs, contention and hosted capacity remain unmeasured.

## Opt-in in-memory reducer

[Seven slices](sevenSlices.mjs) uses the shared replay decoder, ledger,
world, encounter and single-command combat operations. Only the local
[parity test](sevenSlices.test.mjs) calls it. Run
`"$MF_ROOT/node_modules/.bin/tsx" --test sevenSlices.test.mjs` after the same
offline setup. The delivery measurements above still describe the jobs Worker.

Call `startSevenSlices({ attempt, receivedAt, replay })` on a fresh fictional
seven-board recording. The decoder checks the original receipt against the
issued window and validates the descriptor and input limits once. Invalid
framing or an existing checkpoint returns null. The returned function owns
one mutable replay. Call it with no arguments for 24 units or a smaller
positive integer for testing. Each accepted cell, item, feat, combat command
(including enemy actions) or recorded reload costs one unit. Preparation,
world validation and final serialization still have separate costs.

A pending result reports the next group and cell or player decision, cumulative
command and reload counts, queued enemy count and previous-move presence.
An enemy command can advance the command count without consuming a player
decision. The returned cursor is a detached observation. Resume by calling
the same function again. Its private state keeps the projected encounter,
party, dungeon, receipts, pending commands, undo history and reload boundary.
A pause neither reconstructs the prefix nor injects a reload. Completion or
invalid input ends the session. Completion returns unsigned format-1 bytes
for comparison only. The experiment cannot authenticate a stored token,
authorize a result or replace the existing verifier.

On the #1041 run, the 24-unit budget takes 31 calls with eight pauses
during queued enemy work. The test checks every cursor against cumulative
work and compares complete checkpoint bytes, state hash and score with
uninterrupted replay and Node finish. It also exercises one-unit pauses,
the no-reload recording, and a move, undo and repeated move across pauses.

## Next checkpoint

Test a versioned round trip of verifier-owned state at arbitrary pauses,
including a queued enemy turn and undo. Rebuild the encounter from its
original contact revision and require byte-identical completion after
restart. Measure encoded size against the existing signed 256 KiB cap.
Do not route jobs until authentication, legacy token compatibility,
[#1039 restore](restore.test.mjs), lease loss, duplicate settlement and
hosted budgets are separately verified. Losing this in-memory function
currently requires starting over.
