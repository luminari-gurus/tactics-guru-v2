# Design

## Decisions

- **One entry, no cache type.** Only one battle is active at a time. A single-entry prototype performed like a 16-entry one, so there is no capacity, eviction policy or new module.
- **Key: `canonical({ seed, selection })`.** The content catalog is derived from the selection, so the key covers every input to `resolveBattlefield`. With one entry there is nothing to gain from hashing the key.
- **Remember successes only, and keep every check live.** The entry holds what the generator produced, never what a save claimed. A tampered descriptor is still compared and rejected on each call, and a changed party still changes the hero spawns.

## Rejected

- Caching the other two `resolveBattlefield` calls: floor creation runs once per floor, and save admission already skips repeats through `admittedEncounters`.
- Rewriting `routeDistances`: enemy AI depends on its ordering, and the repeated calls are the actual problem.
- Sharing fixtures, cutting replays, adding workers or raising budgets: each weakens the gate or hides the repeated work.

## Risk

If a later change makes the catalog depend on something outside the selection, the key must include it. The code comment states this.
