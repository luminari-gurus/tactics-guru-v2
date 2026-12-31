# Design

## Context

The account component already resolves verified profiles and invalidates them on session changes. The API has separate gates for public reads and new attempts.

## Goals / Non-Goals

Allow a configured account to play without analytics. Preserve local play, private data ownership and recovery. Leave server policy and analytics collection consent unchanged.

## Decisions

Use the verified profile callback to control the standings panel. Clear private records on owner or revision changes and reject expired or mismatched profiles. An always-true flag shim would retain the obsolete network flow and its race conditions.

New Game checks the current session and alias, then submits the existing tab-scoped request key. Explicit recovery only looks up a pending key. The server can close enrollment independently of public reads and previously issued attempts.

## Risks / Trade-offs

Exposing controls to more players may increase demand. Test closed responses, guest fallback, identity changes and queued finishes. Keep existing admissions controls available.

## Migration Plan

Before promotion, run a pilot against the intended configuration. After review, verify the released build with a non-tester before retiring the flag. For rollback keep the old client configuration available until the new build is verified. Preserve issued attempts.
