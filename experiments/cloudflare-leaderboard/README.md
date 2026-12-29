# Fictional leaderboard experiment

**Try D1 first for relational standings.** The existing leaderboard needs shared player
and ruleset records. A single database can join those records and apply a deletion
or disqualification consistently. Consider one SQLite Durable Object per ruleset
if a board needs serialized decisions or live coordination. Keep verification
separate in either case. The local timing gap alone does not justify a migration.

This directory is opt-in. No app import, package script, route, CI job, deployment
config or account is needed. The Worker accepts only built-in fixture indices.
Never connect it to real results, accounts or rewards.

## Reproduce from this directory

Node 26.12.1 on macOS arm64 was used. No root install is needed.

```sh
node --test unit.mjs
(
  set -eu
  export MF_ROOT="$(mktemp -d)"
  trap 'rm -rf "$MF_ROOT"' EXIT
  npm install --prefix "$MF_ROOT" --no-save --no-audit --no-fund miniflare@4.20260730.0 tsx@4.23.15
  "$MF_ROOT/node_modules/.bin/tsx" --test dispatch.test.mjs
  node witness.mjs
)
```

* **Portable** — two Node SQLite tests exercise a shared database and separate
  databases. They check every insert, repeat (zero changes), and both boards
  against [RankedStandings.publicBoard](../../src/server/leaderboard/standings.ts)
  on independent in-memory tables. The reference prefixes run IDs by board to
  preserve global uniqueness. It never constructs the server or calls its API.
* **Local runtime** — Miniflare 4.20260730.0 with workerd 1.20260730.1 dispatches
  through the Worker fetch entry point on ephemeral loopback, with Worker egress
  denied. Miniflare 5.20261217.1 rejected this constructor format before startup.
  The witness initializes local D1, checks empty/default/explicit/unavailable
  boards, fixed fixture bounds, repeated receipts and independent boards, then
  disposes and starts a new runtime on the same temporary storage without
  reseeding. Both adapters passed, including parity after repeated calls.
  This proves local restart behavior only. No hosted tests, browser tests or
  app regression suite ran. No app consumer changed.

The static catalog represents two already-open compatible rulesets. The reference
also contains future and incompatible rulesets. Eligible rows require an alias,
an active player and no disqualification. Choose each player's best by floors
then battles descending, break ties by earliest acceptance then run ID, rank
by score alone with gaps, and cap at 20 before tagging case-insensitive alias
collisions. Fixtures include a disqualified best with a visible fallback.
The Worker snapshots eligibility on insert. It does not process later changes.

The key is (board, fictional run). A completion is already trusted and terminal.
Inserting once and reading the stored run returns the same verified receipt on
ordinary retries. This only models the terminal response shape of
[finishJobs](../../src/server/leaderboard/finishJobs.ts). No alternative payloads,
digest conflicts, pending states, ownership checks or rejected jobs are modeled.

## Separate local D1 dispatch witness

Run the tsx test above independently of the standings benchmark. The temporary
install supplies a TypeScript loader and Miniflare only. The test calls a local
D1 binding directly and uses a callback to capture serialized messages. There
is no Queue binding, scheduled trigger, HTTP handler or remote service.

[Dispatch](dispatch.mjs) models one already admitted fictional attempt. Its
pending row doubles as the durable dispatch record. Enqueue returns a stored
receipt before the caller runs a sweep. A sweep may send the same run ID until
a consumer claims it. Each claim reads the pinned player, board, seed and
evidence from D1. A revision, unique lease ID and 60-second expiry fence each
write as in [Node finish jobs](../../src/server/leaderboard/finishJobs.ts).
One conditional update stores the terminal score and state hash with the
receipt and clears both evidence fields. This isolated table does not feed
standings, implement rejection or expiry policy, or grant rewards.

[The test](dispatch.test.mjs) records 2,000 legal backtrack pairs with the
[long gameplay fixture](../../tests/fixtures/replays/rankedDungeonLongFixture.ts)
and groups each walk step separately. The replay measured 140,725 UTF-8 bytes.
A 34-byte JSON body carried only the run ID. The test checks the exact body,
without measuring provider metadata. Both evidence limits remain 262,144
bytes. Multibyte over-limit strings exercise rejection only.

