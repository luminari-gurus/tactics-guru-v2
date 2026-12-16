# Crafting pickup receipt safety

A successful world pickup grants account materials and records one receipt
in the same account write. The world must not reduce or clear its pile
until the account grant is confirmed or the same receipt is recovered.
A retry uses the original claim identity. It must not invent a new key.

Receipt storage is bounded at 32 keys. No age- or count-based eviction is
safe while an old world or interrupted write might still present a key.
At the limit, exact replays and no-fit outcomes still work; a claim that
would newly grant units returns `receiptCapacity`. Do not deplete its
pile, or treat that outcome as an account grant. A real acknowledgement
and recovery protocol is required before widening access or adding safe GC.

Accounts without receipts write format 1. The first receipt-bearing write
verifies a sticky account-slot recovery fence before changing either save
slot, then writes format 2. The prior backup might still be format 1.
With the fence, missing, damaged or receipt-free primary bytes require
recovery; the provider does not silently recover older inventory or start
an empty account. If a backup contains receipts, the primary must contain
an identical ordered prefix; extra or conflicting backup entries block
both reads and writes. An interrupted first upgrade can leave the fence
in place without a usable new primary. Keep the fence and exact save bytes
together. This increment does not define manual recovery. It cannot detect
a replay of older matching bytes if all evidence of later receipts is lost,
or independent deletion of the fence and all receipt-bearing evidence.
Do not downgrade to a build that lacks format-2 and fence-aware recovery
after the first receipt. Recovery and rollback need a compatible reader.

The Dungeon pickup integration remains fixture-only. The developer test
admission is explicit and is not called by an app route; fresh ordinary
dungeons still write format 20, and format-21 saves still decode and resume
without enabling account pickup. A launch needs a safe receipt retirement
and recovery policy, not automatic enrollment of ordinary dungeons.

The fixture acquires the Dungeon writer lock, then the Dungeon primary
lock, then the account lock. The account callback rechecks the exact
durable Dungeon slots, run snapshot and local account provider after
queuing. It never acquires Dungeon locks from inside the account lock.
Only accepted or replayed grants can write a reduced pile, and the final
Dungeon write compares the reviewed bytes. No-fit and capacity refusal
never rotate either backup. If the account grant commits but the Dungeon
write fails, the original receipt settles the same pile on retry.

## Disposable kept-gear stash proof (#892)

Account format 3 is a test fixture, not a format the app writes or resumes.
The live account codec, F1/F2 byte budget, pickup fence, and rollback are
unchanged. In disposable storage, the older F1/F2 reader refuses unknown
F3 bytes in either slot and does not overwrite them; it cannot resume that
stash. This is not a live F3 backup, recovery, or downgrade protocol.

The fixture copies new Rare+ equipment into an append-only stash and saves
the full ordered run deposit and assigned IDs with it. Replaying exactly
the same run and gear gives the original IDs; changed content is refused.
All receipts are retained. An older world or interrupted write may still
replay, so a count, age, or newer run is not evidence that a receipt is
safe to retire. There is no game-rule stash-full limit. The fixture has a
serialization safety budget; a failed serialization publishes nothing
and is not permission for a run to remove gear.

Checkout, a returning item's exact run/item provenance, account ownership,
and the durable run-end acknowledgement needed for safe retirement or
recovery are not implemented. A returning stash ID and a generic attempt
to rewrite deposit evidence are refused. The fixture never touches a
real account or a Dungeon save.
