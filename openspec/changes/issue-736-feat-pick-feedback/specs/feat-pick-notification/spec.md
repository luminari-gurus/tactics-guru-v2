# Spec Delta

## Purpose

Keep counts after reload, leave rewards accessible and retain explicit confirmation.

## ADDED Requirements

### Requirement: Earned choice feedback

The game verification suite SHALL demonstrate that the returned Party announces the gain once, a remount restores counts silently and only confirmed feats appear in play.

#### Scenario: Earned choice feedback under normal use

- **WHEN** a committed victory makes one or more new picks available
- **THEN** the returned Party announces the gain once, a remount restores counts silently and only confirmed feats appear in play.

### Requirement: Local opt-in choices

The private game SHALL expose only the oldest qualified choice for each eligible hero from Party, the second reward or final preparation. It SHALL preserve the reward while choosing.

#### Scenario: Return to combat
- **WHEN** a player confirms a choice and continues into a battle
- **THEN** only verified learned skills appear and the picker is unavailable until the next eligible resting checkpoint

#### Scenario: Rollback
- **WHEN** a private build pauses starts
- **THEN** an existing local player can continue or review recovery and an empty slot cannot start a run
