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

## Next independent slice

Add a shared, opt-in in-memory seven-board stepper alongside
`processInputs`, with no live caller. Stop after 24 accepted transitions,
including inside a walk or combat group. Retain the exact input and decision
cursor, party ledgers, progress and transient battle state including undo,
queued enemy commands and the last reload. Test both recordings against the
existing uninterrupted reducer, including pauses during enemy turns. Require
the same final score and state hash and no prefix replay between steps.

The existing combat loop consumes the group and reconstructs transient state
at reloads. Artificial reloads would change undo and enemy behavior. A queue
wrapper cannot safely pause that loop. Keep the existing signed format and
[#1039 restore path](restore.test.mjs) intact while testing the stepper.
Durable encoding and legacy checkpoint handling require separate verification
before routing any jobs to it.
