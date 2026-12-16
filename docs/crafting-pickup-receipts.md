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
