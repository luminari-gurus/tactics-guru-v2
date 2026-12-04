# Issue #700 — Recover from End Run save contention and ambiguous receipt reads

[GitHub issue #700](https://github.com/luminari-gurus/tactics-guru-v2/issues/700) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/700#issuecomment-7419433632) · [Development branch](https://github.com/luminari-gurus/tactics-guru-v2/tree/work/issue-700-end-run-recovery)

Assignee `moshehbenavraham` · planning base `ad5578d262d88271f08b8e7889d37af381f1c1eb` · December 4, 2026

[Previous handoff for #687](issue-687-first-victory-cutscene-plan.md)

## Implementation status

Implementation was approved on December 4, 2026. Track progress in [OpenSpec](../../openspec/changes/issue-700-end-run-recovery/tasks.md). The Windows worktree holds the branch and the isolated Linux checkout at `/home/aiwithapex/projects/tactics-700-proof.d2uhI4/checkout` holds verification. The pinned base built successfully. Baseline discovery found three desktop Chromium cases in the End Run spec and 151 WebKit exploration cases across four files, with the dedicated End Run spec absent from the WebKit config.

Both new desktop Chromium reproductions failed on that exact base, with only the browser test file overlaid. The two-tab test found no dismiss control while the primary lock was held. The transient read test confirmed the fault injection ran and then timed out waiting for the menu. The retained output is `baseline-reproductions.log` beside the Linux checkout.

The implementation shares one End Run dialog and uses the existing nonwaiting writer option. It keeps previously accepted saves queued, stops a dismissed request before the receipt write, and distinguishes refusal from an unreadable receipt. The initial implementation passed 197 focused units, both type scopes, the production build, and six browser cases each in desktop Chromium and emulated iPhone WebKit. The baseline Records account harness passed all seven reported tests, including portrait WebKit. The earlier routing failure remains historical evidence.

### Verification on the published implementation

[PR #702](https://github.com/luminari-gurus/tactics-guru-v2/pull/702) carries the change. The exact implementation source is `befb458bd982999208f074791d4b7a8e824c3bd9`. The clean Linux checkout used Node `24.15.0`, Playwright `1.64.1` and one worker for the focused browser suites. The root preview's `dist/application-load-files.json` SHA-256 is `887f8f4b7ebc971acb02d7bcd049203def32c3701d75ff218bb348bba10b7695`.

- `npm run verify:pr` passed all seven stages, including 1,825 units and the five core browser journeys. The receipt is `checkout/verification-receipts/pr/1796407162782-2423263/summary.json`, SHA-256 `715172b6c45a616451dc163f407070e47d0488bf64f80a8257cadf5b9e2ce01a`.
- `npm run test:verification-batches` passed all 53 tests. WebKit discovery preserved all 151 prior cases and added the six End Run cases in portrait WebKit. The comparison is in `baseline-webkit-list.log` and `final-webkit-list.log`.
- The root production preview passed nine affected journeys on each of desktop Chromium and emulated iPhone WebKit, with zero retries or skips. They cover the six End Run cases, playtime recovery across a held lock on reload and close, and stale cross-tab spatial publication. The reports are `final-chromium.json` and `final-webkit.json`.
- `npm run test:records-account` passed all seven reported tests. Desktop Chromium verified ranked End Run from the overworld and battle grid, reload sealing, offline retirement recovery, and zero ranked finish requests. Emulated portrait and landscape WebKit also passed the broader account journeys. The previously reported portrait routing error did not recur on the planning base or the implementation. The logs are `baseline-records-account.log` and `final-records-account.log`.
- [Self-hosted PR verification](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/47392913882) passed on the implementation commit. Strict OpenSpec validation passed with all four tasks complete. The follow-up commit records the handoff and task status. Its source, fixture, config and dependency inputs match the tested implementation.

## Outcome

Players can leave a pending End Run confirmation and keep playing, or retry after another tab releases the save lock. Dismissing an uncommitted request prevents it from ending the run later. A confirmed end receipt takes the player to the menu and keeps that dungeon unavailable through Continue and reload. If storage cannot establish the outcome, the dialog explains the uncertainty and offers a way to check again. The overworld and battle buttons use the same flow for local and ranked runs. Ranked End Run retires the attempt as abandoned without a score.

## Selection

The December 4 review covered all 44 open repository issues and both open PRs, including work outside the `ready for work` label. No connected repository or organization GitHub Projects were listed. #700 was unassigned and had no open prerequisites, linked development branch, or open PR at claim time. It has two concrete reproductions and is marked as blocking [#677](https://github.com/luminari-gurus/tactics-guru-v2/issues/677). The End Run feature from [PR #686](https://github.com/luminari-gurus/tactics-guru-v2/pull/686) is already on the planning base. [#422](https://github.com/luminari-gurus/tactics-guru-v2/issues/422) is labeled ready and covers a broader telemetry change. [#676](https://github.com/luminari-gurus/tactics-guru-v2/issues/676) requires production rollout verification.

## Implementation

1. **Make the shared dialog dismissible before commit.** In [startDungeonApp.ts](../../src/app/startDungeonApp.ts), give each confirmation its own cancellation signal. Keep the pending dialog's Cancel button and Escape active while playtime and previously accepted writes settle. Dismiss immediately, restore focus to the active End Run control, and check cancellation and page lifetime after the flush and before the durable action. Gate completion and dialog updates on the same request so a settled older request cannot close or change a newer dialog. On a known contention refusal, offer Close and a deliberate Retry. The synchronous commit section is the boundary after which an end cannot be canceled.
2. **Reuse the existing nonwaiting primary-lock option.** Thread `waitForPrimary: false` through [DungeonSession.ts](../../src/app/DungeonSession.ts) for End Run using the serializer already defined in [dungeonStorage.ts](../../src/persistence/dungeonStorage.ts). Recheck the request signal and original run identity inside the serialized callback, including when an older same-document write delays it. Keep the existing primary/backup comparisons and ranked-finish checks. The current session flush can itself wait behind a save, so changing only the new lock request would leave the original dialog hang reachable.
3. **Make the end receipt authoritative.** In [dungeonStorage.ts](../../src/persistence/dungeonStorage.ts) and [DungeonSession.ts](../../src/app/DungeonSession.ts), distinguish a known refusal from a possibly committed write. After a failed or inconclusive first read following the write attempt, recheck the per-run receipt under the same save lock. A confirmed receipt completes the existing exit path even if optional slot cleanup fails. If the result stays uncertain, show accurate copy and let the player recheck the receipt before allowing another end attempt. A later positive check must continue to the menu and use the existing history and ranked retirement reconciliation for the authoritative receipt, without synthesizing a second abandonment record from stale state. Reuse the current exit, history, and outbox paths. Verified refusal can offer a fresh attempt. A read failure must never be treated as proof that progress was retained.

**Non-goals.** Save and receipt formats, combat and replay rules, account and leaderboard services, and other dialog flows are outside this repair.

**Ablation.** Keep one shared End Run flow and one commit marker. The existing try-lock option avoids a new lock API or timeout. One request signal covers dismissal during the flush and the queued callback. A bounded readback and explicit recheck cover the ambiguous write without polling, a second receipt, or a new persistence framework. Keep the existing slot and ranked guards because they protect conflicting saves and completed attempts.

## Proof

- **Contention and dismissal.** Extend [dungeon-end-run.spec.ts](../../tests/dungeon-end-run.spec.ts) using a second same-origin page that holds the real primary lock. Verify dismissal while contended, focus return and preserved progress. Release the lock and verify the dismissed request produces neither a receipt nor navigation. Then retry explicitly and verify successful exit. Add a deterministic unit witness in [dungeonEndRun.test.ts](../../tests/unit/dungeonEndRun.test.ts) for cancellation before a queued callback gets access.
- **Receipt outcome.** In the same browser spec, fail the first receipt read after its real write and verify menu exit and disabled Continue after reload. Use the existing unit fixture to cover persistent read failure, later positive readback, definitive refusal, and stale or unrelated saves. Verify the original history record survives reconciliation and only one abandonment is published.
- **Compatibility.** Retain the three local journeys, including the unsaved case, and run the ranked cases from the overworld and battle grid in [records-account.test.mjs](../../tests/tooling/records-account.test.mjs). Verify offline retirement retries, acknowledged abandonment and zero ranked finish requests using the account fixture. The issue reports a portrait WebKit account-routing failure (`route.continue: Route is already handled!`). If it recurs, compare the failing case on the literal base and retain both results.
- **Browser selection.** The dedicated spec is already in the Chromium batch. Add it to the existing [WebKit exploration config](../../playwright.exploration.config.ts) so its paired desktop Chromium and portrait iPhone WebKit cases are discoverable through supported commands. Use Playwright `--list` before and after, preserve current cases, and verify the batch contract. Run both profiles on the production build using the self-hosted browser capacity. This uses device emulation.
- **PR gates.** Capture the two failing witnesses on the planning base, then run the affected unit, production-preview, and account checks on the final source. Follow the [verification policy](../verification-policy.md) and retain the source/build identity and results.

```sh
npm run test:unit -- tests/unit/dungeonEndRun.test.ts tests/unit/dungeon.test.ts tests/unit/menuSaves.test.ts tests/unit/RunHistory.test.ts tests/unit/rankedDungeonCapture.test.ts
npm run verify:pr
npm run test:verification-batches
npx --no-install playwright test -c playwright.regression.config.ts tests/dungeon-end-run.spec.ts --project=desktop
npx --no-install playwright test -c playwright.exploration.config.ts tests/dungeon-end-run.spec.ts --project=portrait-webkit
npm run test:records-account
```

One implementation PR should cover the three issue criteria. Use `Closes #700` once all three are verified.

## Estimate and open questions

Estimate **3–5 hours of implementation and verification**, plus any self-hosted runner queue time. No product decision is open. During implementation, confirm whether the reported WebKit account-fixture failure reproduces on the pinned base and whether it affects the ranked End Run proof.
