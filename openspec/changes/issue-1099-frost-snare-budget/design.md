# Design

## Context

The uninterrupted Frost Snare journey can take more than 30 seconds on a busy runner.

## Decisions

Keep cancellation, invalid targeting, accepted cast, save and reload in the same page history. A 60 second test limit gives roughly twice the observed 30.7 second tail. Individual expectations, other tests and global deadlines keep their limits.
