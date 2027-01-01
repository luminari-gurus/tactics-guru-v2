# Crafting on a leaderboard profile

[#899](https://github.com/luminari-gurus/tactics-guru-v2/issues/899) extends the account provider from #889 and the existing shop inventory from #897.

## Ownership

A signed-out player keeps the two existing device slots. A verified session uses
the API's player identity. Testing routes never open either inventory. Session
recovery, a missing owner or a network failure must never redirect signed-in
writes to guest storage. The service stores one versioned envelope per profile
in the same `profile_inventories` table the shop uses.

## Merge and changes

- Add material quantities, capped at 99. Keep the highest observed claim per
  pickup source and pile position. Taking the maximum prevents a resumed
  Dungeon from issuing the same units again.
- Combine Rare or better gear by instance ID. Reject conflicting item identities.
  There is no slot limit in the stash. The existing envelope size limit remains
  a hard failure. Never truncate a large stash to fit.
- Union the sorted, catalogued recipe IDs and retain the higher crafting XP.
  Format 6 stores these fields. Preserve writers for earlier accounts without
  progress. The initial ID list reserves the four existing item families for
  #893 and #895. It grants no recipe on its own.
- Add guest silver once and advance the wallet revision to invalidate older
  quotes. Reject unsafe arithmetic. The shop still recalculates trade prices.
- Bind each import to its own durable receipt. Preserve unreadable or unconfirmed
  data until recovery. Trusted gameplay producers apply an atomic effect to
  spend, grant, learn, advance XP or change gear. Clients cannot post arbitrary
  profile totals as a normal update.

## What a player can do

The web build uses `VITE_LEADERBOARD_INVENTORY=true` to select the provider on
the menu and in an ordinary dungeon. A verified login binds pending guest items
to the current profile before the first transfer request. The signed-in
materials panel shows quantities, silver, XP, recipe count and stash count.
Opening an older local dungeon does not turn it into a profile run.

The server accepts only an authenticated owner's reads, explicit guest imports
and material debits against an expected inventory. An ordinary update cannot
increase wealth. A trusted producer uses `ProfileInventories.applyVerified`
with a stable event ID for an entire craft, including its costs, output,
gear changes, XP and recipes. The account tests use such an event to exercise
storage across browsers. The workshop UI, XP award curve, discovery and
salvage have their own gameplay issues (#893–#896).

## Failures and recovery

- Write a UUID and fingerprints of the two guest slots under the inventory
  lock. Reconcile the authoritative session under the lock before claiming
  items. Send the same ID until the owner receives a valid response. Record
  the receipt and balance in one SQLite transaction. Only then clear the slots.
- If the connection drops, use **Retry inventory sync**. Keep unreadable
  data available for recovery. A sign-out during an uncertain import moves
  its original bytes and ID to an owner-specific archive. Another player
  can claim only later guest earnings. The returning owner can submit up to
  31 parked transfers and the current guest inventory together.
- Imports accept one new batch per verified login. A replay of a committed
  operation must match its original owner and content. An identical restored
  snapshot with retained dungeon or gear identities is also recognizable
  on the same profile. Equal amounts without those identities could be new
  earnings. A restored snapshot that was then played further is also new, so
  its materials and silver count again. An unsigned local save cannot certify
  how its items were earned.
- Block signed-in mutations offline. A missing confirmation means the outcome
  is uncertain. Reload the profile before proposing another debit. A committed
  gameplay effect survives a retry, browser replacement and run loss. The
  device stores pending guest data and ranked evidence, never a writable copy
  of the signed-in account.
- A valid envelope is limited to 400,000 code units. A merge that would
  exceed this or the API body limit must leave its sources recoverable.
  Do not discard the device data or edit receipts to bypass a failed import.

## Ranked runs

The existing v3 already pins material drops and gathering, and v4 adds trade.
The private successor `ranked-dungeon-v5` keeps those mechanics and freezes
materials, wallet, XP, known recipes and gear in the issue transaction.
v1–v4 retain their replay contracts. v5 and v6 use separate identities within format 25.
Never start a pilot on an intermediate build that wrote experimental v5
worlds using format 22. Drain or retire such private attempts before switching.

The owner may borrow exactly the issued pieces. They stay in the stash.
Replays use the immutable opening even when the live profile changes.
Above 64 pieces, the capture binds the array by digest to preserve the
256 KiB budget. On reload the browser requests the original opening and
checks the run, owner and digest. Reconnecting or focusing the window retries
a failed request. Earlier full-array v5 replays and committed prefixes are
also accepted if they match the issued data.

The private `ranked-dungeon-v6` board adds workshops to the v5 opening.
Its journal records one recipe ID for each accepted craft. The verifier derives
the location, price and result from that opening and the exact prior actions.
A single transaction debits the profile, records the accepted prefix and
deposits a Rare Warding Charm. This preserves the piece even if the player
abandons the run. A lost reply is recovered by continuing as the owner.
The run-end code skips the guest stash for all profile worlds.

For pickups, trades and crafts the server replays the ordered actions in a bounded
worker, derives the result, then rechecks authority, the prefix and the
balance under the writer lock. Other requests can be refused while the worker
is busy. Importing guest items changes the balance an open run expects, so its
shop and pickups stay closed until that run ends. Nothing is lost.

A lost pickup response leaves the source in place. Only the original owner can
reconcile the accepted quantity. The surplus remains on the floor.

Keep the accepted prefix while the attempt can still submit. Clear it on
verification, rejection or retirement. The API sweeps expired prefixes at
startup and every 15 minutes. The opening and account receipts remain
owner-bound until deletion. Private results appear in personal history.
They cannot enter public standings or replace a public season.

## Rollout and rollback

Use a build containing the staging Compose switch from #1111, the complete
profile sequence #1112–#1115 and #1117, and the recovery work in #1116
and #1118. In the rendered staging Compose configuration, check only the
API's non-secret settings listed in the deployment guide. Keep public and
private windows separate. A private successor cannot shorten a public season.

1. Back up the database. Install the schema 11 API and matching worker
   bundles before enabling the browser switch. Confirm an unauthenticated
   request to `/leaderboard/account/inventory` returns 401 with the allowed
   origin and working provider configuration.
2. Rehearse on an isolated staging database using the
   [deployment settings](../../deploy/leaderboard/README.md#profile-inventory).
   Test two browsers, two owners, lost responses, a full stack, interrupted
   sign-out, worker contention and replay after a restart. Compare balances
   and owned finish receipts. Never use production credentials in fixtures.
3. For rollback, close admissions and drain pending jobs with the matching
   worker. Preserve format 25 support for saved games. A web build with
   transfers disabled can still park interrupted guest items for their owner.
   Restore the provider to resume them. Keep a schema 11-compatible service
   and preserve all subsequent writes. A pre-upgrade copy alone would lose
   later inventory, receipt, deletion and revocation records.
4. The production build tests run against temporary SQLite and a local HTTPS
   identity fixture. A real provider and service rehearsal, load testing and
   a policy for independently verifying competitive progression remain
   prerequisites for public enrollment. No release flag is enabled by this work.
