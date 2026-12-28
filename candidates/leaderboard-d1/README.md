# Local D1 public standings candidate

First API increment from main `4c9b6f4e8cd1dca768a173ef08207136c03b8fb4`.
The [migration plan in draft #1004](https://github.com/luminari-gurus/tactics-guru-v2/blob/1cacec308556e3c4535110bd0f94b919ca66f389/experiments/cloudflare-leaderboard/MIGRATION.md)
describes the larger acceptance gates. This directory runs independently of that draft.
The Node API remains authoritative. No app imports, release configuration or remote bindings.

Only `GET /leaderboard/standings` with optional `?ruleset=id` is implemented.
The local harness supplies a D1 binding named DB, an ORIGINS array of exact
origins and a boolean PUBLIC_READS flag that must be true to serve reads.
Other methods on this path return 405. All other paths including health,
accounts, attempts, finishes and replay operations return 404.

## Reproduce from this directory

Used Node 26.12.1, Miniflare 4.20260730.0, workerd 1.20260730.1 and esbuild
0.28.2. With these packages cached, run offline without a root install.

```sh
(
  set -eu
  export MF_ROOT="$(mktemp -d)"
  trap 'rm -rf "$MF_ROOT"' EXIT
  npm install --offline --prefix "$MF_ROOT" --no-save --no-audit --no-fund miniflare@4.20260730.0 esbuild@0.28.2
  node --test parity.test.mjs
)
```

The test bundles the actual [Node handler](../../src/server/leaderboard/api.ts)
and Worker, uses ephemeral loopback with Worker egress denied, and seeds
fictional records directly in migrated in-memory Node SQLite and temporary
local D1. It uses the real RankedStandings reader and stubs only the timing
observer on the read path. It compares status, JSON and contract headers,
checks the client validator, and restarts workerd against the same storage.
There is no fixture endpoint. The test does not run the production launcher,
browser, hosted D1, provider, or verifier.

## Storage and compatibility

The [schema](0001-standings.sql) covers only read dependencies. Each result
references its attempt for player, ruleset and historical alias. Profiles and
disqualifications determine eligibility at query time. The catalog and ranking
use the same timestamp and [bound statements](https://developers.cloudflare.com/d1/worker-api/prepared-statements/)
in one [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/).
Closed boards remain readable once opened. The scoring version and limit come
from the game. SQL ordering and Web Crypto alias tags mirror the Node reader
and need parity checks whenever it changes. Ranking still scans candidates.
Hosted cost, latency, concurrency and recovery remain unmeasured.

Apply only to empty disposable storage. Roll back by discarding it.
This is a partial schema, incompatible with a direct SQLite restore. Before
import, extend it for all retained records, validate result ownership and board
against each attempt, preserve IDs, aliases, pins and timestamps, and reconcile
deletions, disqualifications, counts and ranks. Rehearse additive migrations
and adjacent release compatibility with one writer. After new writes, restore
and reconcile data and jobs before reopening. Code rollback alone cannot undo
data changes or make stale SQLite safe.

## Remaining acceptance gates

1. Preserve existing verified sessions, ownership, revocation, profile and
   alias history, deletion, personal records and moderation. Prove identity
   hosting and recovery independent of the VPS. Then port attempt admission,
   rollover, retirement and finish retries/conflicts with atomic race tests.
2. Port replay verification and durable dispatch with managed queues and
   scheduled recovery, expiry and backlog checks. Prove checkpoint compatibility,
   lease fencing and exactly-once results and rewards under repeated delivery.
3. Test a credential-free detector against the last healthy release. Every
   relevant canonical main change must automatically verify and deploy the
   Cloudflare API and matching verifier and scheduler. Include transitive
   game/content dependencies, migrations, build inputs and locks. Reconcile
   missed pushes. Skip unrelated changes, PRs, tags and other branches.
   Keep Pages independent. Prove isolated preview, managed verification,
   health checks and rollback before enabling promotion.
4. Rehearse restore and cutover with the VPS disconnected, including identity,
   ranked play, moderation, deletion and a second automatic deployment.
   Require independent review and separate authorization before retirement.
