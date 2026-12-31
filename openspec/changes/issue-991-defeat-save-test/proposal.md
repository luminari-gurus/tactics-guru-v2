## Why

The defeat save test fails intermittently ([#991](https://github.com/luminari-gurus/tactics-guru-v2/issues/991)).
#1000 fixed the save ordering. On portrait WebKit the test can still stop before
its save checks, because it waits for the defeat clip to play and the game closes
a clip that has not started within two seconds.

## What Changes

- Stop waiting for clip playback in the pending-save defeat tests. They still require the defeat dialog.
- Repeat the case on desktop Chromium and portrait WebKit.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. Runtime behavior does not change.

## Impact

One shared test body in `tests/dungeon.spec.ts`. The primary save and backup checks stay the same.
