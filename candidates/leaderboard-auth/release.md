# Combined Worker release boundary

The default export in worker.mjs handles fetch, queue and scheduled events.
Without release or local fixture settings the private API and health stay closed.
The [Pages middleware](pages.mjs) is source only. Configure it separately on
the two API prefixes. It passes the original request through one service binding
and delegates ordinary assets to Pages. Use an isolated staging project with
STAGING_API only and a production project with PRODUCTION_API only. Never give
a preview a production binding. Require RELEASE_ENV (staging or production)
and the matching exact HTTPS APP_ORIGIN on both sides. No wildcard hosts.

Worker inputs also include DB, AUTH_DB, FINISH_QUEUE (producer and consumer),
VERSION_METADATA, RELEASE_SHA (full lowercase commit), AUTH_SECRET (at least
32 characters), CHECKPOINT_KEY (32 bytes as hex), MAIL_ENDPOINT, MAIL_FROM and
MAIL_TOKEN. Keep secrets separate per environment. Do not include local
fixture bindings. Only boolean PUBLIC_READS true opens standings. Only
RANKED_ADMISSIONS set to open allows issuance, restricted to the exact seven
pins and a separately published window. No board is published by this code.
Schedule every five minutes for bounded finish sweeps and logout retries.

GET /leaderboard/healthz checks required settings, selected game and auth
columns and the sweep cursor. It returns ok, revision, environment and version.
It does not prove schema fingerprints, queue delivery, credentials, operator
approval or mail availability. Keep the CD schema and target checks.

The HTTPS relay accepts a bearer-authenticated JSON POST with from, to,
subject and text. It must return 2xx without redirect. Verify the provider
contract, abuse controls, link scanner behavior and sender before enabling
delivery. Neither a real provider nor a hosted target was used here.

From this directory with the README tools run
`"$MF_ROOT/node_modules/.bin/tsx" --test --test-concurrency=1 release.test.mjs rankedJourney.test.mjs`.
The Pages test uses a local service stub forwarding to Miniflare. The relay
is intercepted in memory. The ranked test reopens persisted local D1 with
the same keys and uses the scheduled handler and a real local queue.
