# Design

## Context

WebKit can report a different time origin while the same canvas is still connected.

## Decisions

Retain handles to the original document and canvas across reward, recovery and timed steps. Assert live identity and a single canvas before and after. A navigation destroys those handles. Keep the existing step samples and performance bounds.
