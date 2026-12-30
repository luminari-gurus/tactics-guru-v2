# Issue #892 — Keep rare gear between runs

[Issue #892](https://github.com/luminari-gurus/tactics-guru-v2/issues/892) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/892#issuecomment-8232166522) · [Receipt rules](../crafting-pickup-receipts.md) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `114a063d` · Development branch: `work/issue-892-kept-gear-stash`

Status: both PRs are implemented. PR 2 is ready for review and waits for the first decision below.

**Crafting is listed as paused** in the 29 December checkpoint on #721. PR 1 changes nothing for players. **PR 2 turns the stash on and must wait until the pause is confirmed lifted.**

**Depends on all of #890**, and is stacked on its last branch, `work/issue-890-4-turn-on`.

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

Whenever the stash is read, for each closed key with gear:

1. In one account write, add the gear to the stash.
2. Clear the gear from the key.

A piece keeps the instance ID it was made with, so a repeat after step 1 adds nothing. If the account cannot be written, for any reason including size, the gear waits in the key.

### 3. Borrowing

The stash always lists everything the player owns. Taking a piece changes only the dungeon save, which gains the same instance ID and rarity. There is no account write, so there is nothing for a crash to split.

- A dungeon cannot hold one ID twice, so it cannot take a piece twice.
- The run cannot lose borrowed gear, so discarding it is shown as "Return to stash". It cannot be traded for a blessing, because the trade would be free.
- At the end of a run, only gear made in that dungeon is delivered. Its ID starts with the dungeon's ID.

### 4. Saves

- Format 24 accepts `gearRarity` beside the local rules, in the way #890 adds materials. Existing saves keep their exact identity.
- The reader accepts gear with another dungeon's ID only in a dungeon that tracks rarity, and only for Rare or better. Reward, loot and cache gear must still be Common.
- The account uses format 4 once it holds gear, and format 3 until then. Its size limit rises to 400,000 characters, which holds over 2,000 pieces. The game sets no stash limit.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Gear carried by the closed key | Keep | One write closes the run and saves the gear |
| Deposit before ending the run (the earlier plan on this issue) | Drop | It makes End Run asynchronous, and a crash in between leaves a live run whose gear is already deposited |
| Deposit records | Drop | A piece's own ID already shows whether the stash has it |
| Lending records and new stash IDs | Drop | Nothing needs them: the stash never gives a piece away, so a dungeon cannot lose it |
| Stash-full handling | Drop | Decided on the issue: the stash is unbounded |
| Sorting, filters, a stash screen | Drop | A short list in the existing inventory view is enough until there is gear to sort |
| The fixture stash | Drop in PR 1 | Real code and tests replace it |

## Incremental PRs

### PR 1 — Stash, delivery, saves and borrowing (`Refs #892`)

- `src/domain/keptGear.ts`, `src/domain/accountInventory.ts`, `src/persistence/dungeonEndReceipt.ts`, `src/persistence/dungeonStorage.ts`: the stash, and delivery at every ending.
- `src/domain/dungeon.ts`, `src/domain/dungeonSaveEnvelope.ts`: save and read rarity and stash gear, and take a piece.

```bash
npx vitest run tests/unit/keptGear.test.ts tests/unit/dungeonGearRarity.test.ts tests/unit/accountInventory.test.ts && npm run typecheck
```

### PR 2 — Show it and turn it on (`Closes #892`, after the pause is lifted)

- `src/ui/dungeon.ts`: rarity on gear, "Take from stash" with the reason when six items are held, and "Return to stash".
- New local dungeons track rarity for signed-out players. The stash stays hidden while it is empty.
- One browser journey with a stash seeded in storage: take, reload, end the run, and take the same piece in a new dungeon.

```bash
npm run build && npm run test:regression -- tests/dungeon-loot.spec.ts tests/dungeon-end-run.spec.ts
```

## Proof

| Criterion | Evidence |
| --- | --- |
| Explicit rarity; unknown tiers rejected | PR 1 reader tests |
| Rare+ reaches a new dungeon; Common does not | PR 1, through End Run, defeat, New Game and both other ways a save is replaced |
| Consumables never reach the account | PR 1 ends a run holding both |
| Refusals are explicit and nothing is deleted | PR 1 takes a seventh item, makes the account write fail and delivers later, and refuses an ending whose gear cannot be kept |
| Never lost or duplicated | PR 1 repeats the delivery after a crash between its two writes |
| Old saves load; ranked v1 and v2 unchanged | Existing save and replay tests, unedited |
| Testing routes never touch the stash | PR 2 browser check of the account keys |
| Ranked stash captured for replay | Moves to #899, which owns the signed-in stash. PR 2 records this on both issues before closing |

## Decisions for the owner

1. **Is crafting still paused,** and does that cover PR 1?
2. **When can gear be borrowed?** The plan allows it whenever the party is exploring. The stricter choice is only before the first step.
3. **Discarding borrowed gear** returns it to the stash. The alternative is to destroy it, as with other gear.
