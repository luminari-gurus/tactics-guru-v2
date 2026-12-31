# Announce newly earned feat picks and show confirmed choices

[Issue #736](https://github.com/luminari-gurus/tactics-guru-v2/issues/736) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/736#issuecomment-8267154739) · [Planning base](https://github.com/luminari-gurus/tactics-guru-v2/commit/370eea1def8c89f5c9cd3ab1228218e8f7b51a2c)

## Outcome

After a victory earns one or more usable picks, announce **“Feat picks available”** once. Show pending counts on Party and eligible heroes until spent. The player can defer, collect rewards, leave or fight again. Reload restores counts and learned effects silently. Confirmation is the only action that spends a pick.

The [existing picker](../../src/ui/featPicker.ts) already handles comparison, confirmation and focus. The [local Party host](../../src/app/localDungeonFeatPartyView.ts) refreshes after `encounter.finish` but has no earned-pick message. The [ordinary Dungeon session](../../src/app/DungeonSession.ts#L734) constructs victory feedback before the follow-up save, and `onVictory` is tied to automatic collection. Neither proves that a new feat is available.

## Files and implementation

1. **Start in the gated Party host.** Capture the eligible counts for each hero at the reviewed resting checkpoint before preview, while `offers()` still returns a projection. After a committed victory, reread the matching run and expected next checkpoint through the [encounter writer](../../src/persistence/localDungeonFeatEncounter.ts). Use the same qualified offers as [the launcher](../../src/ui/featPickerEntry.ts). If any hero gained a spendable pick, publish one message in the existing polite [Dungeon status](../../src/ui/dungeon.ts#L115) when Party returns. A pending older pick must not hide a second earned tier.
2. Keep the notice local to that transition. A repaint, remount, save retry, refresh, rejected result, stale tab, unrelated revision, unresolved write or disposed host cannot trigger it. Preserve progression, recovery and save warnings. Never open the picker automatically. A successful learning message still requires [confirmed persistence](../../src/ui/featPickerState.ts).
3. **Check learned effects separately.** Compare the [selected combat projection](../../src/domain/classFeatBattle.ts) with sheet and battle controls for each qualified pair. Fill only demonstrated gaps. Show passive triggers and limits on the sheet, including replacements such as Far Shot extending High Shot. Never offer a passive as a command. Check that a selected active such as Pinning Shot appears with its legal targets and costs while the unchosen alternative stays absent. Recheck this mapping as later tiers qualify.
4. **Integrate after [#726](https://github.com/luminari-gurus/tactics-guru-v2/issues/726) and the [#721 rollout gates](issue-721-class-feats-plan.md).** Supply the authorized local port in [Dungeon startup](../../src/app/startDungeonApp.ts) without changing the ranked port. Wire [short-run startup](../../src/app/startRunApp.ts) separately through [accepted results](../../src/app/RunItemSession.ts) and [reward or preparation UI](../../src/ui/runItems.ts). Keep the second reward and pre-third-encounter entry points. Require matching mode, run, seed where applicable, revision and phase. Keep active combat, completed runs, standalone and legacy play free of learning controls.

## Non-goals and ablation

Reuse the existing dialog, counts and trusted offer projection. A saved “notice seen” flag, XP threshold in the UI, new event bus or picker per class would duplicate state. No changes to XP, save formats, effect mechanics, rollout flags or ranked eligibility.

## Proof

```sh
npm run test:unit -- tests/unit/localDungeonFeatParty.test.ts tests/unit/featPickerEntry.test.ts tests/unit/featPickerDialog.test.ts tests/unit/featPicker.test.ts tests/unit/shortRunFeatEntry.test.ts tests/unit/classFeatBattle.test.ts
```

- Extend [the Party test](../../tests/unit/localDungeonFeatParty.test.ts#L105). The Elite win leaves the group at 55 XP and the Normal win brings all three heroes to 85 XP with three picks on the planning base. Assert zero messages below the first threshold, one for simultaneous awards, none on refresh or reload and one more when a deferred hero earns another tier. Cover an unsupported pair, an uncertain save, stale completion and a replacement view. Preserve rewards, one confirmed write, Not now, Escape, retry, focus return and exact counts.
- Repeat the [shared earned-choice journey](../qa/issue-736-local-feat-picker-browser.md) with fresh evidence. Its original temporary host was removed. Use the real gated view, keyboard and narrow portrait and landscape touch on Chromium and WebKit. Check radio navigation, wrapping, reachable 44 px targets, confirmation, reload, selected effects and a legal follow-up HUD encounter. Separate the original Party-only evidence from battle proof.
- Follow the [verification policy](../verification-policy.md) for affected UI, saves and combat, both TypeScript scopes, build and core journeys. Require current-head PR verification, independent review and the [risk gate](../pr-risk-gate.md). Use `Refs #736` and `Refs #721` until all entry points and qualified tiers are verified.
