# Ranked dungeon replay verification

[The headless verifier](../src/domain/rankedDungeonReplay.ts) takes replay JSON, an issued attempt and the authenticated player ID. Format 1 carries the ruleset, rules version, RNG version, content fingerprint, encounter policy, run ID and seed. The verifier checks this identity against the supported build and the issued attempt before generating the initial dungeon.

Each accepted spatial step, item choice and player battle command is replayed through the dungeon and battle domain. Enemy commands come from the shared planner. This includes the actual step for automatic or manual ground-loot collection. Combat reload markers encode and decode the verifier's own state at a player decision boundary and reset transient undo history. Defeat must be the last boundary. The verifier derives the score from completed encounter slots and cleared floors and rejects envelopes containing supplied totals or snapshots.

A missing input fails when it leaves an encounter or run unfinished or makes a later action illegal. If a shortened transcript is itself a complete legal run, its independently derived outcome is valid for that transcript. Proving fidelity to the original capture over an otherwise legal alternative requires a server-acknowledged input history. Attempt issuance, capture, recovery reconciliation, submission and the checkpoint worker are later increments.

## Reproduction

```sh
npm run test:unit -- tests/unit/rankedDungeon.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonVerifier.test.ts
node --test tests/tooling/ranked-dungeon-browser.test.mjs
node scripts/measure-ranked-dungeon-replay.mjs fixture
node scripts/measure-ranked-dungeon-replay.mjs long
node scripts/measure-ranked-dungeon-replay.mjs walk-limit
```

The browser test uses Playwright Chromium by default. Set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE` for an installed Chromium executable or select
`RANKED_REPLAY_BROWSER=webkit` on a host with Playwright WebKit dependencies.
The test serves only a fixture page and exercises the production battle and
dungeon owners without rendering the UI. It compares the Node result, the
browser result, the saved combat boundary, the persisted state after a real
page reload and uninterrupted browser play. In Chromium 158.0.8127.0 and Node
24.22.3, all five terminal battle hashes and the terminal dungeon hash matched.
Seed 64 reached defeat on floor 2 with 1 floor cleared and 4 battles won.

## Runtime and checkpoint budgets

The benchmark bundles the verifier for Node, generates inputs in a separate
process and measures each replay in a fresh process with cold dungeon caches.
CPU time is user plus system time. Peak RSS includes Node, the bundled content
and the replay, with a 57–60 MiB baseline. The
measurements are single runs from a Linux x64 AMD EPYC 9V74 workspace with Node
24.22.3. Startup, fixture generation and bundling are outside the CPU and wall
timer. The four-floor trace uses the existing Fighter acceptance policy and
reaches defeat after 10 legal battles. The movement stress case adds 7,600 legal
steps to this same run and keeps the combat mix fixed.

| Trace | Accepted inputs | Payload bytes | CPU | Wall time | Peak RSS | Largest reload save |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Seed 64 fixture, five battles | 208 | 8,882 | 9.67 s | 8.40 s | 162 MiB | 11,723 B |
| Four-floor run, ten battles | 426 | 17,111 | 14.51 s | 13.35 s | 161 MiB | 23,300 B |
| Four-floor run near movement limit | 8,026 | 47,537 | 15.98 s | 14.62 s | 229 MiB | 23,302 B |

The current verifier rejects inputs above 256 KiB of UTF-8 JSON, 8,192
primitive player inputs, 12,288 resolved battle commands, 32 generated floors
or 64 reloads. These bounds limit the proof and apply regardless of client
claims. The four-floor trace does not qualify the maximum floor depth,
combat count, reload frequency, concurrency or deployment host.

Use a dedicated Node worker for incremental verification before enabling
production submissions. A single four-floor replay uses roughly 15 CPU seconds,
so a full rerun on submission exceeds a 2 CPU-second job target. Start with one
worker per 384 MiB RSS budget and target at most 256 KiB for each server-owned
checkpoint, within the existing 1 MiB save-envelope ceiling. Benchmark chunks
and the highest admitted floor on the deployment host before setting the
production admission limits, CPU timeout and concurrency. Persist the verified
input offset, attempt and ruleset identity, domain state and any live battle
continuation history required for exact undo and enemy-turn parity. Ordinary
browser reloads deliberately clear that history. A resumable verification job
must preserve it unless the replay itself contains a reload.
