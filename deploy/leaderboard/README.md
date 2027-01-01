# Deploy the leaderboard backend

Cloudflare Pages builds and serves the static Tactics Guru game. Run the separate
TypeScript/Node.js API behind the VPS's existing Traefik HTTPS proxy. Keep one
API container per database on a host-local, persistent Docker volume. The API
opens SQLite in WAL mode, enables foreign keys and commits short writes. The
runtime image starts an API container and a `replay-queue-worker` container from
the same immutable revision. The worker processes one bounded verifier slice at
a time, returns its output on the private Compose network and has no volume or
external network. The API leases jobs and has sole write access to SQLite. The
`replay-worker` command still verifies one bounded job from standard input.

The service exposes `/leaderboard/healthz`, a loopback-only synthetic staging
drill and opt-in account endpoints for ranked admission. Guest play and device
records work with the API disabled. Public standings and pilot admissions
have separate deployment settings.

## Prepare an image and the VPS

From the repository root, build a reviewed revision and publish its image to the
operator's registry. Use an immutable commit tag or the registry digest in the
deployment environment. Save the previous image reference and environment before
an upgrade.

```sh
registry=registry.example.com/tactics-guru/leaderboard
revision="$(git rev-parse HEAD)"
image="$registry:git-$revision"
docker build --build-arg "SOURCE_REVISION=$revision" -t "$image" -f deploy/leaderboard/Dockerfile .
docker push "$image"
```

On the VPS, place this deployment directory at `/srv/tactics-leaderboard`.
Use Docker Engine plus Compose v2 and the existing Docker-enabled Traefik
instance. Confirm with `docker network inspect traefik` that Traefik is attached
to the network used by Compose. Configure its HTTPS entrypoint and certificate
resolver for each API hostname. Create the DNS A record for the VPS and add
AAAA only if the VPS serves IPv6. For direct ACME validation, follow the existing
resolver's challenge requirements and confirm the HTTPS certificate covers the API
hostname. If Cloudflare proxies API DNS, use Full (strict) TLS and preserve the
API's origin and CORS headers end to end. Use the Traefik-administered HTTP-to-HTTPS
redirect if the existing ingress supplies one.

Copy `deploy/leaderboard/.env.example` to
`/etc/tactics-leaderboard/production.env` and `deploy/leaderboard/staging.env.example`
to `/etc/tactics-leaderboard/staging.env`. Replace example values with the image,
actual DNS names, exact Pages origins, the existing Traefik network, entrypoint
and certificate resolver. Use separate Compose projects, router names, data
volumes and hostnames. Stage with synthetic profiles and a distinct staging
fixture token. Configure each environment with its own Supabase project when
enabling accounts.

```sh
sudo install -d -m 0750 /etc/tactics-leaderboard
openssl rand -hex 32 | sudo tee /etc/tactics-leaderboard/staging.token >/dev/null
for instance in staging production; do
  openssl rand -hex 32 | sudo tee "/etc/tactics-leaderboard/$instance-worker.token" >/dev/null
  openssl rand 32 | sudo tee "/etc/tactics-leaderboard/$instance-checkpoint.key" >/dev/null
  sudo chown 1000:1000 "/etc/tactics-leaderboard/$instance-worker.token" "/etc/tactics-leaderboard/$instance-checkpoint.key"
  sudo chmod 0400 "/etc/tactics-leaderboard/$instance-worker.token" "/etc/tactics-leaderboard/$instance-checkpoint.key"
done
sudo chown 1000:1000 /etc/tactics-leaderboard/staging.token
sudo chmod 0400 /etc/tactics-leaderboard/staging.token
docker volume create --driver local tactics-leaderboard-prod-data
docker volume create --driver local tactics-leaderboard-staging-data
```

The secret files must be readable by the image's Node user (UID 1000). Create
these once per instance and back up the checkpoint key separately. Continue using
the same key while queued checkpoints or restorable backups exist. The worker
authentication token is shared with the API. Only the worker mounts the signing key. Use its mapped
host UID on a remapped or rootless Docker installation. The production example
leaves the initial board schedule empty until approved.

## Start, migrate and check health

Run these Bash wrappers from an operator shell on the VPS after placing the config.
Apply the same sequence to production only after the staging drill and the
production deployment are approved.

