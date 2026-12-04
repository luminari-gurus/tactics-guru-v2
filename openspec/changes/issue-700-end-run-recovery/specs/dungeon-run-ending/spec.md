## Purpose

Allow players to end a local or ranked dungeon while preserving any progress that has not been retired by a committed end.

## ADDED Requirements

### Requirement: Cancel or retry an uncommitted end
The Dungeon SHALL allow cancellation while a confirmed End Run is waiting for save access or pending saves. It SHALL offer an explicit retry after save contention and prevent a dismissed request from ending the run later.

#### Scenario: Dismiss with another tab holding the primary lock
- **WHEN** a player dismisses an uncommitted End Run while another tab holds the primary save lock
- **THEN** the player can continue from the same dungeon state and release of the lock causes no delayed abandonment or navigation

### Requirement: Report the durable end outcome
The Dungeon SHALL use the persistent end receipt as the authority for completion. It SHALL offer a recheck when receipt readback is inconclusive and SHALL report retained progress only when the end is known to have been refused.

#### Scenario: First readback fails after a successful write
- **WHEN** a later read confirms the receipt exists
- **THEN** the player returns to the menu and cannot resume the ended run through Continue or reload

#### Scenario: Storage remains unreadable
- **WHEN** the app cannot establish whether the end committed
- **THEN** the dialog states the uncertainty and offers a recheck before another write attempt

### Requirement: Preserve local and ranked ending
End Run SHALL work from both the overworld and battle grid. A ranked end SHALL abandon the attempt without a score.

#### Scenario: Ranked player confirms End Run
- **WHEN** an active ranked journey ends from either screen
- **THEN** local continuation is sealed and ranked retirement is recorded as abandonment without a finish submission
