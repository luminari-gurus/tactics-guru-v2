# Design

## Context

`acceptDungeonBattle` in [dungeon.ts](../../../src/domain/dungeon.ts) settles draughts, copies terminal HP, awards XP and publishes loot or a legacy reward offer. [DungeonSession](../../../src/app/DungeonSession.ts) calls this boundary, derives level-up feedback and saves the result. [Ranked replay](../../../src/domain/rankedDungeonReplay.ts) calls the same reducer. Both current local and ranked v1 runs use encounter policy v6, so that policy alone cannot establish recovery eligibility.

## Goals / Non-Goals

The change delivers one recovery rule, exact victory feedback and durable local HP. Camp placement, a rest command, automatic revival, XP and enemy scaling changes, loot changes, and ranked ruleset rollout belong to separate work.

## Decisions

1. Apply recovery to the XP-awarded party inside the existing accepted-victory branch, before the ground-loot and legacy-reward paths diverge. Measure missing HP at that point so level-up healing takes precedence and fallen heroes still need a Revive Kit. The existing victory transition supplies the once-only boundary, so a separate command, counter and RNG draw add no required behavior.
2. Use a single optional, strictly validated versioned field on the dungeon state. Set it at new local creation, including the explicit local fallback when ranked admission fails and the known local unsaved entry. Older and ranked v1 saves omit the field. A transient session flag can lose eligibility on reload or misclassify an expired or abandoned ranked run. A new encounter policy would bind recovery to map or roster identity. The existing state already carries authoritative HP.
3. Use the earned per-hero HP deltas from settlement as transient victory feedback. The existing exploration status live region can announce them beside level-up feedback. Keep that text available through the normal post-battle return and immediate auto-loot/save reports. Existing save and recovery messages remain authoritative for durability.
4. Extend the existing [save envelope](../../../src/domain/dungeonSaveEnvelope.ts) with a version and identity for opted-in states. Reuse current payload checks for stats, sight, encounter entry and loot as applicable. Verify primary/backup recovery and preserve exact historical reads. Match the field to the new envelope in both directions.

## Risks / Trade-offs

- Enemy projection already uses carried party HP. Compare same-seed follow-up encounters for the reported low-HP Ranger and a revived Mage, including enemy HP/power and remaining attrition. Record the actual results before sign-off.
- A refused write can leave the won battle in memory ahead of disk. Reuse existing write admission, retry and export behavior. Continuing a genuinely older backup returns to that backup's actual victory boundary.
- Ranked eligibility must survive missing account state. Verify browser entry and restore independently of account availability, and retain the pinned Node and browser replay witness.

## Migration Plan

Existing local and ranked saves load with their original rules. Newly created, opted-in local saves use the new envelope. Older builds may require export and reopening in a compatible build for those saves. Document that behavior and verify the existing recovery/export paths and supported old saves.
