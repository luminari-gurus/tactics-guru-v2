# Issue #758 — Explain Revive Kit healing in Dungeon

[Issue #758](https://github.com/luminari-gurus/tactics-guru-v2/issues/758) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/758#issuecomment-7585238686) · [Related playtest umbrella #308](https://github.com/luminari-gurus/tactics-guru-v2/issues/308) · [Previous handoff (#407)](issue-407-dungeon-generator-plan.md)

Assignee: `moshehbenavraham` · Planning base: `07f1c0140a25400c6eac5541167600776f6ec786` · Development branch: `work/issue-758-dungeon-revive-kit-copy`

## Outcome

Players see what a Revive Kit does in **Owned items** whether or not a hero is fallen, and in the legacy **Saved reward choice** before claiming. The use confirmation still previews the exact resulting HP before any kit is consumed.

## Implementation

1. Move the existing definition-driven formatter from [`src/ui/runItems.ts`](../../src/ui/runItems.ts) to a small dependency-free UI module (e.g. `src/ui/itemEffectText.ts`) and use it from both renderers. Preserve all current short-run wording. The Revive Kit description reads “Revive a fallen hero at 35% HP (rounded down, minimum 1),” with the percentage taken from [the item definition](../../src/content/items.ts), not copied into Dungeon.
2. In [`src/ui/dungeon.ts`](../../src/ui/dungeon.ts), display the Revive Kit description in its owned item row, independent of target eligibility, and next to its legacy claim control. Make the latter discoverable before pressing Claim; retain existing button names, target gating, focus behavior and commands. Leave other Dungeon item descriptions alone. Keep the exact-HP preview sourced from [`preparationItemTarget`](../../src/domain/items.ts); no new calculation.
3. Extend the existing revival journey in [`tests/dungeon.spec.ts`](../../tests/dungeon.spec.ts): confirm the legacy reward describes the kit before claim, the owned item describes it with a fallen Mage, and the use dialog still shows `3/11 HP`. Cancel once and verify the hero and kit are unchanged; then confirm and retain the existing save/reload proof. Add a focused all-standing owned-kit case using the existing helper to open a valid saved Dungeon state earned through domain commands. Assert the copy is visible and **Use Revive Kit** remains disabled. Use the existing desktop Chromium and portrait WebKit tag for both cases. Run the existing short-run item/reward coverage if inspection or the diff shows any changed presentation there.

## Ablation

Keep one formatter because two live renderers need the same item-defined wording; keep the two Dungeon assertions because neither state proves the other. Reuse the existing confirmation and save journey rather than adding a separate end-to-end suite or test framework. No combat tuning, persistence changes, changes to reward eligibility, ground-loot copy, tooltips, broad UI refactor, or work on the rest of #308.

## Proof and estimate

Run `npm run verify:pr` for the required aggregate. Select the two Revive Kit cases with `-g "Revive Kit"`: desktop Chromium uses `playwright.regression.config.ts --project=desktop`; portrait WebKit uses `playwright.exploration.config.ts --project=portrait-webkit`. The regression config does not itself define WebKit projects.

Implemented in `7c0830bc` under [the OpenSpec change](../../openspec/changes/issue-758-dungeon-revive-kit-copy/proposal.md). A legal domain replay identified seed 5 for the all-standing owned-kit scenario; seed 13 remains the legacy reward/fallen Mage witness. No domain, balance, persistence, or unrelated item copy changed.

- `npm run verify:pr` passed all seven stages in 252.5s on the implementation revision (2,030 unit tests, five core browser journeys). The source-bound receipt is under `verification-receipts/pr/1796905811379-1254238/`.
- The focused desktop Chromium regression and portrait WebKit exploration runs passed both Revive Kit cases each, with zero retries or skips. Visually checked trace captures for the legacy reward and the owned rows on both viewports. Played on emulated profiles, not physical devices.
- A first build and focused launch could not start Vite under Linux Git because the Windows worktree pointer uses an absolute drive-letter path. The successful checks use Windows Git from WSL for commit identity. Vite's existing native-config warning is tracked separately in #725.
- No implementation work remains in #758. The branch is for one review PR against main; do not close umbrella issue #308, merge, or create a release tag as part of this handoff. OpenSpec can be archived through the repository's normal workflow after integration.

Estimated agent implementation and focused verification: **45–75 minutes**, assuming dependencies and both browsers are installed. CI queue time is separate. **Open questions:** None.
