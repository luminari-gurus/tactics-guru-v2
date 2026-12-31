# Presentation ownership

## Context

The menu and Dungeon run outside Phaser. A battle scene currently installs and removes the study's body class and palette. Both the HUD and renderer use scenery availability to select between two interfaces.

## Goals / Non-Goals

Make scene changes safe, keep exactly one set of controls and ensure the title can paint without loading the game engine. Preserve route intent, content identities, save compatibility and player choices about controls and motion.

## Decisions

- Put persistent visual rules in the existing shared theme. Scope layout to each existing screen. Let Phaser own scenery and effects for the current map. A battle shutdown must never take the menu's colours with it.
- Choose scenery from resolved content. Keep the aqueduct specific to Forest Ruins. Use the same order marks everywhere, including when a texture fails. Adding a parameter to menu links would miss resume and direct entry and break the strict practice route.
- Compare the same inputs on separate revisions. The [original study](../sky-below-battle-study/specs/sky-below-battle/spec.md) required two appearances. This proposal supersedes that requirement. Preserve its evidence without carrying the selector into the product.

## Risks / Trade-offs

- Missed screens → check both main entry paths and old saves, then remove the last unused selectors and assets.
- Slow rendering → isolate layer cost under the same workload and report failures by renderer. Preserve all input and combat behaviour.

## Migration Plan

Follow the [ordered cleanup](../../../docs/ongoing-projects/the-sky-below/cleanup-plan.md). Each increment removes the displaced implementation and retains a usable screen. Correct a regression in the affected increment or revert its commit through normal review. No migration of player data is needed.
