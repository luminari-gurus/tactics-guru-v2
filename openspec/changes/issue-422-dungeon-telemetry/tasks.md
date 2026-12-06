# Tasks

Plan approved by the caller (dubstylee) in the work-work-work session on 2026-12-04.

Issue: https://github.com/luminari-gurus/tactics-guru-v2/issues/422 (increment 1 of 4, `Refs #422`)
Branch: `work/issue-422-dungeon-telemetry`

## 1. Route eligibility and dungeon context

- [x] 1.1 Add a shared `telemetryEligible(entry)` helper that permits `battle`, `run`, `map` and persistent `dungeon`, and excludes `menu`, `qbert` and transient `/dungeon`; use it in `src/main.ts` and `startTelemetry()`. Verify with unit cases for root and prefixed base paths in `tests/unit/telemetry.test.ts`.
- [x] 1.2 Allowlist `route=dungeon` and phases `exploration`, `battle`, `reward`, `defeat` in `Context` and `sanitizeEvent()`. Verify a unit case that a dungeon payload keeps only allowlisted keys and drops seeds/IDs/coordinates/raw text.
- [x] 1.3 Set dungeon telemetry phase context on dungeon phase transitions in `DungeonSession`. Verify with a unit test using a stub sink that reports carry the current dungeon phase.

## 2. Sanitized dungeon failure reports

