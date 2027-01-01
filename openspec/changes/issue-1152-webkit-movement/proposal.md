# Saved movement responsiveness

## Why

WebKit exceeds 33.4 ms p95 after a battle on a recovered 36 by 36 map even when click dispatch is cheap. See #1152.

## What Changes

- Profile the accepted movement path and remove measured excess work.

## Capabilities

### New Capabilities

- `dungeon-step-performance` covers saved movement responsiveness.

## Impact

Preserve lock and save semantics, map focus, the connected canvas and the original 60-move measurement.
