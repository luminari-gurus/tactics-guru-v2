## ADDED Requirements

### Requirement: Skeleton Archer combat profile
The current local Dungeon SHALL give Skeleton Archer Bone Arrow, piercing resistance, bludgeoning vulnerability and immunity to Weakened and debuff-tagged statuses. Inspection SHALL expose the profile. Other units SHALL acquire traits only through their own definitions.

#### Scenario: Bone Arrow
- **WHEN** the archer has a living hostile target at Manhattan range 2–4 with clear line of sight
- **THEN** its ordinary attack roll uses Bone Arrow with base damage 2 and piercing type.

#### Scenario: Damage interaction
- **WHEN** a typed attack hits the archer
- **THEN** apply base and profile modifiers, then the packet's critical multiplier, halve piercing or double bludgeoning, floor once and apply a minimum of one before clamping HP. Untyped attacks and force missiles retain their existing rules.

#### Scenario: Status immunity
- **WHEN** an effect-only cast matches the target's immune status ID or tag
- **THEN** preview and resolution reject before rolling or spending, and the AI excludes that cast.

### Requirement: Deterministic compatibility
The Dungeon SHALL preserve selected rosters and RNG while pinning each run to its original combat content.

#### Scenario: Continue an encounter
- **WHEN** a run is resumed or a ranked v1 or v2 replay is rebuilt
- **THEN** its policy selects the original abilities and traits and continuation produces the same events and outcome as uninterrupted play.
