# Design

## Context

Automatic controls choose Radial on touch. The collector selects a destination using the Rail picker. The current game confirms directly.

## Goals / Non-Goals

Run a comparable real legal move in every profile. Preserve all raw samples, camera gestures, timing windows and thresholds. No simulation injection.

## Decisions

Use the existing test preference before navigation for battle captures only. Target the named confirmation. Require a new move window after the workload starts.

## Risks / Trade-offs

This measures Rail. It cannot establish performance of Radial. Record that fact on every sample.
