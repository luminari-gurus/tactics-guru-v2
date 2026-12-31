# Design

## Context

Four-worker PR runs intermittently exceed five seconds on ranked replays, a setup hook and shop map generation. A retry alone cannot explain this.

## Decisions

Preserve the failing receipts as baseline evidence. Time the original test files with the PR worker count. Trace overlapping setup and replay work and prefer a bounded fixture or scheduling change. Keep the per-case, hook and CI budgets.
