# Leaderboard access

## Purpose

Allow leaderboard accounts to work independently of the player's choice to share analytics.

## ADDED Requirements

### Requirement: Account access is independent of analytics
The game SHALL use the verified account and server permissions for Global Records and ranked play without sending player IDs to an analytics service.

#### Scenario: Privacy enabled
- **WHEN** a signed-in player disables telemetry
- **THEN** the player can read permitted standings and request a ranked start

#### Scenario: Account changes
- **WHEN** the active account changes
- **THEN** the prior account's private results disappear before the new profile is shown

### Requirement: Independent server controls
The game SHALL preserve the API's separate public read, new admission and owner-only recovery decisions.

#### Scenario: Admissions closed
- **WHEN** the API refuses new attempts
- **THEN** a player can still choose local play or recover an already issued attempt with its own key

#### Scenario: Public board closed
- **WHEN** public reads are closed
- **THEN** Global Records explains that state and local records remain available
