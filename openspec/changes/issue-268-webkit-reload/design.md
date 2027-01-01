# Design

## Context

A completed WebKit reload sometimes leaves only the loading shell. Existing captures lack the original failed navigation.

## Goals and non-goals

Preserve the selected checkpoint, the existing timeout and all readiness checks.

## Decisions

Use the two existing stair cases and failure-only observer. Distinguish entry, screen, snapshot and engine readiness. A clean repetition cannot establish causality.

## Risks and checks

Qualify the repair on the affected runner and the relevant exploration suites.

## Controlled missing-entry experiment

The original revision created its Dungeon screen synchronously during module evaluation, before waiting for Phaser textures. Account startup was added later. Compare an unmodified reload with a single failed root module request after the same legal save, keep the existing trace and observer, and test whether the load event completes without a mount. Treat this as a separate demonstrated mechanism. It cannot identify the expired historical failure.
