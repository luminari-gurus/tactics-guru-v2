# Issue #175 — Scouting, traps and exploration caches

[Issue #175](https://github.com/luminari-gurus/tactics-guru-v2/issues/175) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/175#issuecomment-8219634048) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `ca3f1d26` · Development branch: `work/issue-175-exploration-pois`

Status: implemented, as three stacked PRs.

**Simplified while building.**

- **PRs:** placement, saves, scouting and caches are PR 1, because caches are little more than placement plus the existing pickup. Traps are PR 2. The map, controls and release are PR 3.
- **Saves:** sites share save format 24, whose identity names the rules a dungeon uses. Ranked and feat readers need no change.

## Outcome

Floors in a new local dungeon can hold a hidden item cache and hidden traps. The player finds them by walking next to them or by scouting the floor. Caches give one item, once. Traps can be disarmed by a living Ranger, avoided, or walked into for a small amount of damage that never kills.

Old saves, the tutorial and every ranked ruleset behave exactly as they do today.

## Non-goals

- No coins, shops or camps (settled in the issue).
- No change to ranked play, local feat dungeons, the tutorial or the testing dungeon.
- No learned disarm ability. #174 decided not to add one.
- No battle hazards (#171).

## What the code allows today

- `src/domain/gatheringNodes.ts` already solves the placement problem: a versioned, seeded plan with its own random stream, which avoids both stairs and every starting encounter tile. The save reader rebuilds the plan and compares it with the saved rows.
- `pickupDungeonLoot` already collects items from the player's tile, checks capacity first and retries after the player makes room.
- `stepDungeon` wraps the movement planner. The planner is shared with ranked and feat dungeons, so trap damage belongs in the wrapper.
- `autoCollectDungeon` steps the party onto a loot tile **without asking**. It would walk them into a trap.
- The map already asks for confirmation before entering an encounter, using the label the step provides.
- Movement is in four directions only, and `visited` tiles are saved.

## Design

### Sites

`src/domain/explorationSites.ts` follows the gathering pattern under the version `exploration-sites-v1`:

- Each floor has 0 or 1 cache and 0 to 2 traps, on open tiles that are not stairs or starting encounter tiles.
- The seed is a hash of the dungeon seed, depth and version. It is separate from map, battle, loot and movement randomness.
- A cache's item is drawn from `itemCatalog`.
- Each floor saves `sites: { id, kind, cell, status }[]` and `scouted: boolean`. Status is `open` or `taken` for a cache, and `armed`, `disarmed` or `sprung` for a trap.
- The dungeon carries the flag `explorationSites: 'exploration-sites-v1'`. `freshLocalDungeon` sets it only for the current policy.

### Finding them

A site is discovered if its floor has been scouted, or if the party has visited its tile or one next to it. This is worked out from saved facts, so discovery itself is not saved.

Because movement is in four directions, the party is always next to a trap before stepping on it. **A trap therefore always shows before it can be triggered**, and the player always gets a choice.

### Actions

| Action | Rule |
| --- | --- |
| Scout | Once per floor, free. Reveals every site on the current floor. The Scouting Notes are the resulting list for that floor, such as "1 cache, 2 traps", so they cannot leak to another floor. |
| Take a cache | Step onto it. Uses the ground-loot pickup, so a full inventory leaves the item there and making room collects it. |
| Disarm | Needs `canDisarmTraps(state)`, a living Ranger, and a discovered armed trap directly next to the party. Rolls d20; 7 or higher succeeds. |
| Fail to disarm, or step on an armed trap | 2 damage to each living hero, never below 1 HP. Defeated heroes are unchanged. |

A trap is finished after one attempt, whatever the result. The roll comes from a hash of the seed, depth and trap ID, so reloading cannot change it. Scouting and disarming do not move enemies, like using an item.

## Changes from the issue's breakdown

- **No `claimCache` command.** Stepping on a cache collects it, as with every other item on the floor. Remote claims become impossible, so they need no rejection rules.
- **Format 24 or later.** Formats 21 and 22 are in use and 23 is deliberately rejected.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Own seeded stream and version | Keep | Any draw from an existing stream would change current maps, loot or battles. |
| Saved status per site | Keep | Without it, caches refill and traps reset on reload. |
| Auto-collect refusal | Keep | Without it, winning a fight on a trap tile damages the party with no warning. |
| Confirm before a known trap | Keep | Without it, one wrong key press costs HP. |
| `canDisarmTraps` helper | Keep | The issue requires it, and both the rules and the button need the same answer. |
| Saved list of discovered sites | Drop | `visited` and `scouted` already hold the answer. |
| Separate Scouting Notes record | Drop | The floor's `scouted` value and its sites are the notes. |
| Saved disarm roll | Drop | It can be recomputed, and the result is already the trap's status. |
| New telemetry events | Drop | No requirement asks for them. |

## Incremental PRs

PRs 1–3 use `Refs #175`. PR 4 uses `Closes #175`.

**New dungeons turn sites on in PR 4 only.** Until then tests set the flag directly, so no player meets a trap that the map does not show.

### PR 1 — Placement, state and save format

- `src/domain/explorationSites.ts`: the placement plan.
- `src/domain/dungeon.ts`: the flag, the floor fields, their creation on arrival at a new floor, and the reader check. Add the flag to the `checkedFloors` cache key.
- `src/domain/dungeonSaveEnvelope.ts`: the next free format.
- `src/domain/localDungeonFeatEnvelope.ts`, `rankedDungeon.ts`, `rankedProductionEncounter.ts`, `rankedProductionSave.ts`: reject the flag next to the existing optional-flag checks.
- Tests: a new unit file for the plan, modelled on `tests/unit/gatheringNodes.test.ts`, plus `tests/unit/dungeon.test.ts`.

```bash
npx vitest run tests/unit/exploration.test.ts tests/unit/gatheringNodes.test.ts tests/unit/dungeon.test.ts tests/unit/dungeonStairArrival.test.ts tests/unit/localDungeonFeatEnvelope.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonReplayV2.test.ts tests/unit/rankedDungeonV3.test.ts && npm run typecheck
```

### PR 2 — Scout and caches

- `src/domain/dungeon.ts`: the scout command, the discovery rule, and cache collection inside the existing pickup.
- The reader's equipment check must accept `…:cache:<n>` item IDs, and only for a cache that has been taken and holds that item. Otherwise a save with a charm from a cache is rejected.
- Tests: `tests/unit/dungeonLoot.test.ts`, `tests/unit/dungeon.test.ts`.

```bash
npx vitest run tests/unit/dungeonLoot.test.ts tests/unit/dungeon.test.ts tests/unit/exploration.test.ts && npm run typecheck
```

### PR 3 — Traps

- `src/domain/dungeon.ts`: `canDisarmTraps`, the disarm command, and the trigger in `stepDungeon` after an ordinary step.
- `src/domain/dungeonAutoCollect.ts`: refuse a tile with an armed trap.
- Tests: `tests/unit/dungeon.test.ts`, `tests/unit/dungeonAutoCollect.test.ts`.

```bash
npx vitest run tests/unit/dungeon.test.ts tests/unit/dungeonAutoCollect.test.ts tests/unit/dungeonReadyStep.test.ts && npm run typecheck
```

### PR 4 — Map, controls and release

- `src/ui/dungeonMap.ts`: markers for a cache, an armed trap and a finished site, with text labels as well as symbols. Priority on one tile: encounter, stairs, armed trap, loot, cache, finished.
- `src/app/startDungeonApp.ts`: the confirmation currently always asks "Enter encounter?". Give a trap step its own title and state the damage rule.
- `src/ui/dungeon.ts`, `src/app/DungeonSession.ts`: Scout and Disarm buttons with the reason when unavailable, the Scouting Notes line, and result messages.
- `src/domain/dungeon.ts`: `freshLocalDungeon` sets the flag.
- Tests: `tests/unit/dungeonCellMarker.test.ts`, and one journey in `tests/dungeon-exploration.spec.ts`: scout, take a cache, cancel then confirm a trap step, disarm another, and reload.

```bash
npx vitest run tests/unit/dungeonCellMarker.test.ts tests/unit/dungeon.test.ts && npm run typecheck && npm run build
npm run test:regression -- tests/dungeon-exploration.spec.ts
```

## Proof

| Requirement | Evidence |
| --- | --- |
| Bounded, deterministic placement off stairs and encounters | PR 1 checks many seeds and depths; the same seed gives the same sites |
| Malformed site data is rejected | PR 1 changes each field in turn |
| Scouting stays on its floor | PR 2 scouts one floor, travels and returns |
| Caches: hidden, once only, capacity, reload | PR 2 tests each, including a full inventory and a repeat visit |
| Disarm rules | PR 3 tests hidden, distant, diagonal, finished and defeated-Ranger refusals, plus fixed seeds for success and failure |
| Damage rules | PR 3 tests heroes at 2, 1 and 0 HP |
| Reload cannot change a roll | PR 3 disarms from a reloaded copy and compares |
| Old saves and ranked unchanged | PR 1: existing golden identities and v1–v3 replays pass, unedited |
| Usable by keyboard and touch, not colour alone | PR 4 marker tests and the browser journey on its desktop and touch profiles |

## Coordination

- **#173** adds a gear catalog. Caches stay on `itemCatalog` until both have landed; class gear in caches would be a separate change.
- **#174** has no shared state with this plan. More caches mean slightly more items, so review the two sets of odds together.
- #173, #174 and #641 also need a new save format. Whichever lands first takes format 24; the others rebase and take the next number.

## Decisions for the owner

The plan proceeds with the default in each case.

1. **How many.** The default is 0–1 caches and 0–2 traps per floor. That adds about half an item per floor to today's 3 or 4.
2. **Free scouting.** The issue does not give Scout a cost, so it is free, and players will probably press it on every floor. If that feels like a chore, let enemies take one move when the party scouts.
