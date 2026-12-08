## Purpose

Let local Dungeon players choose the starting floor layout and reproduce that floor from its existing saved identity.

## ADDED Requirements

### Requirement: Advanced starting floor layout preference

Settings SHALL provide a labeled Advanced control for Rooms, Sector graph and Arena. The preference SHALL survive browser reload when storage is available. Missing or invalid preferences SHALL resolve to Rooms, and failed writes SHALL be reported to the player.

#### Scenario: Select an alternate layout

- **WHEN** the player selects Arena and reloads the menu
- **THEN** Settings shows Arena as the chosen layout

### Requirement: Apply layout at local run creation

Starting a new local Dungeon SHALL use the selected generator on Floor 1. The current policies SHALL govern ranked, isolated testing, and deeper floor generation. Floor generation SHALL retain its separate seed stream.

#### Scenario: Start a local Dungeon

- **WHEN** the player starts a new local Dungeon with Sector graph selected
- **THEN** the starting floor uses the Sector graph descriptor, and the existing descriptor records its seed, generator version and hash

### Requirement: Preserve generated floors

Changing the preference SHALL affect future local starts and SHALL leave already-generated floors intact. Continue, recovery and return visits SHALL reconstruct the existing floor using its saved descriptor.

#### Scenario: Continue after changing the preference

- **WHEN** the player chooses Arena while a Rooms dungeon is saved, then continues that dungeon
- **THEN** the saved floor keeps its Rooms layout and progress
