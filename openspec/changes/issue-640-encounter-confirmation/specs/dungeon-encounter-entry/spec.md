# Dungeon encounter entry

## Purpose

Help players identify nearby dungeon fights and deliberately choose which encounter to enter.

## ADDED Requirements

### Requirement: Adjacent encounter identity

The exploration map SHALL identify each currently visible live encounter by kind and show the direction and short roster name of each cardinally adjacent live encounter.

#### Scenario: Two adjacent encounters
- **WHEN** the party stands next to two different uncleared markers
- **THEN** each marker has a distinct direction in the visible adjacent list
- **AND** each description identifies its selected encounter kind and roster

#### Scenario: Cleared and remembered markers
- **WHEN** the party sees a cleared marker or remembers a cell outside current sight
- **THEN** the map retains the existing explored, cleared, loot and stair presentation rules

### Requirement: Deliberate contact

An attempted cardinal step onto a live encounter marker SHALL present an accessible confirmation naming that encounter before accepting an exploration command.

#### Scenario: Cancel or Escape
- **WHEN** the player dismisses the prompt
- **THEN** the party remains at the origin with unchanged gameplay progress and enemy movement
- **AND** focus returns to exploration

#### Scenario: Confirm with another live marker nearby
- **WHEN** the player confirms the displayed marker and the step is still valid
- **THEN** exactly one accepted step enters that slot using the original party tile and contact tile
- **AND** other monsters do not move or select a fight during contact

#### Scenario: Confirmation fails to publish
- **WHEN** the reviewed command is stale or its save is refused
- **THEN** the app reports the refusal and leaves the party out of combat

### Requirement: Existing entry and continuation paths

Ordinary movement, the explicit Enter encounter control on legacy occupied-cell saves, and continuation of an accepted battle SHALL retain their existing behavior.

#### Scenario: Reload after acceptance
- **WHEN** the player reloads a saved battle from a confirmed contact
- **THEN** the same saved encounter resumes without a second review
- **AND** ranking and replay use the existing accepted walk input

#### Scenario: Save writer in another tab
- **WHEN** the player opens an already committed battle while a different tab owns the save-writer lock
- **THEN** the battle opens from the accepted snapshot
- **AND** fresh encounter publication and subsequent saves still require write admission.
