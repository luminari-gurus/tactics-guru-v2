# Design

## Context

Every save policy requires three cleared slots to descend. Ordinary local floors roam and share a primary/backup pair with ranked play. The menu and defeat handoff can also publish to device records.

## Goals / Non-Goals

Teach movement, entry confirmation, recovery, loot, item use and stairs with real combat. No forced first run, progression transfer, alternate combat rules, extra recap or separate tutorial progress database.

## Decisions

- Start from a scout checkpoint: the middle encounter was already cleared. Pin a tested forest seed with an authored Normal battle and Guardian, a Healing Draught for the next victory and a short walk east. Keep the two markers in place for guidance. The Normal victory must precede the Guardian.
- Use the same step, combat, recovery, pickup, item, travel and save validators. Only an explicit tutorial session selects practice behavior; the seed alone never selects it. Derive lessons from accepted state. The saved stair arrival is the completion boundary, not a playable second floor.
- Prefix the entire storage provider, not just the primary key. No ranked client, history writer or regular defeat handoff. A distinct menu link leaves New Game and Continue unchanged.

## Risks / Trade-offs

A content revision could invalidate the route. A legal playthrough pins its rewards and progression and tests reload. Practice saves are local only and cannot be promoted to normal runs.
