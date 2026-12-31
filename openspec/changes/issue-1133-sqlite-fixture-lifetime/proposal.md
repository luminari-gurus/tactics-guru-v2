# Proposal

## Why

Node runs test cleanup hooks in registration order. Windows refuses to unlink databases while their owners are active. See #1133.

## What Changes

- Order test teardown by resource ownership and wait for child exits before directory removal.

## Capabilities

No application behavior changes. This is a documentation, verification or development tooling change.

## Impact

Fix fixture lifetime and exercise rollover and the complete real-database suite on Windows and Linux with OpenSSL.
