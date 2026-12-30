# Issue #892 — Keep rare gear between runs

[Issue #892](https://github.com/luminari-gurus/tactics-guru-v2/issues/892) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/892#issuecomment-8232166522) · [Receipt rules](../crafting-pickup-receipts.md) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `114a063d` · Development branch: `work/issue-892-kept-gear-stash`

Status: planned, not implemented. The first PR renames this file to `issue-892-kept-gear-stash-plan.md`.

**Crafting is listed as paused** in the 29 December checkpoint on #721. PRs 1 and 2 change nothing for players. **PR 3 turns the stash on and must wait until the pause is confirmed lifted.**

**Depends on #890, PRs 1 and 2** (branch `work/issue-890-player-gathering`), for closing a dungeon and for storing crafting rules in current dungeon saves.

## Outcome

Rare, Epic and Legendary gear survives the end of a local dungeon in an account stash. A later dungeon can borrow it, within the usual limit of six items. No crash, retry or old tab can lose a piece or produce a second one.

## Non-goals

- New sources of Rare+ gear. Found gear stays Common, so until #893 adds crafting only test fixtures have any.
- Equipping borrowed gear automatically.
- Signed-in and ranked stashes. #899 owns those.
- Consumables, which always end with the run.

## What the code allows today

- `src/content/gearRarity.ts` has the five tiers and `keepsAcrossRuns`. Owned equipment can carry a rarity.
- A dungeon can track rarity (`gearRarity`), but `encodeDungeonWithState` refuses to save one, and the reader accepts only Common gear with a reward, loot or cache ID.
- The stash itself is a test fixture, `tests/helpers/accountGearStashFixture.ts`. It can deposit but cannot lend, and keeps every deposit record forever.
- A run can end in three ways: End Run, defeat, and New Game replacing it. `endRun` runs synchronously, while account writes are asynchronous.
- End Run already solves a similar problem for run history. Its permanent marker carries the run record until history has stored it.

## Design

### 1. A run leaves its gear in the closed key

#890 adds a permanent "account closed" key for each finished dungeon. Here that key also lists the Rare+ gear the party held.

It is written just before the write that ends the run: the End Run marker, the defeat save, or the replacement save. By then every check that could refuse the ending has passed. One key write both closes the dungeon and records its gear, so there is no gap between the two and `endRun` stays synchronous.

If the final write then fails, the dungeon can still be played, but it can no longer add to the account. Its gear is already safe.

### 2. The account collects it

When an account is available (on load, and after a run ends), for each closed key with gear:

1. In one account write, add the gear to the stash and note the dungeon's ID.
2. Clear the gear from the key.
3. On a later write, forget the ID once its key is clear.

A retry after step 1 sees the ID and adds nothing. If the account cannot be written, for any reason including size, the gear waits in the key.

### 3. Borrowing

Each stash item has a short ID that is never reused, and is either at home or lent to one dungeon.

1. The account marks the item as lent to this dungeon.
2. The dungeon save gains it as `stash:<id>`, with its rarity.

After a crash between these steps, the item is still lent to this dungeon and can be taken again.

**When the dungeon closes, everything lent to it is home again.** The run cannot lose borrowed gear, so discarding it is shown as "Return to stash". Only gear that did not come from the stash is deposited, so nothing is counted twice, and a hand-edited save cannot invent a stash item.

### 4. Saves

- Format 24 accepts `gearRarity` beside the local rules, in the way #890 adds materials. Existing saves keep their exact identity.
- The reader accepts `stash:<id>` only in a dungeon that tracks rarity, and only for Rare or better. Reward, loot and cache gear must still be Common.
- The account takes the next free format. Its size limit rises to the fixture's 400,000 characters. The game sets no stash limit.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Gear carried by the closed key | Keep | One write closes the run and saves the gear |
| Deposit before ending the run (the earlier plan on this issue) | Drop | It makes End Run asynchronous, and a crash in between leaves a live run whose gear is already deposited |
| Permanent deposit records | Simplify | An ID is kept only until its key is clear |
| Borrowed gear always comes home | Keep | Removes the need to tell a crash from a discard |
| Stash-full handling | Drop | Decided on the issue: the stash is unbounded |
| Sorting, filters, a stash screen | Drop | A short list in the existing inventory view is enough until there is gear to sort |
| The fixture stash | Drop in PR 1 | Real code and tests replace it |

## Incremental PRs

### PR 1 — Stash and delivery (`Refs #892`)

- `src/domain/accountInventory.ts`, `src/persistence/accountStorage.ts`: stash items, lending, and delivery.
- `src/persistence/dungeonStorage.ts`: write the gear list at the three endings.
- `docs/crafting-pickup-receipts.md`: replace the section on the disposable stash.

```bash
npx vitest run tests/unit/accountGearStash.test.ts tests/unit/accountInventory.test.ts tests/unit/accountStorage.test.ts tests/unit/accountPickupReceipts.test.ts tests/unit/dungeonMaterialPickup.test.ts && npm run typecheck
```

### PR 2 — Rarity in saves, and borrowing

- `src/domain/dungeon.ts`, `src/domain/dungeonSaveEnvelope.ts`: save and read rarity and stash items.
- `src/app/DungeonSession.ts`: borrow, using the same lock order as material pickup.

```bash
npx vitest run tests/unit/dungeon.test.ts tests/unit/dungeonLoot.test.ts tests/unit/accountGearStash.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonReplayV2.test.ts tests/unit/rankedDungeonV3.test.ts && npm run typecheck
```

### PR 3 — Show it and turn it on (`Closes #892`, after the pause is lifted)

- `src/ui/dungeon.ts`: rarity on gear, "Take from stash" with the reason when six items are held, and "Return to stash".
- `freshLocalDungeon` tracks rarity for signed-out players. The stash section stays hidden while the stash is empty.
- One browser journey with a stash seeded in storage: borrow, reload, end the run, and borrow again in a new dungeon.

```bash
npm run build && npm run test:regression -- tests/dungeon-loot.spec.ts tests/dungeon-end-run.spec.ts
```

## Proof

| Criterion | Evidence |
| --- | --- |
| Explicit rarity; unknown tiers rejected | PR 2 reader tests |
| Rare+ reaches a new dungeon; Common does not | PR 1 and 2, through each of the three endings |
| Consumables never reach the account | PR 1 ends a run holding both |
| Refusals are explicit and nothing is deleted | PR 2 borrows with six items held; PR 1 makes the account write fail and delivers later |
| Never lost or duplicated | PR 1 and 2 interrupt after every write, then retry from the same tab, an old tab and the backup slot |
| Old saves load; ranked v1 and v2 unchanged | Existing save and replay tests, unedited |
| Testing routes never touch the stash | PR 3 browser check of the account keys |
| Ranked stash captured for replay | Moves to #899, which owns the signed-in stash. PR 3 records this on both issues before closing |

## Decisions for the owner

1. **Is crafting still paused,** and does that cover PRs 1 and 2?
2. **When can gear be borrowed?** The plan allows it whenever the party is exploring. The stricter choice is only before the first step.
3. **Discarding borrowed gear** returns it to the stash. The alternative is to destroy it, as with other gear.
