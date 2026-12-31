# Design

## Context

The menu is a separate document without Phaser. Dungeon keeps its map controls through combat. All battle hosts use BattleScene and already resolve the board for rendering. The exploration player handles visibility, retries and WebKit repeat recovery. Earlier #180 exclusions describe the prior scope. This change extends music to other surfaces while leaving the existing sound effects path alone.

## Goals / Non-Goals

Keep the menu light, effects legible and playback independent of game actions. No streamed service dependency, cross-document autoplay promises, adaptive mixing, save migration or new simulation state.

## Decisions

- Package mastered MP3s under the public audio base. Keep the two exploration files intact. Distinguish generated biomes by source and authored boards by map ID. Encounter names can refer to generated terrain with unrelated names.
- Extend the native exploration player across surfaces. Phaser alone cannot own menu or map music. Preserve trusted activation within a document, one active selection and bounded recovery. Explicit title playback avoids a burst of audio on a navigation click.
- Reuse the existing music key to respect saved mutes. Provide the title control outside navigation and battle controls alongside secondary tools. Keep game dialogs quiet and retire voices before outcome media and scene teardown.

## Risks / Trade-offs

- Browser policy can reject a newly selected track even after interaction. Expose retry and keep gameplay independent.
- MP3 playback can have a small device-specific loop gap. Master joins offline, verify decoded audio and retain repeat recovery.
- A new biome or board can miss its score. Check actual source and authored inventories in tests. Unknown boards stay silent.

## Migration Plan

Land the inventory, shared player and menu, then battle wiring. Revert in reverse order. No player data migration is needed.
