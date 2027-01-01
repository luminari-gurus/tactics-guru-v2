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

### Requirement: Recover when the main module cannot run

A built Dungeon document SHALL offer a manual reload when its root module fails to load, without reading, rewriting or clearing the save. It SHALL leave unrelated resource errors and ordinary app recovery to their owners.

#### Scenario: Entry script fails during a saved reload
- **WHEN** the document finishes loading and its root module emits an error
- **THEN** the shell replaces Loading with an alert and keyboard or touch reload control, and a successful user-requested reload resumes the original checkpoint
