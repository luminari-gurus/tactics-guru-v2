# Deploy the leaderboard backend

Cloudflare Pages builds and serves the static Tactics Guru game. Run the separate
TypeScript/Node.js API behind the VPS's existing Traefik HTTPS proxy. Keep one
API container per database on a host-local, persistent Docker volume. The API
opens SQLite in WAL mode, enables foreign keys and commits short writes. The
runtime image also has a `replay-worker` command that can verify one bounded job
from standard input. [#648](https://github.com/luminari-gurus/tactics-guru-v2/issues/648)
adds queue migrations and a continuously running worker service from the same
image. The worker receives no SQLite volume and needs no separate broker.

The service exposes `/leaderboard/healthz`, a loopback-only synthetic staging
drill and opt-in account endpoints. The published game has no API dependency.
[#646](https://github.com/luminari-gurus/tactics-guru-v2/issues/646) tracks the
rest of the account rollout. [#647](https://github.com/luminari-gurus/tactics-guru-v2/issues/647)
connects ranked admission and capture, and
[#649](https://github.com/luminari-gurus/tactics-guru-v2/issues/649) adds standings.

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
sudo chown 1000:1000 /etc/tactics-leaderboard/staging.token
sudo chmod 0400 /etc/tactics-leaderboard/staging.token
docker volume create --driver local tactics-leaderboard-prod-data
docker volume create --driver local tactics-leaderboard-staging-data
```

The token file is readable by the image's Node user (UID 1000). Use its mapped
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
stage pull api
stage stop api
stage run --rm --no-deps api migrate
stage up -d --wait api
stage ps
stage logs --tail 50 api
curl --fail-with-body https://leaderboard-api-staging.example.com/leaderboard/healthz
```

For a planned production deployment, use the same sequence with `prod` and
the production hostname. The health response is `{"status":"ok"}`. The entrypoint also applies forward
migrations before binding its port, so a failed migration leaves the API
unavailable and visible in logs. The current image migrates profiles, rulesets
and attempts to schema version 4, which records revoked account sessions. Before
an upgrade, take a backup and keep the previous image and its configuration.
For a data-preserving rollback point once
real writes exist, pause admissions/writes before the backup and hold them
through the maintenance decision. Stop the live API before running the one-shot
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

When the ranked client ships, use `VITE_LEADERBOARD_API_URL` for the public
HTTPS API base, including the `/leaderboard` path. Set the Production value to
`https://leaderboard-api.example.com/leaderboard` and set the Preview value
to `https://leaderboard-api-staging.example.com/leaderboard` for the approved
staging preview. Trigger a new build after changing a value. For a future CI
direct-upload workflow, supply the same public value to the CI build step
before uploading `dist`. The Git-integrated project currently takes this
configuration from the Pages dashboard. #645's frontend has no consumer for
this setting. Leave it blank for the guest-only experience until a later
increment wires it in.

Set `LEADERBOARD_ALLOWED_ORIGINS` on each API to comma-separated literal
origins, with scheme and host and port where applicable. Omit paths and trailing
slashes. Production should list only exact production Pages/custom-domain
origins. Staging can list an approved stable branch alias, such as
`https://leaderboard-staging.tactics-guru-v2.pages.dev` for a branch named
`leaderboard-staging`. Leave all other previews guest-only. Server-side CORS
emits `Vary: Origin` and echoes a permitted origin. The public health route
supports GET and a 204 preflight for GET without non-simple request headers.
When authenticated routes ship, configure their methods and headers explicitly
and check their preflights in both environments. CORS applies to browser access,
while authenticated routes must verify session and ownership server-side.

```sh
api=https://leaderboard-api-staging.example.com/leaderboard
origin=https://leaderboard-staging.tactics-guru-v2.pages.dev
curl -si -H "Origin: $origin" "$api/healthz"
curl -si -X OPTIONS -H "Origin: $origin" -H 'Access-Control-Request-Method: GET' "$api/healthz"
curl -si -H 'Origin: https://tactics-guru-v2.pages.dev' "$api/healthz"
```

Expect 200 with the matching allow-origin header, 204 with that header and
`Access-Control-Allow-Methods: GET`, then 403. Publish only the API URL in
`VITE_*`. Keep database paths, fixture and worker credentials, and identity
provider secrets server-side. The guest game and its local saves work with the
leaderboard API disabled. The game assets still need to be reachable from the
static site or otherwise available to the browser. #647 will add the ranked
start failure path that offers local play.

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

| Route under `/leaderboard/account` | Result |
| --- | --- |
| `POST /session` | Create or return the caller's `{ id, alias }` profile. A new profile has `alias: null`. |
| `GET /profile` | Return the caller's existing profile. |
| `PATCH /profile` | Set the caller's public alias with a JSON `{ "alias": "Dawn Blade" }` body. A taken alias returns `409`. |
| `GET /attempts/:runId` | Return an existing attempt owned by the caller. Missing and other accounts' attempts both return `404`. |
| `DELETE /session` | Revoke the current provider session for this API. Other devices' sessions stay active. |

Aliases are Unicode NFKC-normalized, trimmed and have runs of whitespace
collapsed. The resulting display name uses 3–24 ASCII letters, digits,
spaces, hyphens or underscores and starts and ends with a letter or digit.
SQLite enforces uniqueness on the lowercase normalized name. Reserved names
ignore spaces, hyphens and underscores: Admin, Administrator, Anonymous,
Deleted Player, Guest, Mod, Moderator, Staff, Support, System and Tactics Guru.
Changing an alias frees the previous name.

The frontend account flow still needs to request and redeem email links,
handle expiry and recovery, and call both API and provider sign-out. It must
clear or scope account-local data and drop outstanding private responses on
sign-out and switching accounts. Restoring a snapshot predating a sign-out can
omit that API revocation. Live email delivery, two-browser acceptance,
moderation, deletion and the account restore policy remain part of the rollout.
The local `npm run test:leaderboard` test uses OpenSSL to create a temporary
certificate for a fake HTTPS provider and sends no email.

## Board rollover and finish grace

Server timestamps use UTC. The API can publish the shipped `ranked-dungeon-v1`
identity using all three configured board timestamps in `YYYY-MM-DDTHH:mm:ssZ`.
The ruleset pins content hash, rules version, RNG version, encounter policy,
replay format and scoring order (floors cleared, then battles won). Existing
boards reject edits. Publish a new ruleset ID and a compatible verifier build
for a new board, with a nonoverlapping start window. Keep prior verifier support
available until all timely work for that board is complete. The staging example
uses seven days of finish grace. Choose the actual production dates and grace
period before first publishing that board.

| Server time | Rule |
| --- | --- |
| At or after open, before close | Create a new attempt under this board. |
| At or after close | Direct new keys to the next board if one is open. An existing owner/key still returns its originally issued attempt, seed and pins. |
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

## Rollback and alternative hosts

If the previous image accepts the current schema, keep the current volume and
restore the previous image reference in the selected environment file. Otherwise
restore the pre-upgrade snapshot into a new volume by the procedure above.
Use the prior image and configuration on the recovered volume. Preserve the
failed volume for investigation. Restoring the pre-upgrade snapshot drops any
writes after that point. Reconcile those writes before reopening admission.

```sh
stage stop api
# Restore the previous LEADERBOARD_IMAGE in staging.env and set the restored
# LEADERBOARD_DATA_VOLUME if the migration requires a database rollback.
stage config --quiet
stage pull api
stage up -d --wait api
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
