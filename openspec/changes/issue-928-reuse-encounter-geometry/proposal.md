# Proposal

## Why

The `units` stage of `npm run verify:pr` grew from 229s to about 395s in a day, which leaves the gate about 20s inside its 480s budget and has caused hosted timeouts (#928). Profiles of three slow ranked Dungeon replay cases spend 62–64% of their time regenerating and revalidating the same battlefield: every accepted battle command calls `readDungeon`, which rebuilds the battle from scratch.

## What Changes

- `resolveDungeonEncounterGeometry` remembers its last successfully resolved battlefield and reuses it while the battle seed and encounter selection are unchanged.
- Saved-descriptor comparison, enemy projection and living-hero spawn filtering still run on every call.

## Capabilities

No product behavior changes, so `skip_specs: true` applies. The resolved battlefield is a pure function of the battle seed and selection, and it is already frozen.

## Impact

`src/domain/dungeon.ts` and `tests/unit/dungeonEncounterGeometry.test.ts`. Live battles, save admission and the replay worker share this path. No change to the gate, its budgets, existing assertions, save formats, ranked rulesets or dependencies. See [the plan](../../../docs/ongoing-projects/issue-928-reuse-encounter-geometry-plan.md) for evidence and status.
