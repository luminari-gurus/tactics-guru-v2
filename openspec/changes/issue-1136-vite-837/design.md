# Design

## Context

The root Vite 8.3.5 dev dependency falls in GHSA-p4f5-76q4-ffq7.

## Decisions

Keep Vite on 8.3 and bind dev and preview to loopback. Check the actual resolved Rolldown before changing any dry-run pin. Exercise both build bases, development serving and the production boot.
