# Dungeon shops

## Purpose

Let players exchange materials at a visible Dungeon shop without changing combat, score or existing replay rules.

## ADDED Requirements

### Requirement: Reachable shop
An eligible new floor SHALL provide one stable merchant on a reachable free tile when space permits.

#### Scenario: Explore and return
- **WHEN** a player discovers the merchant, reloads and returns
- **THEN** the merchant occupies the same tile and trading requires standing there outside battle

### Requirement: Atomic exchange
A confirmed exchange SHALL update account silver and materials together, with a 99-unit stack limit and no negative balance.

#### Scenario: Sell and buy
- **WHEN** a player sells one material and later buys the same type
- **THEN** the sale credits the displayed price and the purchase charges twice that price

#### Scenario: Refused exchange
- **WHEN** the account changed, funds are insufficient, a stack would overflow or the route is isolated
- **THEN** the trade leaves persistent balances unchanged

### Requirement: Reproducible ranked trade
Ranked shops SHALL use a distinct ruleset with deterministic captured inputs and preserve legacy rules.

#### Scenario: Replay in isolation
- **WHEN** the verifier replays a ranked exchange
- **THEN** it derives the balances and location from the captured run without accessing the live profile
