# Issue #405 — Recovery after dungeon victories

[GitHub issue #405](https://github.com/luminari-gurus/tactics-guru-v2/issues/405) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/405#issuecomment-7318199502) · [PR #661](https://github.com/luminari-gurus/tactics-guru-v2/pull/661) · [OpenSpec change](../../openspec/changes/issue-405-dungeon-recovery/proposal.md)

Assignee `moshehbenavraham` · planning base `f41cbfd251ba9784eb291d49465a9ea996cc1688` · December 1, 2026

[Previous handoff for #640](issue-640-encounter-confirmation-plan.md)

## Independent merge review

Reproduced a pre-existing save conflict on `7f3af1a2` and on the original review head `4f05a156`. After a victory autosave was refused because another tab had installed a different dungeon, one Retry made the stale dungeon the primary. The next ordinary save could rotate out that different dungeon, including when it had only a backup. Retry now requests replacement confirmation for a different valid primary or backup-only state and validates both reviewed slots again under the existing save lock. Ordinary retries still use the existing path. [PR finding](https://github.com/luminari-gurus/tactics-guru-v2/pull/661#issuecomment-7319520545)

Merged the updated main at `5e9bd9bb` (PR #659) into the review branch. The first combined-head local run passed 1,740 of 1,741 units and exposed a precedence regression. Stored defeat must still refuse Retry directly. The session and storage now use the same persisted-defeat check, so this case keeps its original message without a replacement prompt. The original failure is retained in `review661-verify-pr-102cc97b.log` and its unit receipt.

Clean repair source `a0b98972ee36474c3d3e6f45c7defc26575f78c2` passed all seven stages of `npm run verify:pr`, including 1,741 units, 10 leaderboard tests, both type and build paths, and five core journeys. Receipt `checkout/verification-receipts/pr/1796146951595-1687445/summary.json`. The compiled root distribution manifest SHA-256 is `89ed53308ca6206fcf3692dc21f28b543badfe55ab84a516d6ba2b97c9ecdb07`.

The repaired head passed 22 selected production-preview journeys with zero retries or skips. The two-tab witness covered desktop and emulated portrait and landscape touch in Chromium and WebKit. It verified Cancel keeps both slots and confirmed replacement makes the current victory the primary. Units verified that any later change to the reviewed slots invalidates confirmation, and that recovery protects backup-only games and leaves an already defeated run sealed. The HTTPS account harness passed all four reported tests, and the pinned ranked Node and Chromium/WebKit scores and hashes matched the pre-feature baseline. Receipts and exact discovery are `review661-*-a0b98972.*`. This handoff is Markdown only.

## Implementation handoff

Implementation was authorized December 1, 2026. Work continues on the linked branch from the recorded planning base. The victory reducer now returns the actual per-hero awards and commits recovered HP with the existing XP and loot settlement. Fresh local creation carries one recovery marker in save format 20. Ranked v1 and historical saves follow their original settlement. The Dungeon status retains the award through save feedback and loot pickup.

The first unit iteration exposed two fixture assumptions. The level-one Ranger has 12 max HP, so that case heals 5 to 7. The saved level-two 5/17 case uses seed 5. Seed 42 exercises the final-victory level-up. A later iteration passed 208 tests, including the pinned Node replay, and found the expected save-format assertion in the old-to-new replacement test. The updated assertion checks format 20 and the retained time coverage. Linux verification checkout and iteration logs are in `/home/aiwithapex/projects/tactics-405-proof.NVwBli/`.

[PR #661](https://github.com/luminari-gurus/tactics-guru-v2/pull/661) opened with the `enhancement` label. The focused iteration passed 223 units, both TypeScript scopes, a production bundle and the new desktop Chromium recovery case. Exact-source qualification uses implementation commit `876d55cbd310c3205a8911f58d8ecf83d258c61b`. The [self-hosted PR run](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/46700450972) is bound to that implementation commit.

### Balance check

Paired the same validated, staged floor-one victory in the current local encounter policy with and without recovery on seeds 1, 7 and 64. The level-two Ranger went from 5/17 to 8/17 HP, and party HP went from 36/56 to 41/56. The other scenario used the actual Revive Kit command before the accepted Normal victory. The level-one Mage went from 3/11 to 5/11 HP and party HP went from 21/41 to 26/41.

Guardian roster totals for those three seeds went from 33 to 36, 32 to 34, and 23 to 23 HP. The next Vault rosters for the Mage scenario went from 33 to 35, 41 to 43, and 25 to 26 HP. Individual enemies gained 0–2 HP and their power stayed the same. The rule restores useful HP while leaving those parties 15 HP below full. Keep the proposed quarter. The exact per-enemy comparison is in `balance-876d55cb.jsonl` beside the Linux verification checkout. The first seed choice crossed an XP threshold and exercised the existing full level-up heal. The retained paired runs use Vault-before-Normal for the level-two Ranger to control for that threshold.

### Verification receipts

- Clean implementation source passed all seven stages of `npm run verify:pr` in 83.5 seconds. It ran 1,740 unit cases, both TypeScript scopes, seven leaderboard tests, both build paths and all five core browser journeys with zero retries or skips. The source-bound receipt is `checkout/verification-receipts/pr/1796145155827-1010420/summary.json`.
- Production preview passed 11 selected Chromium and 11 selected WebKit journeys with one worker and zero retries or skips. The new victory witness ran on desktop and emulated native touch in portrait and landscape on both engines. It verified the exact HP notice, refused primary write, retry, Continue, and the next encounter's carried HP. Neighboring cases covered unsaved gameplay, legacy recovery, auto-loot, clip completion and skip, replacement and defeat. Exact discovery and results are `discovery-*-876d55cb.log` and `affected-*-876d55cb.json`.
- Two complete first-floor saved Dungeon journeys passed after starting fresh through the menu. Portrait Chromium used auto-loot and desktop WebKit used manual pickup. Both cleared the floor and exercised stair travel with zero retries or skips. The result files are `full-floor-*-876d55cb.json`.
- `npm run test:records-account` passed all four tests using the HTTPS provider fixture. The browser verified that ranked admission omits the local recovery rule and that a failed ranked admission can start a new recovery-enabled local run.
- Node and the Chromium and WebKit browser owners matched the pinned seed-64 result across a real reload. The pre-feature baseline `7f3af1a2` had the same terminal state hash `sha256:9aa7814711fe11015bcc2d3b4a1a68d7e4601bd8d5ed164d333448955833b459` and the same 11,723-byte checkpoint hash `sha256:cadb817974a95d32276d8bf1e8f0c6286f65e6453f02fc4b0d54e2c8cada8708`. The run cleared one floor and won four battles before defeat at depth two. Logs are `ranked-*-876d55cb.log`.
- Linux qualification used Node 24.15.0 and npm 12.0.2. The lockfile SHA-256 is `e4768389a179a65df5f04502dab87e8875b465b939e55493d5820a7dc99a74ed` and the sorted root distribution manifest SHA-256 is `98bb8ffe003f19698cbb46fa44df7d65d2fc376704edf6434272986e429bb8cc`.
- [Self-hosted attempt 1](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/46700450972/attempts/1) ran 1,737 of 1,740 cases successfully and stopped before browser verification. It recorded 5-second timeouts in the unchanged Caverns sprite/portrait, Goblin sprite/portrait, and proof portrait export assertions. All 11 tests from the three affected files passed in focused runs against both the clean pre-feature baseline and the implementation. The original artifact and local checks are retained in `hosted-46700450972/` and `asset-timeout-*.log`. The same-head failed job was retried on the designated runner.
- [Self-hosted attempt 2](https://github.com/luminari-gurus/tactics-guru-v2/actions/runs/46700450972/attempts/2) passed the entire PR verification job on the same implementation commit in 4 minutes 21 seconds. The subsequent handoff commit changes only this Markdown and the OpenSpec checkboxes. The [PR checks](https://github.com/luminari-gurus/tactics-guru-v2/pull/661/checks) track verification of the final review head.

## Why this issue

The backlog review covered 42 open issues and three open PRs, including unlabeled work. #405 had no assignee, open prerequisite, or overlapping branch or PR. QA ranked recovery second and identified early attrition as a concrete cause of floor-one wipes. [#642](https://github.com/luminari-gurus/tactics-guru-v2/issues/642) can teach this recovery beat, and the change helps address the low-HP follow-up fights in [#313](https://github.com/luminari-gurus/tactics-guru-v2/issues/313) and [#320](https://github.com/luminari-gurus/tactics-guru-v2/issues/320). Those issues retain their own acceptance decisions. The broader [#161](https://github.com/luminari-gurus/tactics-guru-v2/issues/161) foundation already has an owner, [#470](https://github.com/luminari-gurus/tactics-guru-v2/issues/470) has biome generation on main, and the leaderboard pilot has [PR #659](https://github.com/luminari-gurus/tactics-guru-v2/pull/659) in flight. [QA recovery report](https://github.com/luminari-gurus/tactics-guru-v2/issues/405#issuecomment-7278476641)

## Outcome

Each accepted victory in a newly started local Dungeon run restores one quarter of each living hero's missing HP, rounded up, after the existing XP award and level-up healing. A Ranger ending the fight at 5 of 17 HP without a level-up carries 8 HP into the next fight. A full-health or defeated hero receives zero recovery. Show each positive award by hero name in the post-battle Dungeon status. Save the recovered HP with the victory and use those totals when the next battle starts.

New local starts include the explicit local fallback after failed ranked admission and a fresh unsaved local run when storage is unavailable. Previously started local runs and ranked v1 keep their original rules when continued. A ranked run abandoned into local play keeps the rules it started with. Scope follows the issue's post-battle option. Camp placement, automatic revival, tutorial content, and a new ranked ruleset are separate work.

## Implementation and ablation

1. In [the dungeon reducer](../../src/domain/dungeon.ts), apply recovery after existing victory XP and before the loot or legacy reward branch. Return the exact awarded deltas for presentation and keep settled HP in the existing party state. The accepted battle transition already provides atomicity and once-only settlement.
2. In [DungeonSession](../../src/app/DungeonSession.ts) and [the Dungeon application](../../src/app/startDungeonApp.ts), set one versioned recovery field at known fresh local starts. Validate it in the [save envelope](../../src/domain/dungeonSaveEnvelope.ts) and verify the existing [storage adapter](../../src/persistence/dungeonStorage.ts) across primary and backup saves. The saved rule distinguishes local and ranked runs that otherwise use the same encounter policy. Avoid gating on sign-in, replay availability, or transient session flags.
3. Reuse the existing [exploration status](../../src/ui/dungeon.ts) and victory lifecycle for the actual HP gains. Keep the gains visible through the return from battle and immediate auto-loot while preserving the existing save status. Continue shows the restored HP in the existing party view. Update [the Dungeon guide](../dungeon.md) with the cadence, math, item distinction and resume behavior.

One deterministic settlement and one durable rule cover the feature. A camp would add tile placement, another command and separate once-per-floor state. The current victory boundary supplies the requested cadence and carries the result through the existing save and UI. It also lets this change avoid new map art, combat-log entries, RNG draws, and an independent healing ledger.

## Proof

- **Cadence and eligibility.** Extend the [battle](../../tests/unit/dungeonBattle.test.ts) and [dungeon session](../../tests/unit/dungeon.test.ts) tests for a wounded survivor, 1 missing HP, full and zero HP, a level-up, victory in the final slot, no award on defeat, duplicate callbacks and unchanged loot, ownership and RNG. Cover the legacy reward path as a compatibility boundary.
- **Visible and durable.** Extend an existing legal-victory case in [the lifecycle suite](../../tests/dungeon-lifecycle.spec.ts). Finish combat through the HUD, assert the exact HP amount in the live region and saved party, Continue after a reload, and start the next battle with the saved HP. Use desktop input and emulated native touch in Chromium and WebKit. Retain existing loot and cutscene coverage. Verify a refused save and successful retry, primary and backup compatibility, malformed version rejection, and the fresh local, pre-feature and ranked entry cases in focused units and the affected existing lifecycle journeys.
- **Tuning.** Compare the same floor-one victory states before and after the proposed rule. Include the reported 5/17 Ranger and a Mage who has used a Revive Kit. Record surviving-party HP and the next Elite/Vault or Guardian's projected HP and power, since current enemy strength accounts for carried HP. Verify that a badly hurt party still carries meaningful damage forward. Record the actual comparison and use it to review the proposed quarter.
- **Ranked and shared boundaries.** The [pinned ranked replay](../../tests/unit/rankedDungeonReplay.test.ts) and its [browser counterpart](../../tests/tooling/ranked-dungeon-browser.test.mjs) must keep the existing terminal and checkpoint hashes. Run the ordinary PR suite, including both TypeScript scopes and production build, and record the exact source/build and discovered cases per the [verification policy](../verification-policy.md). Use focused autosave, Continue, loot and victory return witnesses, including native touch in portrait and landscape.

~~~sh
npm run test:unit -- tests/unit/dungeonBattle.test.ts tests/unit/dungeon.test.ts tests/unit/dungeonLootSession.test.ts tests/unit/rankedDungeonReplay.test.ts
npm run verify:pr
npx --no-install playwright test -c playwright.regression.config.ts tests/dungeon-lifecycle.spec.ts --list
npx --no-install playwright test -c playwright.exploration.config.ts tests/dungeon-lifecycle.spec.ts --list
RANKED_REPLAY_BROWSER=chromium node --test tests/tooling/ranked-dungeon-browser.test.mjs
RANKED_REPLAY_BROWSER=webkit node --test tests/tooling/ranked-dungeon-browser.test.mjs
git diff --check
~~~

Target one implementation PR for the issue's recovery, visibility/persistence and balance criteria. Use `Closes #405` once those criteria pass. If an implementation increment leaves any criterion outstanding, use `Refs #405` and keep the issue open.

## Estimate and open questions

**3–4 hours of active Codex time** for implementation, tuning, and verification. Self-hosted browser queue time is additional.

No blocker for the proposed scope. The 25% value is the starting balance choice to validate against the early-floor comparison. Adoption in a future versioned ranked ruleset remains a product question for that rollout.
