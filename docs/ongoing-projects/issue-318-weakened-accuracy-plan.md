# Issue #318 — Explain attack accuracy modifiers

[Issue #318](https://github.com/luminari-gurus/tactics-guru-v2/issues/318) · [November planning commit](https://github.com/luminari-gurus/tactics-guru-v2/commit/6898f3c20192d4d1e3ab220a799a30831ca74af1)

Branch `branch/issue-318-attack-modifiers` · Base `75d10dd0dc7e08a4a276ca6a1b4073ee1e31b0df` · Started December 10, 2026.

## Outcome

A Fighter with base accuracy +4 and Weakened −2 shows +2 in the unit HUD. A Basic Attack against an enemy on higher ground shows +0 because low ground adds a separate −2. Show the source of each number in the attack preview and resulting battle log. Include Guarded Strike, Mark, Formation and other accuracy modifiers when they contribute.

## Implementation

- Share the existing Guarded Strike and Weakened accuracy adjustments between `combatStats` and `previewValidatedAttack` in `src/domain/effects.ts` and `src/domain/combat.ts`.
- Attach the breakdown to `AttackPreview` and its resolved `attackRolled` events (`src/domain/types.ts`). Cleave uses its own second preview, Manyshot shares one roll and Rapid Shot applies Mark to its first roll only.
- Format the same signed modifiers in `src/ui/hud.ts` for previews and the combat log. The log already consumes `eventText`, including its downloadable text.
- Preserve combat totals, damage, command legality, RNG draws, save/replay payloads and ranked verification. Keep the existing event consumers and log layout. The original preview-only scope omitted the issue's log requirement. Per-roll metadata supplies that requirement without reconstructing prior combat state in the UI.

## Proof

- Compare normal and Weakened Basic Attack on level ground and from low ground using a fixed d20 in `tests/unit/abilities.test.ts`. Check the preview, played roll, log text and RNG. Extend existing coverage for Guarded Strike, Mark, Formation, Cleave and Rapid Shot.
- Check unit and ranked replay coverage, then run `npm run verify:pr`. Exercise the preparation, confirmation and log UI in the existing Shaman Dungeon journey on desktop Chromium and touch WebKit, with landscape touch coverage for the changed text.
- Record checked commands and retained evidence here. Open one focused PR with `Closes #318` after the criteria are proven.

## Progress

- Fetched current `main` and created the dedicated worktree from it. The November branch contains one planning commit. Current `main` uses `docs/ongoing-projects/plan.md` for #758, so this file carries forward the #318 plan.
- Implemented and traced standard, Cleave, Manyshot and Rapid Shot attack events through preview, roll, log rendering, audio and visual consumers. Ranked replay records command inputs instead of event text.
- Focused Vitest run passed 135 tests across abilities, Cleave, class feat combat, Hobgoblin, Manyshot, combat, battle log and the ranked Dungeon verifier. After strengthening the AC 12 miss and Manyshot assertions, the repeated abilities and Manyshot run passed 60 tests.
- Added a browser witness that resumes a legal Shaman journey checkpoint, selects Basic Attack through the HUD, checks the Weakened breakdown and confirms the attack before opening the log.
- The initial `npm run verify:pr` on `e289c68d` passed tooling and 2,079 of 2,080 units. The legacy Elite Shaman golden test hashes the whole event payload and rejected the additional breakdown. The test now omits only the display field when comparing to the original fingerprint, and still checks equality of complete events between a full replay and a resumed replay. The original fixture and fingerprint are retained. See `verification-receipts/pr/1796932171284-2734823/`. The focused legacy test and both TypeScript scopes passed after the change.
- [PR #777](https://github.com/luminari-gurus/tactics-guru-v2/pull/777) delivers all three issue criteria and is tracking review.

## Verification results

Tested clean source `d1bb15ad0b0a8de1519a26c7ff4f9463693549f3` on Ubuntu WSL2 x64, Node 24.15.0 and Playwright 1.64.1. The handoff update is documentation-only and reuses the tested source and bundle.

- `CI=1 npm run verify:pr` passed in 303.8 seconds. All 2,080 units passed, including the legacy replay fingerprint and ranked Dungeon verifier. Tooling, both TypeScript scopes, leaderboard integration, both build paths, the production bundle and all five core Playwright journeys passed.
- Targeted `playwright test` in `tests/dungeon.spec.ts` filtered by `Weakened attack explains` passed on desktop Chromium and native-touch landscape Chromium emulation with `playwright.regression.config.ts`. The portrait WebKit emulation passed using the exploration config with only the preview server port and matching base URL overridden to 4318. All three ran against the verified root production build with one worker and zero retries.
- The first portrait WebKit attempt failed because another checkout took port 4173 during server startup. Its report is retained alongside the successful isolated run. The initial unit failure is retained separately.
- Local receipts are in `verification-receipts/pr/1796932504149-2771648/`. See `summary.json`, `journeys.json`, `weakened-chromium.json`, `weakened-webkit.json` and `weakened-webkit-isolated.json`. The ignored `isolated-webkit.config.ts` in that receipt directory records the port override.
- The branch merge tree against newer `main` at `4ac0578f97a11660fe56a326d3ff7534cd725e98` computed without conflicts. GitHub checks track the PR head separately.
