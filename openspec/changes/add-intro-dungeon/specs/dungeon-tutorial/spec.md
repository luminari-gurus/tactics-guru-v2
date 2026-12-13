# Spec Delta

## Purpose
Let players learn the Dungeon loop in isolation before risking a seeded journey.

## ADDED Requirements

### Requirement: Optional, isolated practice
The game SHALL offer a separate local tutorial without changing normal starts, ranked rules, saves or records.

#### Scenario: Skip or return
- **WHEN** a player chooses New Game or Continue after practicing
- **THEN** the ordinary dungeon flow runs without any tutorial prerequisite or practice progress

#### Scenario: Resume
- **WHEN** the player reloads during practice exploration or battle
- **THEN** the last accepted tutorial state resumes with the same party, markers, loot and combat state

### Requirement: Teach a complete floor
The tutorial SHALL guide movement, labeled marker confirmation, post-victory recovery, item use and Guardian clearance in order.

#### Scenario: Scout checkpoint
- **WHEN** the player approaches the Normal marker
- **THEN** they can cancel without moving or confirm to enter an authored battle before the Guardian

#### Scenario: Recover and descend
- **WHEN** the player wins the skirmish
- **THEN** recovery applies, a Healing Draught can be collected and used, and defeating the Guardian unlocks stairs that complete the lesson
