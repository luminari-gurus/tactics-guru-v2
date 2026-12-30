# Issue #1042 — One equipment claim per legacy Dungeon reward

[Issue #1042](https://github.com/luminari-gurus/tactics-guru-v2/issues/1042) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/1042#issuecomment-8232151043) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `114a063d` · Development branch: `work/issue-1042-legacy-reward-pair`

Status: planned, not implemented. The implementation PR renames this file to `issue-1042-legacy-reward-pair-plan.md`.

## Outcome

A Dungeon save that owns both equipment options from one legacy reward is rejected as `invalidOwnership`. Every save the game could have written still loads.

## Non-goals

- Repairing a malformed save by removing one of the items.
- Save formats, identities, or how rewards are offered and claimed.
- An equipment and consumable pair from one reward. Consumables are stored as counts with no reward ID, so ownership has no record of where one came from.
- Checking that a legacy item matches its seeded offer. The issue does not ask for it.

## Cause

In `src/domain/dungeon.ts`, `readDungeonValue` passes `readItemOwnership` a callback that checks one equipment ID at a time. For `…:floor:F:reward:R:option:O` it checks that the reward is finished and left no ground item. `readItemOwnership` rejects an identical ID, but `option:0` and `option:1` are different IDs, so both pass.

Short runs already prevent this. `validShortRunEquipment` in `src/domain/items.ts` keeps a set of claimed reward indexes.

## Change

`readDungeonValue` already loops over the owned equipment straight after that call. In that loop, keep a set of reward prefixes (the ID without `:option:O`) for `:option:` items, and return `fail('invalidOwnership')` when a prefix repeats.

`encodeDungeon` and `decodeDungeon` both read through `readDungeon`, so they are covered by the same check.

Only `:option:` IDs are counted. Ground loot (`:loot`) and cache items (`:cache:`) keep their own checks, and ranked dungeons use ground loot.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| A set inside the existing loop | Keep | A few lines, and the same rule short runs use |
| Track claims inside the callback | Drop | It answers "is this ID valid?"; hidden state would make it depend on call order |
| Share a helper with `validShortRunEquipment` | Drop | The ID shapes and surrounding checks differ, and only the set is common |
| New failure reason | Drop | `invalidOwnership` already describes it |
| Automatic repair | Drop | No such save has been seen from normal play, and choosing which item to delete is a guess |

## Work: one PR, `Closes #1042`

- `src/domain/dungeon.ts`: the check.
- `tests/unit/dungeon.test.ts`: one regression test, using the steps from the issue (`freshDungeon('legacy', 28)`, win encounter 0, claim the Aiming Charm).

```bash
npx vitest run tests/unit/dungeon.test.ts tests/unit/dungeonLoot.test.ts tests/unit/dungeonAutoCollect.test.ts tests/unit/dungeonBlessings.test.ts tests/unit/rankedDungeonReplay.test.ts && npm run typecheck
```

No browser run is needed: this changes a save reader and nothing a player sees.

## Proof

| Requirement | Evidence |
| --- | --- |
| Each single choice stays valid | Option 0 alone and option 1 alone read, encode and decode to the same state |
| The pair is rejected | `readDungeon` and `encodeDungeon` refuse it. For `decodeDungeon`, the test builds the signed text itself, because `encodeDungeon` will no longer produce it |
| Different rewards may each give an item | Existing tests own one legacy charm from each of six rewards |
| Pending offers, ground loot and ranked unchanged | Existing tests pass unedited |

Run the new test before the fix and confirm that the pair is accepted, so the test is known to catch the bug.
