# Dungeon reload readiness

## Why

A completed WebKit reload sometimes leaves only the loading shell. Existing captures lack the original failed navigation. See #268.

## What Changes

- Reproduce and isolate the failed startup transition, then repair its owner.

## Capabilities

### New Capabilities

- `dungeon-reload-readiness` covers dungeon reload readiness.

## Impact

Preserve the selected checkpoint, the existing timeout and all readiness checks.
