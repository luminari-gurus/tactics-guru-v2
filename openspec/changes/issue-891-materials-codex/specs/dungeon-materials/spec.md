## Purpose
Let dungeon players inspect collected materials and discover missing ones without changing progress.

## ADDED Requirements

### Requirement: Inspect account materials
The ordinary overworld SHALL offer a read-only inventory and complete codex with text rarity, origin, ownership and stack limits.

#### Scenario: Empty or partial collection
- **WHEN** the player opens Materials
- **THEN** inventory shows owned stacks grouped by biome or Universal, or an explicit empty message, and the codex includes every known material even at zero.

#### Scenario: Keyboard or touch navigation
- **WHEN** the player switches views, scrolls or dismisses the dialog
- **THEN** controls support keyboard and 44px touch targets, movement stays locked until close, focus returns to the launcher and the dungeon revision is unchanged.

### Requirement: Respect account boundaries
The dialog SHALL use the current account provider only and SHALL NOT write to it.

#### Scenario: Missing or unreadable account
- **WHEN** a signed-in profile is unavailable or a load fails
- **THEN** ownership is unavailable rather than empty and the codex does not substitute another account.

#### Scenario: Testing or tutorial entry
- **WHEN** opening the transient Dungeon route or tutorial
- **THEN** the launcher is absent and the materials feature does not access account storage.
