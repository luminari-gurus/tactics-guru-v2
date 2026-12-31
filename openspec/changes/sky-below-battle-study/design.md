# Design

## Context

The current game projects actual cells into a sorted Phaser container. DOM controls reserve space and own review. The printed studies simplify terrain. Use the runtime cells as the source of truth.

## Goals / Non-Goals

Meet the first player comparison in #1047. Protect the common control contract, ranked state, RNG and saves. No engine replacement, new campaign, baked board or default rollout.

## Decisions

- Use an explicit URL option for side-by-side review. Keep scenery behind the input geometry, share the board transform for masonry and use the existing scene lifecycle. Reuse tile assets and cache bounded artwork. No parallel simulation.
- Present orders through existing controls. Coordinate with #1045 without copying its queue. Share visual marks and their legend. Compare dry and wet boards at the same scale.
- Keep ambient timing distinct from the accepted-action clock. Test the still field first. Use the shipped Ranger as the pose reference.

## Risks / Trade-offs

A background could alter readability or startup. Load it independently and test fallback and zoom. Occlusion could imply false movement. Test transformed picks and a real legal turn in Dungeon. Preserve performance failures and leave expansion contingent on the player review in the plan.
