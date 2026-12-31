# D1 candidate dry run

This increment of the [migration plan](../../experiments/cloudflare-leaderboard/MIGRATION.md#3-later-ci-increments)
covers detection, a closed-route smoke test and build-only packaging. **Delivery is disabled.**
There is no credential input for Cloudflare, environment, upload, deploy,
migration, resource lookup or route change. No flag can enable one. The
[Node backend and Pages Git build](../../deploy/leaderboard/README.md) stay independent
and unchanged. The [candidate](../../candidates/leaderboard-d1/README.md) is incomplete.

From a clean checkout with Node 26.12.1, run

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm ci --prefix scripts/d1-cd --ignore-scripts --no-audit --no-fund
node --test scripts/d1-cd/*.test.mjs
node scripts/d1-cd/check.mjs --package
```

The tooling stage of `npm run verify:pr` runs `scripts/d1-cd/check.test.mjs`
with the root install. The packaging tests and Worker build run separately.

## What the receipt proves

The local command builds clean HEAD. Omit `--package` for the original
Rolldown 1.2.15 probe using only the root install. The managed job adds
`--ci` for the main-only detector. Only a build packages the actual candidate.
Both paths probe the same single standings module under Node for closed reads
(503) and absent health (404). Neither proves hosted health.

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
The local account candidate, consumer and scheduler remain outside this
standings artifact. Packaging those roles needs separate entry point review.

## How the workflow decides

The [workflow](../../.github/workflows/d1-candidate.yml) runs on GitHub-hosted
Linux for canonical main pushes and every three hours. The low-risk merge job
uses the [repository token](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow),
so a merge can miss the push trigger. [Schedules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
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
The runtime graph audit still runs on skips, resolving
candidate modules and the Node reference including lazy imports. It rejects
undeclared modules and computed imports. Keep new binding declarations and SQL
under the candidate, and add any new generators, non-imported inputs and
entry points to the manifest and fixtures in the same change. A graph check
cannot infer arbitrary runtime file reads.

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
2. Authorize hosted staging separately. Use isolated accounts, Workers, D1,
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
is narrowed. D1 may start with fresh leaderboards. Previous standings and
in-progress legacy runs may be left behind. CD must never import historical
results, resume legacy attempts or automatically restore a database.

Freeze legacy writers and retain a verified read-only backup. Before opening
new runs, verify account identity, aliases, deletion records, authentication
and revocations. Keep a single writable owner. Every run accepted on D1 must
survive retries and recovery without lost or duplicate results. The one-time
reset allowance never applies to subsequent releases or code rollbacks.
