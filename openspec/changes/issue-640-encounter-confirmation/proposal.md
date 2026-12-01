# Proposal

## Why

Players need to know which fight they are about to enter and be able to back out before committing. Adjacent markers currently share a symbol and touching one immediately starts battle.

## What Changes

- Show the direction, encounter kind and short roster name for adjacent, visible encounters.
- Review a step onto a live marker in the existing confirmation dialog. Confirm enters that exact encounter and Cancel or Escape returns control to exploration.
- Verify the contact order when another marker is nearby and retain the existing save, Continue and replay boundaries.

## Capabilities

### New Capabilities

- `dungeon-encounter-entry` covers encounter identity and deliberate entry from dungeon exploration.

### Modified Capabilities

## Impact

Dungeon exploration UI and its shared entry lookup, focused tests and the dungeon guide. See [issue #640](https://github.com/luminari-gurus/tactics-guru-v2/issues/640) and its [implementation handoff](../../../docs/ongoing-projects/issue-640-encounter-confirmation-plan.md).
