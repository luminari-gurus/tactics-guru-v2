# Dungeon victory recovery

## Purpose

Give local dungeon parties a bounded recovery opportunity after wins and carry the awarded HP into subsequent encounters and saved continuation.

## ADDED Requirements

### Requirement: Bounded recovery on victory

Each accepted win in a newly started local Dungeon run SHALL restore `ceil(missing HP / 4)` to each living hero after XP and level-up healing resolve. Recovery SHALL use the hero’s post-award maximum HP and preserve defeat and item consumption.

#### Scenario: Wounded party wins

- **WHEN** a local Dungeon win leaves the Ranger at 5 of 17 HP without a level-up, another survivor at full health, and one hero at zero HP
- **THEN** the Ranger carries 8 HP forward, the full-health survivor stays full, and the fallen hero stays at zero

#### Scenario: Level-up and final encounter

- **WHEN** the party defeats a Guardian and one survivor levels up
- **THEN** the established level-up heal fills that survivor's HP, eligible wounded survivors get their recovery once, and floor completion, loot and descent follow the existing victory rules

#### Scenario: Defeat or stale battle callback

- **WHEN** the party loses or an already-settled victory callback repeats
- **THEN** the callback awards zero additional recovery

### Requirement: Visible and durable recovery

The victory presentation SHALL name each recipient and show their actual recovery amount. Recovered HP and the run’s recovery rule SHALL travel through the existing save boundary with the rest of the accepted victory.

#### Scenario: Save and Continue

- **WHEN** the player wins, saves, revisits the floor or reloads, and enters the next encounter
- **THEN** the victory feedback shows the original award, saved and carried HP include it exactly once, and Continuing loads the totals without repeating the award

#### Scenario: Saved victory write is refused

- **WHEN** the battle is won but the follow-up save is refused
- **THEN** the screen shows the recovery and the existing save failure, and a retry writes the already-settled HP once

#### Scenario: A different save is present after a refused victory write

- **WHEN** another tab has saved a different dungeon while this tab retains a won battle in memory
- **THEN** Retry requires confirmation of replacement, Cancel preserves both slots, and confirmation only writes against the reviewed slot bytes

### Requirement: Run rules survive reload and ranked replay

A run SHALL keep its recovery rule from creation across primary and backup Continue. Previously created runs and ranked v1 SHALL retain their original victory settlement.

#### Scenario: Existing run or ranked attempt wins

- **WHEN** an existing pre-feature save or a ranked v1 attempt is continued through victory
- **THEN** that run uses its original HP settlement, and the ranked verifier produces the existing result and checkpoint hashes for pinned inputs
