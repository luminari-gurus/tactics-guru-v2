# Records account configuration

Guest play and device records are available without an account. Account controls
require the following public values at web build time.

| Variable | Value |
| --- | --- |
| `VITE_LEADERBOARD_API_ORIGIN` | Exact leaderboard API origin. Use HTTPS or HTTP loopback for local testing. |
| `VITE_LEADERBOARD_SUPABASE_URL` | Exact HTTPS origin of the Supabase project used by the API. |
| `VITE_LEADERBOARD_SUPABASE_PUBLISHABLE_KEY` | The project's public `sb_publishable_` key. |

Configure the API with the corresponding `LEADERBOARD_SUPABASE_URL` and
`LEADERBOARD_SUPABASE_PUBLISHABLE_KEY`. Add the exact web origin to
`LEADERBOARD_ALLOWED_ORIGINS`. Keep service-role credentials and other
secrets out of the browser environment.

In Supabase, enable email sign-in and email confirmation. Allow the exact
application home URL followed by `?account=verify` as a redirect URL, including
any application base path and trailing slash. Keep the provider's
`{{ .ConfirmationURL }}` in the confirmation and magic link templates so the
provider verifies the email link and redirects with a PKCE authorization code.
Test both first-time and returning links after configuring email delivery.

Players request a link for registration, sign-in and account recovery alike.
The newest link should be opened in the browser where it was requested. The app
stores the temporary PKCE verifier without the email address and strips the
callback from browser history before exchanging the code. An access token
lasts until its provider expiry in the tab where sign-in completed, including
reloads. Request another link to renew the session. Sign-out revokes the
current session with the leaderboard API and requests local-scope Supabase
sign-out. It clears the tab immediately even if the network is unavailable.

The Hall of Records keeps device-local run history separate from leaderboard
profiles. Profiles and authenticated attempt ownership come from the API.

## Ranked dungeon admission and replay capture

Open **Ranked dungeon** from Hall of Records or the signed-in New Game dialog.
After sign-in and alias selection, confirm the new ranked start. The TypeScript
API issues a random seed and the current ruleset, and its attempt ID becomes
the ordinary production dungeon ID. The start request key is scoped to the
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
while the device shows its ordinary result. [#648](https://github.com/luminari-gurus/tactics-guru-v2/issues/648)
covers durable upload acknowledgement, the worker queue and verified finishes.

Run `npm run test:records-account` with Node 24, OpenSSL, Chromium and WebKit.
The suite builds the web app at a non-root base path and uses an isolated API
database and local HTTPS email-link provider fixture.

Live staging still needs an approved Pages preview and staging API image,
real provider email and redirect configuration, an open board window, and a
run through admission, reload and retirement using real test accounts. End-to-end
verified finishes and publication follow the queue and result rollout.
