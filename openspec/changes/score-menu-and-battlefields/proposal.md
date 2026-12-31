# Proposal

## Why

Players can explore to music, yet the title and every encounter fall silent between action cues. Music can signal the terrain and give the menu its own identity.

## What Changes

- Add an original ElevenLabs instrumental for the menu, every generated biome, each authored board and the bonus pyramid.
- Offer visible playback and retry controls. Share the existing music choice with exploration, independent of battle effects.
- Select one loop from the active board and release it across transitions. Preserve the two exploration pieces and silent startup before interaction.

## Capabilities

### New Capabilities
- `game-music` covers soundtrack selection, playback, preferences and handoffs.

### Modified Capabilities
None. The existing battle-audio requirements govern short action cues. This extends the earlier exploration-only scope in the pending #180 change.

## Impact

#1137 affects packaged audio, the main menu, exploration playback and BattleScene across all hosts. No account, game state, replay, RNG, dependency or server changes.
