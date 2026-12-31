# Keep desktop keyboard coverage when checking map shortcuts

[Issue #1154](https://github.com/luminari-gurus/tactics-guru-v2/issues/1154) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/1154#issuecomment-8267152421) · [Planning base](https://github.com/luminari-gurus/tactics-guru-v2/commit/370eea1def8c89f5c9cd3ab1228218e8f7b51a2c)

## Outcome

The selection suite should fail if either map keyboard case disappears, moves to a touch device or runs twice. It should also catch lost horizon or rail coverage. Browser discovery must stay identical.

On `370eea1d` with Node 24.22.3 and Playwright 1.64.1 on Windows, the paired command below passed discovery and failed the keyboard assertion at line 221. Both engines list 14 desktop cases with `@desktop-keyboard`. Only two belong to the map. This is a reproducible tooling failure with a one-file repair.

## Files and implementation

Edit [the existing assertion](../../tests/tooling/verification-selection.test.mjs#L217). Leave the [selection reporter](../../scripts/verification-selection.mjs), [Chromium filters](../../playwright.regression.config.ts) and [WebKit filters](../../playwright.exploration.config.ts) intact.

1. Keep the loop over `chromium` / `desktop` and `webkit-exploration` / `desktop-webkit`. From each discovery, require every tagged row to use its desktop project.
2. Match the two exact [map titles](../../tests/dungeon-exploration.spec.ts#L483) by file and title. Compare their actual project, title and tag to the expected pairs. Retain multiplicity so an extra occurrence or an untagged copy fails. Keep the separate map-edge touch-target assertion against every project.
3. Check the eleven distinct [regional horizon cases](../../tests/dungeon.spec.ts#L55) and the single [high-contrast rail case](../../tests/dungeon.spec.ts#L697) in their own file on each desktop. Require the tag, the same region names on both engines and no duplicates. WebKit discovers the rail case but its body skips forced colors outside Chromium. Report that existing runtime limitation separately.

## Non-goals and ablation

Drop the assumption that the entire tag belongs to the map. A global count of 14 would still let one title replace another. Reuse the discovered rows and existing assertions. No new tag, selection rule, browser test, skip, dependency or production edit is needed.

## Proof

Run from the repository root on the base and candidate. The first test populates the shared discovery used by the second.

```sh
node --test --test-name-pattern='real discoveries preserve|keyboard focus and shortcuts' tests/tooling/verification-selection.test.mjs
node --test tests/tooling/verification-selection.test.mjs
```

- Require the full file green. Temporarily remove, duplicate and move a map row in memory to confirm the repaired assertion catches all three mistakes. Check a missing region and a mobile rail row the same way.
- Use `discoverSelection` from the existing reporter and compare sorted project, test ID, title, tags and effective profiles before and after under the same lockfile and runtime. Use `playwright.regression.config.ts` (359 cases at planning), `playwright.exploration.config.ts` (265), `playwright.pr.config.ts` (5), `playwright.extended.config.ts` (18) and `playwright.extended-webkit.config.ts` (18). Counts alone cannot establish parity.
- On the qualified runner verify the affected cases on both engines per [verification policy](../verification-policy.md). Record the unchanged WebKit skip. Preserve the original failure with both SHAs and discovery results. Require current-head PR verification, independent review and the [risk gate](../pr-risk-gate.md) before closing #1154.
