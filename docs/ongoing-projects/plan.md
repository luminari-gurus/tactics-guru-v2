# Issue #640 — Label and confirm dungeon encounters

[GitHub issue #640](https://github.com/luminari-gurus/tactics-guru-v2/issues/640) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/640#issuecomment-7283457695) · [Development branch](https://github.com/luminari-gurus/tactics-guru-v2/tree/work/issue-640-encounter-confirmation)

Assignee `moshehbenavraham` · planning base `e05a7e41f00fafcacaf1d0b630a59facbec39460` · November 30, 2026

[Previous handoff for #179](issue-179-combat-log-export-plan.md) · [OpenSpec change](../../openspec/changes/issue-640-encounter-confirmation/proposal.md)

## Implementation status

Implementation authorized December 1, 2026. The original plan branch is checked out in the dedicated local worktree. Current main `9495d0d957147e923ed1762bee19645d63f749d1` was merged before editing because the ranked dungeon work now records accepted movement in the same session path. The OpenSpec delta passed strict validation. Confirmation stays before dispatch and uses the existing command, so accepted ranked movement keeps its form.

The label and entry use the same live-contact lookup, including the automatic loot guard. The modal captures the rendered spatial revision and serializes map input through confirmation and publication. The browser traversal helper confirms a contact only when the next step targets a known live slot. Focused iteration passed 36 unit tests, including the pinned ranked replay and a competing pursuer case, plus both TypeScript scopes. [PR #660](https://github.com/luminari-gurus/tactics-guru-v2/pull/660) is open with the enhancement label and is draft while production browser verification runs. The proof checkout is `/home/aiwithapex/projects/tactics-640-verification.IF0ZZU/checkout` with Linux Node and both emulated engines.

The first focused browser run at `d131964c` passed five neighboring cases per engine and reached the new scenario’s final assertion on all six profiles. It then failed because the fixture began with an enemy turn, advancing the revision before the test could compare the exact entry revision. The updated fixture selects a legal encounter with a player activation first. The exact revision, cancel/save refusal, roster and movement assertions remain in place. The original traces are retained under `browser-d131964c/` beside the proof checkout.

## Outcome

When an uncleared encounter is cardinally adjacent, the player can see its direction, kind and a short name. Trying to step onto that marker by keyboard, tile click or tap, or the direction controls opens a Confirm / Cancel dialog for that encounter. Cancel or Escape returns to exploration at the same tile. Confirm starts that exact encounter once and retains the original party tile. Ordinary movement, cleared markers, loot, stairs, legacy occupied-cell entry and active-battle Continue retain their established behavior.

The backlog review covered all 46 open issues and five open PRs returned at the inventory check. #640 was the top gameplay item in the issue's QA review. It has no open prerequisite, assignee or overlapping branch or PR at the time of selection. The leaderboard storage work in [#645](https://github.com/luminari-gurus/tactics-guru-v2/issues/645) has downstream impact and still needs staging and stack decisions. [#175](https://github.com/luminari-gurus/tactics-guru-v2/issues/175) and [#261](https://github.com/luminari-gurus/tactics-guru-v2/issues/261) benefit from consistent marker identity, and [#642](https://github.com/luminari-gurus/tactics-guru-v2/issues/642) proposes teaching labeled encounters.

## Current behavior

[The dungeon reducer](../../src/domain/dungeon.ts) already enters a live encounter on the destination before it applies exploration movement, pickup, stair travel or the roaming-enemy tick. It records the origin, actual contact cell and slot. Ordinary approach steps already hold and reserve live encounters in cardinal range. Enemy 2 can chase into the previous player cell on an ordinary step. Direct contact bypasses that tick. The UI currently enters the fight without a prompt. The historical wrong-fight report has no current reproduction, so add a competing-marker regression against the existing contact order and preserve the pursuit rules.

## Implementation

1. **Use the selected encounter for both the label and entry.** Factor the existing uncleared-slot lookup into a small pure lookup in [the dungeon domain](../../src/domain/dungeon.ts) and reuse it in step admission, battle entry and the [dungeon map](../../src/ui/dungeonMap.ts). Retain the existing legality checks and failure reasons. On the ready map, give currently visible live markers compact kind glyphs and show a visible, accessible adjacent list with direction, kind and a short name from the selected roster. Use the existing enemy display names and stable slot or direction context when names repeat. Display the current `boss` kind as Guardian, consistent with the battle heading. Keep remembered and cleared marker behavior, terrain visibility, and loot/stair precedence. Use the same kind and name in the dialog. Leave the existing battle-heading wording in place.
2. **Review before dispatch.** At the shared exploration input boundary in [the dungeon application](../../src/app/startDungeonApp.ts), use the map's rendered state to capture the existing dungeon ID, depth, revision and requested destination for the slot being shown. Open the existing [native choice dialog](../../src/ui/dialogs.ts) with the encounter label, Confirm, Cancel and Escape. Keep focus return to the initiating control or the exploration map. Opening or canceling submits zero gameplay commands. Block conflicting input while the dialog owns focus. Submit the captured command once via [DungeonSession](../../src/app/DungeonSession.ts) after Confirm, and block a second map action while it is pending. Retain session revision checks and the existing save publication boundary. If the dungeon changed or saving is refused, keep the existing refusal/recovery path and require a fresh input. Start the scene only after the session accepts the command and reaches battle. Reuse the dialog's existing cancellation and automatic-loot eligibility gates so a delayed step cannot race the prompt.
3. **Keep one contact transition.** The captured destination and revision preserve the same selected slot through the step. Keep the reducer's contact-before-roaming order, existing save and replay command shapes, and the explicit Enter encounter button for legacy occupied-cell saves. Continue restores an accepted battle without reopening the prompt. Use the same input path on the persisted Dungeon entry and the transient test entry. Update the exploration help in [the dungeon UI](../../src/ui/dungeon.ts) and [dungeon guide](../dungeon.md).

## Ablation

Use the existing dialog, spatial command, save lock and encounter admission. The prompt lives in the application and the marker's identity comes from the current floor selection. This removes the need for an extra command type, a reservation or timer for the prompt, a serialized pending encounter, or another encounter catalog. Keep the marker presentation and the one confirmed dispatch together because either alone leaves the player without an informed choice. Scope excludes fog redesign, scouting and traps, tutorial content, new combat rules, and a new Boss tier.

## Proof

- **Identity and legality.** Extend [encounter-entry units](../../tests/unit/dungeonEncounterEntry.test.ts) with a legal competing-roamer fixture. Check the chosen slot, saved origin and contact, and unchanged movement tick and RNG, including a stale revision refusal. Keep existing moving-marker, save refusal and restored entry checks. Update [marker coverage](../../tests/unit/dungeonCellMarker.test.ts) for Normal, Elite, Vault and Guardian and its existing stair, clear and loot precedence. Keep the [ranked replay witness](../../tests/unit/rankedDungeonReplay.test.ts) unchanged and verify its existing result.
- **Cancel and confirm.** Extend the existing [guardian approach and resume journey](../../tests/dungeon-exploration.spec.ts). Assert that the adjacent list and prompt describe the same slot even when other live markers are nearby. Verify keyboard Cancel and Escape with restored focus, pointer input and native touch, including portrait and landscape via the existing Chromium and WebKit configs. Compare accepted progress before and after cancellation, including movement, encounter state, RNG and save revision. The existing playtime checkpoint may record elapsed active time independently. Confirm once, check the accepted origin, contact and slot, and reload into that battle without a second prompt. Verify a refused or stale confirmation does not start another fight.
- **Existing consumers.** Update the shared [browser traversal helper](../../tests/helpers/dungeonTraversal.ts) to confirm only when its next step is a live encounter and assert the intended contact. Check direct movement cases in Dungeon exploration, lifecycle and loot, including a live marker over loot. Review helper consumers in Dungeon, Dungeon loot, extended Dungeon, Dungeon smoke and public-asset base-path coverage. Run discovery and the affected legal saved, unsaved, resume, first-floor and root/prefix smokes using existing configs. Retain an ordinary movement and maximum-floor responsiveness witness for the map label work. Preserve current profile selections and coverage assertions. Apply [verification policy](../verification-policy.md), including an ordinary PR run and source/build-bound results. Playwright emulation covers the device requirement.

~~~sh
npm run test:unit -- tests/unit/dungeonEncounterEntry.test.ts tests/unit/dungeonCellMarker.test.ts tests/unit/rankedDungeonReplay.test.ts
npm run verify:pr
npx --no-install playwright test -c playwright.regression.config.ts tests/dungeon-exploration.spec.ts --list
npx --no-install playwright test -c playwright.exploration.config.ts tests/dungeon-exploration.spec.ts --list
git diff --check
~~~

Deliver in one focused PR. Use `Closes #640` after the acceptance checks pass.

## Estimate and open questions

Codex implementation and verification should take **2–3 hours** of active work, assuming dependencies and usable browser capacity are available. Runner queue time is additional.

No blocking product questions. The plan uses **Guardian** for the current boss slot and labels the encounter using an enemy already present in its selected roster. The slot-versus-roamer regression will establish what current code does in a deliberately competitive setup.
