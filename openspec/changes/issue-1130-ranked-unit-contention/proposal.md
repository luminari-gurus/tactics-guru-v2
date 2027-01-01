# Proposal

## Why

Four-worker PR runs intermittently exceed five seconds on ranked replays, a setup hook and shop map generation. A retry alone cannot explain this. See #1130.

## What Changes

- Compare focused and whole-suite costs on the same runner and limit repeated work or contention without removing assertions.

## Capabilities

No application behavior changes. This is a documentation, verification or development tooling change.

## Impact

Collect a paired baseline, implement a bounded fix and check the affected cases and full four-worker suite.
