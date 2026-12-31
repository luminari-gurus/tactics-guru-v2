# Passwordless auth on local D1

**Decision so far.** Better Auth qualifies for a second local integration
exercise. It issued single-use links and maintained revocable sessions on
native D1 without the VPS or an identity proxy in this test. Keep the current
provider path available separately until the mapping and recovery gates below
pass. Nothing here changes the game, enrolls players or sends email.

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
separate DB with reads closed. Private game routes remain disabled.

[Magic links](https://better-auth.com/docs/plugins/magic-link) go only to an
in-memory service binding for fictional addresses. Other outbound traffic
is denied. The fixture generates a temporary secret, uses hashed link storage,
and accepts only the exact HTTPS origin and callback in the source. It checks
a duplicate click and two concurrent clicks on one link, relogin, a separate
user, sign-out with replay of the old cookie, and independent session and link
expiry using shortened test lifetimes. Removing the sink disables auth routes.
The test passes cookies explicitly. It does not prove browser behavior,
hosted D1 concurrency, delivery, link-scanner behavior, production throttling,
Wrangler packaging or recovery. The local session read returns a limited
projection. It never authorizes a leaderboard action.

## Hosting and client decision

Prefer one approved game origin. Route /api/auth/* and /leaderboard/* through
one Worker on that host alongside static content. Verify Pages routing or
choose Worker-served assets before committing to this layout. The test uses
only https://game.invalid and its /?account=verify callback. Define the exact
host and base path per environment, without preview wildcards. Use an
[HttpOnly host cookie](https://better-auth.com/docs/concepts/cookies) with
Secure and SameSite=Lax. Validate the session server-side on every private
request, enforce origin and CSRF checks on writes, and never cache session
responses. The current [client](../../src/accounts/playerAccount.ts) omits
credentials, sends a bearer and expects a PKCE code. It needs a deliberate
cookie, callback, sign-out and multi-tab transition. The fixture callback is
a destination check only.

A separate API origin requires credentialed fetch, exact credentialed CORS,
preflight and CSRF handling. A pages.dev site and an unrelated API site also
face cross-site cookie restrictions. A [bearer plugin](https://better-auth.com/docs/plugins/bearer)
would require a separate token delivery, storage and revocation design.
Neither variant is enabled here.

[Cloudflare Email Sending pricing](https://developers.cloudflare.com/email-service/platform/pricing/)
limits free sending to verified destinations. Public recipients require
Workers Paid, with 3,000 included monthly and $0.35 per additional 1,000.
Before staging, decide on that cost, sender domain and DNS ownership,
delivery policy, abuse controls, and whether to require a confirmation step
so automated link previews cannot consume a login. No email binding or DNS
change is part of this proof.

## Identity transition gate

1. Rehearse with fictional records first. Require server-verified control of
   the old issuer and subject and a fresh verified Better Auth session, or a
   separately reviewed authoritative crosswalk. Never link by email, alias
   or a client-supplied player ID. Treat the new user ID as opaque and scope
   it to the specific auth installation.
2. In the game DB, bind the old identity digest, retained player ID and new
   identity with uniqueness in both directions. Check old and new tombstones
   before linking or creating profiles. Block missing or ambiguous returning
   mappings pending recovery. Preserve aliases, inventory, entitlements and
   deletion history under the retained player ID. Only previous standings
   and in-progress ranked runs may reset.
3. Keep issuer-scoped revocations and recovery cutoffs. Require fresh login
   across providers. Validate the new session with Better Auth and enforce
   game-side revocation and deletion on all writes. Do not coerce opaque IDs
   into the current UUID verifier. Keep deletion markers for both identities
   and revoke affected sessions. Fail closed during partial cross-DB updates
   and rehearse retries, backup restore and rollback before cutover.
4. If these gates or delivery cannot be met, retain hosted Supabase with
   the [existing client contract](../../docs/leaderboard-accounts.md) after
   confirming Auth, mail, proxy and DNS independence from the VPS. No
   automatic fallback between issuers is safe.
