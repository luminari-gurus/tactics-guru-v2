# Local D1 standings candidate

Local finish tests build on #1014 at main `1fe43179b7aa713200aa59d5c943e0769befea91`.
The [migration plan](../../experiments/cloudflare-leaderboard/MIGRATION.md)
describes the larger acceptance gates.
The Node API remains authoritative. No app imports, release configuration or remote bindings.

The default public Worker exposes only `GET /leaderboard/standings` with optional `?ruleset=id` is implemented.
The local harness supplies a D1 binding named DB, an ORIGINS array of exact
origins and a boolean PUBLIC_READS flag that must be true to serve reads.
Other methods on this path return 405. All other paths including health,
accounts, attempts, finishes and replay operations return 404.

## Local provider compatibility

[Provider composition](providerWorker.mjs) reuses the [Node verifier](../../src/server/leaderboard/session.ts)
with explicit configuration and closed enrollment. There is no default entry
point or environment lookup. Missing provider settings leave private paths
disabled. Partial settings or an invalid recovery cutoff fail construction.
The [local bundle](providerWorker.test.mjs) requires `nodejs_compat` for Buffer
and esbuild injection of [providerFetch](providerFetch.mjs). Workerd rejects
Node’s redirect error mode. The adapter uses manual redirects so the verifier
rejects a 3xx as unavailable without sending the bearer to another URL.
The injection applies only to this bundle and does not change global fetch.

Miniflare intercepts every outbound request in memory. The fixture checks
the exact bearer and publishable key at the configured issuer’s user endpoint.
It simulates provider acceptance, denial, redirects and outages. The verifier,
HTTP handler, D1 lookup, revocation and deletion are real local code.
No token signing, email delivery, browser refresh or provider is exercised.

**VPS independence remains unverified.** [Compose](../../deploy/leaderboard/compose.yaml)
passes provider settings to Node without identifying who hosts Auth. The
[browser](../../src/accounts/playerAccount.ts) also uses that project directly
for email links, PKCE, refresh and sign-out. Moving the API leaves those
dependencies and the API’s per-request Auth lookup in place.
As the [migration plan](../../experiments/cloudflare-leaderboard/MIGRATION.md)
requires, first establish ownership of Auth, any proxy, DNS, redirects and
mail delivery from an operator inventory. Move any VPS-hosted component
separately. An external managed provider still needs approval under the
Cloudflare-only goal. Preserve the exact issuer and subject or independently
reconcile identity mappings before allowing writes. Email is not a mapping
key. Rehearse retained IDs, aliases, deletion markers, session revocations
and recovery cutoff with fictional accounts before hosted staging. Resetting
scores and pending runs does not reset these obligations.

## Opt-in local account routes

[Account Worker](accountWorker.mjs) wraps the public handler only when
constructed with a trusted [VerifySession](../../src/server/leaderboard/session.ts)
function. Only local tests compose it with fictional tokens. External network access is blocked.
Neither a client-provided player ID nor decoded bearer claims identify a
player. The verifier must independently validate the exact bearer and return
a confirmed, unexpired provider session. There is no production verifier
binding here. An unavailable verifier reports 503 and absent configuration
leaves private routes at 404.

| Path under /leaderboard | Methods | Local coverage |
| --- | --- | --- |
| standings | GET | Existing public route and public-read flag |
| account/session | POST, DELETE | Resolve or create a profile, revoke by issuer and session ID |
| account/profile | GET, PATCH, DELETE | Read self, normalize and claim alias, scrub profile and mark deletion |
| account/records | GET | Own best and recent finishes, independent of public-read flag |
| account/attempts and account/attempts/recover | POST | Issue or retry by owner and key, recover without issuing |
| account/attempts/:id | GET, PATCH | Read owned attempt, abandon or replace it |
| account/attempts/:id/finish | POST, GET | Submit exact replay bytes and poll the owned receipt |
| healthz | GET | Pending |

Implemented private paths also handle OPTIONS. The [HTTP test](accountWorker.test.mjs) compares Node and
local workerd statuses, headers and JSON using the request shapes in
[PlayerAccount](../../src/accounts/playerAccount.ts). Independently issued
UUIDs are matched one-to-one. A retained fictional player keeps the exact ID
and alias. A directly seeded pending receipt exercises owner isolation and
deletion. For new starts each response must match its own database before
comparing across backends with independent run IDs, seeds and timestamps.

The second argument to `accountWorker` controls enrollment and defaults to
closed. The verified session supplies the owner. Issuance rechecks revocation
in the insert, snapshots the alias and uses the published ruleset window.
Recovery only looks up a key for that owner. Neither route creates accounts.

