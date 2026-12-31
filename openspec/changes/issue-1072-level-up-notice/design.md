## Context

`DungeonSession` keeps "Victory! Encounter cleared." and recovery amounts in
`victoryNotice`, which lasts until the next battle, travel or Continue. Level-up
text travelled with the save message instead, and any later message replaced it.

## Decision

Add the level-up text to `victoryNotice`. XP is only awarded on a win, so the
notice always exists when there is level-up text to show.

Queued saves carried feedback only to protect the level-up text while a save was
pending. The notice does not depend on save messages, so that path is removed.

Delaying the automatic step was rejected: it would slow every pickup and still
lose the text on the next step.
