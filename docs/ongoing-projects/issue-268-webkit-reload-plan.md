# Isolate the WebKit dungeon stall after reload

[Issue #268](https://github.com/luminari-gurus/tactics-guru-v2/issues/268) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/268#issuecomment-8267153568) · [Planning base](https://github.com/luminari-gurus/tactics-guru-v2/commit/370eea1def8c89f5c9cd3ab1228218e8f7b51a2c)

## Outcome

Explain and fix the intermittent case where `page.reload()` returns but the Dungeon screen never reaches ready. Preserve the saved run and prove the fix on the affected self-hosted browser runner. Track page errors followed by a working map separately.

The [original investigation](../qa/issue-254/webkit-startup-investigation.md) is the surviving record of the failed run. The original artifacts expired. [#839](https://github.com/luminari-gurus/tactics-guru-v2/pull/839) added the diagnostic path and [#1009](https://github.com/luminari-gurus/tactics-guru-v2/pull/1009) added snapshot-presence evidence. Neither established the cause.

## Files and implementation

1. Use the [Browser setup smoke workflow](../../.github/workflows/browser-setup.yml) with `suite=stairs`, the exact `source_ref` and one qualified VM. Preserve the first failing trace, `startup-evidence` attachment, browser report, commit, lock and built-file hashes, Playwright/WebKit versions and runner conditions together before retention expires. If the initial run passes, compare isolated reloads with the historical Chromium-then-WebKit order under matched conditions. Bound the experiment and keep clean and incomplete attempts distinct.
2. Separate the [ordinary stair journey](../../tests/dungeon-exploration.spec.ts#L293) from the [rapid goto/reload probe](../../tests/dungeon-stair-reload.probe.ts). The [fixture](../../tests/helpers/dungeonTraversal.ts) seeds only the first navigation. Check the failed reload's navigation boundary, load completion, pending and failed script or stylesheet requests, HTTP errors, resource timings, console errors, page errors and document samples in the [existing observer](../../tests/helpers/startupObserver.ts).
3. Follow the last successful stage. If no screen mounted, trace the [entry import](../../src/main.ts) and the awaited account initialization before [screen creation](../../src/app/startDungeonApp.ts#L55). If the screen mounted, separate resume, render, `data-boot` and the `#game` snapshot check. Snapshot presence proves neither a valid ID nor Phaser readiness. Classify `glTexture` or `__DEFAULT` errors independently unless their timing and reproduction establish a causal link.
4. Reproduce the specific interruption on the literal failing base. Narrow it to one operation with a controlled perturbation and matching control. Extend the nearest existing regression to fail on that condition, correct the owning code, then compare uninstrumented base and candidate on the same runner. A deliberately blocked script that also leaves “Loading” is insufficient evidence by itself.

## Non-goals and ablation

Reuse [the existing config](../../playwright.stairs.config.ts), fixture and bounded redacted diagnostics. Add a temporary timing mark only if an observed gap cannot be distinguished otherwise. No second observer, save-content logging, automatic reload, longer timeout, retry or speculative Phaser change. Keep #268 open if the stall does not recur or its cause is still uncertain.

## Proof

```sh
npm run build
node --test tests/tooling/browser-diagnostics.test.mjs
npm run test:browser -- -c playwright.stairs.config.ts --diagnostics --repeat-each=3
```

- Expect two cases on desktop, portrait and landscape WebKit, three times each, one worker and no retries. The diagnostic config restores desktop coverage even though routine exploration selects the ordinary stair case only in portrait WebKit.
- Require the original 60-second readiness check and valid snapshot ID. Check both locked directions, compass movement, position, depth, revision and saved progress after reload. Preserve page errors even when the screen later becomes ready.
- Verify the causal regression, affected WebKit exploration and Chromium controls, then the loading or persistence checks selected by the [verification policy](../verification-policy.md). Include the relevant full ordering if it triggers the failure. Record all failures and skips, current-head PR verification, independent review and [risk assessment](../pr-risk-gate.md). Close only after the targeted repair and proportional regression pass.

## Follow-up evidence

[VM 01 on the planning base](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53050647607) passed all 18 stair runs. The [artifact](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53050647607/artifacts/18364019255) contains the exact commit, lockfile hash and asset manifest. The SHA-256 of the manifest is `74f8619cf48d8cc3ad5b145a431605a7b0273eb597c05e7e48b9e502e1ff901a`. In a separate local root preview the ordinary Chromium stair case followed by the 18 WebKit trials also passed. This was a focused ordering check. The historical full workload has different timing.

The noisy startup test exercises two failures of the same stylesheet and a failed reload script. Its 300 console messages can evict the original request events. In the bounded failure attachment, compare each request's `startedAfterNavigation` with the main-frame `sequence` values. A late failure of a request started before reload can otherwise look like a failure of the reloaded script. This count records event order only. A navigation request itself normally starts before the frame commits. A null value means that the observer did not retain the start.

Neither run reproduced the historical stall. A recurrence with the matching trace and attachment is still needed to identify the cause and verify a product repair.

## A failed root module on reload

At 17c7e736, [VM 01](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/53130310093) passed all 18 diagnostics. The built-file manifest has SHA-256 `49f44215d3c916c1e13f76d270a0dbf6c653a82c4f874d9da37e58c59da5f1f3`. A local desktop Chromium exploration file (42 passes) followed by the two desktop WebKit stair cases 16 times (32 passes) also passed. At the original f44a94d1, Playwright 1.63.0 with its matching WebKit passed 20 repetitions of the exact compass case and all 34 desktop WebKit exploration cases in WSL. None reproduced the original intermittent failure.

A separate controlled regression runs on the real build. On 5813d925 the initial saved load succeeded. Aborting only the root module request during reload produced a document load end at 38 ms, module error, no module load, no screen, no snapshot and the original Loading status. No page error or texture failure was recorded. The base trace has SHA-256 `2394ae507885fac1041c69534b4b18495864609eb204cc44f4a5a483bbd70a04`. The built-file manifest has SHA-256 `1eee1f438930d38788784e408b592a72defbe54a0127f5b34f25af0d46a530ac`.

The module cannot report failure from inside itself. The built Dungeon head script now handles only the root module element's error and unregisters on load or error. It offers a manual reload, never reads or mutates storage, and leaves the usual dynamic-import, account and engine paths alone. The regression checks unchanged slots before recovery, then ready state and the original progress after keyboard or touch activation. Discovery adds one controlled case per WebKit profile to the existing six. Three repetitions now run 27 cases.

This repairs one demonstrated dead end. It cannot identify the cause of the historical report. Preserve a natural failure's trace and startup attachment, including request start boundaries, before attributing #268 or closing it.