The [returning-tab test](returningStart.test.mjs) uses the real PlayerAccount
in Chromium with an existing fictional IndexedDB session, tab key and retained
D1 profile. Two loopback origins exercise browser CORS. Recovery returns
`rankedStartNotFound` without issuing. Explicit start and retries reuse that
key for one seven-choice attempt. This stops before menu installation and
finish. It exercises neither provider login nor hosted infrastructure.

Apply [migration 0009](0009-accounts.sql) after 0008. The unique mapping uses
the Node deletion digest of the verified issuer and subject. Existing rows
without a mapping remain inaccessible by account HTTP. Session creation
checks revocation and independent deletion markers in the insert. Alias and
deletion writes recheck revocation in SQL. Deletion retains the digest and
records the marker in the same transaction. Do not enable creation against
unreconciled accounts. A missing mapping could otherwise issue a different ID.

Owned GET and PATCH resolve the verified player before parsing a retirement
body. Missing and other players’ attempts both return 404. The finish deadline
does not prevent lookup or retirement. PATCH accepts `abandoned` or `replaced`
and returns the full issued fields with the committed status. A matching retry
succeeds. A different retirement or a finished attempt returns 409. The D1
batch checks revocation on both writes and the retry read, rejects pending
work and clears its replay, checkpoint and lease while retaining receipt time.

Finish POST checks ownership before reading up to 262,144 UTF-8 bytes.
Ordinary boards use the shared replay preparation function. The seven-choice
board checks issuance pins and defers decoding to the jobs Worker. The D1
batch checks revocation on expiry, insertion and receipt readback. A committed
pending receipt returns 202 even if dispatch fails. A retry or the scheduled
sweep can send the run ID again. Terminal retries and GET return 200.

The [finish HTTP test](finishHttp.test.mjs) creates the fictional profile,
alias and attempt through workerd. Its trusted generator fixes the recording
seed and creates a fresh UUID. The request cannot supply either field.
With no initial producer, the test restarts on persisted D1 and resubmits
the exact replay to a local Miniflare queue. The existing [jobs Worker](jobs.mjs)
processes the seven-choice reload checkpoint and settles once. The test
compares the score and state hash with Node verification of the same issuance,
bytes and receipt time, then repeats delivery. This uses the existing reload
split. It does not select the experimental arbitrary-pause reducer or prove
a hosted CPU budget. The separate HTTP comparison uses seeded rows for edge
cases including the queue cap and exact byte limit.

Separately prove real provider verification, account mapping and recovery,
origin configuration, revocation and deletion reconciliation, concurrency,
moderation and hosted staging. No workflow or deployment is configured here.

## Internal reads

[readProfile and readRecords](personal.mjs) take a local D1 binding and
`{ trustedPlayerId }` from an already authorized caller. The opt-in handler resolves
the owner before reading records. Never derive this ID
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

[Lifecycle operations](lifecycle.mjs) use the same trusted ID boundary. `profileState` reads an active profile or returns
`missing` or `deleted`. Internal fixtures use `ensureProfile` to create a missing row. Its batch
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

This is partial deletion parity for fictional records only. Migration 0009 adds
identity markers, with recovery still untested. Migrations 0006 and 0007 clear pending replay,
checkpoint and lease on deletion. Profile creation timestamps and
production account reconciliation remain deferred.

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
its smaller projection. Issuance alone creates no finish job.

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
eligibility, and assert handler error names from explicit examples. The opt-in account Worker uses `resolveStart` after authentication.
Profile reads and issuance are separate. Concurrent changes, publication
and pilot metrics need separate verification.

## Internal finish submission

[enqueue](finish.mjs) mirrors [Node storage](../../src/server/leaderboard/finishJobs.ts)
for a resolved active player. Supply the original size-checked text and any
preparation error. The caller owns replay validation. Storage also enforces
the 256 KiB UTF-8 input limit. The opt-in account Worker calls it through `submit`.

One batch expires pending evidence, conditionally inserts and reads back the
receipt. Only a new job needs a fully issued open attempt within
`[createdAt, finishBy)`, successful preparation and fewer than four pending
jobs for that player. Identical UTF-8 bytes recover the retained status even
after cutoff. Changed bytes return `submissionConflict`. [Migration 0006](0006-finish.sql)
leaves old projections without digests readable but unable to match a retry.
Reconcile those records before import.

