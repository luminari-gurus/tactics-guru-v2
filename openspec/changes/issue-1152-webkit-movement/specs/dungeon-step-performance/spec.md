# Spec Delta

## Purpose

Preserve lock and save semantics, map focus, the connected canvas and the original 60-move measurement.

## ADDED Requirements

### Requirement: Saved movement responsiveness

The game verification suite SHALL demonstrate that all 60 revisions are saved in order and both dispatch and movement-frame p95 stay within 33.4 ms.

#### Scenario: Saved movement responsiveness under normal use

- **WHEN** the party alternates between two visible cells on a warm floor
- **THEN** all 60 revisions are saved in order and both dispatch and movement-frame p95 stay within 33.4 ms.
