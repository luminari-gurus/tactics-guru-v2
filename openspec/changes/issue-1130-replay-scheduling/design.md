# Design

## Context

Even a single uninterrupted earned replay can exceed the five-second limit when competing with other replay files. See the failed VM 02 measurement in run 53037830577 attempt 1.

## Decisions

Use an explicit PR config. Assign each file exactly once and keep costly single replays serial after the regular pool. The global preparation for Second Wind stays with its existing consumers. Avoid a CLI worker override that would also affect the serial group. Compare full discovery and elapsed time to the earlier four-worker config.