Seven days from original receipt, explicit expiry or the next enqueue rejects
pending jobs with `evidenceExpired`. Expiry, retirement and deletion clear
pending replay text while retaining the digest and receipt time. Receipt reads
alone do not run expiry. The separate jobs Worker also expires evidence.

[Finish tests](finish.test.mjs) use only local bindings and Node SQLite.
They discard the 6499 response, restart both stores and compare retries at
6500 and later with an unseen submission at cutoff. They check one job and
zero results, unchanged issuance, rejected receipts and full-sized synthetic
UTF-8 storage. The payload is not a verifier fixture.

## Internal ordinary job processing

[Migration 0007](0007-processing.sql) starts existing submissions at revision
zero. Historical receipts without replay bytes and digest remain unclaimable.
Older results retain a null state hash. [Processing](processing.mjs) dispatches after HTTP admission commits. The jobs Worker claims individual deliveries. Only trusted internal code supplies verifier outputs.

`claim` selects the oldest eligible submission by receipt time then run ID,
for v1, v2, v3 crafting and the seven-feat board only. The same batch reads the original
issued attempt and immutable board pins. At 60 seconds another claim can
replace the lease ID without advancing the revision. Candidate-only `renew`
extends a live matching lease to 60 seconds from the supplied clock. The Node
reference has no renewal method. Neither operation resets evidence age.

`complete` requires an open attempt, pending job, matching revision and live
lease ID. A checkpoint increments the revision and releases the lease.
A terminal output also finishes the attempt and clears evidence. Each
terminal call generates a fresh settlement ID. Only a winning update stores
it, and both dependent writes require that exact ID in the same batch.
Verified results reference the original attempt for player and board.
Rejection produces no score. Expiry, retirement and deletion discard leased
progress without settling a result.

The local tests reopen both stores across lease, checkpoint and lost terminal
acknowledgment boundaries. They compare same-revision reclaim and late writes,
then one result on the original board after a successor opens. Replay and
checkpoint each reach 256 KiB of synthetic UTF-8 text.

## Local dispatch and recovery

[Processing](processing.mjs) builds on #1015, #1017 and #1018 at main
`f48f1e5779d835a499e9553d8c1f6e79ce9747eb`. No extra migration is needed.
For a prepared submission, call `submit(db, player, runId, replay, invalid, send, now, session)`.
It waits for the admission batch to commit before passing the injected sender
only canonical JSON `{"runId":"…"}` (at most 76 bytes). A pending row doubles
as its dispatch record. The returned `receipt` survives a failed send.
Inspect `failures` for run IDs and original causes. Keep causes private.

Call `sweep(db, send, now, { after, limit })` starting at zero. Follow the
returned `next` row ID until null, even on failed sends. Each call attempts
up to 32 eligible sends in insertion order and expires up to the same number
of old rows. Expired evidence awaiting cleanup cannot dispatch. Restart from
zero on later passes to retry failures, released checkpoints and expired
leases. The cursor is local to a pass. No hosted schedule is installed. The limits
bound sends and cleanup writes, not database scans or send latency.

Use `claimMessage(db, message, now)` for delivery. It never falls back to
another job. Both claim paths return the original `receivedAt`. Supply the
current processing time for leases, expiry and settlement. A retry after
`finishBy` cannot change the accepted replay clock.

[Dispatch tests](dispatch.test.mjs) run the current ordinary signed verifier
through 275 slices of the #1018 recording. They reopen D1 with a 131,730-byte
checkpoint, reclaim it and compare the single result against uninterrupted
verification. The ordinary verifier takes no clock. A separate test uses
the seven-feat pins to decode, reopen and advance a fictional walk at the
original receipt time after cutoff. Hosted queue delivery,
concurrency and ranked grant ownership and reconciliation remain open.

## Ordinary verifier in local workerd

[processDelivery](verifier.mjs) builds on #1020 at main
`e0a1898cb432af21a57ee69dbd279a3854249956`. Give it local D1, one canonical
run reference, a dedicated signing key (at least 32 bytes) shared across
restarts and optionally a processing clock. The claim checks the immutable
receipt time against the issued finish window. The ordinary verifier itself
takes no clock. The shared admission validator checks the stored attempt and
pins against the ordinary registry (v1, v2 and v3 with crafting).

Each call runs at most one signed slice of 24 work units. Replay and checkpoint
each retain their 256 KiB cap. A missing or ineligible claim returns `skipped`.
Renewal and settlement sample the processing clock separately. Either fence
can return `leaseLost`. Discard that output and let the sweep find eligible
work. A committed `pending` checkpoint also needs another delivery. Only a
winning terminal commit returns `verified` or `rejected`. Unsupported stored
pins and checkpoint authentication failures throw and leave the lease to
expire. Restore compatible code or key material before retrying. Seven-day
evidence expiry still applies.

