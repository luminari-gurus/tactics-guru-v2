## ADDED Requirements

### Requirement: Lasting level-up feedback

When a Dungeon win raises a hero's level, the level-up text SHALL stay visible with the victory and recovery text until the next battle, travel or reload. Save messages, loot collection and movement SHALL NOT remove it.

#### Scenario: Automatic loot collection after a level-up

- **WHEN** a win raises a hero to level 2 and the party then collects the loot automatically
- **THEN** the status still names the hero, the new level, the healing and the learned abilities

#### Scenario: Reload after a level-up

- **WHEN** the player reloads after that win
- **THEN** the status no longer shows the level-up text, and the saved level and HP are unchanged
