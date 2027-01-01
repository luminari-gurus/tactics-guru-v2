# Spec Delta

## Purpose

Preserve the selected checkpoint, the existing timeout and all readiness checks.

## ADDED Requirements

### Requirement: Dungeon reload readiness

The game verification suite SHALL demonstrate that the same progress and usable compass return with a ready screen and valid snapshot.

#### Scenario: Dungeon reload readiness under normal use

- **WHEN** a saved dungeon is reloaded while testing locked stairs
- **THEN** the same progress and usable compass return with a ready screen and valid snapshot.

### Requirement: Failed requests across repeated navigations

The failure attachment SHALL retain the count of observed main-frame navigations at request start for tracked requests. It SHALL leave the association unknown if tracking capacity was exhausted.

#### Scenario: Same asset fails twice across reload

- **WHEN** the same stylesheet fails on entry and reload and later console noise evicts the request starts
- **THEN** both failures retain distinct start boundaries without recording query strings or response content.
