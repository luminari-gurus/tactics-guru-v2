# Material shop verification and release

[#1093](https://github.com/luminari-gurus/tactics-guru-v2/issues/1093) defines the merchant and silver rules for #897. The [player instructions](../dungeon.md#material-shops) cover the actions.

## What changes for saved games

The local shop policy is part of the existing format 24 rules identity. The
first trade creates an account format 5 wallet. A zero balance retains its
revision. Formats 1, 3 and 4 remain readable. New rules apply at fresh start.
Earlier games never acquire a shop on load. Trading does not alter hero
statistics, combat RNG, item ownership or Dungeon scoring.

A visit binds the run, revision and current provider. Under the Dungeon writer
and account locks the game rechecks the primary and backup, party position and
quote. A rejected or ambiguous write requires another account read. Never
repeat a command on the strength of a missing response.

## Rehearsal

- At #1098 a production build loaded seed 7, walked from cell 42 to 62, cancelled
  a sale, sold twice, bought once and resumed the saved balance. Desktop and
  both phone orientations passed on Chromium and WebKit with zero retries.
- Two Chromium tabs competed for the same sale. One committed. A simulated loss
  of the next acknowledgement after the primary write left the correct two
  credits and the same stashed rare item after reload.
- For rollback, keep the reader changes through #1096. In Chromium and WebKit a
  production preview of the UI build sold a unit of Arcane Dust on a seeded
  shop floor with a rare charm in the stash. A separate preview built at
  `a8e7018d` resumed the same snapshot without a trade button. Materials showed
  one remaining unit, the gear row appeared, and the account bytes still held
  four silver and the same charm. Reverting to a client before those readers
  could prevent Continue or access to the account.

## Ranked integration

The separate `ranked-dungeon-v4` contract is unpublished. The client can
play a fully pinned, privately issued attempt with an opening balance. The
production CLI still excludes v4. Versions 1–3 accept neither trade groups nor
a shop opening. No live deployment, migration or enrollment accompanied this work.

1. The trusted issuer must bind the player's verified session and profile
   storage from #899. Freeze the result of `captureShopOpening` with the
   immutable issued attempt. It contains only canonical stacks and the optional
   wallet. The client may echo that snapshot in a replay. It cannot supply
   the verifier's authoritative copy.
2. `rankedShopRequest` serializes the accepted decisions and proposed trade
   without a terminal combat group. Pass the prefix to the private verifier.
   `commitProfileTrade` replays it in bounded groups and rechecks authorization,
   the issued attempt, window and authoritative balance inside the provider
   transaction. A retry with an already spent revision cannot credit again.
   Only confirmed inputs belong in the finish journal.
3. The browser uses its authenticated API session and the private SQLite
   ledger below for atomic trading and recovery. Public enrollment still
   requires #899 for cross-browser accounts, sign-in merging,
   sign-out and authenticated grants. Keep #893 responsible for additional
   crafting inputs and #895 responsible for a shared recipe ledger.
4. Verify a funded account through the published client and worker, including
   admission pause, retry, retirement, cross-account isolation, rule version,
   replay size and recovery. Final verification derives balances from the
   frozen snapshot and accepted trades. It never grants a second credit.
   Pause new admissions first during rollback and retain compatible verification
   for every attempt that has already been issued.

## Recovering an interrupted ranked trade

[Profile shop ledger](../../src/server/leaderboard/profileShopLedger.ts) runs
against an explicit private SQLite database using the leaderboard schema.
Its two tables and deletion trigger are opt-in. The normal migration command
and D1 remain unchanged. Use the same account inventory when integrating #899.
Do not maintain two writable copies.

- Run `installProfileShopLedger` in the isolated database. During issuance,
  call `pinShopOpening` in the transaction inserting a new attempt. A duplicate
  cannot reset the opening balance.
- Bind `profileShopLedger` to the server-verified session and run. Its operations
  check ownership, expiry, revocation, deletion and pending finishes. Submit
  only accepted decisions plus one new proposal. The trade and decision
  history commit together or both roll back.
- After a lost response, call `recover` before proposing another trade. Reuse
  the returned commands with the existing finish outbox. A client with a
  divergent history must reconcile it before continuing. Never credit the
  wallet from finish evidence. Check `acceptsFinish` under the finish writer
  before accepting a new receipt. A prefix without a matching trade, or a
  finish that adds an unconfirmed exchange, is ineligible.

The [disk restart test](../../tests/unit/profileShopLedger.test.ts) forces
a receipt write failure, loses a successful response, closes SQLite, reopens
it, recovers the decisions, makes another purchase, verifies a legal defeat,
and checks revocation and profile deletion. It uses fictional balances.

### Isolated API exercise

Only explicit construction of `LeaderboardStore(path, createProfileShopStore)`
in a private environment installs the ledger and enables the owner endpoint.
The normal runtime has no such registration. The CLI cannot publish v4.
The issuer pins the opening in the attempt transaction. Its authenticated
`GET /leaderboard/account/attempts/{runId}/shop` returns the accepted decisions
and the current balance. POST sends the complete proposed prefix. The finish
queue checks that history under the writer lock before insertion. Once a
receipt exists, a trade cannot alter the accepted history.

The [HTTP exercise](../../tests/unit/profileShopHttp.test.ts) uses loopback,
fictional verified identities and a disposable profile. Before a public
release, provision the full profile provider, isolate prefix verification
from the request handler and qualify latency, quota and recovery under load.

### Browser verification

The [shop journey](../../tests/helpers/shopJourney.ts) opens a real v4 save and
journal for an issued test account, walks onto the shop and deliberately loses
the HTTP response after a committed sale. After reload the browser reads the
profile balance and sells a second unit. The local signed-out inventory stays
byte-identical. Both development and production bundles passed on desktop,
portrait and landscape in Chromium and WebKit. The account, verified session
fixture and SQLite database were local. There was no live pilot.

The first browser check exposed an ownership race. Opening the dialog pauses
playtime, so the visit now waits for its clock checkpoint before reading the
primary. A separate HTTP regression reproduced acceptance of two adjacent
walk groups that the outbox would merge during recovery. The API now refuses
that request before moving any funds. Recovery checks the gameplay prefix
before adding accepted trades to a fresh finish upload. A previously queued
finish is polled without spending again.
