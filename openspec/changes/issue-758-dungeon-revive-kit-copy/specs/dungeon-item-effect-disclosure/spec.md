## ADDED Requirements

### Requirement: Explain the Revive Kit before commitment
Dungeon preparation UI SHALL describe the Revive Kit as restoring a fallen hero to the item-defined percentage of maximum HP, rounded down with a minimum of 1 HP. Owned inventory and the legacy reward choice SHALL show that description without requiring the player to activate an item action. The use confirmation SHALL continue to preview the exact resulting HP before consumption.

#### Scenario: The party owns a kit
- **WHEN** a player opens Owned items while holding a Revive Kit
- **THEN** the kit description is visible even when all heroes are standing
- **AND** existing use eligibility is unchanged

#### Scenario: A saved reward offers a kit
- **WHEN** a legacy Dungeon reward offers a Revive Kit
- **THEN** its description is visible before the player chooses whether to claim it

#### Scenario: A fallen hero is a valid target
- **WHEN** the player reviews using a Revive Kit on a fallen hero
- **THEN** the confirmation shows exact resulting HP before the kit is consumed
- **AND** canceling leaves the party and inventory unchanged