[Runtime tests](verifier.test.mjs) bundle the adapter with esbuild and call a
test-only WorkerEntrypoint RPC method under Miniflare with `nodejs_compat`.
The Node harness issues, submits and sweeps fictional records. Only the run
reference enters RPC. The Worker reads evidence from D1 and commits through
the same binding. Tests rebind the recorded run IDs to a fictional UUID for
admission, including embedded IDs. This changes byte counts from the dispatch
fixture. Each recording resumes after restart and lease expiry, compares
score and state hash to uninterrupted verification, then redelivers after
another restart. The survey reopens revision 259 and finishes in 275 slices.

No public Worker import, managed consumer, reward grant, hosted resource
measurement or deployment. Local simulation does not establish CPU budgets,
clock behavior under load or concurrent hosted delivery. Dormant feat
verification remains separate.

## Seven-feat checkpoint migration witness

See the [local work and renewal measurements](seven-budget.md) for replay
costs and the opt-in in-memory reducer test.

The local candidate selects the [Node feat verifier](../../src/server/leaderboard/productionFeatFinish.ts)
only for `ranked-dungeon-feats-seven-v1` after playable admission checks.
The immutable ID selects the extra mechanics and progression pins. Dispatch,
sweep and claim exclude both the dormant 30-option and Ranger successor boards.
The ordinary 24-unit budget does not apply to feat work. Node splits at the
last eligible mid-combat reload and revalidates the prefix on resume. Without
a split it verifies the whole transcript in one call.

[SQLite fixture](sevenFixture.mjs) uses the ordinary Node submission,
worker claim and completion methods on a fictional earned-pick run. It copies
the pending row after the next lease starts, then finishes the Node reference
without interruption. [Queue tests](jobs.test.mjs) reconstruct the same
fictional issuance in disposable D1, check serialized attempt equality and
import the row including digest, replay, signed checkpoint, receipt, revision
and lease. The original fixture key is shared across engines. A fresh workerd
delivery also produces the same token. Changing the issued deadline, receipt,
replay whitespace or token separately prevents settlement.

After cutoff and lease expiry, a manually triggered scheduled event sends the
reference through Miniflare's local queue. Compare the score and state hash
with SQLite, then check stale completion and duplicate delivery after restart.
The local result timestamp comes from settlement, never the original receipt.

This proves one compatible snapshot, not a bulk importer or an online handoff.
Before cutover, drain pending jobs unless the exact key, serialized attempts,
evidence, revisions and leases can be preserved and reconciled with one writer.
Hosted CPU and memory limits, maximum feat transcripts, key rotation, identity
and grants remain unverified.

## Local queue and scheduled recovery

[Jobs Worker](jobs.mjs) combines #1020 and #1021 on main
`7ebaeb6f68f3d4bc93afd59ff255b5dc33a0cb1c`. It has no fetch handler.
Use local D1 `DB` through [migration 0008](0008-sweep.sql), a text producer
`FINISH_QUEUE` targeting its own consumer, and a dedicated hex
`CHECKPOINT_KEY` encoding at least 32 random bytes. Only the fictional test
harness supplies these bindings. The public standings Worker stays separate.

* A delivery carries only the canonical run reference. The first four batch
  positions can each run one verifier call, sequentially. A pending commit
  sends a fresh reference before acknowledgment so progress does not spend
  the transport retry budget. The same run may advance again on a duplicate.
  Lease and revision checks fence writes. Only the referenced job can expire
  during claim, renewal or settlement.
