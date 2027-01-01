# Design

## Context

The provider can clear a cookie while session deletion fails after game access has already been withdrawn.

## Decisions

Use the verified provider session ID and issuer. Keep secrets out of the game database. Couple cleanup registration to game revocation or deletion, distinguish pending from confirmed completion, and make a bounded server-side retry safe after either response is lost. Preserve existing game denials and isolate other sessions. Keep hosting disabled.
