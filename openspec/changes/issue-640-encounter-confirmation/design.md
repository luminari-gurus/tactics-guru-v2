# Design

## Context

The dungeon reducer enters an occupied live destination before it applies an exploration tick. The session publishes accepted steps through its save and ranked replay boundaries. The app currently forwards all map inputs immediately.

## Goals / Non-Goals

Add a review between map input and accepted contact. Keep fog, pursuit, command and save formats, and battle rules outside the change.

## Decisions

- Capture the rendered dungeon identity, floor, revision and destination in the shared map input path. Use the same uncleared-slot lookup as the reducer. Direction, marker kind and the roster name come from current selection data.
- Use the existing choice dialog and normal session step. A canceled prompt issues no gameplay command. While a confirmed step awaits the writer, exploration input stays locked. The session retains the final stale and save checks.
- Retain contact-before-roaming order. The accepted step continues to publish the same ranked walk input. Existing legacy occupied-cell entry and battle resume remain separate entry paths.

## Risks / Trade-offs

Focus and gameplay input share the modal boundary. Verify real keyboard and touch cancellation, including save refusal and focus return. Keep the adjacent rendering bounded by the current floor's encounter slots and check maximum-floor movement responsiveness.
