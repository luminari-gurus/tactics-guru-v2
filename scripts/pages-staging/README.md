# Private staging Pages package

Use a clean checkout with Node 26.12.1 and the locked root install. Supply the
independently approved full commit and the canonical staging HTTPS origin
without a trailing slash. For an offline rehearsal use a fictional host.

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
node scripts/pages-staging/build.mjs https://stage.invalid "$REVIEWED_SHA"
```

The command runs the normal build at base / in an isolated temporary directory,
with only VITE_D1_ACCOUNT_ORIGIN provided to Vite. It rejects Vite env files.
Use a credential-free runner with no ignored local inputs. The staging adapter
bundles the existing Pages middleware. Four tests check the generated module
and assets locally. Keep receipt.json outside site/. Its digest covers sorted
relative paths and file hashes. Never upload the temporary parent directory.
This local receipt alone proves neither main ancestry nor publication authority.

## Separate publication approval

1. After the runtime and cookie transport land, rebuild from reviewed current
   main on a clean runner using the actual approved staging origin. Pin SHA,
   origin, project, branch and artifact digest independently. Recheck main and
   recompute the site digest before publication. Never publish test artifacts.
2. Require a protected main-only approval and a separate Pages Edit token scoped
   to the staging account, with no D1, Workers edit, Access or mail permissions.
   Account scope can cover other projects. Restrict the uploader to the reviewed
   Direct Upload project and its stable branch. Capture the last working Pages
   deployment ID and bindings or establish a private inert baseline first.
3. Only that project's stable environment gets RELEASE_ENV=staging, APP_ORIGIN
   equal to the built origin and STAGING_API targeting tactics-guru-d1-staging.
   Inspect the binding destination before upload. Fetchers expose no reliable
   target ID to the adapter. No preview bindings, PRODUCTION_API or app secrets.
   Use pinned Wrangler 4.177.0 pages deploy with site/ only, explicit project,
   its production branch, exact commit hash and --no-bundle. This selects the
   stable deployment on the private staging project. Leave Git Pages untouched.
4. Require Access on the apex and wildcard including assets. With redirects
   disabled, anonymous /, /leaderboard/healthz and a preview asset must hit
   Access. Verify the owner can load / and its hashed assets. The Pages routes
   bypass the adapter for ordinary files, so middleware cannot enforce privacy.
   Use the separate staging service token only on the exact health GET, never
   on ordinary pages, aliases or redirects. Expect the pinned maintenance 404
   before API activation, then 200 with exact staging revision and version.
   Reject redirects, HTML and mismatches. Verify confirmation GET and POST,
   cookies and session with fictional data before admitting runs.
5. On failure stop the release, keep Access and admissions closed, and roll
   the staging project back to the recorded compatible stable Pages deployment.
   Verify deployment ID, bindings, anonymous denial, assets and health again.
   Preserve D1 and queues. Worker rollback is a separate protected operation.

For offline mail qualification use the intercepted sandbox in
candidates/leaderboard-auth/release.test.mjs and brevo.test.mjs. Check the
JSON X-Sib-Sandbox drop header and redacted failure on denial. Never relax IP
blocking or infer delivery from a simulated acknowledgement. Cookie account
inventory sync remains disabled. This package does not enable a board or prove
the hosted sign-in, ranked journey or shop.
