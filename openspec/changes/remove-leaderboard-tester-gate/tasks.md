# Tasks

## 1. Access and privacy

- [x] 1.1 Remove tester requests and update telemetry disclosure. Verify menu and direct starts with type checks and source search.
- [x] 1.2 Replace flag fixtures with account, privacy and server refusal checks in the production-build integration test. Document release checks.

## 2. Verification

- [x] 2.1 Check production account journeys, telemetry and standard PR verification. Record results and distinguish local evidence from the live pilot.

## Workflow follow-up

- After review, verify the intended pilot configuration and the deployed build with a non-tester. Retire the provider flag only after that verification.

## Verification record

The production account fixture passed all seven checks after correcting Windows
teardown. Chromium and emulated portrait and landscape WebKit used fictional
accounts and a local service. The telemetry suite passed 28 checks, the menu
storage case passed three profiles, and ranked witnesses passed 36 with 30
profile skips. No live accounts or provider controls were changed.

Clean source `a071e16b` passed the full PR command in WSL Ubuntu on Node
24.22.3 in 232.9 seconds. The earlier Linux run timed out on three ranked
tests. All 43 tests in those files then passed serially before the full repeat.
The Windows run passed 2,952 unit tests but the separate leaderboard suite
failed and timed out. Two rollover cleanup errors reproduced on the unchanged
base `3f79d11b` and the branch with SQLite files still open. The five core
journeys also passed separately on Windows.
