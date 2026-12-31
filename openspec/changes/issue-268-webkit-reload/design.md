# Design

## Context

A completed WebKit reload sometimes leaves only the loading shell. Existing captures lack the original failed navigation.

## Goals and non-goals

Preserve the selected checkpoint, the existing timeout and all readiness checks.

## Decisions

Use the two existing stair cases and failure-only observer. Distinguish entry, screen, snapshot and engine readiness. A clean repetition cannot establish causality.

## Risks and checks

Qualify the repair on the affected runner and the relevant exploration suites.
