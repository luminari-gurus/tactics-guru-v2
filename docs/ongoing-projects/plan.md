# Issue #687 — First victory cutscene shows an empty black box

[GitHub issue #687](https://github.com/luminari-gurus/tactics-guru-v2/issues/687) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/687#issuecomment-7412450661) · [Development branch](https://github.com/luminari-gurus/tactics-guru-v2/tree/work/issue-687-first-victory-cutscene)

Assignee `moshehbenavraham` · planning base `da56172c6aa8e3ddabfce3e574532c814ffcce37` · December 4, 2026

[Previous handoff for #405](issue-405-dungeon-recovery-plan.md)

## Implementation status

Implementation was approved on December 4, 2026 and is done on the linked branch, from the recorded planning base. The Linux worktree is `/home/aiwithapex/projects/tactics-687-plan`, and logs are in `/home/aiwithapex/projects/tactics-687-evidence/`.

- **Reproduced.** The new slow and stalled cases failed on the unmodified planning base in desktop Chromium. In both, the cutscene video was inserted into the page with no source while the clip was still downloading, which is the reported empty box (`repro-base-da56172c.log`). The first attempt used polling checks, which waited out the old two-second limit and failed later at the map check. The wait-time checks are now one-shot.
- **Fixed.** `loadCutscene` downloads the clip under the existing two-second startup limit and settles with the clip or with nothing. `playCutscene` takes the downloaded clip and keeps its Skip, watchdog and cleanup behavior. `BattleScene.refresh()` starts the download when the deciding command resolves and keeps the existing outcome gate closed until the download settles.
- **Simplified against the plan.** The blob-release step on shutdown was dropped. No object URL exists until playback starts, and the scene's abort signal already cancels the download.
- **Changed from the plan.** The dialog-during-the-wait witness uses Save recovery in the stalled case. End Run is refused once a battle has an outcome, so it cannot open during the wait.
- **Pre-existing failures, not from this change.** Two tests in `npm run test:verification-batches` also fail on the unmodified planning base, because `tests/dungeon-end-run.spec.ts` is missing from `scripts/verification-batches.json`. [PR #699](https://github.com/luminari-gurus/tactics-guru-v2/pull/699) fixes that separately. A third failure, the full parallel tooling job check, came only from this worktree's CRLF checkout (`core.autocrlf=true` inherited from the Windows repository) and passes on an LF checkout. The cutscene selection test passes with the new pins.

## Outcome

After a newly won or lost dungeon battle, the player never sees an empty cutscene box. The cutscene dialog opens only once its clip is downloaded. If the clip is not ready within the existing two-second startup limit, or fails, the game goes straight to the normal result. Skip, completion, disabled cutscenes, reduced motion, autoplay refusal, loot and save behavior stay as they are.

**Non-goals.** No new or re-encoded art, no poster image, no prefetch of both clips at battle start, no change to the Settings toggle, no change to cache headers, and no change to ranked or leaderboard code.

**Files.** [src/ui/cutscene.ts](../../src/ui/cutscene.ts), [src/phaser/BattleScene.ts](../../src/phaser/BattleScene.ts), [tests/dungeon.spec.ts](../../tests/dungeon.spec.ts), [playwright.regression.config.ts](../../playwright.regression.config.ts), [tests/tooling/verification-selection.test.mjs](../../tests/tooling/verification-selection.test.mjs), [docs/art/post-battle-cutscenes.md](../art/post-battle-cutscenes.md).

## Why this issue

The backlog review covered all 44 open issues and both open PRs on December 4, 2026. #687 is a production bug on the first victory of a new ranked run, which is the flow under active rollout. At selection it had no assignee, branch, PR or prerequisite, and the fix is contained in two source files. Most other candidates already have merged or active work by `dubstylee` (#416, #663, #695, #677, #470, #417, #412, #366). [#675](https://github.com/luminari-gurus/tactics-guru-v2/issues/675) overlaps the account and session work in #671 and #688. [#676](https://github.com/luminari-gurus/tactics-guru-v2/issues/676) waits on rollout verification. [#422](https://github.com/luminari-gurus/tactics-guru-v2/issues/422) is ready but larger and less urgent. [#318](https://github.com/luminari-gurus/tactics-guru-v2/issues/318) is already assigned to `moshehbenavraham` with a plan-only branch from November 15 that is 699 commits behind `main`; it needs a separate decision.

## Current behavior

[playCutscene](../../src/ui/cutscene.ts) opens the dialog with an empty `<video>` first, then downloads the clip into a blob and plays it. The element has a fixed 16:9 size and a `#111` background in [style.css](../../src/style.css), so the player sees a dark box with only **Skip cutscene** for the whole download. The startup timer closes it after two seconds if playback has not begun.

Measured on the planning base:

- `victory.mp4` is 463,871 bytes and `defeat.mp4` is 357,744 bytes. Both are four-second, 96-frame H.264 clips with the index at the front.
- Each clip opens on a pure black frame and fades in over five frames (about 0.21 seconds). The fade alone does not explain the report.
- Production serves the clips with `cache-control: public, max-age=0, must-revalidate`, so the first play downloads the file and later plays only revalidate. This matches "first victory empty, later victories fine".

Not yet confirmed: whether the reporter's box lasted longer than the two-second limit. The first implementation step reproduces the cold load before changing code.

Local and ranked runs share the one host in [startDungeonApp.ts](../../src/app/startDungeonApp.ts) (`showOutcomeCutscenes: true`), so one fix covers both.

## Implementation

1. **Reproduce.** In the existing victory cutscene case in [tests/dungeon.spec.ts](../../tests/dungeon.spec.ts), delay the `**/cutscenes/*.mp4` route and show that **Skip cutscene** is visible while the video has no source. Keep the failing run as the before-fix witness.
2. **Download before showing.** Split [cutscene.ts](../../src/ui/cutscene.ts) into a load step and a play step. The load step applies the existing eligibility checks (hidden page, reduced motion, routine preference), downloads the clip under the existing `STARTUP_TIMEOUT_MS`, and settles with the blob or with nothing. The play step is today's dialog, Skip, watchdog and cleanup logic, given a blob that already exists. It rechecks eligibility when it opens, as today.
3. **Hold the outcome at the existing gate.** In [BattleScene.ts](../../src/phaser/BattleScene.ts) `refresh()`, start the load as soon as the scene sees the ended outcome, and keep the existing `ready && !dialogs.open && !outcomeShown` gate closed until the load settles. Then open the cutscene if a blob arrived, otherwise call `showResult()` directly. Settling calls `refresh()`, so a dialog opened during the wait (End Run, Save recovery) keeps the outcome waiting exactly as it does today. Release an unused blob on scene shutdown through the existing `outcomePresentation` signal.
4. **Update the cutscene note.** State in [post-battle-cutscenes.md](../art/post-battle-cutscenes.md) that the dialog opens after the clip is downloaded and that slow or failed downloads go straight to the result.

To confirm during implementation: whether `refresh()` runs with the ended outcome before the final attack animation finishes. If it does, the download overlaps that animation and usually adds no wait.

## Ablation

- **Kept:** the load/play split and the gate in `refresh()`. Without the gate, a clip that finishes downloading while another dialog is open would replace that dialog or present the result underneath it.
- **Simplified:** "ready" means the clip is downloaded, not that the first frame is decoded. Waiting for a decoded frame off-screen behaves differently in mobile WebKit, and the download is the cold cost. The existing post-open startup watchdog still covers decode and autoplay refusal.
- **Dropped:** opening the dialog early with a hidden video (causes a size jump on every normal play), a poster or title card (new asset or invented UI), prefetching both clips at battle start (changes the documented one-clip-on-demand behavior and data use), shortening the fade, and cache-header changes.
- **Dropped:** an OpenSpec change. No capability spec covers cutscenes, and this restores the fallback behavior #287 already accepted.

## Proof

- **Slow first load.** New case `dungeon victory cutscene: slow preserves the earned loot`: hold the clip for about 800 ms, assert no cutscene dialog or Skip button exists while it is held, then assert that when Skip first appears the video already has a blob source, playback advances, and loot and reload results match the existing cases. Proposed profiles: `desktop` and `portrait-webkit`.
- **Stalled load.** New case `dungeon victory cutscene: stalled preserves the earned loot`: never fulfil the clip, assert the cutscene element is never attached, the map appears after the limit, one `victory.mp4` request is made, and loot is preserved. Proposed profile: `desktop`.
- **Dialog during the wait.** In the slow case on `desktop`, open End Run while the clip is held, release the clip, assert the End Run dialog is intact, cancel it, and assert the outcome is presented once.
- **Existing cases unchanged.** The seven victory modes, the defeat modes and the pending-save reload cases keep their assertions, including the request lists.
- **Selection inventory.** Add the new titles to the profile pins in [playwright.regression.config.ts](../../playwright.regression.config.ts) and to the expected map in [verification-selection.test.mjs](../../tests/tooling/verification-selection.test.mjs); run `npm run test:verification-batches`.
- **Gates.** `npm run typecheck`, the focused cutscene cases in Chromium and WebKit on a production preview, then `npm run verify:pr`, following [the verification policy](../verification-policy.md). Playwright emulation covers the device requirement.
- **Not covered:** a live production ranked run. The check after deploy is a cold-cache first victory on production.

## Estimate

About 2–3 active hours for implementation and focused verification, plus self-hosted browser runner queue time for PR verification. One PR, expected to close the issue.

## Open questions

1. Is holding the battle screen for up to two seconds, then showing either the cutscene or the result, the intended reading of "waits briefly"? The alternative is to skip the cutscene immediately whenever the clip is not already cached.
2. Did the reported black box stay longer than about two seconds? If so there is a second cause this plan does not yet address. Asked in the claim comment.
3. Are `desktop` plus `portrait-webkit` (slow) and `desktop` (stalled) the right profiles for the new witnesses?
4. What should happen to the stale #318 claim and its plan-only branch?
