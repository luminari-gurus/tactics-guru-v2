## Purpose

Give players stable visual landmarks and a readable pool of light while exploring a Dungeon floor.

## ADDED Requirements

### Requirement: Stable biome decoration
Dungeon SHALL project coherent terrain patches from the floor seed, biome version, decoration version and cell coordinates, independently of art selection and simulation state.

#### Scenario: Repainting known terrain
- **WHEN** a player switches art, revisits a floor or restores it from a save
- **THEN** known cells retain their patch identities, terrain meanings and marker semantics, including when an art tile fails to load

### Requirement: Wall-aware party light
Dungeon SHALL apply static distance-based lighting to discovered cells in current wall-aware sight within two cardinal steps of the party.

#### Scenario: Moving past a wall
- **WHEN** the party moves or enters another floor
- **THEN** the light follows its new position, lights the visible wall face and leaves occluded and remembered cells unlit

#### Scenario: Inspecting the grid
- **WHEN** viewing lit and shaded cells using keyboard or touch
- **THEN** movement controls, focus, markers and the fog hatch stay readable and only visible live encounters appear