```sh
cd /srv/tactics-leaderboard
stage() { docker compose -p tactics-leaderboard-staging --env-file /etc/tactics-leaderboard/staging.env -f compose.yaml -f compose.staging.yaml "$@"; }
prod() { docker compose -p tactics-leaderboard-prod --env-file /etc/tactics-leaderboard/production.env -f compose.yaml "$@"; }

stage config --quiet
stage pull api worker
stage stop worker api
stage run --rm --no-deps api migrate
stage up -d --wait api worker
stage ps
stage logs --tail 50 api worker
curl --fail-with-body https://leaderboard-api-staging.example.com/leaderboard/healthz
```

For a planned production deployment, use the same sequence with `prod` and
the production hostname. The health response is `{"status":"ok"}`. The entrypoint also applies forward
migrations before binding its port, so a failed migration leaves the API
unavailable and visible in logs. Schema version 7 adds independently
recoverable profile deletions to version 6, which added deleted profiles,
disqualifications and a board lookup index. Before an upgrade, take a backup and keep
the previous image and its configuration.
For a data-preserving rollback point once
real writes exist, pause admissions/writes before the backup and hold them
through the maintenance decision. Stop the worker and live API before running the one-shot
migration and restart exactly one API instance. Keep the database, WAL and
shared-memory sidecar in the same volume. Never mount the live volume into the
replay worker or replace a live database file.

## Cloudflare Pages configuration

This repository's current site uses Cloudflare Pages Git integration. The
documented Pages production origin is `https://tactics-guru-v2.pages.dev`.
GitHub Actions runs repository verification. Configure Pages build values in the
Cloudflare dashboard under **Workers & Pages → project → Settings → Variables
and Secrets**. Set the Production and Preview build environments separately.
Pages builds the Vite site with `npm run build` and output directory `dist`.
The backend build writes to `dist-leaderboard` and deploys through Docker.

Use `VITE_LEADERBOARD_API_ORIGIN` for the public HTTPS origin, for example
`https://leaderboard-api-staging.example.com`. The application supplies the
`/leaderboard` path. Set the API origin and public provider settings from
[Records account configuration](../../docs/leaderboard-accounts.md) only for the
approved staging preview or an approved production rollout. Trigger a new build
after changing those values. Builds without account settings retain guest play.

Set `LEADERBOARD_ALLOWED_ORIGINS` on each API to comma-separated literal
origins, with scheme and host and port where applicable. Omit paths and trailing
slashes. Production should list only exact production Pages/custom-domain
origins. Staging can list an approved stable branch alias, such as
`https://leaderboard-staging.tactics-guru-v2.pages.dev` for a branch named
`leaderboard-staging`. Leave all other previews guest-only. Server-side CORS
emits `Vary: Origin` and echoes a permitted origin. The public health route
supports GET and a 204 preflight for GET without non-simple request headers.
Check the authenticated route preflights in each environment. CORS applies to browser access,
while authenticated routes must verify session and ownership server-side.

```sh
api=https://leaderboard-api-staging.example.com/leaderboard
origin=https://leaderboard-staging.tactics-guru-v2.pages.dev
curl -si -H "Origin: $origin" "$api/healthz"
curl -si -X OPTIONS -H "Origin: $origin" -H 'Access-Control-Request-Method: GET' "$api/healthz"
curl -si -H 'Origin: https://tactics-guru-v2.pages.dev' "$api/healthz"
```

Expect 200 with the matching allow-origin header, 204 with that header and
`Access-Control-Allow-Methods: GET`, then 403. The API origin, provider origin
and publishable key are public build configuration. Keep database paths,
fixture and worker credentials, and identity provider secrets server-side.
The guest game and its local saves work with the leaderboard API disabled.
The game assets still need to be reachable from the static site or otherwise
available to the browser. An unsuccessful ranked start offers local play.

### Browser smoke test from Cloudflare Pages

1. Open the approved staging Pages preview in a clean Chromium profile. Use
   the exact preview origin configured in the staging API allowlist.
2. In DevTools Console on that page, run the following with the actual staging
   API hostname. Keep the browser's certificate validation enabled.

   ```js
   const response = await fetch('https://leaderboard-api-staging.example.com/leaderboard/healthz', {
     credentials: 'omit',
   });
   if (response.status !== 200 || (await response.json()).status !== 'ok') {
     throw new Error('Staging leaderboard health check failed');
   }
   ```

3. In DevTools Network, confirm the request returned 200 over HTTPS and the
   response's `Access-Control-Allow-Origin` matches `location.origin`. For the
   denied-origin check, run the same fetch from a Pages preview outside the
   allowlist and confirm that the browser rejects it.
