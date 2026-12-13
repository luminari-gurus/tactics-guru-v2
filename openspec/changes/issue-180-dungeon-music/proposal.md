# Remember sound and add optional dungeon music

## Why

#180 asks for a soundtrack that respects the existing silent-by-default experience and retains the player's choices between visits.

## What Changes

Add independent Settings switches and a floor-specific exploration loop with local mute/retry. Keep the battle cue and recovery path, including #412, intact.

## Capabilities

### Modified Capabilities

- `battle-audio`: retain explicit choices and allow a separate exploration soundtrack.

## Impact

Settings, dungeon presentation, battle host initialization, small public MP3s, and their acceptance tests. No gameplay, network service or save schema changes.
