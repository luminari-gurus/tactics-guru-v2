# Proposal

## Why

#897 needs a way to turn surplus gathering and battle materials into useful supplies. #1093 defines where trading is allowed and what the merchant pays.

## What Changes

- Place a merchant on eligible new Dungeon floors with a free reachable tile.
- Exchange account materials for silver and spend it on materials at a markup.
- Preserve prior saves and replay versions. Add explicit versioned ranked support with captured account inputs.

## Capabilities

### New Capabilities

- `dungeon-shops` covers placement, account trades and replay.

### Modified Capabilities

None.

## Impact

Dungeon generation and interaction, map, material catalog, account persistence, ranked replay, tests and operator guidance. Recipe unlocking belongs to #895.
