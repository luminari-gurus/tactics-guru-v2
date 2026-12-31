# Design

## Context

Account storage serializes updates independently of a Dungeon. Movement, sites, encounters and visibility come from the floor. Replay must work offline without reading a player profile.

## Goals / Non-Goals

Trade only account materials during exploration. Preserve existing world draws, saves and legacy ranked attempts. Keep run loot, score and crafting commands separate.

## Decisions

Derive a stable position from immutable floor information and a separate seed stream. Exclude reserved and unreachable cells. A merchant has no mutable stock. Use the player location for authorization and map knowledge for display.

Use integer silver. Common materials sell for one, uncommon for two, rare for four. Buying costs double. Update the balance and sorted material stacks in one account transaction. Compare against the reviewed state and reject stale confirmation. A failed or uncertain write requires reloading the balance before trying again.

Version ranked trades separately and verify their opening balance and ordered changes without profile reads. Keep enrollment closed until the complete signed-in provider and deployment checks are ready.

## Risks / Trade-offs

Replaying a save must never duplicate a credit. Keep currency with the account and avoid a second writable wallet in the Dungeon. Keep test routes isolated and fail closed when a profile provider is absent.

## Migration Plan

Read old accounts with zero silver. Keep old rules available for resumes. Roll back new enrollment independently of readers for issued saves.