After restart before send, competing deliveries produced one claim. Restart
with a leased checkpoint allowed reclaim at expiry. The real Node verifier
resumed from D1 with an ephemeral in-memory test key. Across 194 committed
slices the largest signed checkpoint measured 33,875 bytes. Reclaim at the
last slice, stale commits and post-restart redelivery left one verified row
on the original ruleset matching uninterrupted verification (three floors,
nine battles and identical state hash).

### Large signed checkpoint

The [survey fixture](survey.ts) uses the existing ranked v3 rules with
fictional seed 1761. It records legal movement, combat, reloads and item
choices. Opening waits let enemies approach. After clearing floors 4–7,
the party walks alternating rows of each arena, adding distinct visited
and revealed cells to the retained floor history. The same single-step
walk grouping produced a 204,845-byte replay and a 31-byte run ID message.

The first signed checkpoint above 131,072 bytes measured 131,730 bytes
at revision 259. The test commits it, claims the next slice and disposes
Miniflare. After reopening the same D1 directory, it checks that only an
expired lease can be reclaimed and the returned checkpoint matches byte
for byte. A fresh Node verifier uses the same ephemeral key. The peak was
152,848 bytes across 275 committed slices. Uninterrupted and resumed
verification agreed on the complete result, including nine cleared floors,
31 wins and the terminal state hash. A final restart and duplicate delivery
left one verified row with the pinned ruleset, score and hash, and cleared
both evidence fields.

These measurements use the existing replay verifier on base
`c3049d6a075518bf09b0e326a8fe49344bbd2575`. They establish a reachable
size, not a maximum. The [migration plan](MIGRATION.md) tracks the remaining
hosted transport, candidate verifier and reward checks.

## Local measurements

Base `4c9b6f4e8cd1dca768a173ef08207136c03b8fb4`. The measured Git tree covers only
the five `.mjs` files in this directory, excluding both Markdown files. Its ID is
`9f822b3749c861fb67db1059b176014c2ebd81b2`. Three rounds in one
restarted runtime, reversing engine order in round two. Each cell is nearest-rank
p50 / p95 wall milliseconds over 100 serial requests after 10 warmups per cell.
Includes local dispatch through JSON decoding, excludes assertions. Every response
was checked. Moon has 110 completions and returns 20 rows, sun has one.
Repeat is an existing finish, not a fresh write.

| Round | DO read | D1 read | DO repeat | D1 repeat |
| --- | --- | --- | --- | --- |
| 1 | 0.532 / 0.859 | 0.600 / 0.754 | 0.400 / 0.497 | 0.500 / 0.624 |
| 2 | 0.464 / 0.514 | 0.605 / 0.706 | 0.336 / 0.365 | 0.462 / 0.687 |
| 3 | 0.391 / 0.434 | 0.497 / 0.782 | 0.270 / 0.295 | 0.368 / 0.446 |

Both medians drift down. The first read p95 even favors D1. These samples
include emulator overhead and say nothing reliable about hosted latency, cold
starts, saturation, CPU, RAM, replication lag or cost.

## What changes on Cloudflare

