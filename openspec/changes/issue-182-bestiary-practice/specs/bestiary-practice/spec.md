## ADDED Requirements

### Requirement: Discover foes by playing
Local Records SHALL list only registered compositions encountered in a regular Dungeon battle on this browser.

#### Scenario: First contact
- **WHEN** an ordinary Dungeon fight becomes playable, including a resumed fight
- **THEN** its composition is available once, independently of victory and without revealing other floor encounters

#### Scenario: No usable discovery
- **WHEN** storage is inaccessible or an entry is invalid
- **THEN** the unavailable fight cannot start and other gameplay remains usable

### Requirement: Isolated practice
Practice SHALL use a validated copy of a registered encounter with a fresh party and no journey persistence or ranked submission.

#### Scenario: Rehearsal
- **WHEN** a player selects a discovered composition by keyboard or touch
- **THEN** the same opponents appear on a repeatable board and a reload discards progress

#### Scenario: Exit
- **WHEN** a player leaves mid-fight or after the outcome
- **THEN** they can return to the selected Bestiary entry with saves, scores and ranked state unchanged

#### Scenario: Invalid requests
- **WHEN** an illegal deployment, conflicting route or undiscovered composition is requested
- **THEN** no practice or substitute scoring session starts
