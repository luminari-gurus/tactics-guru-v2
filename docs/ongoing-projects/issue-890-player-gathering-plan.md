# Issue #890 — Material pickup and gathering for players

[Issue #890](https://github.com/luminari-gurus/tactics-guru-v2/issues/890) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/890#issuecomment-8232159298) · [Receipt rules](../crafting-pickup-receipts.md) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `114a063d` · Development branch: `work/issue-890-player-gathering`

Status: all four PRs are implemented. PR 4 is ready for review and waits for the decision below.

**Crafting is listed as paused** in the 29 December checkpoint on #721. PRs 1–3 change nothing for players. **PR 4 turns gathering on and must wait until the pause is confirmed lifted.**

## Outcome

In a new ordinary dungeon, a signed-out player finds crafting materials after victories and at gathering nodes. Stepping on them adds them to the account once, whatever happens to the save or the tab.

## Non-goals

- Spending materials (#891, #893, #894), shops, or the three-battle run.
- Signed-in players. They have no account storage until #899.
- Publishing ranked v3, or changing v1 and v2.
- Adding materials to dungeons already in progress.
- New drop odds. `material-loot-v1` and `gathering-v1` stay as they are.

## What already works

- Drop tables, node placement, overflow above 99, and once-only nodes are built and tested.
- `DungeonSession.collectMaterials` takes the Dungeon lock, then the primary lock, then the account lock. It writes the account before the dungeon, and refuses ranked runs and signed-in accounts.
- The Materials dialog lists what the account owns.

## What stops players using it

1. **The pickup record fills up.** The account keeps one receipt per pickup so that a retry cannot grant twice. It holds 32 and can never drop one. A floor gives up to six pickups, so a single run can fill it.
2. **Materials and the newer dungeon rules cannot be combined.** The reader rejects a dungeon that has both local rules (lessons, class gear, caches and traps) and `materialLoot`.
3. **Two sites could share a tile.** Nodes and caches or traps are placed independently.
4. **It is off.** Pickup runs only in development builds, no route supplies the account, and nodes have no map marker.
5. **A damaged account has no way out.** The dialog says recovery is needed and offers nothing.

## Design

### 1. Record what each dungeon has given, instead of each pickup

Account format 3 replaces the receipt list with a small ledger per dungeon: for each pile or node, how much has reached the account.

For one source, `original` is its seeded amount, `left` is what the dungeon save shows, and `taken` is the ledger's figure.

1. Raise `taken` to at least `original − left`. The dungeon save proves that much was removed.
2. Grant `original − taken`, up to the space under 99. Add the grant to `taken`.
3. Set the dungeon's `left` to `original − taken`.

A retry, a stale tab or an old save repeats these steps and gets nothing extra. Steps 1 and 2 are a single account write, as now.

Each source takes about 30 characters. A dungeon save can hold about 190 floors, so the account's size limit has room for two dungeons of that length.

### 2. Close a dungeon before dropping its ledger

End Run already leaves a permanent marker that blocks the dungeon from being saved again. Defeat and New Game do not: an old tab can still bring a replaced dungeon back. So a ledger cannot be dropped just because its dungeon is out of the save slots.

During a pickup, while the locks are held, for each other dungeon in the ledger that is in neither save slot:

1. Write a permanent "account closed" key for it and read it back. An End Run marker also counts.
2. Only then drop its ledger.

Pickup refuses a closed dungeon. If an old tab brings one back, it still plays, but its remaining materials stay on the ground with a message. A crash between the steps leaves the ledger in place for next time.

### 3. Recovery

Each account copy holds the materials and the ledger from the same moment, so either one is consistent alone. When the main copy cannot be read, the Materials dialog offers:

- **Save a copy** of the unreadable data.
- **Restore the previous copy**, when it is valid. At worst the latest pickup is lost.
- **Start empty**, after a confirmation, when neither copy is valid.

Nothing happens automatically. Older clients already refuse format 3, so the separate receipt fence is gone.

This is safe while materials can only be gained. #893 lets them be spent, so it must review restoring a copy from before a spend.

### 4. Saves and placement

- Allow `materialLoot` and `gathering` beside the local rules. Save format 24 adds them to its identity only when present, so existing format 24 saves keep their exact identity and older builds refuse the new ones.
- When a dungeon has exploration sites, their tiles are reserved before nodes are placed. That combination has never existed, so no saved floor changes.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Ledger per dungeon | Keep | Removes the 32 limit and makes retries simple arithmetic |
| Raise the limit of 32 | Drop | Delays the same failure |
| Drop receipts by age or count | Drop | The receipt rules show why this can grant twice |
| Closed marker | Keep | The only thing that makes dropping a ledger safe |
| Closing at defeat and New Game | Simplify | One place, during pickup, instead of a change to every way a run can end |
| Reading format 2 | Drop | Confirmed: only development builds wrote it, so it is unreadable rather than converted |
| Receipt fence and prefix checks | Drop | Each account copy is consistent alone, and older clients refuse format 3 |
| Packed bits for emptied sources | Drop | One plain record per source is small enough |
| Automatic restore | Drop | The player should choose |
| New setting for material auto-pickup | Drop | Stepping on a source collects it, as the issue asks |

## Incremental PRs

### PR 1 — Ledger and closing (`Refs #890`)

- `src/domain/accountInventory.ts`, `src/persistence/accountStorage.ts`: format 3 and its checks.
- `src/domain/dungeon.ts`, `src/app/DungeonSession.ts`: the pickup steps and closing.
- `docs/crafting-pickup-receipts.md`: replace the receipt rules.

```bash
npx vitest run tests/unit/accountInventory.test.ts tests/unit/accountPickup.test.ts tests/unit/accountStorage.test.ts tests/unit/dungeonMaterialPickup.test.ts tests/unit/rankedDungeonV3.test.ts && npm run typecheck
```

### PR 2 — Saves and placement

- `src/domain/dungeon.ts`, `src/domain/dungeonSaveEnvelope.ts`, `src/domain/gatheringNodes.ts`.

```bash
npx vitest run tests/unit/dungeon.test.ts tests/unit/gatheringNodes.test.ts tests/unit/dungeonMaterialLoot.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonReplayV2.test.ts && npm run typecheck
```

### PR 3 — Markers and recovery

- `src/ui/dungeonMap.ts`: a marker and text label for a node, and for an emptied one.
- `src/ui/dungeonMaterials.ts`: the three recovery actions.

```bash
npx vitest run tests/unit/dungeonCellMarker.test.ts tests/unit/dungeonMaterials.test.ts tests/unit/accountStorage.test.ts && npm run typecheck
```

### PR 4 — Turn it on (`Closes #890`, after the pause is lifted)

- `src/app/DungeonSession.ts`, `src/app/startDungeonApp.ts`: remove the development-only gates and supply the account on the ordinary route.
- `DungeonSession` adds materials and nodes to a new ordinary dungeon only when the player is signed out, so nobody is shown materials they cannot collect. If they sign in later, the remaining materials stay on the ground with the existing message.
- One browser journey: win, collect, harvest a node, reload, and check the Materials dialog. A second check opens the testing routes and confirms that the account keys are never written.

```bash
npm run build && npm run test:regression -- tests/dungeon-loot.spec.ts
```

## Proof

| Criterion | Evidence |
| --- | --- |
| Biome drops, same seed gives same drops | Existing drop-table tests, unedited |
| Defeat gives nothing; pickup, capacity and reload match item loot | Existing pickup tests, updated for the ledger, and the PR 4 journey |
| Nodes optional, off stairs and encounters, once only | Existing node tests; PR 2 adds caches and traps across many seeds |
| Overflow stays; stacks never exceed 99 | PR 1 fills a stack, collects part, makes room, and collects the rest |
| Never granted twice | PR 1 interrupts after each write, then retries from the same tab, a stale tab, and the backup slot |
| Dropping a ledger is safe | PR 1 replaces a dungeon, brings the old save back, and confirms that it cannot collect |
| Long runs work | PR 1 collects well past 32 sources |
| Testing routes never write the account | PR 4 browser check |
| Old saves load; ranked v1 and v2 unchanged | PR 2: existing save and replay tests, unedited |
| Ranked v3 deterministic | Existing v3 tests |

## Coordination

- **#892** also needs a new account format; whichever lands second takes the next number. It delivers kept gear through the closed key defined here, so land PRs 1 and 2 first.
- **#893** must review recovery, as described above.

## Decisions for the owner

1. **Is crafting still paused,** and does that cover PRs 1–3?
2. **Signed-out only at first.** The plan accepts this because #899 is not built.
