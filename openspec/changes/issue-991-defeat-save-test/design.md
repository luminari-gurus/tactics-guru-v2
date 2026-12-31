## Decision

These tests need a defeat that is accepted while its save is still pending. The
dialog, the saved phase and the clip request already prove that. Playback adds a
dependency on how fast the browser starts decoding, which other tests cover.

Raising the game's two-second limit was rejected: it would make players wait
longer behind a clip that may never start.