4. Enable DevTools network request blocking for the staging API hostname,
   reload the approved preview, and choose **New Game**. Confirm that the
   dungeon map opens. Record the Pages preview URL, source revision, API image
   digest, browser version, and outcomes with the staging drill results.

## Account API

In each deployment environment file, set `LEADERBOARD_SUPABASE_URL` to the exact
Supabase project HTTPS origin and `LEADERBOARD_SUPABASE_PUBLISHABLE_KEY` to its
`sb_publishable_` key. Compose passes both values to the API container. Leave
both blank to disable account routes. Apply changes with `stage up -d --wait api`
or `prod up -d --wait api` as appropriate. An unauthenticated
`POST /leaderboard/account/session` returns `401` when routes are enabled and
`404` when disabled.

The API verifies the caller's access token with Supabase Auth and requires a
confirmed email.
SQLite maps the exact project issuer and provider subject to a stable player ID.
Each private response uses `Cache-Control: no-store`. Browser callers send the
provider token in `Authorization: Bearer …` and use an allowed frontend origin.
[Supabase Auth user lookup](https://supabase.com/docs/reference/javascript/auth-getuser)

Keep Auth's access-token lifetime at its short default of one hour. Set the
Supabase Auth **Inactivity timeout** to 30 days in each leaderboard project
where the provider plan supports it. The browser also enforces that window
locally and refreshes on app visits. IndexedDB is the only persistent session authority;
localStorage carries change notifications, not session credentials. Browsers
without usable IndexedDB cannot sign in until storage is available; local play
remains an explicit option. Web Locks are required for renewable sessions.
The provider setting enforces the deadline
for refresh grants at Supabase itself. Use separate Supabase projects for
staging and production.
[Supabase session settings](https://supabase.com/docs/guides/auth/sessions)

| Route under `/leaderboard/account` | Result |
| --- | --- |
| `POST /session` | Create or return the caller's `{ id, alias }` profile. A new profile has `alias: null`. |
| `GET /profile` | Return the caller's existing profile. |
| `DELETE /profile` | Remove the caller's leaderboard profile and ranked access. The provider identity and device records have their own retention. |
| `GET /inventory` | Read the authenticated player's versioned account envelope. |
| `POST /inventory` | Merge or resume a guest transfer, or spend against the expected balance. The session selects the owner. |
| `GET /attempts/:runId/shop` | Recover the owner's original opening, current balance and accepted actions in private staging. |
| `POST /attempts/:runId/shop` | Verify and commit one new trade or gathering action from an ordered replay prefix. |
| `GET /records` | Return the caller's best and current rank, plus at most 10 recent finish receipts across rulesets. |
| `PATCH /profile` | Set the caller's public alias with a JSON `{ "alias": "Dawn Blade" }` body. A taken alias returns `409`. |
| `POST /attempts` | Admit a signed-in account with an alias using JSON `{ "startKey": "request-id" }`. The same owner/key returns the same attempt ID, seed and ruleset, including after API restart. An open attempt past its finish deadline returns `409 attemptExpired`. A new key requires admission for the player's profile and an open ruleset. |
| `GET /attempts/:runId` | Return an existing attempt owned by the caller. Missing and other accounts' attempts both return `404`. |
| `PATCH /attempts/:runId` | Close the caller’s open attempt using JSON `{ "status": "abandoned" }` or `{ "status": "replaced" }`. Identical retries return the same attempt. A different terminal status returns `409`. |
| `POST /attempts/:runId/finish` | Queue the owner's terminal replay JSON (up to 256 KiB). `202` confirms durable enqueue. Identical bytes return the same receipt, with `200` once it is terminal. A different replay for the same receipt returns `409`. |
| `GET /attempts/:runId/finish` | Return the owner's `pending`, `verified` or `rejected` receipt. Missing and other accounts’ receipts both return `404`. |
| `DELETE /session` | Revoke the current provider session for this API. Other devices' sessions stay active. |

The first accepted submission must arrive before the issued attempt's finish
window closes. Jobs already queued can finish afterward. An owner can submit
up to four pending jobs at a time and receives a retryable `429` when the queue
is full. Each lease expires after 60 seconds. A new claim receives a fresh lease,
and committing a verifier slice requires that lease and the original checkpoint
revision. The API writes the verified result and finished attempt together.
Abandoning or replacing an open attempt invalidates its pending job. Rejection
stores a reason and produces no score.

The API drops replay and checkpoint data after completion, retirement or seven
days pending, and retains compact receipts, hashes and verified results. Backups
follow the separate backup retention policy. In the browser, the Hall of Records
shows the signed-in account's most recent finishes. Unacknowledged evidence is
kept for retry and expires on the next outbox check after seven days. A session
expiry pauses delivery until the player signs in again under the same account.

Aliases are Unicode NFKC-normalized, trimmed and have runs of whitespace
collapsed. The resulting display name uses 3–24 ASCII letters, digits,
spaces, hyphens or underscores and starts and ends with a letter or digit.
SQLite enforces uniqueness on the lowercase normalized name. Reserved names
ignore spaces, hyphens and underscores: Admin, Administrator, Anonymous,
Deleted Player, Guest, Mod, Moderator, Staff, Support, System and Tactics Guru.
Changing an alias frees the previous name.

The [Records account flow](../../docs/leaderboard-accounts.md) handles email
links, expiry, recovery and sign-out. Use the [historical restore procedure](#recover-account-safety-after-a-historical-restore)
to preserve deletion and sign-out behavior when recovering an older database.

## Profile inventory

Schema 11 adopts the existing shop inventory. Back up before the upgrade and
retain a compatible rollback image after the first write. Enable
`VITE_LEADERBOARD_INVENTORY=true` in the web build only after checking the
API and authentication. This does not open a new ranked season.

Use an isolated database for a private profile rehearsal. Include the Compose
switch from #1111 and the recovery changes in #1116 and #1118. Select staging mode,
`LEADERBOARD_PROFILE_SHOPS=on`, `LEADERBOARD_PUBLIC_READS=off` and closed or
pilot admissions. For a fresh workshop rehearsal, use a separate staging
database with `LEADERBOARD_BOARD_RULESET=ranked-dungeon-v6`. Verify the
opening, craft receipt, debit and profile gear together after a lost reply.
Keep the v6 reader available until all issued attempts finish or retire.
For the preceding profile-only rehearsal use `ranked-dungeon-v5` with the
UTC windows below. Configure the pilot player IDs when selecting pilot mode.
Keep the API and replay worker on the same release, including the
`trade-proof.mjs` bundle. Public reads and open admission are rejected when
the staging switch is on. Production rejects the switch.

See [transfer recovery and rollback](../../docs/ongoing-projects/issue-899-profile-inventory.md#rollout-and-rollback)
for the data that must survive an interrupted rollout.

## Board rollover and finish grace

Server timestamps use UTC. Set `LEADERBOARD_BOARD_RULESET=ranked-dungeon-v2`
and all three `LEADERBOARD_BOARD_*` timestamps in `YYYY-MM-DDTHH:mm:ssZ` to
publish the v2 board. The default ruleset is `ranked-dungeon-v1`, for
deployments that still publish the original board. v2 pins encounter policy
`dungeon-encounters-v7` and shares v1's combat rules, content, RNG, replay
format and scoring order (floors cleared, then battles won).

`ranked-dungeon-v3` is v2 plus crafting (#890): seeded material drops on
victory piles (`material-loot-v1`) and gathering nodes (`gathering-v1`). It
keeps v2's encounter policy, rules, content, RNG, replay format and scoring.
Its ruleset row pins both crafting versions in the `material_loot` and
`gathering` columns, added by a schema migration that leaves earlier rows NULL.
Materials stay on the ground during a captured ranked run, so the replay never
depends on account inventory.

**Keep v3 unpublished.** The materials-only version is for isolated tests.
Before publishing, implement stash inputs (#892) and the required account
replay inputs (#893 and #899), then qualify the worker, API and web client
together. Keep the existing board configuration during upgrades.

Opening the database applies the schema migration even without a v3 board.
The previous image rejects that schema. Before upgrading, pause writes,
take a verified backup and rehearse rollback in staging. After writes resume,
use a schema-compatible fix. Restoring the old snapshot would discard later
admissions, finishes and account updates.

1. Deploy the dual-ruleset replay worker and API before opening v2. Keep
   the original board dates during this deployment. Deploy the compatible
   web client before issuing v2 starts. Reload older tabs before starting
   a new ranked dungeon.
2. Normally publish v2 with an opening time at or after v1's close. To switch
   earlier, set `LEADERBOARD_BOARD_SUCCESSOR_OF=ranked-dungeon-v1` alongside v2
   and its three timestamps. Choose a v2 opening strictly inside v1's start
   window and after the last issued v1 attempt. Back up the database and
   pause new admissions while arranging the cutover to avoid racing a new
   v1 start. The API records the successor and v2 board atomically: v1 stops
   admitting at v2's opening, but its pins, published dates, finish deadline,
   and scores are unchanged. This cutoff is durable; removing the environment
   variable does not reopen v1. Preserve the dual-ruleset worker through v1
   finish grace and test both rulesets in a disposable database before going live.
3. If rollout needs to pause, set `LEADERBOARD_ADMISSIONS=closed`. Keep the
   compatible API and worker running so issued attempts and queued finishes
   can complete. Reopen admissions after fixing the issue. Changing the
   publication setting cannot unpublish a board or repin an existing
   attempt. Keep both board records and their results.

The public and personal rankings compare results within a ruleset ID. The
public board defaults to the most recently opened board and allows selecting
v1 after v2 opens. Existing saves, recovered start keys, finishes and queued
checkpoints keep their original pins.

| Server time | Rule |
| --- | --- |
| At or after open, before close or successor opening (whichever is earlier) | Create a new attempt under this board. |
| At or after close or successor opening | Direct new keys to the next board if one is open. An existing owner/key still returns its originally issued attempt, seed and pins. |
| Before `finish_by` | A still-open attempt can submit its first finish receipt under its original board, including during grace. |
| At or after `finish_by` | No first finish receipt for this board. #648 can finish verifying queued work whose durable receipt was already accepted in time. |

## Take an online backup and restore into fresh staging

Use the backup command while the API is healthy. It reads SQLite through a
read-only connection and uses the online backup API to produce a checked,
standalone database. Use a new snapshot filename each time. Keep snapshots
private, with controlled access and off-host retention. Keep database and
snapshot directories on persistent local disk.

For a synthetic drill, invoke the staging API from within its container and
save the before receipts. The API compares the fixture token on loopback and
the Traefik rule forwards only `/leaderboard/`.

```sh
audit() {
  "$1" exec -T api node -e '
    const {readFileSync} = require("node:fs");
    const token = readFileSync(process.env.LEADERBOARD_STAGING_TOKEN_FILE, "utf8").trim();
    fetch("http://127.0.0.1:8080/internal/staging/" + process.argv[1], {
      method: process.argv[2] || "GET", headers: {Authorization: "Bearer " + token}
    }).then(async r => {
      if (!r.ok) throw new Error("Staging API returned " + r.status);
      console.log(await r.text());
    });
  ' "$2" "${3:-GET}"
}
umask 077
audit stage fixtures POST > /tmp/leaderboard-stage-fixtures.json
audit stage counts > /tmp/leaderboard-stage-counts.json
snapshot="leaderboard-$(date -u +%Y%m%dT%H%M%SZ).sqlite"
stage exec -T api node /app/leaderboard.mjs backup "/var/lib/tactics-leaderboard/$snapshot"
stage exec -T api sha256sum "/var/lib/tactics-leaderboard/$snapshot"
printf 'Snapshot: %s\n' "$snapshot"
```

From the off-host backup machine, set `vps` to its SSH alias and `snapshot`
to the filename printed by the backup step. Transfer and verify the checksum
against the VPS output. The backup can also go to an approved encrypted store.

```sh
vps=staging-vps
snapshot=leaderboard-YYYYMMDDTHHMMSSZ.sqlite
umask 077
ssh "$vps" "cd /srv/tactics-leaderboard && docker compose -p tactics-leaderboard-staging --env-file /etc/tactics-leaderboard/staging.env -f compose.yaml -f compose.staging.yaml exec -T api cat /var/lib/tactics-leaderboard/$snapshot" > "$snapshot"
sha256sum "$snapshot"
```

Copy the checked snapshot from off-host storage to the restore host. Reuse
the staging setup with a third, fresh volume, project name, Traefik router
name and staging API hostname in `/etc/tactics-leaderboard/restore.env`.
Use a fresh token file and the same image and published board dates. This
restore drill uses synthetic staging data. Keep any exercise using a sensitive
snapshot in a production-equivalent, access-controlled recovery environment.

```sh
# On the restore host, set snapshot to the absolute path of the copied file.
(
  set -euo pipefail
  cd /srv/tactics-leaderboard
  restored() { docker compose -p tactics-leaderboard-restore --env-file /etc/tactics-leaderboard/restore.env -f compose.yaml -f compose.staging.yaml "$@"; }
  docker volume create --driver local tactics-leaderboard-restore-data
  restored config --quiet
  restored pull api
  restored run -T --rm --no-deps --entrypoint sh api -ec '
    umask 077
    for path in "$LEADERBOARD_DB_PATH" "$LEADERBOARD_DB_PATH-wal" "$LEADERBOARD_DB_PATH-shm"; do
      if [ -e "$path" ] || [ -L "$path" ]; then
        printf "Restore target is not empty: %s\n" "$path" >&2
        exit 1
      fi
    done
    set -C
    cat > "$LEADERBOARD_DB_PATH"
  ' < "$snapshot"
  restored run --rm --no-deps api migrate
  restored up -d --wait api
  restored restart api
  restored up -d --wait api

  audit_dir="$(mktemp -d)"
  trap 'rm -rf -- "$audit_dir"' EXIT

  jq -eS . /tmp/leaderboard-stage-counts.json > "$audit_dir/source-counts.json"
  audit restored counts | jq -eS . > "$audit_dir/restored-counts.json"
  diff -u "$audit_dir/source-counts.json" "$audit_dir/restored-counts.json"

  jq -er '.attempts[] | "players/\(.playerId)/attempts/\(.runId)"' \
    /tmp/leaderboard-stage-fixtures.json > "$audit_dir/attempt-paths"
  while IFS= read -r identity; do
    jq -eS --arg id "${identity##*/}" '.attempts[] | select(.runId == $id)' \
      /tmp/leaderboard-stage-fixtures.json > "$audit_dir/source-attempt.json"
    audit restored "$identity" | jq -eS . > "$audit_dir/restored-attempt.json"
    diff -u "$audit_dir/source-attempt.json" "$audit_dir/restored-attempt.json"
  done < "$audit_dir/attempt-paths"
)
```

Use Bash and `jq` for the comparisons. A clean synthetic drill has two profiles,
one ruleset and three attempts. Compare full attempt records, including owner,
server run ID, seed, status and pins. Record image digest, health and check
output for the source and the fresh restore. For a local process-level rehearsal
without Docker, run `npm run test:leaderboard` on Node 24.

For the finish queue drill, submit a synthetic ranked defeat with the staging
worker stopped. Confirm the owner receives `202` and a pending receipt. Restart
the API and confirm the same receipt. Resume the worker and verify the terminal
receipt and the single result, including after resubmitting the identical replay.
Repeat with a worker interrupted after a claim. Confirm recovery after the
lease expires and check the worker's slice and memory budgets on this host.
Confirm the API and worker image digests match and `/internal/replay/claim` is
unreachable through Traefik. Use only staging identities and evidence from a
synthetic dungeon in this drill.

## Pilot global Records

`GET /leaderboard/standings` serves a guest-readable table of up to 20 players.
The current board is the latest already-open ruleset, including after its
admission window closes. Hall of Records lists previously opened rulesets.
Use `GET /leaderboard/standings?ruleset=<id>` to read one of those boards.
The table uses verified results: one eligible best per
player, floors cleared descending, then battles won descending. Equal scores
share a competition rank. Earlier server acceptance orders equal rows and keeps
the player's earlier equal best. A run ID orders identical timestamps internally.
Public rows expose the alias, rank and counters only. The authenticated Records
route computes the owner's rank over the entire board, even below the top 20.

| Setting | Values and effect |
| --- | --- |
| `LEADERBOARD_PUBLIC_READS` | `off` (default), or `on` to serve the public route. |
| `LEADERBOARD_ADMISSIONS` | `closed` (default), `pilot` for the listed profiles, or `open` for all eligible profiles. |
| `LEADERBOARD_PROFILE_SHOPS` | `off` (default), or `on` in staging only, to keep shop trades for unpublished ranked shop boards. Production refuses to start with `on`. |
| `LEADERBOARD_PILOT_PLAYER_IDS` | Comma-separated SQLite profile IDs from authenticated `POST /leaderboard/account/session` responses. Clear the list before setting admissions to `open`. |
| `LEADERBOARD_LOG_VERIFIER_METRICS` | `1` logs per-slice worker wall time, CPU time and peak process RSS in KiB. Use during the staging pilot. |

1. Keep public reads off. Sign in with separate test accounts, choose aliases,
   and enable pilot admissions for their profile IDs. Apply settings using
   `stage up -d --wait api worker`. Confirm a non-pilot account cannot start
   a new ranked dungeon and the public route returns `503 publicLeaderboardClosed`.
2. Play staged ranked dungeons through legal defeats. Include score ties, a
   worse run after a best, and an earlier equal best from a returning account.
   Queue one attempt with the worker paused and keep one still in flight.
   Set admissions to closed, recreate the API and verify new start keys are
   rejected. The original key still returns its issued identity, the in-flight
   attempt can submit, and queued work finishes when the worker resumes.
3. Turn public reads on independently. On staging, compare every public row to
   the corresponding eligible result in the SQLite snapshot. Compare owner
   rank and recent receipts through another signed-in browser. Use a guest
   browser to verify the public table with no account and a different account
   to verify receipt isolation. Exercise keyboard, touch, narrow viewports,
   offline and retry flows in Chromium and WebKit.
4. Run the off-host backup and isolated restore above after the staged
   finishes settle. Capture public standings and each pilot user's owner
   Records response and attempt receipts before backup. Use the same identity
   project on the isolated restore for synthetic test sessions. Open reads
   there only for the staging comparison. Compare sorted JSON for public and
   owner responses before/after restore, including attempt ID, status, ruleset,
   rank and scores. Save the snapshot checksum and API image digest. Keep
   authorizations and private response fixtures out of shared logs.
5. Rehearse rollback by closing public reads, keeping admissions closed and
   confirming verification continues through the worker. Reopen only after the
   rollback gates and data compare pass. If rehearsing the schema-5 image, use
   the saved pre-upgrade snapshot in a separate volume with its own closed
   staging routes. Schema 5 cannot open a schema-7 database.

While replay jobs are active, collect elapsed HTTPS read samples from the
target VPS or an external probe and save loopback metrics at the start and end
of the sample using the `audit` function above.

```sh
umask 077
audit stage pilot > /tmp/leaderboard-pilot-before.json
for sample in $(seq 1 60); do
  curl --fail --silent --show-error --output /dev/null --write-out '%{time_total}
'     https://leaderboard-api-staging.example.com/leaderboard/standings
  sleep 1
done > /tmp/leaderboard-pilot-read-seconds.txt
audit stage pilot > /tmp/leaderboard-pilot-after.json
stage logs --no-color worker > /tmp/leaderboard-pilot-worker.log
stage stats --no-stream api worker
```

Review HTTP read latency separately from the API's board-query and serialization
histogram. The write-lock histogram measures time acquiring SQLite's write
transaction. Busy/locked errors and admission failures are process-local, so keep
the process start times and account for restarts when comparing windows. Record
the oldest queued job age, submission failures and persisted rejection reasons,
time from receipt to accepted result, worker slice latency and CPU, and peak
worker RSS. Record workload size, observed CPU and memory limits, and timing
percentiles for successful reads. Exercise representative concurrent admissions
and finishes before broadening the pilot. The loopback metrics endpoint is
available only in staging with its token.

Keep SQLite if the single writable API meets the admission, queue, and read
latency targets under that load. Revisit PostgreSQL if repeated measurements
show sustained write-lock waits or busy errors that cause admissions or verifier
commits to miss those targets after reducing transaction size and unnecessary
writes, or if operation requires multiple writable API hosts.

### Remove a profile or disqualify a result

Players can confirm **Delete leaderboard profile** from Records. Deletion frees
the alias, anonymizes the stored provider mapping, removes queued replay and
checkpoint bytes and prevents the same provider identity from recreating that
leaderboard profile. Immutable results and receipts retain their opaque owner
ID for reconciliation. They are ineligible after profile deletion. Existing
sessions in other browsers lose access on their next authenticated request.
The managed provider login has a separate lifecycle.

Disqualification affects one verified result. The player's next eligible best
takes its place, and the owner can see the disqualified status. During staging
maintenance, stop the API and worker before operating on the database:

```sh
stage stop worker api
stage run --rm --no-deps api moderate disqualify "$run_id"
stage up -d --wait api worker
```

Use `moderate reinstate "$run_id"` to reverse a disqualification, or
`moderate delete-player "$player_id"` for an approved operator deletion. Record
moderation decisions in the restricted recovery log. Ship the
`leaderboardProfileDeleted` events from API logs and operator deletions to
restricted off-host storage. These records contain an identity digest and
deletion time. Keep them out of shared logs. A recovery export also includes
markers already committed to SQLite, including any whose log event was lost.

```sh
umask 077
stage exec -T api node /app/leaderboard.mjs moderate export-deletions > profile-deletions.json
stage exec -T api node /app/leaderboard.mjs moderate export-session-revocations > session-revocations.json
```

Ship `leaderboardSessionRevoked` events to restricted off-host storage alongside
deletion events. A revocation record contains only the provider `issuer` and
`sessionId`. Keep these records out of shared logs and export them whenever
you export deletion markers.

### Recover account safety after a historical restore

Keep public reads and ranked admissions closed and the restored API stopped.
Stop the old writer and export both sets of records from its volume if it is
available. With the source volume still selected, use the export commands
above with `stage run --rm --no-deps -T api moderate` in place of
`stage exec -T api node /app/leaderboard.mjs moderate`. Use a compatible
image that includes both export commands. If the old volume is unavailable,
use the latest off-host exports and all subsequent events.

Select the restored volume and replay these JSON arrays with an image that
supports both restore commands. Both imports can be repeated safely.

```sh
stage run --rm --no-deps -T api moderate restore-deletions < profile-deletions.json
stage run --rm --no-deps -T api moderate restore-deletions < later-deletion-events.json
stage run --rm --no-deps -T api moderate restore-session-revocations < session-revocations.json
stage run --rm --no-deps -T api moderate restore-session-revocations < later-revocation-events.json
```

Deletion records use `digest` and `deletedAt`. Revocation records use
`issuer` and `sessionId`. Use an empty array if there are no later events.

Reapply later moderation decisions before reopening. A snapshot made before
deletion can contain the old alias, provider mapping or evidence. Treat it as
restricted data until its retention expires and verify any unresolved
deletions before republishing.

Before the first start of the restored API, set `LEADERBOARD_SESSION_ISSUED_AFTER`
in the restored API environment to the current UTC time from
`date -u +%Y-%m-%dT%H:%M:%SZ`. An older snapshot may omit a sign-out, and an
already-issued access token may still be unexpired. The API requires a token
issued strictly after this timestamp. Players using Records request a fresh
email link. Replayed revocations keep signed-out sessions blocked after token
refresh. Keep the cutoff with the restored deployment configuration through
restarts.

If the selected image cannot enforce the cutoff, start with both
`LEADERBOARD_SUPABASE_URL` and `LEADERBOARD_SUPABASE_PUBLISHABLE_KEY` blank.
Keep account routes disabled until all pre-cutoff access tokens have expired.
If the recovered revocation history is incomplete, keep account routes
disabled until any affected provider sessions have expired or been revoked
and their outstanding access tokens have expired.

Keep the restored API reachable only from the recovery environment while
checking it. On staging with synthetic profiles, verify that an unexpired
pre-cutoff token receives `401`, a fresh session reaches an unaffected profile,
and a fresh session for a deleted profile receives `410 accountDeleted`.
If the provider settings are blank, verify account routes return `404` and
run the authenticated checks separately on staging before restoring account
service.

## Rollback and alternative hosts

If the previous image accepts the current schema, keep the current volume and
restore the previous image reference in the selected environment file. Otherwise
restore the pre-upgrade snapshot into a new volume by the procedure above.
Choose a compatible image and apply the historical restore settings to the
recovered volume before starting it. Preserve the failed volume for
investigation. Restoring the pre-upgrade snapshot drops any writes after that
point. Reconcile those writes before reopening admission.

For the schema 8 → 9 early-rollover upgrade, rehearse opening a restored,
quiesced schema-8 snapshot with the previous image before cutover. The previous
image cannot open schema 9, even if successor publication failed. If there are
post-cutover writes (including admissions, finish receipts, or account changes),
close new admissions and keep the schema-9 API and dual-ruleset worker running
while addressing the issue. Do not discard that state by swapping the image or
restoring over the active volume.

```sh
stage stop worker api
# Restore the previous LEADERBOARD_IMAGE in staging.env and set the restored
# LEADERBOARD_DATA_VOLUME if the migration requires a database rollback.
# For a historical rollback, complete the recovery imports and configure the
# cutoff or blank both Supabase settings in staging.env before continuing.
stage config --quiet
stage pull api worker
stage up -d --wait api worker
curl --fail-with-body https://leaderboard-api-staging.example.com/leaderboard/healthz
```

An alternate persistent-disk host must support one long-running Node 24 API
instance, a local filesystem with SQLite locking and WAL support, durable
storage across redeploys, HTTPS, and outbound transfer of checked backups.
Disable automatic multi-replica writes and guarantee that a replacement writer
starts after its predecessor stops. Keep SQLite and both sidecars together on
the same local disk. Use a persistent disk with local block-device semantics.
An ephemeral or shared network filesystem and serverless static Pages builds
cannot host this WAL database.

[Cloudflare Pages build settings](https://developers.cloudflare.com/pages/configuration/build-configuration/),
[repository Pages settings](../../docs/telemetry.md),
[Traefik Docker routing](https://doc.traefik.io/traefik/reference/dynamic-configuration/docker/).
