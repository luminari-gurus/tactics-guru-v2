# Proposal

## Why

WebKit can report a different time origin while the same canvas is still connected. See #1091.

## What Changes

- Check the original document and canvas directly throughout the warm floor journey.

## Capabilities

No application behavior changes. This is a documentation, verification or development tooling change.

## Impact

Replace the clock comparison and exercise the retained Chromium and WebKit journeys.
