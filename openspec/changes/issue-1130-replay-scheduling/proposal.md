# Proposal

## Why

Even a single uninterrupted earned replay can exceed the five-second limit when competing with other replay files. See the failed VM 02 measurement in run 53037830577 attempt 1. See #1130.

## What Changes

- Reserve the final PR unit group for the three files that still timed out. Keep normal units at four workers and use the same Vitest report and deadlines.

## Capabilities

No application behavior changes. This is a documentation, verification or development tooling change.

## Impact

Verify the unchanged unit inventory and bounded worker schedule, then run targeted and complete units with the original deadlines.
