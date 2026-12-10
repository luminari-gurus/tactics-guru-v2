## ADDED Requirements

### Requirement: Revive fallen heroes after local Dungeon victory

A fresh local Dungeon run SHALL revive every fallen hero at exactly 1 HP after a victory. XP SHALL be awarded to survivors before recovery. The victory notice SHALL name each revived hero and their resulting HP.

#### Scenario: Two heroes fall
- **WHEN** the Fighter wins with the Ranger and Mage at zero HP
- **THEN** the Party shows both at 1 HP, each keeps their pre-battle XP, and the next encounter includes both at 1 HP

#### Scenario: Continue or retry a save
- **WHEN** the settled victory is saved, retried or reopened
- **THEN** the saved HP and recovery policy carry forward exactly once

#### Scenario: Earlier or ranked rules
- **WHEN** a run started under survivor-only recovery, without recovery, or under either pinned ranked ruleset wins
- **THEN** its fallen heroes retain zero HP under that run's original policy

#### Scenario: All heroes fall
- **WHEN** a Dungeon battle ends in defeat
- **THEN** the party remains defeated at zero HP