* [Per-message decisions](https://developers.cloudflare.com/queues/configuration/batching-retries/)
  acknowledge malformed bodies, missing or busy jobs, lost leases and terminal
  outcomes. Valid overflow, verifier errors and failed sends request a
  60-second retry. D1 remains authoritative if retry delivery is lost.
* Each [scheduled invocation](https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/)
  awaits one page of up to four sends and four expirations. A conditional
  cursor update persists progress across restarts before reporting any send
  failures. A short page resets the cursor for another pass. Crashes and
  overlapping ticks may repeat sends. Recovery behind the cursor needs a
  later pass, so sustained overload still needs capacity and backlog checks.
  Neither D1 scans nor elapsed time are bounded by the page size.

[Tests](jobs.test.mjs) manually invoke workerd scheduled events after cutoff.
Miniflare's local producer and consumer carry v1, v2 and crafting v3 through
real signed verification to one score each. Initial send failure is injected.
A missing producer simulates lost continuation dispatch. Direct workerd queue
events expose individual ack and retry decisions without waiting for retries.
The pagination test substitutes a recording producer with a failed send and
seeds excess fictional rows directly. No hosted proof of cron cadence, retry
timing, dead letters, concurrency, resource budgets or production recovery.

## Local clean-target restore of pending evidence

[Cloudflare's limits](https://developers.cloudflare.com/d1/platform/limits/)
allow 2,000,000 bytes per string, BLOB or row but only 100,000 bytes per SQL
statement. [Splitting a dump into smaller statements](https://developers.cloudflare.com/d1/best-practices/import-export-data/#resolve-statement-too-long-error)
cannot fit even one literal for the survey replay or checkpoint. A SQL export
alone therefore gives no assurance that these rows can be reimported.

[Pending copy](pendingCopy.mjs) is a test-only projection of one active
fictional profile, two immutable boards, three open attempts and their leased
jobs. Read these columns in a single SQLite read transaction or local D1
batch. Check the replay digests and existing 256 KiB evidence limits. Bind
each value to a fixed-column insert. The write batch deliberately conflicts
with the migration 0008 singleton if any projected table already has data.
No upsert, overwrite or partial merge is supported.

[Restore test](restore.test.mjs) aborts the second job insert, checks rollback
after restart and retries into the empty target. It captures the first local
D1 copy in memory and restores through the same path to a separately migrated
directory. Both targets stay disconnected from job handlers until readback.
Discard a failed target. The ephemeral signing key stays outside both copies.
The source clock is synthetic and the source is quiescent during capture.

The original survey's short fictional ID fails issued-ID admission. Its
204,845-byte replay and 131,730-byte revision 259 checkpoint resume through
the existing signed Node verifier with D1 claims and settlement. A separate
survey uses a UUID throughout before signing. It and the seven-feat checkpoint
resume via the scheduled Worker and local queue after cutoff and lease expiry.
The test compares all three hashes and scores to Node, repeats delivery and
checks that rerunning the copy cannot replace advanced progress.

This is an offline three-job exercise. It excludes identity, full history,
moderation, rollover links, key recovery, hosted limits and concurrent writers.
It uses neither SQL dump reimport nor in-place Time Travel. This historical
experiment is optional for cutover.

## Reproduce from this directory

Used Node 26.12.1, Miniflare 4.20260730.0, workerd 1.20260730.1 and esbuild
0.28.2. With these packages cached, run offline without a root install.

```sh
(
  set -eu
  export MF_ROOT="$(mktemp -d)"
  trap 'rm -rf "$MF_ROOT"' EXIT
  npm install --offline --prefix "$MF_ROOT" --no-save --no-audit --no-fund miniflare@4.20260730.0 esbuild@0.28.2 tsx@4.23.15
  "$MF_ROOT/node_modules/.bin/tsx" --test accountWorker.test.mjs providerWorker.test.mjs finishHttp.test.mjs
  # One tab using repository Playwright and Chromium (or set PLAYWRIGHT_CHROMIUM_EXECUTABLE)
  "$MF_ROOT/node_modules/.bin/tsx" --test returningStart.test.mjs
  node --test finish.test.mjs
  "$MF_ROOT/node_modules/.bin/tsx" --test jobs.test.mjs
  "$MF_ROOT/node_modules/.bin/tsx" --test restore.test.mjs
  # Separate longer recording and restart suites
  "$MF_ROOT/node_modules/.bin/tsx" --test dispatch.test.mjs verifier.test.mjs
  # Separate existing public standings and lifecycle suite
  node --test parity.test.mjs
)
```

The standings suite bundles the actual [Node handler](../../src/server/leaderboard/api.ts)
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
Cutover may start with empty leaderboards and no in-progress runs.
Whole-database import, historical scores and run records, pending checkpoint
transfer and automatic legacy token selection are outside the release gates.
Keep the old source intact. Retain account identity, profile IDs, aliases,
deletion markers and session revocations. Reconcile them before accepting
writes. After cutover, recovery must protect new D1 writes and unsettled jobs.

## Remaining acceptance gates

1. Preserve existing verified sessions, ownership, revocation, profile and
   alias history, deletion, personal records and moderation. Prove identity
   hosting and recovery independent of the VPS. Then complete admission,
   ruleset publication, full retirement and finish retries/conflicts with atomic race tests.
2. Port replay verification and durable dispatch with managed queues and
   scheduled recovery, expiry and backlog checks. For new D1 runs prove checkpoint compatibility,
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
