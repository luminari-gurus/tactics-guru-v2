## Context
Dungeon plans include unseen encounters; final record summaries omit rosters. Neither is a discovery source.

## Goals / Non-Goals
Practice encountered opponents, not a snapshot of the run. Do not migrate saves, add a menu mode, or implement an editor.

## Decisions
- Record contact at battle readiness. Independent browser markers avoid read-modify-write races and stay separate from history. Check them against the current catalog, not user-authored spawns.
- Use a fixed seed, fresh level-one party and existing battlefield validation and standalone controls. The practice route has no account, score or save owner. Return to the Local disclosure with the matching link focused.
- Test the catalog and malformed inputs in units, then drive the actual menu and HUD with desktop and touch profiles.

## Risks / Trade-offs
Discoveries are local, best effort and not retroactive; a marker is not proof of achievement. Reload starts over. Older formations must still match current enemies to qualify.
