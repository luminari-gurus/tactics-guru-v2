# Records account configuration

Guest play and device records are available without an account. Account controls
require the following public values at web build time.

| Variable | Value |
| --- | --- |
| `VITE_LEADERBOARD_API_ORIGIN` | Exact leaderboard API origin for public standings and account features. Use HTTPS or HTTP loopback for local testing. |
| `VITE_LEADERBOARD_SUPABASE_URL` | Exact HTTPS origin of the Supabase project used by the API. |
| `VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY` | The project's public `sb_publishable_` key. |

`VITE_LEADERBOARD_INVENTORY=true` also moves crafting inventories to the
signed-in profile. It is off by default because the site deploys on every merge
and the API does not. Deploy the API first, and check that a request to
`/leaderboard/account/inventory` without a session gets `401` rather than `404`.

See [crafting on a leaderboard profile](ongoing-projects/issue-899-profile-inventory.md)
for transfer recovery, replay compatibility and the private staging procedure.

Configure the API with the corresponding `LEADERBOARD_SUPABASE_URL` and
`LEADERBOARD_SUPABASE_PUBLISHABLE_KEY`. Add the exact web origin to
`LEADERBOARD_ALLOWED_ORIGINS`. Keep service-role credentials and other
secrets out of the browser environment.

In Supabase, enable email sign-in and email confirmation. Allow the exact
application home URL followed by `?account=verify` as a redirect URL, including
any application base path and trailing slash. Keep the provider's
`{{ .ConfirmationURL }}` in the confirmation and magic link templates so the
provider verifies the email link and redirects with a PKCE authorization code.
For the standard Cloudflare Pages hosts, configure these exact redirect URLs in
the Supabase project each build uses:

- Production: `https://tactics-guru-v2.pages.dev/?account=verify`
- Stable staging preview: `https://leaderboard-staging.tactics-guru-v2.pages.dev/?account=verify`

Set the Supabase Site URL to the canonical URL for that project. If both builds
share a Supabase project, add both redirect URLs there. A fallback
to the Site URL can drop the callback marker and land on the wrong host if
the requested redirect is missing from the allowlist. If that happens, the
game clears the code and offers signed-out players a new link. Players already
signed in on the fallback host see their current profile. After configuring
email delivery, verify the SMTP sender name for each environment. Open both
first-time and returning links on the same origin that requested them. Check
that first-time sign-in reaches the public alias prompt.

Players request a link for registration, sign-in and account recovery alike.
The newest link should be opened in the browser where it was requested. The app
stores the temporary PKCE verifier without the email address and strips the
callback from browser history before exchanging the code. An access token
lasts until its provider expiry and is shared across game tabs in the same
browser profile, including reloads and newly opened tabs. Storage is scoped
to the game origin and base path, the identity provider, and the leaderboard
API. Request another link to renew the session. Sign-out clears the session
across those tabs immediately, even if the network is unavailable. It also
requests revocation from the leaderboard API and local-scope Supabase sign-out.
If the token expires during a ranked dungeon, replay recording can continue
offline. Sign back in as the same player to see receipts and submit saved
evidence. Signing out or switching accounts keeps saved evidence with the
original player and lets the dungeon continue locally.

The Hall of Records keeps device-local run history separate from leaderboard
profiles. The **Global** tab shows the current ruleset, public standings and
the signed-in player's rank and recent ranked finishes. Each private read uses
the current session. **Delete leaderboard profile** removes the alias, public
scores and access to ranked history across devices. Device-local Records and
the provider login are managed separately.

The Global tab shows the alias captured when each ranked attempt started. On upgrade, existing attempts take the profile alias available at migration time. Attempts without an attributable alias stay unlabeled and off public boards. Renaming affects future starts. Deleting the profile also clears its stored run aliases. Sign-out and profile deletion are available in Settings.

An alias stays reserved to its player while it appears in the public standings
for any ruleset, including archived boards. The player can switch back to a
reserved alias. Once an old alias leaves every board, another player can claim
it. If a ranking change later brings two rows with the same alias onto a board,
the standings add a short identifier to each row.

## Leaderboard access and rollout

Sign in from **Hall of Records → Global**. A configured account uses the
leaderboard API regardless of analytics settings, Do Not Track or Global Privacy
Control. The API checks ownership, public reads and new admissions independently.
If a start response was lost, open **Recover ranked start** in Local records in
the original tab. Only a previously issued request can be recovered.

For #676, rehearse with pilot accounts on the intended configuration before
promotion. Confirm alias setup, start, Continue and a verified finish. Compare
public and private records across two accounts. Check public reads and
admissions independently, including an existing attempt and guest play.
Record the build revision, API settings and outcomes without credentials.

After review and deployment, repeat with an account outside the pilot and
analytics off. Check a prior issued run and local Records. Only then retire
the rollout flag in PostHog. Keep previous client settings available until
that point. To pause new starts, close API admissions and preserve recovery,
verification and reads for issued runs.

## Ranked dungeon admission and replay capture

Use **New Game** to start a dungeon. Signed-out players start a local dungeon.
Signed-in players with leaderboard access start a ranked dungeon after confirming
any save replacement. New Game prompts for a public alias when needed. If
ranked play is unavailable, players can retry, cancel or explicitly start a
local dungeon. The API issues a random seed and the current ruleset, and its
attempt ID becomes the ordinary production dungeon ID. The start request key is scoped to the
owner and tab. Retry uses that key until the dungeon has been installed on the
device. The choice to begin a local dungeon after a failed request leaves an
unacknowledged start key available for a subsequent ranked retry. If the attempt’s
finish window expires, retry requests a new attempt.

The device keeps the ordered replay inputs independently from Records
eviction. The account and attempt scope includes the API and application base
path. Local chunks hold up to 64 inputs with their attempt ID and zero-based
starting position. Capture has a ceiling of 8,192 inputs and 256 KiB per
attempt. Movement includes encounter contact, travel and manual or automatic
loot collection. Item inputs include reward choices and preparation. Combat
records player decisions and legal undo. The verifier derives enemy actions.
A reload within a saved battle carries the engine’s command count at that
boundary. After 64 recorded battle reloads, another distinct battle reload
closes the ranked attempt and the dungeon continues locally. Entering floor 33
also closes the ranked attempt and allows local play to continue.

The journal is staged under the same browser save lock as the gameplay save.
Its current boundary stores the input count and a digest of gameplay state
excluding the independent active-playtime counter. If the browser stops
between writing the journal and the primary, the staged record also carries
the previous boundary and its input count. Use the boundary matching the
primary before consuming a prefix from a staged journal. An explicit backup
resume or a divergent primary continues locally. Guest, legacy and test-route
runs have no ranked admission. A different signed-in account uses its own
capture namespace.

Abandoning an unfinished attempt allows continued local play. Replacing an
unfinished ranked save on the current account closes its attempt after the
replacement save succeeds. Both close without a leaderboard score and can
retry the retirement on reconnect. A defeated run retains its captured input
while the device shows its ordinary result. The device can retry uploads and
read durable pending, verified and rejected receipts. The Global tab uses the
server's verified scores.

Run `npm run test:records-account` with Node 24, OpenSSL, Chromium and WebKit.
The suite builds the web app at a non-root base path and uses an isolated API
database and local HTTPS email-link provider fixture.

Live staging still needs an approved Pages preview and staging API image,
real provider email and redirect configuration, and an open board window.
Run the [staging pilot](../deploy/leaderboard/README.md#pilot-global-records)
with real staging test accounts before expanding admissions or public reads.
