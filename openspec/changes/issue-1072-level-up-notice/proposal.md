## Why

After a win, automatic loot collection replaces the level-up message about 0.4
seconds after it appears ([#1072](https://github.com/luminari-gurus/tactics-guru-v2/issues/1072)).
Automatic collection is the default, so most players cannot read it.

## What Changes

- Show level-up text with the victory and recovery text, for the same length of time.
- Remove the separate path that carried level-up text through queued saves.

Loot, save contents and the timing of the automatic step stay the same.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dungeon-victory-recovery`: the victory presentation also keeps level-up text.

## Impact

`DungeonSession` status text and its tests. No save format or rules change.
