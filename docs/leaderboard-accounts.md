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

Run `npm run test:records-account` with Node 24, OpenSSL, Chromium and WebKit.
The suite builds the web app at a non-root base path and uses an isolated API
database and local HTTPS email-link provider fixture.
