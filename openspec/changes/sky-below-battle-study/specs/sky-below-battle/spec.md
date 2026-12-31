# The Sky Below battle study

## Purpose
Let players compare illustrated depth and clear tactical cues with the existing presentation of the same battle.

## ADDED Requirements

### Requirement: Perceived height without a changed board
An opt-in battle SHALL draw a valley below Forest Ruins, masonry on its exposed front and grounded actors. A dry Desert comparison SHALL retain its distinct material. The game SHALL preserve real elevation, walkability, camera fit, selection and occlusion, including when a decorative asset fails.

#### Scenario: Follow a tile
- **WHEN** a player zooms, pans and picks a raised tile on the study board
- **THEN** the decorations stay behind the correct silhouette and the same tile and legal actions are available as in the default view

#### Scenario: Leave the study
- **WHEN** a battle runs without the study
- **THEN** its default presentation and resource set remain independent of the new paintings

### Requirement: Coherent order signals
Both control styles SHALL distinguish actor, sides, intent, availability, danger, health and forecast with values, shapes and text that survive grayscale and preserve focus and explicit confirmation.

#### Scenario: Inspect and withdraw
- **WHEN** the Ranger previews a move or attack and cancels
- **THEN** the real preview is readable at the projected position and cancellation leaves no false committed order or stale mark

### Requirement: Atmospheric motion belongs to presentation
The study SHALL stage a forest shower, light break, rising spray and Ranger action in the existing timing and respect motion and lifecycle boundaries. No weather shall affect game state.

#### Scenario: Quiet or interrupted view
- **WHEN** reduced motion or the still atmosphere is selected or the encounter is suspended
- **THEN** ambient motion stops, prompts remain legible and no accumulated clock time or listener survives a scene replacement

#### Scenario: Accepted attack
- **WHEN** High Shot resolves at either pace
- **THEN** feedback reflects the accepted event at the original impact and completion times with a static fallback
