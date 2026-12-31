# Acceptance plan for replacing the VPS leaderboard

This is a proposed destination and test plan. The [prototype](README.md) proves
fictional standings and a local D1 dispatch and verifier restart path. It contains no release
automation. Each phase below needs its own reviewed change and evidence.

## Definition of done

- [ ] Cloudflare serves the entire leaderboard API and owns its persistence,
  replay execution, scheduling and request-path infrastructure. No connection
  to a user VPS, including origin fallback, private worker, identity proxy,
  scheduler, backup job or deployment runner, is required.
- [ ] Every relevant change reaching main automatically produces a verified
  Cloudflare API release with matching verifier and scheduler. Unrelated edits,
  PRs, tags and branch builds produce no release. Existing frontend Pages Git
  builds continue independently. Old and new clients work across rollout.
- [ ] With the VPS unavailable, demonstrate sign-in through completed ranked
  play, standings, moderation, deletion, recovery and a second automatic
  deployment. Record exact revisions, environment, health, replay backlog,
  data reconciliation and the restore drill. Only then authorize retirement.

## 1. Establish ownership and constraints

Inventory based on [Compose](../../deploy/leaderboard/compose.yaml),
[operations](../../deploy/leaderboard/README.md) and source. Actual hosting,
DNS, runner location and production capacity have not been inspected.

| Current dependency | Proposed owner and required proof |
| --- | --- |
| Pages Vite build, API origin, browser account flow | Keep Pages Git integration and its production and preview origins. Preserve /leaderboard/ paths, HTTPS, CORS, preflight, redirects and client compatibility. Prefer the same API hostname. |
| VPS DNS, Traefik TLS, Docker API, Node HTTP and filesystem settings | Worker [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) with Cloudflare as origin. Port HTTP limits, errors, feature gates, session cutoff, admission and board windows. No Traefik, tunnel or VPS service binding. |
| SQLite volume, migrations, operator backup and moderation commands | D1 primary for global transactions, plus Cloudflare-managed recovery copies and restricted operator tooling. Verify every [schema](../../src/server/leaderboard/migrations.ts) version, retention and moderation audit trail. |
| Private queue poller, API token, checkpoint key files, API expiry timer | Separate Cloudflare verifier consumer, durable jobs, Cloudflare Queues and scheduled Worker sweeps. Replace internal HTTP with scoped bindings. Keep signing material verifier-only and retain old key versions through restore windows. |
| Browser Supabase sign-in, email confirmation, PKCE and refresh, API provider lookup | Resolve identity independently as described below. Include email delivery, redirect hosts and any proxies in the dependency map. |
| Manual image rollout and self-hosted browser verification | Managed release jobs and qualified managed verification capacity independent of Brian's machines. No SSH, Compose, local cache or VPS artifact registry prerequisite. |

**Identity is an open gate.** [Session verification](../../src/server/leaderboard/session.ts)
calls the configured Supabase /auth/v1/user endpoint. [Account clients](../../docs/leaderboard-accounts.md)
also depend directly on that provider. The repository cannot establish where
it runs. Confirm the provider, mail and DNS chain with the operator. If any
component lives on the VPS, migrate it separately before claiming VPS independence.
Even a hosted external Supabase service remains an external dependency. Meeting
the full Cloudflare-managed request-path criterion requires a separately approved
Cloudflare-hosted identity design replacing that dependency. Retaining a managed
third-party issuer requires an explicit exception and a documented narrower claim.

Prove continuity of issuer/subject mappings to player IDs and deleted-identity
digests, verified email, session expiry, cutoff, revocation, sign-out and account
recovery. Rehearse migration or reauthentication without duplicating profiles
or reviving deletions. Test provider outage and fail closed. Removing the lookup
or accepting unchecked claims cannot satisfy this gate.

## 2. Prove the backend before building deployment automation

1. Port the API and normalized storage on synthetic databases. Exercise all
   routes against existing contracts, including personal history, alias reuse,
   rollover, attempt admission, finish conflicts, disqualifications and deletion.
   Verify conditional atomic writes under races and failures. Keep rankings,
   identity and rewards unchanged. The prototype projection cannot be promoted.
