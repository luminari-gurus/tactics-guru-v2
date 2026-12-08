# Recoverable dungeon End Run

## Why

A contended save lock can trap players in the End Run dialog. A transient receipt read failure can also make the dialog report retained progress after the dungeon has already ended. Both failures were reported in [#700](https://github.com/luminari-gurus/tactics-guru-v2/issues/700).

## What Changes

- Let players cancel a pending end and explicitly retry after contention clears.
- Resolve end receipts through storage readback and offer a recheck when the outcome remains uncertain.
- Verify both live entry points, local recovery, and ranked abandonment without a score.

## Capabilities

### New Capabilities

- `dungeon-run-ending` covers voluntary journey termination, pending cancellation and recovery from an ambiguous receipt.

### Modified Capabilities

None.

## Impact

The shared Dungeon dialog, session and save storage handle the repair. Existing save formats, ranked retirement and history reconciliation provide the durable behavior. See the [implementation plan](../../../docs/ongoing-projects/plan.md).
