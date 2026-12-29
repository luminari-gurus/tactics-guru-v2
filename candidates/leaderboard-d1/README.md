# Local D1 standings candidate

Local admission tests build on #1012 at main `6ee97855d38e588b99b260f409586cf65383a084`.
The [migration plan](../../experiments/cloudflare-leaderboard/MIGRATION.md)
describes the larger acceptance gates.
The Node API remains authoritative. No app imports, release configuration or remote bindings.

Only the HTTP route `GET /leaderboard/standings` with optional `?ruleset=id` is implemented.
The local harness supplies a D1 binding named DB, an ORIGINS array of exact
origins and a boolean PUBLIC_READS flag that must be true to serve reads.
Other methods on this path return 405. All other paths including health,
accounts, attempts, finishes and replay operations return 404.

## Internal reads

[readProfile and readRecords](personal.mjs) take a local D1 binding and
`{ trustedPlayerId }` from an already authorized caller. Only the test supplies
that caller. The Worker does not import this module. Never derive this ID
from request input. Missing and deleted players return null. Provider lookup,
revocation, deletion markers and HTTP error selection remain outside this
interface.

The profile returns the current ID and alias. Records use one batch for the
active profile, newest opened supported board, best and history. [Shared SQL](ranking.mjs)
ranks eligible bests before filtering by player, without the public cutoff
or alias tags. History follows the ten latest finish jobs across boards,
including pending, rejected and disqualified runs, with each attempt’s alias.
The [additive migration](0002-personal.sql) stores only the extra read fields.
It cannot process jobs or backfill history from public results alone.

## Internal profile lifecycle

[Lifecycle operations](lifecycle.mjs) use the same trusted ID boundary and
have no HTTP caller. `profileState` reads an active profile or returns
`missing` or `deleted`. Only `ensureProfile` creates a missing row. Its batch
preserves existing aliases and returns `deleted` for a retained tombstone.
The caller must supply the same stable ID on every use. Node generates that
ID in the fictional reference store. This projection cannot detect a deleted
identity with no retained row or a remapped ID.

After checking active state, call `setAlias` with the proposed display name.
It uses [Node normalization](../../src/server/leaderboard/alias.ts), returns
validation errors unchanged, and returns the updated profile or null if the
conditional update matched no row. The [unique index](0003-alias.sql) uses
ASCII case folding for normalized names. A new claim checks other profiles
and other players’ public bests across opened supported boards in the same
statement. Keeping the same key permits case changes even if an old result
is now visible. Historical run names and eligibility remain unchanged.
The check can rank every opened board. Hosted scale and races are untested.

`deleteProfile` projects [Node deletion](../../src/server/leaderboard/store.ts)
onto these local tables. Missing IDs return `undefined`. For an active ID,
one batch clears run and profile aliases, abandons open attempts, rejects pending jobs with
`attemptClosed` and marks the profile deleted. Attempts, scores, completed job
outcomes and disqualifications remain stored. The profile and its history
disappear from reads and old alias claims are released. Repeats return the
original `{ deletedAt }` without changing rows, including after restart.

This is partial deletion parity for fictional records only. The schema lacks
identity markers and recovery, replay
evidence, checkpoints and leases. Those effects, profile creation timestamps,
identity mapping and session handling remain deferred.

## Internal attempt retirement

[Migration 0004](0004-attempts.sql) adds Node’s attempt states. Earlier read
rows retain NULL until reconciled with the source. Neither retirement nor
profile deletion infers an open state from a missing result or receipt.

For an active trusted player, `retireAttempt(db, { trustedPlayerId }, runId, status)`
accepts `abandoned` or `replaced`. One batch changes only an open attempt,
rejects its pending receipt with `attemptClosed` and returns the retained
`{ runId, playerId, rulesetId, status }` projection. The same retirement
returns the same projection again. A missing or conflicting state returns
`undefined`. Retirement preserves historical aliases, receipt times, terminal
outcomes and scores. It creates no receipt. Compare [Node retirement](../../src/server/leaderboard/store.ts)
and [finish jobs](../../src/server/leaderboard/finishJobs.ts).

## Internal stored issuance and receipts

[Migration 0005](0005-issuance.sql) leaves earlier status and issuance fields
nullable. Only complete ruleset windows can issue. Only attempts with stored
issuance metadata and complete pins produce a full response. Reconciliation
of historical projections needs a separate migration before import.

[Local issuance](issuance.mjs) takes a trusted player, a start key and an
explicit caller decision. Only `admit: true` allows a new start for an active
profile with an alias. Missing, deleted and unnamed profiles cannot create
attempts. A batch snapshots the alias, ID, unsigned 32-bit seed, time and
ruleset and reads back the winner for that player and key. Retries retain the
original fields and current status across alias changes, rollover, admission
closure and retirement. The fixture supplies a valid published catalog with
nonoverlapping effective windows. A successor ends admission without changing
the original pins or deadlines.

`getAttempt` and `getAttemptByStartKey` return the [Node stored shape](../../src/server/leaderboard/store.ts),
including optional crafting pins. `receipt` reads an existing job independently
of issuance metadata. No match returns `undefined`. Retirement still returns
its smaller projection. No operation here creates a finish job.

Tests share the Node store’s random ID and seed for exact response comparison
and inject fixed boundary seeds. They exercise the game admission validator
and check persistence after restart.

## Internal admission decisions

[resolveStart](admission.mjs) takes a trusted player, start key and optional
settings. It returns a stored attempt or `{ error }` using the [Node handler's
decisions](../../src/server/leaderboard/api.ts). Ordinary starts require an
active profile and alias. Enrollment defaults to closed and accepts `'open'`,
`'closed'` or a set of player IDs. A retained key still works when enrollment
closes. With `recover: true`, lookup skips the alias and enrollment checks and
never issues. Both paths report `attemptExpired` only for open attempts at or
after the original finish deadline. Expiry leaves the stored row intact.

`canFinish` compares the open attempt's creation time (inclusive) and original
finish deadline (exclusive) with the first receipt time. It does no job writes.
The tests use fixed clocks, compare directly with Node SQLite for storage and
eligibility, and assert handler error names from explicit examples. They do
not call private HTTP routes. The Worker imports none of these operations.
Profile reads and issuance are separate. Concurrent changes, publication,
session checks, metrics, HTTP mapping and finish processing remain unverified.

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
fictional records directly in migrated temporary Node SQLite and temporary
local D1. It compares public HTTP status, JSON and contract headers,
then calls the internal module from Node using Miniflare’s local D1 binding.
It compares private results directly with [getPlayer](../../src/server/leaderboard/store.ts)
and [personal](../../src/server/leaderboard/standings.ts) after the identity boundary,
checks both client validators, and restarts workerd against the same storage.
There is no fixture endpoint. The test does not run the production launcher,
browser, hosted D1, provider, or verifier.

## Storage and compatibility

The [public schema](0001-standings.sql) covers only read dependencies. Each result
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
   hosting and recovery independent of the VPS. Then complete admission,
   ruleset publication, full retirement and finish retries/conflicts with atomic race tests.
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
