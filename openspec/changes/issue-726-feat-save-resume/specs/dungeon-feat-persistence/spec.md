# Spec Delta

## Purpose

Keep the original HP, XP, gear, loot, replay identity and all other ledgers. Continue to reject backup promotion and unauthorized starts.

## ADDED Requirements

### Requirement: Durable feat choices

The game verification suite SHALL demonstrate that one choice and one revision survive reload, stale submissions cannot spend again and subsequent combat admits only the selected option.

#### Scenario: Durable feat choices under normal use

- **WHEN** two tabs confirm competing earned options from a single victory
- **THEN** one choice and one revision survive reload, stale submissions cannot spend again and subsequent combat admits only the selected option.
