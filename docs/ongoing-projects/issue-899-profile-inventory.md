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

## Delivery

Keep the issue open through the database, identity lifecycle, cross-browser,
replay, isolation and rollback checks. Preserve existing replay versions and
stage any new admission separately. The live service rehearsal and public
enrollment remain separate from code review.
