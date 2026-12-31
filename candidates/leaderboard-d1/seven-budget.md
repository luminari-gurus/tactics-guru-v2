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
world, encounter and single-command combat operations. Only local tests call it, including the
[in-memory parity test](sevenSlices.test.mjs). Run
`"$MF_ROOT/node_modules/.bin/tsx" --test sevenSlices.test.mjs` after the same
offline setup. The delivery measurements above still describe the jobs Worker.

Call `startSevenSlices({ attempt, receivedAt, replay })` on a fresh fictional
seven-board recording. The decoder checks the original receipt against the
issued window and validates the descriptor and input limits once. Invalid
framing or a checkpoint without a key returns null. The returned function owns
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
for comparison only. Only the opt-in mode below authenticates candidate tokens.
Neither mode authorizes a result or replaces the existing verifier.

On the #1041 run, the 24-unit budget takes 31 calls with eight pauses
during queued enemy work. The test checks every cursor against cumulative
work and compares complete checkpoint bytes, state hash and score with
uninterrupted replay and Node finish. It also exercises one-unit pauses,
the no-reload recording, and a move, undo and repeated move across pauses.

## Signed local restart witness

Pass a dedicated fictional key (at least 32 bytes) as the second argument
to `startSevenSlices`. Each pending slice then includes a signed checkpoint.
Supply that token as `checkpoint` on the same job with the same key to
reopen. The [local codec](sevenContinuation.mjs) signs a separate versioned
format bound to the serialized issued attempt, original receipt and exact
replay text. It authenticates before reading the cursor. A mismatched token
returns null. Oversize output fails closed. Keep the key with the trusted
verifier. The cursor is trusted writer state, never player-provided progress.

Reopen checks the original replay framing and pins again. It decodes the
world and ledgers and rebuilds the active encounter at its contact revision.
The signed cursor preserves the live undo snapshot, queued commands, last
reload and receipts. No consumed actions run again. The existing Node finish
token is incompatible and rejected. The candidate never feeds a partial
cursor into the live verifier.

Run `"$MF_ROOT/node_modules/.bin/tsx" --test --test-concurrency=1 sevenRestart.test.mjs sevenSlices.test.mjs`.
The [restart test](sevenRestart.test.mjs) reopens every pending slice.
At five selected pauses the [writer process](sevenRestartChild.mjs) exits
after writing only the token to a temporary file. A new Node process receives
the original job and fixture key separately. Both recordings finish in 732
accepted units and match uninterrupted format-1 bytes, state hash and score.

| Recording | Replay bytes | Signed token bytes at process exit | Peak sampled signed bytes |
| --- | ---: | --- | ---: |
| Earned picks and reloads | 20,596 | 13,036 after reload, 13,054 with enemy actions queued, 42,880 at unit 634 | 44,234 |
| Move, undo, repeat | 20,637 | 14,290 before undo, 12,887 after undo | 43,960 |

The replay and signed token each retain their independent 262,144-byte cap.
These are fixture observations. The unit 634 world and progress fields also
match the original Node prefix. The bound of 24 accepted actions per call
does not bound CPU, decoding, signing or total elapsed time.

## Local Worker and D1 restart

Run `"$MF_ROOT/node_modules/.bin/tsx" --test sevenWorker.test.mjs` with
the offline setup above. The [fixture consumer](sevenWorkerFixture.mjs)
runs only in [these tests](sevenWorker.test.mjs), with a dedicated disposable
D1 database containing one fictional seven-board job. It calls the signed
reducer once per delivery. Only the run reference travels on the queue.
The existing jobs Worker and ordinary verifier remain unchanged.

The first 15 direct workerd queue events use a synthetic clock after cutoff
and omit the producer so the harness controls redelivery. At revision 15
(360 accepted transitions) the token holds queued enemy commands. Dispose
Miniflare with an outstanding lease and reopen the same D1 directory.
A duplicate cannot advance the busy job. A replacement lease at the same
revision fences the previous holder even with a stale pre-expiry clock.

Reopen again after simulated expiry with the real local clock and a
Miniflare producer and consumer. A manually invoked scheduled sweep starts
the remaining deliveries. Each new delivery authenticates the D1 token,
restores the encounter and advances from the saved cursor. A test-only
trigger records all 30 pending tokens for byte comparison with Node.
Revision 31 settles the same score and state hash as the SQLite reference.
After another restart, duplicate delivery and a late write leave the same
terminal receipt, settlement ID and single result.

The measured replay was 20,596 bytes. The revision 15 signed token was
23,987 bytes and the peak was 44,236 bytes. Both independent limits remain
262,144 bytes. The 24-transition budget does not bound CPU or wall time.

A second test supplies a genuine legacy Node token. The fixture requests
retry without replacing that progress. The harness explicitly selects the
original jobs Worker after lease expiry and verifies the original result.
This demonstrates separate readers, with no automatic dispatch by format.

## Remaining gates

Next, copy a pending revision 15 token through the [clean-target restore](restore.test.mjs)
path and prove the restored job resumes on a fresh local Worker. Before
routing, establish trusted format selection, key lifecycle, worst-case
artifact sizes and hosted capacity. Local tests do not establish concurrent
hosted delivery or retry timing. A valid signature alone does not identify
the latest committed revision.
