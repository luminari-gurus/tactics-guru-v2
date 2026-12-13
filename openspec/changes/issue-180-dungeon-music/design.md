## Context

The menu and game are separate documents. The battle adapter already owns bounded cue failure and gesture recovery. Dungeon exploration has a persistent tools container and a native dialog owner.

## Goals / Non-Goals

Give each channel its own opt-in preference and immediate mute. No legacy audio pack, extra audio engine, crossfade, new gameplay draw, music on the menu or mixing under battles.

## Decisions

- Store two independent on/off keys outside game saves. Missing or invalid values mean off. Blocked storage degrades to this tab or page.
- Use the existing dungeon seed and depth, not RNG or another stored identifier, to alternate two original, compressed loops. Load just the active track on interaction; stop on battle entry or departure.
- Use one owned media element with bounded attempts, invalidation of superseded promises and gesture retry. Pause for dialogs, blur and hidden pages. Retain Phaser's dedicated battle unlock/retry.

## Risks / Trade-offs

A browser may refuse to resume media. Keep a visible retry and never wait on audio in a command. Compare cold preview loads, bytes and heap with the same main build conditions; emulation is not an audible hardware check.
