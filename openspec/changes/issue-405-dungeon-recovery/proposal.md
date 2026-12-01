# Proposal

## Why

Damage carries forward between dungeon encounters. QA reached the Vault with a Ranger at 5 of 17 HP and no recovery available. A small reward for surviving a fight makes the next encounter more playable while preserving attrition.

## What Changes

- Grant each wounded survivor a quarter of their missing HP, rounded up, after XP and any level-up heal on each accepted victory in newly started local Dungeon runs.
- Show the actual HP restored beside the exploration map and save the recovered party as part of the victory.
- Keep the rules a run started with when it resumes. Ranked v1 and existing saves retain their original settlement behavior.

## Capabilities

### New Capabilities

- `dungeon-victory-recovery` covers bounded recovery, visible feedback and durable settlement in local Dungeon runs.

### Modified Capabilities

None.

## Impact

Dungeon victory settlement, local run creation, the save envelope, victory feedback, and focused gameplay and persistence verification. The ranked replay fixture will guard the existing ruleset. See [issue #405](https://github.com/luminari-gurus/tactics-guru-v2/issues/405) and the [implementation plan](../../../docs/ongoing-projects/plan.md).
