# Proposal

## Why

The leaderboard pilot connected account access to analytics consent. #676 moves admission and public standings decisions to the leaderboard API.

## What Changes

- Use the authenticated profile for Global Records and the existing API for new starts and recovery.
- Stop sending account identifiers to analytics for access checks. Retain privacy preferences and guest play.
- Verify production builds locally and separate the live rollout from code review.

## Capabilities

### New Capabilities

- `leaderboard-access` covers entry, admission, recovery and account isolation.

### Modified Capabilities

None.

## Impact

Menu, dungeon entry, telemetry notice, account integration tests and operator documentation. No API schema change.
