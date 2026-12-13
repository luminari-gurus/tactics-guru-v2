## Context

The legacy [Orc tests](https://github.com/luminari-gurus/tactics-guru/blob/e9433f6b608ae6b2d95418615cce9cf17dadcf74/scripts/tests/test_issue_592_orc_berserker.gd) count two owner turn ends, including the application turn.

## Goals / Non-Goals

Deliver the charge, follow-up accuracy, defense trade, and a playable Quarry encounter. No general status framework, new hazard class, art pipeline, or ranked balance change.

## Decisions

- Store only the last application rounds and stack count on the living Orc. Expire at its next turn end, not a global wrap. The existing strict snapshot reader and canonical save envelope remain the serialization boundary.
- A target-only intent determines a canonical full path to contact using grid reachability. Reuse movement resolution for crossings and normal strike math at the endpoint; a lethal crossing aborts the attack. Never guess future dice.
- Scope content to a new encounter policy, using existing approved art as an explicit fallback. Existing catalogs and seeds must keep their original identities.

## Risks / Trade-offs

A deterministic path avoids a second path encoding but must not pad a short route to manufacture a charge. Exercise short, blocked and lethal paths, save/replay, status projection, and the actual Dungeon HUD.
