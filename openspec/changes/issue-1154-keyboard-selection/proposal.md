# Desktop keyboard coverage

## Why

A shared keyboard tag now includes horizon and contrast cases. The map-only assertion fails on legitimate coverage. See #1154.

## What Changes

- Check each family independently using the existing reporter.

## Capabilities

### New Capabilities

- `desktop-keyboard-selection` covers desktop keyboard coverage.

## Impact

Preserve exact titles, tags and multiplicity for the two map cases and twelve other desktop cases. Keep the touch case on every profile.
