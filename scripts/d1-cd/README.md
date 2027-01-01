# D1 candidate dry run

This increment of the [migration plan](../../experiments/cloudflare-leaderboard/MIGRATION.md#3-later-ci-increments)
covers detection, a closed-route smoke test and build-only packaging. **Delivery is disabled.**
There is no credential input for Cloudflare, environment, upload, deploy,
migration, resource lookup or route change. No flag can enable one. The
[Node backend and Pages Git build](../../deploy/leaderboard/README.md) stay independent
and unchanged. The [candidate](../../candidates/leaderboard-d1/README.md) is incomplete.

From a clean Linux checkout with Node 26.12.1, Bash and jq, run

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm ci --prefix candidates/leaderboard-auth --ignore-scripts --no-audit --no-fund
npm ci --prefix scripts/d1-cd --ignore-scripts --no-audit --no-fund
node --test scripts/d1-cd/*.test.mjs
node scripts/d1-cd/check.mjs --package
```

The tooling stage of `npm run verify:pr` runs `scripts/d1-cd/check.test.mjs`
with the root install. It parses the workflow and checks the trigger and job
permissions. The Linux dry run also executes the shell steps with a local
GitHub API fixture in `workflow.test.mjs`. The packaging tests and Worker
build run separately.

## What the receipt proves

The build entry is the [combined Worker](../../candidates/leaderboard-auth/worker.mjs)
from #1131. It includes Better Auth, cookie account routes and standings.
Both commands build clean HEAD. Omit `--package` to skip only Wrangler.
The managed job adds `--ci` and requires the canonical main workflow ref,
workflow SHA equal to checked-out HEAD, run ID and attempt. Local receipts
have null provenance. These checks catch mismatches, but the receipt is
unsigned and has no deployment authority.

Rolldown 1.2.19 from the Vite 8.3.7 lock audits first-party inputs including
the combined entry. On a build,
esbuild 0.28.2 from the tooling lock resolves the actual workerd graph using
the isolated auth install. The adapter computes a Node SQLite import from a
constant. Syntax folding makes that specifier literal before the emitted
module audit. Unresolved computed imports fail. The graph must include code
from Better Auth, magic links, identity, account and standings modules.
Dependency paths must belong to the auth lock.

Miniflare from the same tooling lock loads the exact ESM with nodejs_compat,
outbound requests denied and two disposable local D1 bindings. Without
credentials, account and session routes stay closed (404), public standings
stay closed (503) and health remains absent (404). This checks startup and
closed behavior only. See the [separate auth fixture](../../candidates/leaderboard-auth/auth.test.mjs)
for sessions, revocation and deletion. The receipt hashes the Better Auth
lock, its compiled empty-DB schema with UUID IDs and the exact game SQL inputs.
The original nine migrations are required. A Worker that includes the
provider logout handler must also include 0010-provider-logout.sql.
The dry run rejects either half on its own and unexpected migrations.
No schema is applied. Binding and secret names describe the detected runtime contract. The package contains no bindings, target IDs or secret values.

The separate lock pins Wrangler 4.177.0 without changing app dependencies.
[Wrangler normally bundles again](https://developers.cloudflare.com/workers/wrangler/bundling/).
We give its [dry-run command](https://developers.cloudflare.com/workers/wrangler/commands/workers/)
only the probed ESM bytes, with `--no-bundle --no-autoconfig --outfile` and a
fixed temporary config using the candidate's compatibility date. There are
no routes, remote bindings or user-supplied CLI arguments. The CLI gets a
fresh home and explicit environment with metrics disabled. Node denies direct
network access. Its permission warnings refer to worker threads and child
processes needed by the tooling. This is not an OS network sandbox.

The reported private temporary directory contains read-only `package.bin`
and `receipt.json`. The receipt records HEAD, manifest digest, probed module
digest, configuration, metadata and exact multipart SHA-256, size and boundary.
Wrangler randomizes that boundary. Rebuilding the same code can change the
package hash. The harness rejects unexpected parts, bindings, metadata or
module bytes. Wrangler emits a default keep list for secret types even with
empty bindings. It establishes nothing about a target's existing secrets.

CI logs the receipt and uploads nothing. Files expire with the runner.
For later rechecking use `verifyPackage(bytes, trustedReceipt, expectedSource)`
from [package.mjs](package.mjs) with the original probe fields from a trusted
build. A digest alone cannot authenticate a replacement receipt. Before staging,
require protected artifact storage and provenance, an independently approved
binding and secret policy and explicit environment authorization. Adding those
bindings changes the envelope. Verify that new envelope separately against
the same module digest and target allowlist. Never send the dry-run package.
Queue consumers and the scheduler still need separate entry point review.

## How the workflow decides

The [workflow](../../.github/workflows/d1-candidate.yml) runs on GitHub-hosted
Linux for canonical main pushes, after the low-risk merge workflow finishes
on main and every three hours. The [merge job](../../.github/workflows/auto-merge-low-risk.yml)
uses the [repository token](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow),
so a merge can miss the push trigger. Its
[completion event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run)
wakes the same detector even if a later step failed after merging. GitHub sets
the receiving workflow's SHA and ref to the default branch. Only canonical
main qualifies. Never check out the upstream run's head, download its files
or accept its digest. No dispatch or new permission is required.

Many merge evaluations do nothing. Under the shared lock, completion runs
check live main and the newest successful D1 check on main. An exact SHA
match from an eligible event skips checkout, installs and builds. The final
live check still runs. Any other result follows the normal comparison.
Changes to either candidate directory, including the auth package and lock,
now qualify for a build.

[Schedules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
can also be delayed or dropped. Check Actions for failures and missing runs.
One [concurrency group](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)
serializes checks. Pending runs may be replaced. Each surviving run checks
live main before and after, verifies its checkout SHA and compares cumulative
inputs against the latest [successful main dry run](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow).
A failed or superseded check cannot advance that baseline. A later unrelated
push still catches a missed change. A duplicate or unchanged digest skips
the standalone Worker build. The lookup checks up to 100 successful runs. If none
qualify, it logs whether history may be incomplete or no eligible run remains.
Both cases force a fresh dry build and neither establishes a deployed revision. API failures and [truncated trees](https://docs.github.com/en/rest/git/trees#get-a-tree)
fail the job. Actions history is a convenience for dry runs only and can expire
or lag, so redundant computation is possible.

Both Git trees use the same ordered path, mode and blob identity manifest.
This includes the entire candidate (including SQL and tests), shared logic
directories, selected map and terrain modules, root npm and build inputs, this harness and
workflow. Markdown, unrelated UI, art and experiment edits skip. Conservative
directories can overselect. The focused tests use TypeScript's file list for
the same entry points to catch type-only dependencies erased by bundling.
The runtime graph audit still runs for distinct revisions with unchanged inputs, resolving
candidate modules and the Node reference including lazy imports. It rejects
undeclared modules and computed imports. Keep new binding declarations and SQL
under the candidate, and add any new generators, non-imported inputs and
entry points to the manifest and fixtures in the same change. A graph check
cannot infer arbitrary runtime file reads.

## Proposed protected build evidence

This dry run grants only read access. A future reviewed workflow should:

1. Require protected canonical main, trusted workflow changes and a successful
   build at the still-current SHA. Record repository ID, workflow path and SHA,
   run ID and attempt, source SHA, input and lock digests, tool versions,
   module and exact multipart hashes. No skip or upstream success creates proof.
2. Store the original bytes and receipt together as an immutable artifact with
   a unique run and attempt. Record its immutable ID and archive digest. In an
   isolated signing job verify the downloaded bytes, then issue [GitHub build
   provenance](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)
   for both files. That job alone would require `id-token: write` and
   `attestations: write` alongside read access. Restrict its identity to avoid
   granting arbitrary code signing or cloud access. Verify plan support first.
3. Before any separately authorized staging operation, verify the attestation
   issuer, repository, signer workflow, protected ref, revision and subjects
   against independent policy. Pin the exact run, attempt and artifact ID,
   recompute both digests, run `verifyPackage` and recheck main under lock.
   Reject missing, expired, mismatched or superseded evidence. Never select
   by artifact name alone or trust a digest supplied by a triggering workflow.

## Offline staging and production preflight

Run `node --test scripts/d1-cd/preflight.test.mjs` after the installs above.
The existing dry-run test glob includes it. [preflight](preflight.mjs) compares
two records against the exact local HEAD and returns `delivery: disabled` on success.
It cannot fetch main, authenticate evidence, create resources or publish.
The [fixture](preflight.test.mjs) uses a dummy module and fictional inventory.

- The protected caller would supply the intended environment, independently
  read live main SHA, authenticated build source, and SHA-256 of the original
  receipt file and multipart body. Preserve the receipt bytes including the
  trailing newline. For production, require independent staging health and
  rollback evidence for that same pair. Never derive this record from a
  candidate submission or unsigned job output.
- Supply the two files and a separately observed inventory. The symbolic
  `staging/` and `production/` slots require distinct Workers, publisher
  credentials, auth and game databases and queues. The account slots can map
  to one Cloudflare account. Require the release handlers, emitted inventory,
  VERSION_METADATA and the Brevo release contract without a fixture service.
  A later protected adapter must verify actual identities against independent
  allowlists before assigning slots. Prefixes alone prove no isolation.
  [Bindings are environment-specific](https://developers.cloudflare.com/workers/wrangler/environments/).
  Reject absent IDs before any [automatic provisioning](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning)
  is possible. The fixture secret and mail sink have no approved live mapping.
- Compare the compiled auth plan digest and ordered game SQL paths and hashes
  through 0011-inventory against the exact Git blobs and a verified applied-schema ledger. [D1 migration history](https://developers.cloudflare.com/d1/reference/migrations/)
  alone does not establish the exact file bytes or current schema. Require a
  separate drift check. Pending work, missing evidence or mismatch stops the
  handoff. Never apply SQL to make the check pass.

### Future hosted rehearsal

Keep admission closed. Capture the previous known-good version and binding
set for each role. Verify that the active API, consumer and scheduler version
IDs match the approved release, then check health for the expected revision
and schema and read a known standings fixture. In isolated staging only,
follow one fictional job through completion, confirm no duplicate result
after redelivery and observe a new sweep and a draining queue. Inject a health
failure. Stop promotion, fence writers and confirm the prior code supports
the current bindings, schema and queued messages before switching back.
Repeat the version, schema, read, heartbeat and sweep checks after rollback.
If incompatible, keep traffic closed for reviewed recovery. A [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
cannot undo D1 writes. The unconfigured 404 probe cannot pass these gates.

## Separate review checkpoints

1. Main push run [52967357752](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/52967357752)
   exercised the earlier probe. Observe packaging on managed main, a suppressed
   bot merge, duplicate, failure and unrelated skip after review. Qualify managed full verification under the
   [verification policy](../../docs/verification-policy.md). Complete and test
   Worker, consumer, scheduler and health entry points before packaging those
   artifacts. Require an approved initial baseline and durable, protected
   last-healthy ledger keyed by environment, revision and input digest.
   Recheck main under the promotion lock, reject stale or mismatched evidence,
   quarantine failures and retry only after explicit clearance or a fix.
2. Authorize hosted staging separately. Use distinct Workers, D1 databases,
   queues, secrets, origins and protected GitHub environments with distinct
   [scoped credentials](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/).
   Verify binding identities against an allowlist before writes. Reject missing,
   shared or unexpected targets. Keep credentials out of builds and PR jobs.
   Bind immutable artifact hashes, rule pins, schema and binding manifest to
   the verified main SHA. Exercise private staging with fictional data.
3. Require separate production review and authorization. Promote identical
   verified bytes with approved production bindings only. Check each active
   [version ID](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/)
   against the recorded release, health endpoint, schema, read-only standings,
   consumer heartbeat, sweep progress and backlog before marking healthy.
   On failure halt admission, alert and use only a rehearsed compatible
   [code rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/).
   D1 state and queued jobs survive code rollback. Review additive migrations
   separately, preserve adjacent-version compatibility, and reconcile writes
   and jobs before reopening. Never automatically migrate, restore or switch
   back to stale SQLite. VPS retirement still requires the complete cutover drill.

## First cutover only

For the future authorized cutover, the [earlier import checklist](../../experiments/cloudflare-leaderboard/MIGRATION.md#4-cutover-recovery-and-retirement)
is narrowed. Accounts, inventory and standings may start fresh and in-flight
legacy runs may be left behind. Leave local guest and browser saves untouched. CD must never import historical
results, resume legacy attempts or automatically restore a database.

Freeze legacy writers and retain a verified read-only backup. Before opening
new runs, verify account identity, aliases, deletion records, authentication
and revocations. Keep a single writable owner. Every run accepted on D1 must
survive retries and recovery without lost or duplicate results. The one-time
reset allowance never applies to subsequent releases or code rollbacks.
