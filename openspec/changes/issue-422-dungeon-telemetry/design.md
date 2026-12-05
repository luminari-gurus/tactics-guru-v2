# Design

## Context

See proposal.md for motivation. The #128 adapter (`src/telemetry/*`) is bound in
`src/main.ts` before game code loads, but both `main.ts` and `startTelemetry()`
return early for `menu`, `dungeon` and `qbert`. `resolveAppEntry()` already
distinguishes the persistent `?game=dungeon` entry (`persistent: true`) from the
transient `/dungeon` entry (`persistent: false`). Dungeon battles reuse
`BattleSession` through the scene host path, which sets telemetry phase context
and reports `battle_resolution` but emits no `battle_*` events, so enabling the
sink does not misattribute single-battle events. The privacy layer rebuilds
every payload from allowlists in `sanitizeEvent()`.

The removed `playwright.telemetry.config.ts` (deleted in `686224ca`) is the
precedent for a mocked-ingestion browser harness: a fake `phc_test` token, test
opt-in and intercepted `https://us.i.posthog.com/i/v0/e/` requests.

## Goals / Non-Goals

**Goals:** enable collection for the eligible dungeon entry only; make dungeon
failures actionable with bounded context; keep every #128 privacy and isolation
guarantee; leave a reusable harness for the later increments.

**Non-Goals (this increment):** progression, encounter, loot or ending events
(increments 2–4); runtime overhead measurement beyond startup (increment 4);
menu or `/qbert` collection; persistent identity, session replay or autocapture;
any production deployment, PostHog configuration or source-map upload.

## Decisions

1. **Eligibility from the resolved entry, not the route name.** `main.ts` and
   `startTelemetry()` will consult `resolveAppEntry()` and permit `dungeon` only
   when `persistent` is true. One shared helper (`telemetryEligible(entry)`)
   keeps both call sites consistent. *Alternative:* string-matching `?game=` in
   the adapter — rejected because it would duplicate base-path handling.

2. **Reuse existing failure codes; add one bounded `save_issue` property.**
   Existing codes (`scene_load`, `encounter_start`, `save_read`, `save_write`,
   `save_remove`, `save_reset`) already express the failure kinds #422 lists.
   Storage reasons are free-form strings (`changed`, `uncertainWrite`,
   `unavailable`, `recoveryRequired`, `this dungeon has ended…`, exception text),
   so a pure `classifySaveIssue(reason)` maps them to a fixed enum; anything
   unrecognized becomes `other`. Exclusive-access refusal is classified at the
   `serializeWrite` unavailable callback. *Alternative:* new dungeon-specific
   failure codes — rejected as it would fork the error taxonomy for no
   diagnostic gain.

3. **Phase context from the dungeon session.** `DungeonSession` sets telemetry
   context when its phase changes (`ready` → `exploration`; `battle`, `reward`,
   `defeat` as is). The battle host continues setting battle sub-phases
   (`player`, `enemy`, `presenting`), which remain allowlisted. Context is
   in-memory only.

4. **Report only at existing failure branches.** Calls are added where the
   session already detects and messages a failure (write result `!ok`, inspection
   status `invalid`/`unavailable`, `failedLoad`, replace/remove refusal). No new
   control flow, awaits or lock interactions. `reportFailure` is already
   exception-safe and deduplicated (20 per document).

5. **Harness.** Recreate `playwright.telemetry.config.ts` building to a separate
   `tmp/` outDir with fake credentials, and add `tests/dungeon-telemetry.spec.ts`
   that intercepts ingestion via `page.route`. It is a special-purpose config, not
   part of the PR five-journey selection; `verify:full` already strips
   `PLAYWRIGHT_TELEMETRY_DEV`, and the config is added to its inventory.

## Risks / Trade-offs

- [Dungeon startup gains telemetry boot work] → transport/parser remain lazily
  imported; measure cold dungeon startup enabled vs disabled against #127
  budgets and record results, without relaxing budgets.
- [Repeated save-failure reports during a long contention] → existing per-document
  dedupe by failure+context and the 20-report cap bound volume.
- [`save_issue` misclassification] → unit tests cover every known storage reason;
  unknown values degrade to `other`, never raw text.
- [Ranked runs] → identical gating; ranked identifiers are never in context.

## Migration Plan

No data migration. Collection activates only in builds with telemetry configured
(production Cloudflare Pages build already supplies public values). Rollback is
reverting the PR or setting `VITE_POSTHOG_ENABLED=false`.
