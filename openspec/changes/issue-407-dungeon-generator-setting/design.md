## Context

Dungeon floor descriptors already encode the generator version, floor seed, and map hash. The reader reconstructs geometry with those descriptors. Production local starts can use either the unsaved startup path or the reviewed replacement path.

## Goals / Non-Goals

**Goals** — Choose a starting layout and retain the resulting floor identity through normal save, recovery and return from deeper floors.

**Non-Goals** — Legacy generator imports, new save versions, deep-floor customization, and ranked rule changes.

## Decisions

- Store a single allowlisted generator ID in local storage. Use a native select under Advanced and give explicit feedback if it cannot save the choice.
- Resolve the preference when the player starts a local run. Pass the selected ID through local creation to the existing floor descriptor builder. Ranked admission, isolated testing, Continue, and deeper floor generation retain their own existing inputs.
- Reuse the saved floor descriptor for reproducibility and omit a second generator registry, metadata display or migration.

## Risks / Trade-offs

The alternative terrain changes stairs and encounter placement. Check ordinary and vault seeds, preserve RNG independence across the layout choices, and exercise an alternate layout through a legal floor clear and backtrack. Use both browser engines for Settings and save/Continue.
