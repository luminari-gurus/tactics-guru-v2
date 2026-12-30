# Restore the battle workload

## Why

The #1047 collector produced zero samples on the current UI. It waits for the retired Review action and assumes touch starts with Rail.

## What Changes

Use the supported Rail preference in the measurement context and press the actual Confirm action. Keep the measured command and evaluation intact.

## Capabilities

No change to the existing battle-performance-evidence contract. This repairs its tooling.

## Impact

Collector only. No player state, runtime or measurement threshold changes.