2. Commit a pending job and dispatch record together in D1. Publish job IDs
   after commit. A [scheduled sweep](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
   recovers missed sends, stale leases and due checkpoints, expires evidence
   and alerts on backlog. Keep evidence out of queue messages and logs.
   [Delivery may repeat](https://developers.cloudflare.com/queues/reference/delivery-guarantees/).
   Claim by revision and lease, process a bounded slice, atomically condition
   checkpoint or terminal writes on continued ownership, then acknowledge.
   Test duplicate deliveries, crash at each boundary, poison jobs, dead-letter
   recovery and expiry with no duplicate results or rewards.

   **Local milestone.** The [D1 restart test](README.md#large-signed-checkpoint)
   reclaims a 131,730-byte signed checkpoint from a 204,845-byte legal
   replay. Duplicate delivery leaves one pinned result matching uninterrupted
   verification. Keep the original 140,725-byte replay, 34-byte reference,
   33,875-byte peak and separate two-job failed-send case as regression checks.

   **Grant ownership remains open for ranked play.** For local material
   pickups, [DungeonSession](../../src/app/DungeonSession.ts) excludes active
   ranked runs and calls [claimMaterialPickup](../../src/domain/accountInventory.ts)
   under [AccountStorage.mutate](../../src/persistence/accountStorage.ts).
   The account inventory stores the accepted quantities and pickup receipt
   together. Its key uses the source ID and remaining quantity.
   [Ranked finish jobs](../../src/server/leaderboard/finishJobs.ts) store a
   result only. Neither score nor in-run XP is a durable account grant.
   Define a separate authoritative ranked grant owner and operation before
   claiming reward parity. Reconcile its ledger by run ID after redelivery.

   **Future candidate integration.** Use immutable `job.receivedAt` for
   decode, open and every advance, including resumes after `finishBy`.
   Use the current worker clock for leases and retention. The local witness
   does not integrate that candidate.

   **Hosted acceptance.** Require both the valid fictional replay and
   its signed checkpoint to exceed 131,072 UTF-8 bytes each, above the
   [Queues message limit](https://developers.cloudflare.com/queues/platform/limits/)
   of 128 KB (128,000 bytes including metadata). Preserve the existing 256 KiB
   limits for both [replays](../../src/domain/rankedDungeonReplay.ts) and
   [checkpoints](../../src/server/rankedDungeonVerification.ts). Assert that each
   message carries only a compact job ID and fits within the limit including
   metadata. Deliver the same message twice. Verify that the consumer loads the
   evidence from durable storage, resumes verification from the checkpoint and
   completes the run with exactly one terminal receipt and one reward grant.

3. Benchmark real verifier code on generated replays in an authorized private
   hosted sandbox. Cover longest supported versions, CPU, memory, timeout,
   checkpoint size, throughput and queue age. Preserve isolated execution and
   deterministic results. If Workers cannot meet measured limits, qualify a
   Cloudflare-managed isolated compute alternative or block cutover.
4. Use separate preview and production accounts or strictly isolated resources.
   Require distinct databases, queues, dead letters, consumers, schedules, API
   hostnames, signing keys, identity projects and origin lists. Reject missing,
   shared or unexpected IDs before writes. Preview uses fictional data only.
   Test a managed restore and instrument health before approving architecture.

## 3. Later CI increments

**First implement a read-only change detector and tests.** Evaluate every push
to refs/heads/main in the canonical repository. Do not rely on a short paths
list. Compare the complete source inputs of the last healthy release with the
candidate, including deleted and renamed files. Generate deterministic manifests
from both revisions' resolved API, verifier, scheduler, operator and migration
entry points. Include lazy imports, generated inputs and their generators,
shared domain, combat, content, encounter and replay rules, scoring and version
pins, protocol schemas, package manifests and lockfiles, compiler/bundler and
runtime config, binding declarations, migration SQL and release tooling. Declare
non-imported inputs explicitly and test coverage against actual build inputs.
Exclude revision stamps from the comparison. Skip unchanged manifests. Fail
closed and alert on incomplete history, unknown dynamic inputs or graph errors.
Bootstrap from an explicitly approved baseline.

[Auto-merge](../../.github/workflows/auto-merge-low-risk.yml) can merge through
the repository token, which can [suppress push-triggered workflows](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
Add a managed reconciliation check against canonical main for missed events.
It uses the same detector, never accepts an arbitrary ref and cannot redeploy
an unchanged release. Serialize promotions, deduplicate by input digest and
recheck main under the lock. Reconcile superseded candidates against the last
healthy digest so an unrelated follow-up cannot lose a pending relevant change.
Quarantine a failed promotion until fixed or explicitly cleared.

**Then validate a credential-free dry run.** Test multi-commit pushes, ordinary
and automated merges, concurrent pushes, canceled runs, large diffs, new and
deleted transitive imports, a shared combat rule, migration-only, lockfile-only
and config-only changes. Each relevant case must select the expected revision.
Docs, unrelated UI/art, this experiment, PRs including forks, tags, non-main
branches and duplicate events must produce zero promotions. Inject failed
verification, stale SHA, wrong environment and unavailable baseline. Assert
no production credential access or writes in every negative case.

**Finally introduce managed delivery in separate changes.**

- Run normal [verification](../../docs/verification-policy.md) including
  npm run verify:pr and affected-consumer gates on the exact main SHA, plus
  Worker integration, replay parity, migration and recovery tests. The current
  browser policy is self-hosted with no automatic fallback. Qualify independent
  managed capacity and approve the policy change first. A PR result on another
  SHA or skipping browsers cannot substitute.
- Build once from locked inputs. Record source SHA, artifact digests, schema,
  rule pins and binding manifest. Test the immutable bundles on isolated preview
  bindings after verification. Reject cross-environment bindings. Only the
  protected main promotion job receives narrowly scoped production authority.
  Promote the same code automatically with production bindings after all gates.
- Use additive migrations first. Support both adjacent releases and in-flight
  queue payloads, signed checkpoints and old clients. Upgrade consumers before
  producers. Defer destructive cleanup until queues and rollback windows clear.
  Keep Pages independent of API rollout order.
- Match [Worker version IDs](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/)
  to the release SHA for API, consumer and scheduler. Check /leaderboard/healthz,
  schema readiness, read-only board response, consumer heartbeat and scheduled
  sweep progress. Test end-to-end fictional writes only in preview. Alert on
  mismatch, errors or growing backlog. Mark healthy only after checks pass.
  Rehearse failed health and automatic rollback in preview before enabling
  production. Record one relevant main deployment and one unrelated skip.

## 4. Cutover, recovery and retirement

Agree on downtime, recovery point/time targets, load thresholds and observation
window first. Rehearse using fictional snapshots. For a separately authorized
cutover, freeze writes and admissions, drain or checkpoint jobs, stop old writers,
capture a consistent final backup and verify a restore. Import into an isolated
production target. Reconcile counts, checksums, IDs, revocations, tombstones,
board windows, public and personal ranks and pending job revisions. Switch the
API hostname with one writable owner. Resume only after read and health checks.

Before new writes, a failed cutover can return to the frozen source.
[Worker versions](https://developers.cloudflare.com/workers/versions-and-deployments/)
include binding configuration. A [rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
can restore earlier binding references without restoring the underlying resources,
schema, data or queued messages. Before rolling back the API and matching consumers,
verify each target binding points to the intended environment, confirm the resources
still exist and check compatibility with current data, messages and schedules.

For corruption, fence all writers and deliveries,
preserve current state, use a tested backup or [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
within retention, reconcile intervening writes and deletion records, invalidate
stale leases and rebuild pending dispatches before reopening. Never redirect
writes to stale SQLite. Verify recovery targets and no lost or duplicate outcomes.

Demonstrate the acceptance checklist with VPS dependencies disconnected during
an approved rehearsal. Observe through the agreed window, audit remaining DNS,
identity, CI, recovery and operator dependencies, then seek separate retirement
approval. This PR authorizes none of those operations.
