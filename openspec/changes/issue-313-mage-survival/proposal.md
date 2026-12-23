# A fairer first two floors for the Mage (#313)

## Why

A 1 HP revival lets a fallen Mage rejoin the next fight but does not restore the missed XP. In the first 50 seeds, even with automatic revival, the Mage fell in more than half the encounters on both floors.

## What Changes

Raise base Mage armor for new ordinary local journeys only. Use the existing encounter-policy boundary so saves retain their combat outcomes and the Party sheet reports the same armor as battle.

## Capabilities

### New Capabilities
- `dungeon-mage-defense`: base armor, equipment and continuity across local save versions.

### Modified Capabilities
None.

## Impact

The encounter catalog projection, Party sheet, Dungeon guide and deterministic tests change. No global hero data, drop rates, recovery, enemy AI, save format, ranked or opt-in feat changes.
