# Design

## Context

Materials and merchants already exist. Players need a way to convert materials into usable equipment and supplies during a run.

## Goals and non-goals

Use Leather Scrap and Arcane Dust for a Healing Draught or Warding Charm. A weaker result still costs the full recipe. No skill, discovery, salvage or public season.

## Decisions

Use independent workshop-v1 and craft-v1 streams, recipe history and the existing per-run account ledger. Reserve room for both outcomes. Replay v6 against a frozen opening and settle Rare gear on the profile. Never copy signed-in gear to guest storage.

## Risks and checks

Recover ranked receipts in the client, keep guest storage isolated and verify both provider paths.
