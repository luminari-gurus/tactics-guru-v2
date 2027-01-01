# Protected Worker launch

Delivery defaults off. Keep it off until the combined Worker includes fetch,
queue, scheduled, health-v1 and Brevo, and the matching Pages proxy is ready.
The publisher cannot provision resources, edit routes, enable GitHub protections
or retire the VPS. Test locally after the [three installs](README.md) with
`node --test scripts/d1-cd/publish.test.mjs`. It injects a fake API.

## Before enabling

1. Protect canonical main and workflow changes. Create GitHub environments
   `d1-staging` and `d1-production` with main-only branch restrictions,
   independent required reviewers and bypass disabled. Never put release
   secrets in repository or organization scope. Restrict configuration edits
   and ensure the publisher is the sole writer during a release.
2. For each environment use a separate Cloudflare account, two D1 databases,
   a private maintenance Worker with one active version at 100%, no public
   routes or preview URLs, a finish queue with that Worker as sole consumer,
   and one `*/5 * * * *` Cron Trigger. Check retry and dead-letter policy.
   Configure the matching Pages service binding and origin for the same-origin
   auth and leaderboard paths. Forward GET and POST /api/auth/confirm with
   cookies, Origin, request body and every Set-Cookie response header intact.
   Allow uncached GET /leaderboard/healthz from
   the runner. Keep other staging access restricted and legacy writes isolated.
3. Set repository variable `D1_TARGETS` to JSON. Start with just `staging`.
   Add a distinct `production` object before production authorization.
   Replace all placeholders outside git. Use the appropriate suffix for each
   Worker and queue. The origin must be canonical HTTPS without a trailing slash.

```json
{"staging":{"account":"<account>","worker":"api-staging","queue":"finish-staging","queueId":"<queue>","DB":"<game UUID>","AUTH_DB":"<auth UUID>","origin":"https://stage.invalid","from":"sender@example.invalid","sender":"Tactics Guru","mode":"sandbox","admissions":"closed"}}
```

4. Set each environment's secrets independently. Use account-scoped
   `CF_PUBLISH_TOKEN` (Workers Scripts Edit, Queues Read), `CF_D1_TOKEN`
   (D1 Write for query), random stable `AUTH_SECRET` (32+ characters),
   `CHECKPOINT_KEY` (64 lowercase hex digits) and `BREVO_API_KEY`.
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

## First staging run

After separate authorization set the staging environment's `D1_INITIALIZE`
to the exact current main SHA only for empty databases. Pin `D1_ROLLBACK_TO`
only to a rehearsed, schema-compatible current Worker version UUID. Set repository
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
the candidate is current and the prior UUID was authorized. A rollback marks
the revision blocked. Every failure stops promotion. Disable delivery, cancel
pending jobs, inspect actual versions and verify previous health manually,
especially after timeout, runner loss or an unconfirmed rollback. Preserve D1
and queued work. Never restore or clear state as a deployment step.

Before opening admissions verify sign-in and revocation, read-only standings,
a new ranked run, queue retries and sweep progress, backlog and rollback.
Follow the [cutover checklist](README.md#first-cutover-only).

When serializing #1170 with #1178 retain the inventory contribution check,
require logout before inventory and extend expectedGameMigrations with
0011-inventory after 0010-provider-logout only for inventory builds. Update
preflight fixtures for both and retain negative graph tests. The offline
preflight's fictional targets cannot authorize this workflow.
