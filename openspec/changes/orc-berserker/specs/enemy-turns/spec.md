## ADDED Requirements

### Requirement: Berserker turn and recovery
An Orc Berserker SHALL gain one Blood Frenzy accuracy stack (maximum three) after positive HP damage and suffer two points of Reckless Exposure AC loss on resolving a charge, even on a miss. Each effect SHALL last through two owner turn ends including the application turn, refreshing independently and clearing on defeat or battle end.

#### Scenario: Bounded charge
- **WHEN** the enemy chooses a legal charge of at least three steps
- **THEN** it spends movement and action once, resolves crossings before its base-six melee attack, and uses pre-hit accuracy at the endpoint

#### Scenario: No partial attack
- **WHEN** the route is short, blocked or over budget
- **THEN** the intent fails before consuming state or dice

#### Scenario: Readable risk
- **WHEN** an Orc can choose its attack
- **THEN** it compares the charge's expected benefit against exposure without future rolls, and the HUD shows the effects of its decision

#### Scenario: Local recovery
- **WHEN** a new local Quarry encounter containing the Orc is resumed or replayed
- **THEN** its selection and combat effects are deterministic, while old policies and ranked battles retain their original behavior
