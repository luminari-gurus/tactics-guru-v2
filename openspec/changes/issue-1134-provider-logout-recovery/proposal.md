# Proposal

## Why

The provider can clear a cookie while session deletion fails after game access has already been withdrawn. See #1134.

## What Changes

- Persist a session-specific cleanup request with the game operation and drain it independently of browser credentials.

## Capabilities

### New Capabilities

- `provider-session-cleanup` covers durable logout after game access ends.

## Impact

Implement durable recovery on both game DELETE routes and direct sign-out. Exercise failed writes, response loss, cookie-free retry and isolation. Document separate hosted qualification.
