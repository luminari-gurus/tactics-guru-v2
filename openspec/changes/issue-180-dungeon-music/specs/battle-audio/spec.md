## MODIFIED Requirements

### Requirement: Accessible gesture-controlled sound

Battle effects SHALL default to disabled until the player opts in. A visible keyboard-, touch- and mouse-operable control SHALL expose sound preference and availability, and request unlock directly in the enabling gesture. Muting SHALL stop active cues immediately. In-page battle restarts SHALL preserve the preference; reload SHALL restore an explicitly saved choice without bypassing browser gesture requirements.

#### Scenario: Explicit opt-in

- **WHEN** the player activates Enable sound using a real pointer or keyboard gesture
- **THEN** the browser unlock request starts in that gesture and the control reports enabled, blocked or unavailable without playing historical cues

#### Scenario: Mute and restart

- **WHEN** the player mutes during playback and restarts the battle
- **THEN** active playback stops, the new battle remains muted and no previous-battle cues play
- **AND** restarting while enabled retains the preference but still respects browser lock and visibility state

#### Scenario: Control layout and focus

- **WHEN** the player uses the sound control in portrait or landscape, including during an enemy presentation
- **THEN** its state is accessible, its target is usable and activation cannot reach the canvas or confirm an underlying action

#### Scenario: HTML5 elements arrive after enable or restart

- **WHEN** enabling precedes media loading or an enabled restart creates replacement media elements
- **THEN** the preference stays enabled but playback remains blocked with a Retry control until every current element is successfully primed in an explicit gesture
- **AND** suppressed batches and stale priming promises never play or unlock replacement elements

## ADDED Requirements

### Requirement: Separate device audio choices

Settings SHALL expose keyboard and touch controls for battle sound effects and dungeon music, disabled by default. Each choice SHALL persist separately from saves. Menus SHALL NOT load audio.

#### Scenario: Storage unavailable or malformed

- **WHEN** a stored value is invalid or browser storage rejects a change
- **THEN** invalid values do not enable audio, and the player can still control playback and play the game

#### Scenario: Change only one channel

- **WHEN** the player enables battle sound in Settings or mutes it in the HUD
- **THEN** the next visit reflects that choice if storage permits and music is unchanged

### Requirement: Opt-in exploration music

A visible Dungeon map SHALL use at most one lazy, compressed loop, selected deterministically from the run seed and floor depth. Playback SHALL require interaction, pause for interruptions and stop when leaving exploration.

#### Scenario: Return to a floor

- **WHEN** the player revisits or resumes a floor
- **THEN** the same variant is selected without a gameplay RNG draw or simultaneous playback

#### Scenario: Failure and interruption

- **WHEN** a request fails, stalls or is refused
- **THEN** a bounded retry is available by gesture without delaying input
- **AND** muting, hiding, opening a modal or leaving prevents late playback
