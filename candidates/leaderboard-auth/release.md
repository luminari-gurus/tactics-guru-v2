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
32 characters), CHECKPOINT_KEY (32 bytes as hex), BREVO_API_KEY (dedicated Worker
secret), BREVO_SENDER_EMAIL (verified), BREVO_SENDER_NAME and BREVO_MODE
(explicit sandbox or live). Keep secrets separate per environment. Do not include local
fixture bindings. Only boolean PUBLIC_READS true opens standings. Only
RANKED_ADMISSIONS set to open allows issuance, restricted to the exact seven
pins and a separately published window. The Worker never registers a board.
See [protected first registration](../../scripts/d1-cd/launch.md#first-seven-feat-board)
for the separate release gate.
Schedule every five minutes for bounded finish sweeps and logout retries.

GET /leaderboard/healthz checks required settings, selected game and auth
columns and the sweep cursor. It returns ok, revision, environment and version.
It does not prove schema fingerprints, queue delivery, credentials, operator
approval or mail availability. Keep the CD schema and target checks.

## Brevo delivery and browser confirmation

Use the [transactional API](https://developers.brevo.com/reference/send-transac-email)
with the api-key header. Sandbox adds [X-Sib-Sandbox drop](https://developers.brevo.com/docs/using-sandbox-mode)
inside the JSON headers object. It cannot deliver mail. Accept only a 201
with messageId. No automatic replay on timeout, redirect, provider throttling
or ambiguous acknowledgement. A user can explicitly request a new code.

Before creating a token, release requests reserve one attempt in AUTH_DB.
The rolling 60-second limits are five per lowercased address, ten per
CF-Connecting-IP when available, and sixty per installation. Confirm trusted
IP forwarding in staging. The address and installation limits still apply
without an IP. These are initial operational limits, not capacity estimates.
An atomic conditional insert uses the pinned Better Auth verification table,
its identifier index and ISO expiry format. The separate tg-mail-attempt-v1
namespace stores keyed tags only. Expired reservations are removed on the
next request. Failed delivery consumes a slot. A full budget returns 429
without changing the browser proof. Storage errors fail closed with 503.

Brevo documents [individualized links](https://help.brevo.com/hc/en-us/articles/37114679474706-About-email-tracking-pixels-and-the-CNIL-recommendation-in-Brevo).
The send API documents no per-message click opt-out. Do not rely on link
integrity or change account-wide settings. The only URL in textContent is
the static /api/auth/confirm page. Its GET never consumes a code. Paste the
native Better Auth value from the email and submit the form in the browser
that requested it. A five-minute host-only HttpOnly cookie holds a keyed
proof bound to that code and origin. A new successful request replaces it.
Only after checking the proof does the Worker call Better Auth in-process
for expiry and atomic consumption. The public verification GET is blocked
in release mode. The fictional local sink keeps its original fixture contract.

Application logs must not capture mail content, codes, headers or form bodies.
Before live delivery verify the sender, [Brevo preview retention](https://help.brevo.com/hc/en-us/articles/4415743225746-Configure-a-custom-retention-period-for-your-transactional-logs-and-email-previews)
(disable previews for sensitive mail), platform log redaction, abuse controls,
real mailbox rendering and scanner behavior. No provider settings were changed.

From this directory with the README tools run
`"$MF_ROOT/node_modules/.bin/tsx" --test --test-concurrency=1 brevo.test.mjs issuanceLimit.test.mjs release.test.mjs rankedJourney.test.mjs`.
Run `node --test confirmBrowser.test.mjs` with the README Chrome setup.
The service and Brevo are intercepted locally. The browser harness checks
the redirect location and navigates explicitly after receiving real cookies.
The ranked test reopens persisted local D1 and exercises scheduled recovery.
