# Proposal

Issue: https://github.com/luminari-gurus/tactics-guru-v2/issues/422
Branch: `work/issue-422-dungeon-telemetry` (base `main` at `ad5578d2`)
Caller/assignee: `dubstylee`

## Why

Full dungeon runs are now the primary gameplay, yet the persistent dungeon route
is excluded from the existing PostHog adapter, so dungeon load failures, save
failures and uncaught errors are invisible. #422 asks for analytics and error
reporting across dungeon runs without weakening the privacy, performance and
deterministic-gameplay boundaries set by #128.

#422 is too large for one reviewable PR. This change is **increment 1 of 4**: it
turns on collection for the persistent dungeon entry and makes dungeon failures
actionable. It deliberately emits no progression events yet. Later increments
add progression, encounter, loot and ending events on top of this foundation.

## What Changes

- Start the existing telemetry adapter for the persistent, menu-entered dungeon
  (`/?game=dungeon`, including configured base paths) before the dungeon
  application loads, so application and scene load failures are captured.
  The transient `/dungeon` testing entry, the main menu and `/qbert` stay excluded.
- Add `dungeon` as an allowlisted `route` value and dungeon lifecycle phases
  (`exploration`, `battle`, `reward`, `defeat`) as allowlisted `phase` values.
  `app_entered` is emitted once per document with `route=dungeon`.
- Report sanitized, bounded dungeon failures through the existing failure codes:
  encounter/battle load (`scene_load`, `encounter_start`), save read/validation
  (`save_read`), save write including conflict and exclusive-access refusal
  (`save_write`), removal (`save_remove`) and replacement/reset (`save_reset`).
  Add one bounded `save_issue` property (`conflict`, `exclusive_access`,
  `unavailable`, `quota`, `uncertain`, `recovery_required`, `incompatible`,
  `ended`, `other`) so save
  failures are diagnosable without transmitting raw reason text.
- Ordinary blocked moves, canceled dialogs and rejected commands are not errors.
- Restore a mocked-ingestion browser harness (fake token, intercepted ingestion)
  scoped to dungeon collection and its exclusions.
- Update `docs/telemetry.md` and `docs/dungeon.md` to describe dungeon collection,
  its failure taxonomy and what later increments will add.

### Increment map for #422 (remaining work recorded on the issue)

| Increment | #422 acceptance criteria addressed |
| --- | --- |
| **1 (this change)** | Enable dungeon instrumentation; capture sanitized failures; privacy/failure isolation; route exclusions; failure/negative tests; docs for the above; enabled/disabled startup measurement |
| 2 | Event schema + emission for entry/new/Continue and floor progression, with deduplication |
| 3 | Encounter entry/restore/outcome and loot generated/collected events; persistence-acceptance semantics |
| 4 | Dungeon ending (defeat, accepted replacement/End Run); full mocked-ingestion journey; runtime overhead; PostHog filter docs. `Closes #422` |

## Capabilities

### New Capabilities
- `dungeon-telemetry`: Privacy-preserving analytics and error reporting for persistent dungeon runs, including route eligibility, allowlisted dungeon context and sanitized dungeon failure reports.

### Modified Capabilities
<!-- None: no existing spec covers telemetry. -->

## Impact

- `src/main.ts`, `src/telemetry/browser.ts`, `src/telemetry/telemetry.ts`, `src/telemetry/privacy.ts`
- `src/app/DungeonSession.ts`, `src/app/startDungeonApp.ts` (failure reporting at existing failure branches only)
- New `tests/unit/dungeonTelemetry.test.ts`; extend `tests/unit/telemetry.test.ts`
- New `playwright.telemetry.config.ts` and `tests/dungeon-telemetry.spec.ts` (mocked ingestion)
- `docs/telemetry.md`, `docs/dungeon.md`
- No dependency, save-format, domain, RNG or write-lock changes. No deployment,
  PostHog account change, source-map upload or production configuration change.
