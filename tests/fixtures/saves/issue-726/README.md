# Class-feat save boundary fixtures

- `legacy-capped-active-dungeon.json`: unedited canonical output from the existing
  dungeon encoder at `341d4ec1ee9d567137c6293ce4ef93c96de4ee68`. Synthetic,
  reader-valid active encounter: create dungeon `class-feat-legacy-capped` with seed
  190, project each hero at 600 XP with current HP 9/7/4, then enter an encounter
  using the test fixture helper. It is not a live save or a full-playthrough receipt.
- `class-feats-local-dungeon-v1.json`: isolated codec output for run
  `class-feat-codec-test`, revision 42. XP is 4200/59/360 for Fighter/Ranger/Mage.
  Fighter spends tier 2 on Second Wind and Mage spends tier 2 on Shield; Ranger
  has not earned tier 2. Pending or spent picks grant no runtime abilities here.
  The unit fixture supplies expected outer mode, ID, revision and XP independently.

### Disposable ready-slot witness

Run `node tests/tooling/issue-726-durable-ready-witness.mjs` with the existing
Chromium test browser installed. This creates an ephemeral loopback server
and a fresh, disposable browser context. The fixture build flag, exact
fixture document and explicit admission are all required for enrollment. It
uses Dungeon's actual primary key, both existing writer locks, and browser
localStorage. It writes one canonical new ready envelope to a literally
empty origin and reads it after reload. No app route calls this helper.

The ready envelope's world revision is the current slot revision at this
boundary (0). Active format 3 still pins the ready origin and does not
encode a trusted current slot revision. Before a live adapter can own that
lifecycle, it must explicitly distinguish those two revisions, validate
relationship and contact on ready-to-active transition, and use one writer
for current bytes, backup/end receipts and atomic victory XP/loot. The
empty-origin condition here is deliberately stronger than a future
existing-user empty-slot policy; this witness does not define that policy or
a rollback path.

The same witness now stages a pre-contact checkpoint by replaying three
legal overworld walk plans from seed 73. Staging the ready checkpoint is
fixture setup, not a durable movement writer. The contact is a separate
locked compare-and-replace of the exact ready bytes by a test-only primary
record: origin revision 3 remains inside the staged active envelope and
current revision becomes 4. Exact reconstruction after reload checks the
actual encounter, sealed initial state and empty command history. Neither
the fixture outer record nor its document-local owner is a live codec or
resume authority. Live application writes, settlement and rollback
remain out of scope.

The same disposable test also writes one nonterminal battle command into
that fixture-only primary. The current revision advances from 4 to 5
while origin revision remains 3; reload reconstructs the accepted command
and exact state/RNG from format 3. The host supplies the expected current
revision and byte digest independently, and the document-local owner can
write only if its reviewed primary bytes still match under both locks.
The ordinary fixture command path refuses terminal commands. The separate
victory witness below covers only the final winning command and its rewards.

The victory witness stages a legal pre-terminal active prefix from the same
contact: player decisions are recorded and every enemy turn uses the actual
AI. The last command and its effects are the only durable write in this
part. A held lock, stale or copied owner, or retry cannot publish twice.
The canonical tagged ready save carries revision 58 (from 57), exactly
one eligible survivor's XP award, and one pending ground-loot record at the
cleared contact. A normal contact returns to the ready world rather than
opening the legacy reward menu. Reload matches the independently expected
revision and bytes. This does not add live settlement, backup, rollback or app adoption.


The defeat branch of the same witness starts from the identical sealed
contact and waits while the real enemy AI takes its turns. Only the legal
final attack is written, from revision 38 to 39. Reload finds the
existing tagged defeat envelope with unchanged XP, uncleared contact,
no loot and no active battle. The same locks and exact ownership apply;
a repeat or stale tab cannot write again. Backup, recovery and live
adoption remain out of scope.

The backup branch is deliberately deny-only. It can review exact tagged
ready backup evidence under both locks, but the tagged contract has no
backup promotion authority. A newer primary stays intact; stale bytes, an
end receipt, legacy/DEV envelopes, rollback or pending-playtime sidecars,
and a missing lock cannot promote a backup. The ordinary and DEV format-1
ready witnesses use complete saves from their own codecs, round-tripped with
matching run ID, seed, revision and byte digest. The historical active save and
isolated ledger are additional negatives, not substitutes for those whole-slot
saves. The previously verified tagged defeat is also denied with its own exact
identity, revision and digest, isolating the non-ready phase. Even an exact, sole
tagged backup remains unpromoted. This is not the later rollout reversal test
(blocking new playtest starts while already opted-in saves can finish).
