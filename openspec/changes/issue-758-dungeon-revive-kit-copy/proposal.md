# Explain Revive Kit healing in Dungeon

## Why
Dungeon players cannot read the Revive Kit rule before pickup/use decisions (#758), even though the short-run UI already describes it.

## What Changes
- Show the definition-driven Revive Kit effect in the Dungeon owned row and legacy saved reward choice.
- Keep the exact post-revive HP confirmation and existing rules and controls.

## Capabilities
### New Capabilities
- `dungeon-item-effect-disclosure`: Preparation UI describes the Revive Kit before a player commits.

### Modified Capabilities
None.

## Impact
Dungeon and short-run DOM renderers, one shared formatter, and targeted browser tests. No save, balance, dependency, or API changes.
