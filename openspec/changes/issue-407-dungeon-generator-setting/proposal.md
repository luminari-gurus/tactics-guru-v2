## Why

Local Dungeon players have no way to choose their starting floor layout. The Dungeon already supports three versioned generators, so an advanced setting can offer this choice using existing save and reconstruction logic. [Issue #407](https://github.com/luminari-gurus/tactics-guru-v2/issues/407)

## What Changes

- Offer Rooms, Sector graph, and Arena as starting layouts for new local Dungeons.
- Remember the selection on the device and retain each generated floor's layout identity in its existing descriptor.

## Capabilities

### New Capabilities

- `dungeon-starting-layout` — choose and reproduce the layout of a new local Dungeon's starting floor.

### Modified Capabilities

None.

## Impact

Main-menu Settings, local Dungeon creation, and their existing unit, browser, and ranked regression checks. The floor descriptor and save format already support every offered layout.
