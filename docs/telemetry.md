# Optional analytics and error reports

Issue [#128](https://github.com/luminari-gurus/tactics-guru-v2/issues/128) adds an application adapter for PostHog. Unconfigured builds and local development keep collection **off by default**. The owner-approved US project uses default anonymous collection with opt-out in configured production-origin builds. No deployment or PostHog account mutation is performed by this implementation.

## Setup and collection policy

All `VITE_` variables are public build inputs. Set `VITE_POSTHOG_ENABLED=true`, `VITE_POSTHOG_KEY=phc_…` (public project token), and `VITE_POSTHOG_HOST` to either `https://us.i.posthog.com` or `https://eu.i.posthog.com`. Missing/invalid configuration disables collection and avoids loading the parser. Do not put a personal API key in a `VITE_` variable. A built preview uses production mode; development and localhost previews additionally require `VITE_POSTHOG_DEV_OPT_IN=true`. Use a separate development project for that opt-in; leave it false for this production project. Automated browsers additionally require `VITE_POSTHOG_TEST_OPT_IN=true`; the committed test configuration uses a fake token and mocked ingestion.

Owner decision, October 19, 2026: use the existing **US** PostHog project, collect anonymous gameplay events and sanitized errors **by default with opt-out**, and target **30 days** of retention for both. The supplied public token and US host are configured in the ignored developer `.env`; no personal API key is stored there by this task. Repository examples remain disabled/unconfigured so other developers do not inherit this project's collection settings.

The accessible **Privacy & analytics** control appears in battle tools, every run preparation/reward/outcome/start screen, and the map. It explains the collection and retention target before offering an allow/disable checkbox. Disabling stops reporting immediately, aborts pending requests and applies to other open tabs. Allowing reports again takes effect on a later visit; the current game is never reloaded by this setting. Developer mode and localhost previews stay off unless explicitly opted in. Automated tests use fake credentials and mocked ingestion.

The 30-day value is the owner's approved **target**, not evidence of a provider-side setting. The owner still needs to configure/verify retention for events and errors in PostHog and record access/deletion ownership before production activation. There is no claim of legal compliance or automatic deletion by the application. Production deployment and account mutations remain separately authorized work.

DNT (`navigator.doNotTrack === '1'`) and Global Privacy Control disable collection. A local opt-out is stored under `tactics-guru:telemetry-opt-out` with value `true`. Set it before loading the application to prevent any request. The Privacy & analytics checkbox, backed by `optOutTelemetry()` in `src/telemetry/browser.ts`, stops collection immediately, aborts active requests and persists the preference; changes in another tab also stop collection. Removing the key and reloading permits collection only if all other gates allow it. The approved policy uses default collection with opt-out rather than an opt-in banner; the checkbox supplies the player preference. Storage denial fails closed at startup. Opt-out does not touch saves or remove previously collected events.

Analytics and error reports use a random anonymous ID for each document, so reloads are separate anonymous visits. When signed in, the separate leaderboard access check sends the stable Leaderboard player ID to PostHog to evaluate one tester flag. The same browser opt-out and privacy signals prevent new flag requests. The transport sends no referrer or credentials. PostHog necessarily receives connection metadata such as the source IP and browser request headers; `$geoip_disable=true` requests no GeoIP enrichment. The owner must review provider/network log retention separately. Session replay, DOM/click autocapture, console logging, surveys and URL/referrer collection are absent.

## Cloudflare Pages builds

The owner reports the public values configured in Cloudflare Pages. The Git-integrated project's build environment supplies `VITE_POSTHOG_ENABLED=true`, `VITE_POSTHOG_KEY` (public token), and `VITE_POSTHOG_HOST=https://us.i.posthog.com`; development/test opt-ins and the verification-error flag remain false. Production and Preview values are configured separately. Keep Preview off or use a separate project there. These values are embedded at build time and apply to new builds, without requiring a deployed `.env` file. Local development can omit the telemetry variables entirely.

Private `POSTHOG_CLI_*` upload credentials and the source-map upload build step below are separate from the public ingestion settings. Adding environment values alone does not execute that step or confirm PostHog retention.

## Event and property schema

| Event | Authoritative boundary | Additional properties |
| --- | --- | --- |
| `app_entered` | Document boot, once | route, phase |
| `battle_started` | New single battle adopted | phase |
| `battle_continued` | Reviewed saved single battle adopted | phase |
| `battle_outcome` | Accepted single-battle command resolves outcome | outcome, phase |
| `run_started` | Explicit fresh/unsaved run start or successful replacement | phase |
| `run_continued` | Reviewed run successfully restored | phase, encounter |
| `encounter_started` | Fresh run encounter constructed; restored active battles do not emit | phase, encounter |
| `encounter_outcome` | Accepted run battle completion | outcome, encounter |
| `reward_chosen` | Accepted reward claim; rejected/stale claims do not emit | choice, phase, encounter |
| `run_outcome` | Accepted final victory or defeat | outcome, phase, encounter |
| `save_recovery_failed` | Inspection finds damaged/unavailable storage | operation |
| `dungeon_started` | Accepted fresh dungeon: successful replacement/new run, or explicit unsaved play | phase, floor_band, mode, persistence |
| `dungeon_continued` | Accepted dungeon Continue (primary or backup); `phase=battle` is an active-battle resume | phase, floor_band, slot, mode |
| `dungeon_floor_entered` | Published stair travel | phase, floor_band, direction, first_visit, mode |
| `dungeon_floor_cleared` | Accepted victory that unlocks a floor's descent | phase, floor_band, mode |
| `dungeon_encounter_started` | Published fresh encounter entry | phase, floor_band, encounter_slot, encounter_kind, dungeon_biome, mode |
| `dungeon_encounter_resumed` | A restored active battle opened in this document | phase, floor_band, encounter_slot, encounter_kind, dungeon_biome, mode |
| `dungeon_encounter_outcome` | Accepted victory or defeat | outcome, phase, floor_band, encounter_slot, encounter_kind, dungeon_biome, mode |
| `dungeon_loot_dropped` | An accepted victory leaves ground loot | phase, floor_band, encounter_slot, item_kind, mode |
| `dungeon_loot_collected` | Published pickup of ground loot | phase, floor_band, pickup_mode, item_kind, mode |
| `dungeon_ended` | Accepted party defeat, accepted End Run, or a run discarded by an accepted replacement | ending, phase, floor_band, mode |
| `$exception` | Uncaught error, unhandled rejection or bounded handled failure | failure, phase, encounter, visibility; sanitized exception list |

Common properties are `route` (`battle`, `run`, `map`, `dungeon`), `release` (build commit), `build_dirty` (boolean), and `visibility` (`visible`, `hidden`). `encounter` is a zero-based index 0–2; `outcome` is `victory` or `defeat`. `choice` is `healing_draught`, `warding_charm` or `aiming_charm`. `operation` is `read`, `write`, `remove` or `reset`. Phase values are the existing session phases plus `entry`; dungeon reports add `exploration` (and reuse `battle`, `reward`, `defeat`). Error `failure` values are `application_load`, `scene_load`, `battle_resolution`, `encounter_start`, `run_boundary`, `save_read`, `save_write`, `save_remove`, `save_reset`, `runtime_error`, `unhandled_rejection`, and the controlled `verification`.

Outgoing properties are rebuilt from allowlists. Save contents, exports, run IDs, seeds, commands, party/inventory state, personal data, URL query/hash, error messages, custom error properties, function names, locals, causes and foreign stack frames are excluded. Exception frames retain only build-asset URL, line, column, platform, in-app marker and injected chunk ID; the message becomes the bounded failure code. The network envelope contains a random event UUID, timestamp, anonymous distinct ID and public project token. No identify call is made and `$process_person_profile=false` is always sent.

Events come from application/session transitions, not render/animation callbacks. A bounded 256-entry session-storage ledger of local boundary hashes suppresses repeat encounter starts/outcomes, reward claims and run starts/outcomes across reload/recovery within the tab. Raw boundary IDs are never sent or stored by telemetry. Continue and document-entry events are intentional new actions. Recovery-inspection events are deduplicated by route/operation. Error objects are reported once; duplicate failure/context combinations are suppressed and capped at 20 per document. With unavailable session storage, deduplication is memory-only. Ledger eviction, cleared storage, separate tabs and a new browser session are outside this bounded guarantee; analytics is approximate, not an authoritative transaction log.

## Dungeon collection

Issue [#422](https://github.com/luminari-gurus/tactics-guru-v2/issues/422) enables the adapter for the persistent, menu-entered dungeon (`/?game=dungeon`, including configured base paths). Telemetry starts in `src/main.ts` before the dungeon application loads, so application and scene load failures are captured. The transient `/dungeon` testing entry, the main menu and `/qbert` remain excluded (`telemetryEligible()` in `src/app/routes.ts`). Every gate above (configuration, DNT/GPC, opt-out, development/automation opt-in) still applies.

Dungeon collection sends `app_entered` with `route=dungeon`, sanitized failures, and the entry, floor-progression, encounter, loot and ending events below.

### Entry and floor progression

Dungeon events are new names; existing battle/run events keep their meanings. Each is sent from an accepted `DungeonSession` transition, never from rendering or input.

- **Entry versus a run.** `app_entered` (`phase=entry`) marks the document opening the dungeon. `dungeon_started` marks an accepted fresh run: a successful new-dungeon replacement (`persistence=saved`, `mode=ranked` for an admitted ranked run) or explicit unsaved play (`persistence=unsaved`). A canceled or refused replacement sends nothing. When an interrupted ranked start retries and finds its replacement already saved, adopting it counts as that run's `dungeon_started` (deduplicated by run in the tab), not as a Continue.
- **Continue.** `dungeon_continued` is sent for each accepted Continue with `slot` (`primary` or `backup`) and the resumed `phase`; `battle` identifies an active-battle resume. A rejected or stale Continue sends nothing. Each Continue, including automatic resume on reload, is an intentional new action and is not deduplicated.
- **Floor travel.** `dungeon_floor_entered` follows a published stair step (saved first when the run saves progress), with `direction` (`descend`/`ascend`) and `first_visit`. Each published trip is sent exactly once from its single publication; revisits (`first_visit=false`) are not keyed, so they never fill the bounded ledger. A first arrival is counted once per run and floor; if a backup rollback makes an already-counted floor look new again, that arrival is sent as a revisit. Floor 1 at run start is covered by `dungeon_started`. Refused travel, ordinary steps and reloads send nothing.
- **Floor cleared.** `dungeon_floor_cleared` is sent once per run and floor when an accepted victory leaves no required encounter on that floor (descent unlocked). The outcome is accepted before its follow-up save; a failing save is reported separately as `save_write` and does not retract the event.

### Encounters and loot

- **Fresh entry versus restore.** `dungeon_encounter_started` follows the published transition into battle; that transition is published once, so it is not keyed, and a re-fight after a backup rollback is a new start. `dungeon_encounter_resumed` is sent when a battle this document did not enter is opened, such as a reload or Continue into an active battle; it is sent once per opening and again after each reload, because each is a new restoration.
- **Outcomes.** `dungeon_encounter_outcome` (`outcome` `victory` or `defeat`) is sent when the dungeon accepts the battle result, before its follow-up save; a failing save is reported separately as `save_write`. It is deduplicated per decided battle (run, floor, slot and the battle's final state), so resuming a decided battle after a failed save does not count it twice, while a re-fight after a backup rollback, which ends differently, is counted. Encounter seeds are deterministic, so only a re-fight with an identical final state (the same moves and rolls) would be merged.
- **Actual slot.** `encounter_slot` (0–3; 3 is the optional vault) is the slot being fought, independent of completion order. `encounter_kind` is `normal`, `elite`, `vault` or `boss`; `dungeon_biome` is the floor's biome ID.
- **Generated versus collected loot.** `dungeon_loot_dropped` is sent once per ground-loot record and decided battle when an accepted victory creates it. `dungeon_loot_collected` is sent, unkeyed, from the single publication that removes a record from the ground (so loot re-created by a rollback counts again when collected), with `pickup_mode` `manual` (a step, or an item use that frees capacity on the loot cell), `auto` (a successful automatic collection) or `stairs` (a pickup published with stair travel). Full inventory, canceled or stale automatic collection, and refused saves publish nothing, so they report nothing; the loot is reported when a later publication actually collects it. `item_kind` is `consumable` or `equipment`; item and loot IDs are never sent.
- **Legacy rewards.** Claiming or declining a saved legacy reward offer does not create ground loot and sends no loot event.

### Endings

`dungeon_ended` marks the end of a run, with `ending`:

- `defeat`: the dungeon accepted a party defeat. It follows the defeat `dungeon_encounter_outcome`, before the follow-up save.
- `ended`: the player confirmed End Run and the end was committed. A canceled dialog, a refused write or exclusive-access refusal sends nothing (a refusal is reported as `save_write`). A defeated run cannot be ended again.
- `replaced`: a confirmed New Game replacement succeeded and discarded a run that had not already ended. It is sent before the new run's `dungeon_started`. Replacing a defeated or already ended run sends no second ending, and a canceled or refused replacement sends nothing.

A run ends at most once per tab: every ending uses the same ledger key for the run, and the first one sent wins. So a defeat whose follow-up save failed (storage still holds the battle) or a local-only End Run with no end receipt (play with storage refused) is not reported again as `replaced` when a later New Game in the same tab discards that stored run, and resuming a decided defeat does not end the run twice. In another tab or browser session, or after ledger eviction, such a run can report a second ending; a defeat saved as `defeat` and a committed End Run receipt are durable and never report `replaced` anywhere.

`phase` and `floor_band` describe the run at its end. `mode` is `ranked` when the run was an unfinished ranked attempt at its end, on the same basis for all three endings; it can differ from the session-level `mode` on other events, for example after only ranked eligibility was abandoned. There is no terminal dungeon victory: clearing a floor, closing the tab, backgrounding, returning to the menu, or abandoning only ranked eligibility never sends `dungeon_ended`, so the absence of an ending is not an abandonment signal.

`floor_band` is the coarse depth `1`–`5`, `6-10`, `11-20`, `21-50` or `51+`; exact depth, run IDs, revisions and seeds only form local deduplication keys and are never sent. `mode` is `local` or `ranked`. Deduplication uses the bounded per-tab ledger described above. It holds only run starts, first arrivals, floor clears, encounter outcomes, run endings and loot drops: about one outcome plus one drop per won encounter, so roughly 10 keys per floor, and the oldest keys are evicted after about 25 floors in one tab. A new tab or browser session, cleared session storage, or eviction may count one of these events again on a replay. Continues, revisits, fresh encounter entries, resumes and pickups are single accepted transitions and are never keyed.

| Failure | Dungeon boundary | Context |
| --- | --- | --- |
| `application_load` | Dungeon application import fails | phase `entry` |
| `scene_load` | Battle runtime or scene fails to load for an encounter | phase |
| `encounter_start` | An admitted encounter cannot construct its battle (the player sees the encounter load error) | phase |
| `run_boundary` | An accepted battle result is rejected by the dungeon boundary | phase |
| `save_read` | Save inspection finds a damaged, incompatible or unavailable slot (one report per inspection, most severe first) | phase, `save_issue` |
| `save_write` | A save, step, travel or End Run write is refused, including exclusive-access refusal | phase, `save_issue` |
| `save_remove` | A reviewed slot removal is refused, including exclusive-access refusal | phase, `save_issue` |
| `save_reset` | New-dungeon replacement is refused, including exclusive-access refusal | phase, `save_issue` |
| `runtime_error`, `unhandled_rejection` | Uncaught error or rejection | context at the time |

`save_issue` is one of `conflict` (another tab changed the save), `exclusive_access` (the save lock is held elsewhere), `unavailable`, `quota`, `uncertain` (readback did not confirm the write), `recovery_required` (damaged save), `incompatible` (save from an unsupported version), `ended` (the run already ended, for example in another tab) or `other`. It is derived from the storage result; raw reason text is never sent. Dungeon `phase` is `exploration`, `battle`, `reward` or `defeat`, with battle sub-phases (`player`, `enemy`, `presenting`, `ended` once the outcome is decided, `error` after a battle failure) on runtime errors while a battle session is live. Explicit dungeon failure reports always carry the dungeon phase the player is in, and the dungeon phase is restored once the battle screen closes or the battle is disposed, so a finished battle's `ended` sub-phase does not linger. Blocked moves, canceled dialogs and rejected commands are not errors. Reports use the existing per-document deduplication and 20-report cap, are never awaited, and do not change save formats, write-lock order or RNG. Dungeon, run and loot IDs, seeds, coordinates, party/inventory and save contents are excluded by the allowlist.

### PostHog filters

Representative queries for the events above. Filter on `release` to compare builds; every dungeon event also carries `route=dungeon`. Counts are approximate (see the ledger limits), and distinct IDs change on every reload, so they are not players or runs.

- **Progression by depth:** Trends on `dungeon_floor_entered` with `first_visit = true`, broken down by `floor_band`; add `dungeon_floor_cleared` as a second series to see where descents stall. Filter `direction = ascend` to measure backtracking.
- **Starts and Continues:** Trends on `dungeon_started` broken down by `persistence` and `mode`; `dungeon_continued` broken down by `slot` (`backup` signals primary-save problems) and `phase` (`battle` is an active-battle resume).
- **Defeat:** Trends on `dungeon_ended` broken down by `ending`; filter `ending = defeat` and break down by `floor_band`. For a defeat rate per encounter kind, use `dungeon_encounter_outcome` broken down by `outcome` and `encounter_kind`.
- **Loot pickup:** compare `dungeon_loot_dropped` with `dungeon_loot_collected` per `floor_band`, and break collections down by `pickup_mode` (`manual`, `auto`, `stairs`) and `item_kind`.
- **Failures:** In Error Tracking or Trends on `$exception` with `route = dungeon`, break down by `failure`, then by `save_issue` for `save_read`, `save_write`, `save_remove` and `save_reset`. Use `phase` to separate exploration and battle failures.

An equivalent SQL insight for defeats by depth:

```sql
SELECT properties.floor_band AS floor_band, count() AS defeats
FROM events
WHERE event = 'dungeon_ended' AND properties.ending = 'defeat' AND timestamp > now() - INTERVAL 30 DAY
GROUP BY floor_band
ORDER BY defeats DESC
```

## Failure isolation and performance

The adapter never imports into `src/domain`, changes save formats, or draws gameplay RNG. It asynchronously loads only `@posthog/core`'s official stack parser, using the documented [capture API](https://posthog.com/docs/api) for transport. The larger browser SDK is unnecessary for this scope. The pending startup queue is capped at 50; at most four requests run concurrently with a three-second abort deadline. Blocked/offline requests are dropped, with no retries, disk queue, reporting loops or gameplay dependency. Missing events under failure are intentional. At-most-once best effort avoids replaying transitions on retry.

Keep #127's existing budgets: cold code 400,000 bytes, cold assets 1,500,000 bytes, cold usability 2,500 ms, warm usability 750 ms, idle p50/p95 16.7/20 ms and interaction p95 33.4 ms. Include the parser/transport transfer in enabled-build measurements. Mock-ingestion browser results and local timings are not deployed-host certification. See [verification evidence](qa/issue-128-telemetry/README.md).

**Dungeon overhead (#422, December 5, 2026).** These are new local measurements, separate from the historical #127/#128 evidence above. Setup: Playwright 1.64.1 driving headless Chromium 156.0.8078.4 on an Apple M4 Pro (macOS 27.2.1), local `vite preview` of a telemetry-disabled build and a fake-token enabled build of the same source, mocked ingestion, 12 repeats alternating build order. Medians (p95):

| Workload | Disabled | Enabled |
| --- | --- | --- |
| Cold Continue to a usable map | 184 ms (193) | 185 ms (198) |
| Reload Continue | 99 ms (103) | 99.5 ms (108) |
| Exploration step, keydown to published state (240 steps) | 9.3 ms (16.5) | 9.5 ms (16.6) |
| Frame interval while stepping | 16.7 ms (16.7) | 16.7 ms (16.8) |
| Stair travel, keydown to published state (84 trips) | 12.9 ms (36.5) | 15.9 ms (38.6) |
| Final battle command to accepted outcome on the map | 4,460 ms (4,486) | 4,461 ms (4,490) |

The battle row is dominated by presentation timing, which is identical in both builds. Startup stays far inside the 2,500 ms cold and 750 ms warm budgets, and frame intervals stay within the 16.7/20 ms idle p50/p95 budget. The enabled build additionally loads the transport chunk after boot. No budget was relaxed.

## Release and private source maps

Set `POSTHOG_SOURCEMAPS=true` in the build process to generate hidden source maps. Ordinary builds generate no maps and do not upload anything. The hosting system must exclude `*.map` from any publish directory; for a telemetry-enabled release use the explicit CI step below, which uploads and removes maps before publication. This repository has no checked-in CI deployment workflow to extend.

1. Build a clean, reviewed commit with `npm ci` then `POSTHOG_SOURCEMAPS=true npm run build` and approved public environment values.
2. In the same isolated CI job, provide `POSTHOG_CLI_API_KEY` (personal token scoped to error-tracking writes), `POSTHOG_CLI_PROJECT_ID`, and `POSTHOG_CLI_HOST` (`https://us.posthog.com` or `https://eu.posthog.com`) from CI secrets/configuration. These names have no `VITE_` prefix and the script never reads `.env` or a developer's saved CLI credentials.
3. Run `npm run telemetry:release -- dist` (or the exact build directory). The pinned CLI injects chunk IDs, uploads the same chunks/maps, associates symbol sets with release `tactics-guru-v2` and the full commit SHA, then strips `.map` files. Failure stops this step; do not publish an enabled release after failed uploads.
4. Publish those exact injected assets without rebuilding. Never publish source maps, CI logs containing credentials, or a different copy of the JavaScript. Check any hosting file allowlist for the parser chunk. The existing hashed asset header rules include it automatically.
5. Verify symbol sets and a controlled exception in the development project before enabling production collection. Follow PostHog's [source-map procedure](https://posthog.com/docs/error-tracking/upload-source-maps/cli). No live upload/account verification is performed by repository tests.

For a controlled development verification, additionally set `VITE_POSTHOG_DEV_OPT_IN=true` and `VITE_POSTHOG_VERIFY_ERROR=true` in the separate development project. A single sanitized `verification` error is captured at entry. For a built preview the explicit dev opt-in is still required for this error; automated tests use their test opt-in. Remove the verification flag before normal builds. No query-string error trigger exists.

In PostHog's activity/events view, filter on `release` and event name, then `route=run` and `encounter` to find representative transitions. Use distinct ID only within a document; it intentionally changes on reload. In Error Tracking, find `verification`, inspect the commit/release, source-mapped frames and uploaded symbol sets. Messages are failure codes; use frame locations and phase/encounter to diagnose. Confirm no URL, save data or raw error message in event properties.

## Local verification

- `npm run test:unit -- tests/unit/telemetry.test.ts` checks config gates, sanitization and session boundaries.
- `npx --no-install playwright test -c playwright.telemetry.config.ts` builds with a fake token and
  mocked ingestion and checks dungeon collection, exclusions, opt-out, failure reports and blocked ingestion, plus a dungeon
  journey: Continue, multi-floor travel and backtracking, active-battle resume, victory with loot and automatic pickup,
  full-inventory pickup retry, legacy reward claim, defeat, End Run and New Game replacement.
- The main menu, `/qbert` and the transient `/dungeon` testing entry have collection disabled.
- Uploads require separate authorization and CI credentials. CLI dry-run skips processing as well as uploading and therefore cannot establish symbolication.


## Procedural battlefield performance

Production builds emit `battlefield_generation_measured` through the existing
PostHog transport when collection is configured and permitted. DNT/GPC, opt-out,
local/automated-run gates and transport failure isolation still apply.

Each generated encounter entry or resumed scene measures one synchronous
`resolveRunBattlefield` call with the monotonic browser clock. The duration includes
candidate generation, admission validation, retries/fallback, canonical hashing
and immutable map construction. It excludes equipment projection, other internal
save-validation resolutions, asset loading and rendering. Reusing a live session
emits no duplicate; a new resumed scene emits a new sample. Authored maps are
excluded. No domain clock, RNG change or persisted timing is introduced.

Properties: `generation_duration_ms` (rounded to 0.01 ms, finite 0–600,000),
`generation_attempts` (1–4 for successful resolutions; fallback means four failed
candidates), `generation_status` (`generated`, `fallback`, `failed`),
`generation_context` (`entry`, `resume`), `biome`, `generator_version`,
`profile_version`, encounter index, route and the existing release/build identity.
Failed admission has no successful-attempt count. The privacy boundary permits
only these bounded metrics and approved dimensions; seeds, run IDs, map hashes,
geometry and failure details are not collected.

In PostHog, filter to this event and production `build_dirty = false`, then chart
p50/p95/p99 of `generation_duration_ms` by release/profile and generation context.
Break down counts by `generation_status` and `generation_attempts` to monitor
fallback/retry rates. These are best-effort foreground-resolution samples, not a
count of every internal resolver invocation or total battle-entry latency.
