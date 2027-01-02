# Production Pages cutover

Inactive until explicitly selected in the existing Git-integrated Pages project.
Keep the stable origin `https://tactics-guru-v2.pages.dev`, root base and
`dist`. No DNS change, separate public Worker URL or VPS proxy. Keep staging
on its own Direct Upload project. This adapter never targets staging.

## Operator sequence

1. Review exact main and require green CI, hosted capacity/recovery evidence,
   a compatible closed fallback and an independent approver. Freeze unrelated
   releases during cutover. Record prior Pages and Worker deployment IDs.
   Follow [protected launch](../d1-cd/launch.md) for disjoint production
   resources, inert Worker, queue, schedule, target digests, approved board
   window and main-only GitHub environments. Verify sender restrictions and
   production rate limits separately. Never put Worker secrets in Pages.
2. Stop legacy admissions and all legacy writers, including old clients,
   background jobs and account mutations. Verify a consistent read-only
   backup and record its digest. No account, inventory, result or attempt
   transfer. Do not clear browser storage. From this point keep SQLite fenced.
3. On Pages Production only set `APP_ORIGIN` to the stable origin above,
   `RELEASE_ENV=production`, and bind only `PRODUCTION_API` to the private
   `tactics-guru-d1-production` Worker. Independently verify the actual binding
   destination. Remove `VITE_LEADERBOARD_*`, `VITE_LOCAL_FEAT_PLAYTEST` and any
   supplied `VITE_D1_ACCOUNT_ORIGIN`. No env files or source maps. Use Node
   26.12.1 and the locked install. Set `D1_PAGES_MODE=health`. Use build command
   `node scripts/pages-production/build.mjs`. Keep these settings and service
   bindings out of previews. Non-main builds without the switch use the
   original static build. Keep Pages Functions fail-closed on quota exhaustion.
4. Capture main SHA, mode, build digest and stable deployment ID. Verify
   ordinary assets and guest saves, non-health API 503, preview isolation
   and maintenance GET /leaderboard/healthz returning the approved Worker's
   404 without redirect. A missing binding returns 503. Check the deployment
   identity independently, since a 404 alone proves nothing.
5. Run the protected workflow with staging first and production admissions
   closed, exact first-use pins and sandbox mail. Confirm the same receipt
   and Worker digest in both jobs, active UUID, health revision/environment,
   correct board and empty production state. Clear temporary pins. Keep
   production fenced until mail, identity, queue and recovery checks are ready.
6. Separately authorize the live sender with admissions still closed and
   rebuild the same reviewed main using `D1_PAGES_MODE=active`. This sets the
   cookie origin and opens both API prefixes. Verify confirmation, session,
   alias, public standings, owner-only records and logout. Verify no legacy
   requests. Require separate approval for open admissions and verify one
   end-to-end finish, queue drain and exactly one result. The seven-feat
   board does not enable private shop features or guest inventory transfer.

## Continued delivery and failure

Keep the Git-integrated Pages build and protected D1 workflow independent.
Use compatible API changes before dependent UI changes. They are not ordered
by GitHub. With `D1_DELIVERY=production` relevant main changes automatically
package and request protected staging then production review. Refresh each
environment's `D1_ROLLBACK_TO` after success. A stale pin stops delivery.
Do not leave bootstrap or same-SHA launch pins enabled.

On failure stop promotion and disable delivery. Keep the legacy writer off.
Roll Pages back to a retained compatible production deployment (the health
build fences browser access). Verify bindings, canonical host and health.
Keep the last good compatible Worker processing accepted jobs. Use only
a reviewed code rollback and preserve D1, secrets, queues and receipts.
Never return to an inert consumer after accepting jobs. Inspect uncertain
activation or partial setup before any rerun. Retire VPS hosting only after
old clients are fenced, backup verified and the D1-only path is stable.
