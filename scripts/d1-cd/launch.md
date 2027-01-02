# Protected Worker launch

Delivery defaults off. Keep it off until the combined Worker includes fetch,
queue, scheduled, health-v1 and Brevo, and the matching Pages proxy is ready.
The publisher cannot provision resources, edit routes, enable GitHub protections
or retire the VPS. Test locally after the [three installs](README.md) with
`node --test scripts/d1-cd/publish.test.mjs`. It injects a fake API.

## Before enabling

1. Protect canonical main and workflow changes. Create GitHub environments
   `d1-staging` and `d1-production` with main-only branch restrictions,
   independent required reviewers, self-review prevented and admin bypass disabled. Never put release
   secrets in repository or organization scope. Restrict configuration edits
   and ensure the publisher is the sole writer during a release.
2. Environments can share an account. Use distinct D1 databases,
   a private maintenance Worker with one active version at 100%, no public
   routes or preview URLs, a finish queue with that Worker as sole consumer,
   and one `*/5 * * * *` Cron Trigger. Check retry and dead-letter policy.
   Configure the matching Pages service binding and origin for the same-origin
   auth and leaderboard paths. Forward GET and POST /api/auth/confirm with
   cookies, Origin, request body and every Set-Cookie response header intact.
   Keep Access on the staging apex and wildcard. Create a path-specific
   [Service Auth policy](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
   for a dedicated short-lived token only on the approved staging host at
   /leaderboard/healthz. Store ACCESS_CLIENT_ID and ACCESS_CLIENT_SECRET
   only in d1-staging. Check that anonymous requests still hit Access.
   The probe sends both headers only on that exact GET and refuses redirects.
   Production receives neither header. Never create a public bypass.
3. Set repository variable `D1_TARGETS` to JSON. Start with just `staging`.
   Add a distinct `production` object before production authorization.
   Replace all placeholders outside git. Use the appropriate suffix for each
   Worker and queue. Use tactics-guru-{d1,game,auth,finish}-staging for
   the Worker, game DB, auth DB and queue respectively, and the production
   suffix for their counterparts. The Worker script name is its API identifier.
   Pin unique queue IDs, DB UUIDs, sender addresses and canonical HTTPS origins
   without trailing slashes. Use separate Pages projects.

```json
{"staging":{"account":"<account>","worker":"tactics-guru-d1-staging","queue":"tactics-guru-finish-staging","queueId":"<queue>","DB":"<game UUID>","AUTH_DB":"<auth UUID>","origin":"https://stage.invalid","from":"sender@example.invalid","sender":"Tactics Guru","mode":"sandbox","admissions":"closed"}}
```

4. Set each environment's secrets independently. Use account-scoped
   `CF_PUBLISH_TOKEN` (Workers Scripts Edit, Queues Read), `CF_D1_TOKEN`
   (D1 Write for query), random stable `AUTH_SECRET` (32+ characters),
   `CHECKPOINT_KEY` (64 lowercase hex digits) and `BREVO_API_KEY`.
   Account-level token scopes may span both targets. Use independent tokens,
   reviewers and secrets, and verify account permissions before approval.
   Use separate sender identities and restricted keys. Explicit `sandbox`
   drops messages. Approve `live` separately before a delivery drill.
   The publisher binds these last three secrets, the two databases, FINISH_QUEUE,
   VERSION_METADATA, release SHA/environment, APP_ORIGIN, Brevo settings,
   public reads and closed ranked admissions unless explicitly set to open.
5. From the reviewed exact main dry build check Worker digest, schema approval
   digest and migration list. Pin that schema digest in environment variable
   `D1_SCHEMA`. Independently check every target value. Set environment variable
   `D1_APPROVAL` to the following output using the reviewed JSON in D1_TARGETS
   and the corresponding RELEASE_TARGET (staging or production).

```sh
node -e 'const n=process.env.RELEASE_TARGET; console.log(n+":"+require("node:crypto").hash("sha256",JSON.stringify(JSON.parse(process.env.D1_TARGETS)[n])))'
```

## Protected job boundary

The canonical main workflow runs separate jobs directly in `d1-staging` and
`d1-production`. Only the final publisher step in each job references its
environment secrets. Staging alone receives both Access inputs. The build
receives no release secrets. No credentials pass between jobs.

After verifying the artifact, the publisher stops before any network request
if a required input is absent or blank. It lists only missing names. Keep
delivery off and clear temporary pins on failure. Check the approved job,
environment and secret names without printing values or adding fallback
secrets. Empty values alone do not establish a cause. After review use a new
whole-workflow attempt so all jobs share the same build and attempt.

## First seven-feat board

Before calculating `D1_APPROVAL`, add a required `board` property to each
target above. Copy the exact reviewed receipt's `runtime.board` object and
add only `opensAt`, `closesAt` and `finishBy` as fixed integer UTC epoch
milliseconds from the approved live window. Require
`opensAt <= now < closesAt <= finishBy`. Stop if the window is unknown.
The target digest binds all pins and dates. Never derive dates from a rerun.

Schema initialization and HTTP health alone cannot establish a current
board. The publisher checks the sole matching row before upload and after
health. Ordinary runs never register it. For an empty board only, verify
the active version is already fenced or closed, explicitly set target
`admissions` to `closed`, and separately approve environment variable
`D1_REGISTER_SEVEN` at the exact reviewed main SHA. Use the first-run
procedure below for empty catalogs. For initialized isolated staging keep
`D1_INITIALIZE` unset and use the existing healthy `D1_ROLLBACK_TO`.
Staging may retain test profiles. Every first production activation from maintenance,
including a retry with an exact board, requires empty auth and game data
apart from the board and schema seed. The publisher checks existing catalogs
and eligibility before initializing either database, then rechecks first
production state before activation. Normal releases retain player data.

The insert requires no rulesets, rollovers, attempts, results or finish
jobs. An exact retry preserves the row. Stop for separate review on any
mismatch, expiry or rollover. Code rollback leaves the board intact.
Clear the registration pin after the run. Verify current standings with
admissions closed before separately approving any opening with a new
target digest and a fresh whole-workflow attempt.

## First staging run

After separate authorization set the staging environment's `D1_INITIALIZE`
to the exact current main SHA for first initialization. Independently verify
the inert baseline code, disabled routes and previews, closed admissions,
no-op schedule and sole queue consumer (batch 4, wait 5000 ms, concurrency 1).
Pin its active 100% version UUID in `D1_MAINTENANCE_VERSION`. This bootstrap
requires closed admissions and a 404 through the protected proxy. A 404
alone cannot authorize a version. After success clear the maintenance pin.
For subsequent releases pin `D1_ROLLBACK_TO` to the independently rehearsed,
schema-compatible active version UUID and refresh it after each success.
The publisher verifies its exact health before writes and again before activation.
Set repository
variables `D1_LAUNCH_SHA` to that SHA and `D1_DELIVERY` to `staging`.
Rerun the **whole** canonical main D1 candidate run at that SHA.

```sh
gh run rerun "$D1_MAIN_RUN_ID"
```

Review the environment prompt against the exact run and target. Clear the
launch and initialization variables afterwards. Each later relevant main change
automatically builds and publishes subject to those environment gates. Production
requires its own reviewed setup and `D1_DELIVERY=production`. It always waits for
healthy staging on the same attempt. For a same-SHA launch use the full rerun
procedure again. A deployment annotation alone never permits promotion.

The trusted main build hands both jobs the same immutable artifact ID and
receipt SHA via job outputs. Jobs verify workflow, run, attempt, checkout,
multipart, ESM and SQL hashes before constructing a fresh binding envelope.
No PR artifacts, portable signatures or cross-run trust. The
[query API](https://developers.cloudflare.com/api/d1/methods/query/) applies
reviewed initialization only to empty catalogs. Existing catalogs must match
exactly. Initialization across two databases is not atomic. Stop and inspect
partial results or drift. Review later additive changes separately.

## Failure and cutover

The publisher [uploads a version](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/versions/methods/create/)
and [activates it](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/deployments/methods/create/)
after checking main and the previous version. It requires the live version UUID,
revision, environment and health, then rechecks active version and main.
On ambiguous activation or failed health it attempts code rollback only when
the authorized prior version or candidate is still current. It verifies the
restored version and health or maintenance 404. Every failure stops promotion.

The sole deployment writer records pending activation in workers/message.
Only after health succeeds does it deploy the same version at 100% again
with a verified message containing revision, last healthy input digest and
quarantined input digests. Rollback preserves the previous good record and
appends the failed digest. A different main SHA cannot clear quarantine.
Pending or unknown state stops automation. At the local 512-byte budget,
stop for manual reconciliation instead of dropping failed digests. Protect
deployment writes and preserve the record during manual recovery. A lost
runner or unavailable control plane can prevent automatic recovery.
Disable delivery, cancel
pending jobs, inspect actual versions and verify previous health manually,
especially after timeout, runner loss or an unconfirmed rollback. Preserve D1
and queued work. Never restore or clear state as a deployment step.

Before opening admissions verify sign-in and revocation, read-only standings,
a new ranked run, queue retries and sweep progress, backlog and rollback.
Follow the [cutover checklist](README.md#first-cutover-only).

Land #1178 and #1179 before #1170 and #1181. Publication requires emitted
inventory and 0011. When serializing #1170 with #1178 retain the inventory contribution check,
require logout before inventory and extend expectedGameMigrations with
0011-inventory after 0010-provider-logout only for inventory builds. Update
preflight fixtures for both and retain negative graph tests. The offline
preflight's fictional targets cannot authorize this workflow.
