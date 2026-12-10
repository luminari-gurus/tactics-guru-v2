## ADDED Requirements

### Requirement: Consistent short-run presentation
Preparation and battle SHALL show the same numbered, title-cased encounter name. The Rewards section SHALL appear only when the party has a reward offer.

#### Scenario: Start the first encounter
- **WHEN** the player prepares a fresh party and starts the first encounter
- **THEN** both screens show “Encounter 1 of 3 · Forest Ruins”
- **AND** preparation shows Owned items directly after Party

#### Scenario: Claim a reward
- **WHEN** the player earns a reward
- **THEN** Rewards appears between Party and Owned items with the available choices
- **AND** confirming a claim removes Rewards from the next preparation screen

### Requirement: Consistent secondary mode links
The Dungeon and main menu SHALL link to the same base-aware destinations for Run, Battle and Map.

#### Scenario: Choose a secondary destination
- **WHEN** the player follows either menu's Run or Battle link
- **THEN** the matching mode opens with its fresh-entry query
- **AND** each Map link opens the map inspection path under the configured base
