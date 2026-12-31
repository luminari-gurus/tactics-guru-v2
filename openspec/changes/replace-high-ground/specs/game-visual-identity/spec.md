# Game visual identity

## Purpose

Players see the same art direction from the title through a run without selecting a theme or knowing a special URL.

## ADDED Requirements

### Requirement: Normal entry

The game SHALL present The Sky Below on ordinary entry, navigation, restart and resume. A query string, stored theme preference or alternate build MUST NOT be required to see it.

#### Scenario: Open the homepage and start a battle
- **WHEN** a player opens the bare site and selects Standalone battle
- **THEN** the title shows the painted doorway with clear choices and Forest Ruins shows a valley beneath the arches with the new marks and matching legend

#### Scenario: Resume on an existing device
- **WHEN** a player selects Continue with a save created before the change
- **THEN** the same map or active encounter resumes with its progress intact and the same visual treatment as a fresh start

#### Scenario: Follow an old link
- **WHEN** a player revisits a battle link containing a former study option
- **THEN** the option cannot select a different theme and the battle remains usable under the player's motion settings

### Requirement: One combat interface

All playable maps SHALL use the same readable combat signals in Rail and Radial. Scenery SHALL respect the actual map and remain independent of combat, picking, confirmation and replay.

#### Scenario: Change regions
- **WHEN** play moves between Forest Ruins, Desert and another region
- **THEN** the environment changes, the desert stays dry and the actor, sides, valid target, danger and cancellation remain identifiable without relying on colour

#### Scenario: Missing artwork or reduced motion
- **WHEN** a painting fails, motion is reduced or the player turns weather off
- **THEN** legal actions and visible focus remain available in the same interface, with static feedback where needed and no incidental command or save change

### Requirement: Continuity outside battle

The title, Dungeon, party, inventory, rewards, records, settings and dialogs SHALL share the same typography, focus and warning cues. The exploration map SHALL distinguish current sight, memory and the unknown without revealing hidden content.

#### Scenario: Play and return
- **WHEN** a player starts New Game, explores, confirms an encounter, returns, inspects equipment and opens a save dialog
- **THEN** the same visual language continues throughout, discovered information follows the existing sight rules, loss is explicit and dialog cancellation restores focus without altering progress
