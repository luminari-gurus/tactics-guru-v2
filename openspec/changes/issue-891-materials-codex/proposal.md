# Inspect materials from the overworld

## Why
The account inventory landed in #889, but players cannot inspect their stacks or learn which biomes supply missing materials (#891).

## What Changes
Add a read-only Materials dialog beside Owned items in an ordinary dungeon. Switch between owned stacks and the full codex without leaving the map.

## Capabilities
### New Capabilities
- `dungeon-materials`: Account material and biome discovery from the overworld.

## Impact
Dungeon startup, HUD, and presentation tests only. No new storage, save format, loot, crafting actions or leaderboard service.
