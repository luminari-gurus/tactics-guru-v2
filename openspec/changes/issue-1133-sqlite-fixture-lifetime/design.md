# Design

## Context

Node runs test cleanup hooks in registration order. Windows refuses to unlink databases while their owners are active.

## Decisions

Use one reverse-order cleanup stack per test, including servers and direct SQLite handles. Report cleanup failures even if an earlier release fails. Preserve Linux graceful shutdown checks and explicitly handle Windows process termination semantics.