- [x] 2.1 Add pure `classifySaveIssue(reason)` mapping storage reasons to `conflict | exclusive_access | unavailable | quota | uncertain | recovery_required | ended | other` (`quota` added during implementation because #422 names quota failures), and allowlist `save_issue`. Verify every known storage reason and an arbitrary string in `tests/unit/dungeonTelemetry.test.ts`.
- [x] 2.2 Report `save_write` (with `save_issue`, including exclusive-access refusal), `save_read` (invalid/unavailable inspection), `save_remove` and `save_reset` from the existing `DungeonSession` failure branches only. Verify with stub-sink unit tests, including that blocked moves and rejected commands report nothing.
- [x] 2.3 Report `scene_load` from dungeon `failedLoad` and `encounter_start` when encounter construction fails in `startDungeonApp.ts`/`DungeonSession`. Verify with a unit or browser fault-injection case.
- [x] 2.4 Confirm no telemetry call is awaited or changes write-lock order (`git diff` review), and run `npm run test:unit -- tests/unit/telemetry.test.ts tests/unit/dungeonTelemetry.test.ts` plus the existing DungeonSession unit tests.

## 3. Mocked-ingestion browser harness

- [x] 3.1 Add `playwright.telemetry.config.ts` (fake `phc_test`, test opt-in, separate build outDir) and register it in the verification inventory/docs. Verify `npx playwright test -c playwright.telemetry.config.ts --list`.
- [x] 3.2 Add `tests/dungeon-telemetry.spec.ts` covering: persistent dungeon sends one `app_entered` with `route=dungeon`; `/dungeon`, menu and `/qbert` send nothing; stored opt-out sends nothing; opt-out mid-run stops requests; injected save-write refusal sends one sanitized `save_write` report; blocked ingestion leaves the dungeon playable and saving. Verify on desktop Chromium and iPhone WebKit emulation.

## 4. Documentation and measurement

- [x] 4.1 Update `docs/telemetry.md` (dungeon route, phases, `save_issue`, failure table, exclusions, harness command) and replace the deferral note in `docs/dungeon.md`, stating that progression events arrive in later increments. Verify links and commands resolve.
- [x] 4.2 Measure cold dungeon startup with telemetry enabled vs disabled using the existing performance tooling against #127 budgets; record exact source, host and results (or the precise reason it could not run) in the PR.

## 5. PR readiness

- [x] 5.1 Run `npm run verify:pr` (types, build, units, PR journeys) and `git diff --check`; record results bound to the final commit.
- [x] 5.2 Record increment status and remaining increments 2–4 on #422; open a ready-for-review PR with `Refs #422`.

## 6. Review follow-up (PR #703)

- [x] 6.1 Report exclusive-access refusal under the caller's failure code (`save_remove`, `save_reset`), not always `save_write`.
- [x] 6.2 Report a battle that cannot be constructed as `encounter_start` (surfacing as the encounter load error without a duplicate `scene_load`), and stop the writer serializer from treating task exceptions as lock unavailability.
- [x] 6.3 Classify `this dungeon has already ended` as `ended`.
- [x] 6.4 Report `save_write` with the player's current phase; send one summarized `save_read` per inspection, adding `incompatible`; restore the dungeon phase once a battle stops owning the shared context; document the `ended` and `error` battle sub-phases.
- [x] 6.5 Restore the dungeon phase when the battle screen stops, so a finished battle's `ended` sub-phase does not linger; tell the player when a write task fails unexpectedly instead of failing silently.
- [x] 6.6 Settle the ranked retirement flush when its writer-lock task throws (so it no longer depends on the serializer reporting unavailability), and retry once storage recovers. Verify with a ranked-capture unit test that hangs without the fix.

## 7. Increment 2: entry and floor progression (stacked on PR #703)

- [x] 7.1 Add `dungeon_started`, `dungeon_continued`, `dungeon_floor_entered` and `dungeon_floor_cleared` with allowlisted `floor_band`, `slot`, `mode`, `persistence`, `direction` and `first_visit`. Verify sanitization in `tests/unit/dungeonProgressTelemetry.test.ts`.
- [x] 7.2 Emit from accepted `DungeonSession` transitions only (replacement, unsaved play, Continue, published spatial state, accepted battle). Verify refused replacement, stale Continue and refused travel send nothing, and first arrival versus revisit keys.
- [x] 7.3 Add a mocked-ingestion browser journey: Continue, descend (first visit), ascend and descend (revisits), reload without replay, on desktop Chromium and iPhone WebKit emulation.
- [x] 7.4 Document the events, bands and deduplication limits in `docs/telemetry.md` and `docs/dungeon.md`.
- [x] 7.5 Review follow-up (PR #704): send revisits unkeyed so a rollback-rewound revision cannot drop them or fill the ledger; send a repeated first arrival after rollback as a revisit (`resolveKeyedEvent` fallback in the shared `src/telemetry/ledger.ts`); count an installed ranked admission as `dungeon_started`; limit floor-clear detection to the affected floor; replace the timed reload check with an order-based signal. Verify with rollback and replay unit tests through the real ledger.

## 8. Increment 3: encounters and loot

- [x] 8.1 Add `dungeon_encounter_started`, `dungeon_encounter_resumed`, `dungeon_encounter_outcome`, `dungeon_loot_dropped` and `dungeon_loot_collected` with allowlisted `encounter_slot` (0–3), `encounter_kind`, `dungeon_biome`, `item_kind` and `pickup_mode`. Verify sanitization in `tests/unit/dungeonEncounterLootTelemetry.test.ts`.
- [x] 8.2 Derive encounter and loot events from accepted transitions (published spatial state with its pickup mode, accepted battle results, restored battle openings), using the actual slot. Verify fresh versus restored entry, out-of-order slot victory, defeat, replay deduplication, manual/automatic/stair pickup, full inventory and capacity retry, refused save, and legacy reward claims.
- [x] 8.3 Add a mocked-ingestion browser case: resumed battle, real final command, outcome, dropped loot and automatic pickup, on desktop Chromium and iPhone WebKit emulation.
- [x] 8.4 Document encounter and loot events in `docs/telemetry.md` and `docs/dungeon.md`.
- [x] 8.5 Review follow-up (PR #705): allowlist encounter kinds from a dependency-free module so the transport chunk does not load dungeon content; send fresh entries and pickups unkeyed (each is one publication) and key outcomes and drops per decided battle, so a re-fight after a backup rollback is counted while a replayed decision is not; return the fresh-entry key from `trackDungeonProgress` so the session's resume check cannot drift from it. Verify with a re-fight unit test and an import guard.

## 9. Increment 4: endings, journey matrix, overhead and filters

- [x] 9.1 Add `dungeon_ended` with allowlisted `ending` (`defeat`, `ended`, `replaced`), emitted from the accepted defeat, a committed End Run and a successful replacement of a run that had not already ended. Verify defeat replay deduplication, refused/canceled End Run and replacement, replacing a defeated run, and that victories, floor clears and leaving send no ending in `tests/unit/dungeonEndingTelemetry.test.ts`.
- [x] 9.2 Complete the mocked-ingestion journey matrix in `tests/dungeon-telemetry.spec.ts`: defeat, End Run (cancel then confirm), New Game replacement, full-inventory pickup retry after a discard, and legacy reward claim, alongside the existing Continue, travel/backtracking, active-battle resume, loot/automatic pickup, failure, opt-out, blocked-ingestion and exclusion cases. Verify on desktop Chromium and iPhone WebKit emulation.
- [x] 9.3 Measure enabled versus disabled overhead for cold and reload Continue, exploration steps, frame intervals, stair travel and a battle outcome against the #127 budgets; record results and setup in `docs/telemetry.md`, distinct from historical measurements.
- [x] 9.4 Document ending semantics, the final ledger contents and representative PostHog filters for progression, defeat, loot pickup and failures in `docs/telemetry.md`; update `docs/dungeon.md`.
- [x] 9.5 Run `npm run verify:pr`, the telemetry suite and the focused desktop regression; record results on the PR, update #422 and open the final PR with `Closes #422`.
- [x] 9.6 Review follow-up (PR #706): key every ending by run so a defeat whose save failed, or a local-only End Run, is not reported again as `replaced` in the same tab; compute `mode` for all endings from ranked ownership of the ending run; drive the floor-clear no-ending test through an accepted victory; tap rather than click in the mobile journey; record the Chromium build. Verify with failed-save defeat and local-only End Run replacement unit tests.
