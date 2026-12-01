# Issue #405 — Recovery after dungeon victories

[GitHub issue #405](https://github.com/luminari-gurus/tactics-guru-v2/issues/405) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/405#issuecomment-7318199502) · [Development branch](https://github.com/luminari-gurus/tactics-guru-v2/tree/work/issue-405-dungeon-recovery) · [OpenSpec change](../../openspec/changes/issue-405-dungeon-recovery/proposal.md)

Assignee `moshehbenavraham` · planning base `f41cbfd251ba9784eb291d49465a9ea996cc1688` · December 1, 2026

[Previous handoff for #640](issue-640-encounter-confirmation-plan.md)

## Implementation handoff

Implementation was authorized December 1, 2026. Work continues on the linked branch from the recorded planning base. The victory reducer now returns the actual per-hero awards and commits recovered HP with the existing XP and loot settlement. Fresh local creation carries one recovery marker in save format 20. Ranked v1 and historical saves follow their original settlement. The Dungeon status retains the award through save feedback and loot pickup.

The first unit iteration exposed two fixture assumptions. The level-one Ranger has 12 max HP, so that case heals 5 to 7. The saved level-two 5/17 case uses seed 5. Seed 42 exercises the final-victory level-up. A later iteration passed 208 tests, including the pinned Node replay, and found the expected save-format assertion in the old-to-new replacement test. The updated assertion checks format 20 and the retained time coverage. Linux verification checkout and iteration logs are in `/home/aiwithapex/projects/tactics-405-proof.NVwBli/`.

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
