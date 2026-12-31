# Game music

## Purpose

Give players a recognizable instrumental score for the title and for each battlefield, with predictable control over playback.

## ADDED Requirements

### Requirement: Distinct scores for each setting

The game SHALL provide a dedicated menu theme and a different original instrumental loop for each generated biome and authored board, including the pyramid. Selection SHALL follow the actual battlefield across all battle modes and resumes, independent of difficulty, enemy roster, seed and profile revision.

#### Scenario: Returning to battle
- **WHEN** a player starts or resumes a battle in Dungeon, practice, a short run or standalone play
- **THEN** the same environment selects the same theme, and a different environment selects a distinct recording

#### Scenario: Exploration
- **WHEN** the player returns to exploration after combat
- **THEN** the existing floor selection resumes with no battle music playing

### Requirement: One optional music channel

The game SHALL remember one music choice across the menu, exploration and battle, independently of action effects. It SHALL provide accessible play, mute and recovery controls, request only the selected track after interaction, and keep each shipped theme within 768 KiB.

#### Scenario: Cold visit
- **WHEN** the player loads the menu without interacting
- **THEN** a visible play control is available and no music bytes are requested
- **WHEN** the player requests music by touch, keyboard or mouse
- **THEN** the title theme loops until interrupted, muted or leaving the menu

#### Scenario: Saved mute
- **WHEN** a player mutes music and changes routes or reloads
- **THEN** music stays off until enabled and battle sound effects retain their own setting

### Requirement: Music lifecycle and recovery

Only one loop SHALL play at once. Playback SHALL pause when hidden or unfocused and during gameplay dialogs. Leaving the active scene, ending combat or starting a cutscene SHALL silence its music. Failed starts SHALL offer a bounded retry path without blocking play or affecting simulation, saves or replay.

#### Scenario: Interruption
- **WHEN** a player opens a gameplay dialog and returns
- **THEN** only the current track can resume, if music remains enabled

#### Scenario: Late completion
- **WHEN** playback fails, times out or settles after restart
- **THEN** the player can continue playing and retry a current failure, and no stale track or status replaces the current one
