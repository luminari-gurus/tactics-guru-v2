# Design

## Context

WebKit exceeds 33.4 ms p95 after a battle on a recovered 36 by 36 map even when click dispatch is cheap.

## Goals and non-goals

Preserve lock and save semantics, map focus, the connected canvas and the original 60-move measurement.

## Decisions

Separate synchronous dispatch, locked publication and painting. Use temporary probes and verify with clean builds. Preserve slow frames and the original budget.

## Risks and checks

Compare uninstrumented builds on all six profiles with two repetitions and record failures.
