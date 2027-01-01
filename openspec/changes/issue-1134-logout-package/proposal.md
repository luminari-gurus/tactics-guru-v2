# Proposal

## Why

The combined Worker dry run on #1138 pins nine game migrations. The logout recovery increment for #1134 adds one required game table. See #1134.

## What Changes

- Check the exact migration filenames against the bundled logout implementation. Reject a missing implementation or unmatched SQL file.

## Capabilities

No application behavior changes. This is a documentation, verification or development tooling change.

## Impact

Check both valid migration sets and reject inconsistent packages. Run standalone and integrated dry runs.
