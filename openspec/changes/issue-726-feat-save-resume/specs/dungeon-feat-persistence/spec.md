# Spec Delta

## Purpose

Keep the original HP, XP, gear, loot, replay identity and all other ledgers. Continue to reject backup promotion and unauthorized starts.

## ADDED Requirements

### Requirement: Durable feat choices

The game verification suite SHALL demonstrate that one choice and one revision survive reload, stale submissions cannot spend again and subsequent combat admits only the selected option.

#### Scenario: Durable feat choices under normal use

- **WHEN** two tabs confirm competing earned options from a single victory
- **THEN** one choice and one revision survive reload, stale submissions cannot spend again and subsequent combat admits only the selected option.

### Requirement: Protected local progression

A private opt-in build SHALL bind local Dungeon and short-run progress to the reviewed mode and both existing save slots. Pausing starts SHALL preserve continuation.

#### Scenario: Owner chooses recovery
- **WHEN** only a readable live backup remains and the owner explicitly confirms recovery
- **THEN** the same bytes become primary only if both slots are unchanged and the backup stays intact

#### Scenario: Occupied or incompatible storage
- **WHEN** a start finds either slot occupied or a review finds mixed, ended or invalid records
- **THEN** no replacement occurs and existing bytes remain available for export

#### Scenario: Active Continue
- **WHEN** the player continues a valid encounter after earning a choice
- **THEN** replay reconstructs the exact accepted state with only learned actions, and settlement awards XP once

### Requirement: Retain accepted combat statistics

Tagged Dungeon progression SHALL reduce accepted combat events against the resting statistics exactly once during replay and settlement.

#### Scenario: Continue and finish an active encounter
- **WHEN** a saved encounter with movement and kills is resumed and settled
- **THEN** the final counts include accepted actions, exclude opponent movement and retain the exact encounter and command boundary on victory or defeat

### Requirement: Acknowledge the entire accepted queue

The local battle HUD SHALL indicate that saving is in progress while any accepted command still awaits verification.

#### Scenario: Two accepted commands precede a delayed write
- **WHEN** the first write completes with a second command pending
- **THEN** the HUD continues to indicate saving and an immediate reload after the eventual saved notice recovers both commands
