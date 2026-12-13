## Why

Issue #168 calls for an enemy that trades defense for a strong opening rush and rewards successive hits. Quarry needs that encounter without changing earlier saved battles.

## What Changes

- Add the Orc Berserker's two timed effects and its single-command Reckless Charge.
- Let the AI weigh the AC cost, show the trade in inspection and combat feedback, and ship a new local Dungeon encounter policy.

## Capabilities

### Modified Capabilities
- `enemy-turns`: deterministic charge and timed, bounded Berserker statuses.

## Impact

Battle state, movement, attack math, enemy planning, HUD, Dungeon catalog selection and save/replay tests. No ranked or legacy pack updates.
