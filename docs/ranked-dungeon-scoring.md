# Ranked dungeon scoring and replay fixture

A public score comes from a verified defeat in a full dungeon. The player signs in and opts in before starting a new production full dungeon. An issued attempt binds the account, stable dungeon ID, seed and ruleset. Existing dungeon saves and imports can continue locally. Guest play, testing routes, standalone battles and authored runs are local play.

| Boundary | Scoring effect |
| --- | --- |
| Encounter victory | Adds one battle won for the unique cleared encounter slot. |
| Guardian victory | Adds that encounter win. The floor clears when all three slots are cleared, regardless of encounter order. |
| Descent or backtracking | Keeps the same attempt and counters. Revisiting a floor adds zero wins and zero cleared floors. |
| Ordinary save, exit and resume | The issued attempt stays open. Continue under the same account, dungeon ID, seed and ruleset. |
| Defeat | Ends the attempt and makes the verified score eligible for acceptance once. Count wins on a partial final floor. |
| Abandonment or confirmed replacement | Closes any unfinished attempt that this action ends, including both identities when replacing distinct saved and live dungeons. A new ranked dungeon requires a fresh attempt. A defeat accepted before replacement remains a recorded result. |
| Legacy save, import or local record | Has local standing only. Ranked eligibility requires an issued attempt from the original start. |

Rank by floors cleared descending, then battles won descending. The same
[domain progress counters](../src/domain/runStats.ts) power the device-local Hall of Records
from [#176](https://github.com/luminari-gurus/tactics-guru-v2/issues/176) and
[#270](https://github.com/luminari-gurus/tactics-guru-v2/issues/270). Public rank uses those two counters.
One verified best appears per account per ruleset. A later equal score keeps the first
accepted run. Equal scores receive competition rank (1, 2, 2, 4). Within a shared rank,
display by earliest server acceptance timestamp and then stable run ID, with run ID also
breaking same-timestamp ties when selecting a player's best.

[The domain scoring contract](../src/domain/rankedDungeon.ts) takes a trusted issued
attempt and the defeat state derived by verification. The repository's [current
dungeon owner](../src/app/DungeonSession.ts) provides the start, continue and replacement
boundaries and settles player loss through the [dungeon domain](../src/domain/dungeon.ts).
The [headless verifier and runtime budgets](ranked-dungeon-verification.md) cover replay validation. Account admission and attempt persistence are later increments.

## Reproduce the pinned run

[Fixture format 1](../tests/fixtures/replays/ranked-dungeon-v1.json) uses
seed **64**, ruleset `ranked-dungeon-v1`, encounter policy `dungeon-encounters-v6`,
rules version 6, RNG version 1 and the pinned content fingerprint from base commit `3dfee8d5580ebca8c4aa4243a3bb3df18b2732c7`.
Run this test from the repository root.

```sh
npm run test:unit -- tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeon.test.ts
```

The replay starts a fresh production-policy dungeon with manual loot collection.
Each `walk` supplies ordered adjacent cell indices (row-major on the current
floor), including steps that contact enemies, pick up seeded ground rewards, or
cross stairs. Each `combat` supplies accepted player commands in order and lets
the battle owner derive enemy decisions and RNG outcomes. `undoMove` applies to
the preceding reversible move. `item` records accepted item use or equipment
choices, including the stable reward instance where needed. The owner rebuilds
revision and command-boundary metadata from the current state.

The first combat is a guardian win with zero floors cleared. Clearing the two
remaining slots earns floor one. The party descends, returns to floor one, and
descends to the existing floor two. After the fourth accepted player command in the
first battle on floor two, `reload` restores the primary save into a new owner
at a player decision boundary. The party wins that battle and equips its loot.
It then passes turns until defeated by the floor-two guardian. The pinned
result is **defeat on floor 2, 1 floor cleared, 4 battles won**.

## Inputs to account for in capture and verification

- Capture accepted automatic loot movement when enabled. The preference, timer and
  initial victory settle are insufficient to prove that the movement happened.
  The witness uses explicit manual pickup steps.
- Capture each accepted command in a multi-step combat plan, including undo,
  potion use and item actions between battles. The fixture exercises undo, field
  consumables and equipping a ground reward. Legacy claim or decline offers
  need their own handling if supported by a future ruleset.
- Record a reload boundary when continuation changes command legality. An active
  battle save omits transient enemy queues and undo history. This witness reloads
  on a player turn and attempts no undo across the reload.
- The start record needs the immutable rules and content identity alongside the
  seed, ruleset and dungeon ID. The fixture pins its source commit. Production
  capture must persist accepted decisions across reload and reconcile recovery
  or rollback against the canonical ranked attempt before accepting more inputs.
  Active save bytes and local per-battle histories do not carry that full run stream.
