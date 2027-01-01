# Passwordless auth on local D1

The [local Worker](worker.mjs) now uses Better Auth cookies for the existing
[D1 account routes](../leaderboard-d1/accountWorker.mjs). Both auth and game
account paths in fixture mode are disabled unless `LOCAL_ACCOUNTS` is exactly true and both
databases, the temporary secret and fictional email sink are present.
The public standings handler keeps its own flag. Enrollment defaults closed.

## Reproduce

Run from this directory with Node 26.15.1 and npm 11.21.3. Only this private
package depends on Better Auth. Use the existing D1 harness tools in a
temporary directory or point MF_ROOT at their existing installation.

```sh
npm ci --ignore-scripts --no-audit --no-fund
export MF_ROOT="$(mktemp -d)"
npm install --prefix "$MF_ROOT" --no-save --no-audit --no-fund miniflare@4.20260730.0 esbuild@0.28.2
npm test
```

The [1.5 release](https://better-auth.com/blog/1-5) introduced D1 support.
This proof pins [1.7.32](https://www.npmjs.com/package/better-auth/v/1.7.32).
The [Worker](worker.mjs) follows the [Cloudflare guide](https://better-auth.com/docs/guides/cloudflare)
with Node compatibility. The [test](auth.test.mjs) supplies an explicit ESM
module because Miniflare's automatic scanner rejects a dynamic import in the
bundle. It runs the library's migrations on disposable AUTH_DB and passes that
binding directly to Better Auth. The existing public standings handler uses a
separate DB with reads closed. Apply game migrations 0001 through 0011
to that disposable DB. Better Auth generates native UUIDs for its own IDs.

[Magic links](https://better-auth.com/docs/plugins/magic-link) go only to an
in-memory service binding for fictional addresses. Other outbound traffic
is denied. The fixture generates a temporary secret, uses hashed link storage,
and accepts only the exact HTTPS origin and callback in the source. It checks
a duplicate click and two concurrent clicks on one link, relogin, a separate
user, sign-out with replay of the old cookie, and independent session and link
expiry using shortened test lifetimes. Removing the sink disables auth routes.
The test passes cookies explicitly. It does not prove browser behavior,
hosted D1 concurrency, delivery, link-scanner behavior, production throttling,
Wrangler packaging or hosted recovery. The local session read returns a limited
projection. Private game requests independently read the cookie session on
the server, require verified email and matching session owner, and check
expiry. The local issuer label `https://game.invalid/auth/v1` namespaces the
identity digest. No request goes to that URL. The game creates a separate
player UUID on POST session. Neither email nor a bearer selects the player.
Account 401 responses use `Cookie` as a local challenge to identify the
session transport. The fixture does not accept an Authorization header as
proof of identity. The separate provider Worker retains its Bearer challenge.

## Logout and recovery

DELETE account/session and POST /api/auth/sign-out revoke the current game
session. DELETE account/profile commits the game tombstone. New sessions
cannot recreate that profile. The provider user and other sessions remain
separate. Each game write includes one [cleanup job](../leaderboard-d1/0010-provider-logout.sql)
in the same game D1 batch. An enqueue failure rolls back the write. Retain the
existing revocation and deletion records after cleanup.

The local binding serves one issuer. The key is the verified Better Auth
session row UUID. Never copy the cookie, session token or email to the queue.
A browser may discard a cookie before the provider row disappears. It may
also lose the response entirely.

| Response | Meaning |
| --- | --- |
| 204 on either game DELETE or 200 on direct sign-out | The provider returned success, the session row was absent and the cleanup acknowledgement succeeded. |
| 202 with `{"providerLogout":"pending"}` | Game access has ended. Provider completion is unconfirmed. The client can clear local state immediately. |
| No response | Outcome unknown to the client. Recheck the session. A committed job needs no client retry. |

Pending logout hides the session from get-session. Replaying an old cookie
still encounters the game revocation or deleted profile. A scheduled event
drains up to 16 jobs, deletes each specific provider session and checks absence
before acknowledging. A missing row is safe after a lost acknowledgement.
Failures remain queued with an increased attempt count and fail the invocation.
Monitor pending count, attempts and failed invocations. No HTTP cleanup endpoint
or live schedule is enabled.

The [fault tests](logout.test.mjs) use disposable triggers on both databases.
The [browser check](browser.test.mjs) verifies cookie removal while a provider
row remains and then runs recovery without the cookie. The retry SQL relies
on the pinned schema, no session cache and no external logout hooks. Requalify
these assumptions with every provider or storage change.

### Separate hosted qualification before staging

Use an approved isolated Worker with fictional users, separate disposable
bindings, a sink and outbound restrictions. Verify the packaged Worker, both
migration sets and the actual scheduled trigger. Exercise all three routes
with denied provider writes, interrupted responses and lost acknowledgements.
Check rollback on game failure, stale-tab refusal, surviving independent
sessions, repeated delivery and tombstones after a new login. Prove recovery
after a Worker restart with no browser, measure backlog drain across multiple
batches, and confirm alarms fire on persistent failure. Record the Worker
revision, schema versions and anonymized counts before any staging decision.
Local workerd evidence leaves this gate open.

## Default-off same-origin account client

The [normal factory](../../src/accounts/playerAccount.ts) keeps its existing
bearer path when VITE_D1_ACCOUNT_ORIGIN is absent. A cookie build requires
the exact canonical HTTPS location origin and a root base path. A mismatch
disables account and standings access without falling back to another API.
Do not supply production bindings or a production origin to previews.

The [private browser harness](browser.ts) calls that same factory and mounts
the existing sign-in and management controls only on the fictional HTTPS
root with a `data-local-d1-accounts` container. The Worker opt-in is also
required. Same-origin fetch lets the browser handle the secure cookie.
No bearer, PKCE callback or persistent browser login is synthesized. A
server-side comparison with the expected Better Auth user prevents a form
left open during a cookie switch from writing to another account.

With the repository Playwright installation and Chromium available, run
`node --test browser.test.mjs` from this directory with MF_ROOT set as above.
Optionally set PLAYWRIGHT_CHROMIUM_EXECUTABLE. The focused [browser fixture](browser.test.mjs)
passes requests to local workerd, preserves Set-Cookie and follows the checked
redirect destination explicitly because Playwright interception does not
cover the next redirect hop. This exercises the controls and browser cookie
jar, without testing hosted routing or a production menu build.

The test commits a fictional guest merge to disposable Node SQLite before
losing the reply. The existing GuestTransfer release path archives a pending
reservation with its original provider, API, player and transfer ID under the
device lock. It runs independently of sign-in and makes no import request.
An already parked transfer, unrelated save and later unreserved inventory
remain on the device. The fixture pays for a format-7 workshop order and
checks its exact bytes after logout, another login and profile deletion.
Cookie accounts keep inventory sync disabled. Signed-in play never borrows
guest materials. Verify any separately enabled profile inventory requirement
before rollout. No shop board or reward grant is enabled here.

The two transports share ranked admission, recovery, retirement, finish and
record validation. Cookie requests use a distinct owner namespace, send the
original replay string and check the expected auth user. Cookie changes are
rechecked on focus, reconnect, persisted navigation and cross-tab notices.
The browser harness exercises the controls, not a full ranked Dungeon run.

## Packaging handoff

The [D1 dry run](../../scripts/d1-cd/README.md) packages the [combined
Worker](worker.mjs) with Better Auth, cookie account routes and public
standings. It checks closed routes and records hashes of the auth lock,
the compiled Better Auth schema and all eleven game SQL migrations. It
applies no schema and delivery remains disabled. The [opt-in browser
entry](browser.ts) remains separate. The Worker now includes queue and scheduled processing.

## Hosting and client decision

Prefer one approved game origin. Route /api/auth/* and /leaderboard/* through
one Worker on that host alongside static content. Verify Pages routing or
choose Worker-served assets before committing to this layout. The test uses
only https://game.invalid and its /?account=verify callback. Define the exact
host and base path per environment, without preview wildcards. Use an
[HttpOnly host cookie](https://better-auth.com/docs/concepts/cookies) with
Secure and SameSite=Lax. Validate the session server-side on every private
request, enforce origin and CSRF checks on writes, and never cache session
responses. The cookie build consumes the exact verification redirect and
checks the server session. The default bearer build still uses PKCE.

A separate API origin requires credentialed fetch, exact credentialed CORS,
preflight and CSRF handling. A pages.dev site and an unrelated API site also
face cross-site cookie restrictions. A [bearer plugin](https://better-auth.com/docs/plugins/bearer)
would require a separate token delivery, storage and revocation design.
Neither variant is enabled here.

Use the existing independent transactional email provider in a later
integration. Delivery, abuse controls and link preview behavior remain open.
No sender, DNS, billing or production route changes are part of this work.

## Fresh cutover scope

Start with empty auth and game stores, fresh identities, aliases, profiles
and inventory. Do not import or match prior accounts, inventory, scores or
in-flight runs. Keep the old backend as a read-only rollback backup. Keep
the production Pages origin and leave unrelated browser saves and guest
inventory intact. This change performs no cutover. The inventory API below
does not synchronize guest saves or grant gameplay rewards.

## Offline ranked journey

From this directory with the auth dependencies above and the
[D1 test tools](../leaderboard-d1/README.md) in MF_ROOT (including tsx 4.23.15), run

```sh
"$MF_ROOT/node_modules/.bin/tsx" --test rankedJourney.test.mjs
```

The test fixes the recording seed and publishes the seven-choice board locally.
The default export keeps enrollment closed. The test passes the requesting
client's cookie explicitly through Miniflare. A separate disposable installation
uses the same fictional address. Its cookie and stale owner cannot select the
fresh profile. Neither installation reads browser storage or a legacy database.

The [recording](../leaderboard-d1/sevenFixture.mjs) earns four choices, reloads
in combat and continues to defeat. After a missed send, a manual delivery
commits a signed checkpoint but cannot enqueue its successor. A new Miniflare
instance reopens both D1 databases with the same fixture keys. A scheduled sweep drives the local queue consumer. Polling, duplicate delivery and relogin
leave one issuing player's result matching Node and one public standing.

**Inventory remains a separate cutover gate.** The seven-choice Node verifier
returns a score and state hash. Finish completion does not grant an item.
Private v6 instead commits a workshop debit and gear with an accepted command
prefix in the [SQLite ledger](../../src/server/leaderboard/profileShopLedger.ts).
D1 still needs private exchange verification, atomic journal updates and
finish reconciliation. No v6 publication or new finish reward is implied.

## Owned inventory on disposable D1

With the same tools, run `"$MF_ROOT/node_modules/.bin/tsx" --test inventory.test.mjs`.
The authenticated account handler supports GET and the versioned POST
`spend` command at `/leaderboard/account/inventory`. The cookie selects the
profile. The owner in the command is a precondition. Only a matching balance,
live identity and unused operation can debit materials. A single D1 batch
compares the original envelope, stamps a fresh write ID and inserts the
receipt only for that write. A matching retry returns the current envelope
without another debit. Deletion clears both rows and receipts.

The test seeds the same fictional balance directly in SQLite and D1.
New accounts start empty. Guest merge and resume commands remain unsupported,
as do trusted credits and the private shop journal. No browser storage changes,
hosted capacity tests, real email or deployment are part of this check.