* The Worker uses [getByName](https://developers.cloudflare.com/durable-objects/api/namespace/)
  and [RPC](https://developers.cloudflare.com/workers/runtime-apis/rpc/) to reach
  one object per board. [Object placement](https://developers.cloudflare.com/durable-objects/reference/data-location/)
  gives one active location per object. Distant readers travel there and a hot
  board concentrates load. [SQLite transactionSync](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
  covers insert and receipt inside that object. Cross-board alias reservations,
  personal history, deletions and rewards need a global owner and a retryable,
  reconciled projection into each board. There is no cross-object commit.
* D1 uses bound queries and a transactional [batch](https://developers.cloudflare.com/d1/worker-api/d1-database/).
  This experiment uses the primary. With [read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/),
  writes still go to one primary. Use Sessions with first-unconstrained for
  stale-tolerant reads, carry bookmarks for sequential reads across requests
  or start on first-primary for freshness. Measure regional latency and lag.
  Ranking scans candidates even with LIMIT 20. Evaluate indexed/materialized
  bests at realistic sizes, including the cost of restoring a prior best.
* Budget [Worker requests and CPU](https://developers.cloudflare.com/workers/platform/pricing/),
  plus [DO requests and active wall duration in GB-s](https://developers.cloudflare.com/durable-objects/platform/pricing/)
  for the object path. Both SQLite DO and [D1](https://developers.cloudflare.com/d1/platform/pricing/)
  meter rows read/written and stored data beyond allowances. Index maintenance
  adds writes. Measure actual query counters, request volume, storage growth,
  and verifier CPU per replay/checkpoint separately. Waiting for verification
  inside an active object can add duration and contention.
* Port Node HTTP handling in main/api to Worker Request/Response, preserving
  origin, size, error and admission policies. Replace node:sqlite file access,
  migrations, backups and synchronous transaction callbacks. D1 requires
  conditional SQL and atomic batches or redesigned state transitions. A
  successful zero-row update alone won't abort a batch. Preserve conditional
  lease/revision checks, attempt retirement and result publication together.
  Keep provider session validation, profile ownership, alias history, account
  deletion and reward idempotency authoritative across boards.
* The separate Node replay worker uses filesystem credentials, bounded jobs
  and checkpoint verification. Preserve isolation, expiry, retries, version
  pins and resource limits. Benchmark the actual verifier against
  [runtime limits](https://developers.cloudflare.com/workers/platform/limits/)
  before moving it. Keeping the isolated verifier outside Workers is an option.
  Nothing here establishes identity or verifies a replay.

## Future private hosted trial only

Requires separate authorization and a disposable sandbox account. These steps
were not run. Use a new empty directory outside the repo, copy only worker.mjs
and model.mjs, install the current cf CLI there (`npm install --save-dev cf`),
and select only that sandbox. In the dashboard create an empty D1 database,
record its UUID, and choose an unused Worker name. Following the
[cf config reference](https://developers.cloudflare.com/cf/projects/config-explorer/),
create cloudflare.config.ts there with the replacements below.

```ts
import { bindings, defineConfig, exports } from "cf/config";
const name = "replace-with-unique-sandbox-name";
export default defineConfig({
  worker: {
    name, entrypoint: "./worker.mjs", compatibilityDate: "2026-07-01",
    workersDev: false, previewUrls: false,
    exports: { Board: exports.durableObject({ storage: "sqlite" }) },
    env: {
      DB: bindings.d1({ id: "replace-with-sandbox-d1-uuid" }),
      BOARDS: bindings.durableObject({ worker: name, exportName: "Board" }),
    },
  },
});
```

1. Run `npx cf deploy --dry-run`. Inspect the bundle, SQLite class declaration,
   account, bindings and absence of public routes. Stop on any mismatch.
2. Only in that sandbox, [deploy](https://developers.cloudflare.com/cf/projects/)
   with `npx cf deploy --no-provision`. Use a private sandbox test Worker
   with a [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/http/)
   named LAB targeting the new Worker. Keep public URLs disabled on both.
3. From that harness call `env.LAB.fetch("https://fictional.invalid/init", {method:"POST"})`
   once. For each engine do and d1, GET /ENGINE, POST /ENGINE/moon/0 twice,
   then POST indices 1 through 109 individually. POST /ENGINE/sun/0 once.
   Compare GET /ENGINE, /ENGINE/moon, /ENGINE/sun and /ENGINE/future against
   the local reference. Expect identical receipts, ranks 1/1/1/4/5, one sun
   row and an unavailable future board. Repeat reads after a new version with
   unchanged bindings. Record hosted measurements separately.
4. Remove the test binding and harness, delete the disposable Worker with
   its object namespace and the sandbox D1 database. Confirm cleanup.

See the [VPS replacement and continuous deployment acceptance plan](MIGRATION.md) for the separate implementation phases.
