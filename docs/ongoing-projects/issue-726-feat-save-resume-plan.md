# Keep earned feat choices through reload and recovery

[Issue #726](https://github.com/luminari-gurus/tactics-guru-v2/issues/726) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/726#issuecomment-8267154137) · [Planning base](https://github.com/luminari-gurus/tactics-guru-v2/commit/370eea1def8c89f5c9cd3ab1228218e8f7b51a2c)

## Outcome

A player who earns and confirms a pick must see that choice exactly once after reload, including during the next fight. A second tab cannot spend it again. Existing runs must stay readable with their original HP, abilities and rules.

The first increment is available now in the isolated Dungeon fixture. The [two-tab check](../../tests/tooling/issue-726-durable-ready-witness.mjs) already proves a legal vault win with 70 Fighter XP, zero XP for the other heroes and one loot record. It stops before spending the earned L2 pick. [Backup review](../../tests/helpers/issue726DurableBackup.ts) deliberately refuses promotion, even for a valid backup alone.

## Files and implementation

1. **Prove one saved choice.** Extend [the existing victory fixture](../../tests/helpers/issue726DurableContact.ts) at that exact ready checkpoint, before testing replacement bytes. Reload with the reviewed run, revision and digest. Decode the [tagged world](../../src/domain/classFeatL10PlaytestSave.ts) and inner ledger. Use [the pinned offer policy](../../src/domain/classFeatL10PlaytestPolicy.ts) to admit the oldest earned pair. Have two tabs review the same slot and request different Fighter choices, Second Wind and Taunt.
2. **Keep the commit atomic.** Use [commitClassFeatChoice](../../src/domain/classFeatChoice.ts) with the fixture's exact checkpoint. Under [both writer locks](../../src/persistence/dungeonStorage.ts#L644), recheck the original bytes, owner, policy, phase, run, hero, entitlement and option. Commit a single tagged primary with matching inner and outer revisions advanced by one. Recheck the write. Treat failed readback as uncertain and reread before any retry. Assert one winning pick, no second grant and unchanged XP, HP, loot, equipment and other ledgers.
3. **Prove continuation separately.** Extend the [active replay path](../../src/domain/classFeatL10PlaytestActive.ts) tests from a legal next contact with the confirmed choice. Reload mid-battle and compare commands, selected abilities, HP, RNG, spent uses and the terminal result with uninterrupted play. The ready save uses format 2 and the active save uses format 3. Verify the active descriptor independently of stored input. Keep the [disposable entry](../../tests/helpers/issue726DurableReady.ts) isolated. Give [#736](https://github.com/luminari-gurus/tactics-guru-v2/issues/736) the validated offer and accepted revision for its UI checks.
4. **Integrate only after the [#721 gates](issue-721-class-feats-plan.md) are met.** Split fresh opt-in provisioning, active Continue and recovery into reviewable changes. In [Dungeon startup](../../src/app/startDungeonApp.ts) check eligibility and empty save slots under both locks. Route by exact version. Preserve unreadable, mixed, existing, backup-only and ended records. Offer review and export, protect newer primaries and require explicit, supported recovery with a fresh slot comparison. Keep continuation working with enrollment disabled. Qualify the [short-run writer](../../src/persistence/shortRunFeatAuthority.ts) and resume separately before enabling that mode.

## Non-goals and ablation

Use the existing progression, ledger, storage keys, codecs and browser fixture. The older [local test authority](../../src/persistence/localDungeonFeatAuthority.ts) writes a different envelope. Do not feed it playtest bytes, migrate old runs, auto-promote a backup or add a parallel save store. No public enrollment, new class effects, ranked admission or deployment.

## Proof

```sh
npm run test:unit -- tests/unit/issue726DurableReady.test.ts tests/unit/classFeatChoice.test.ts tests/unit/classFeatL10PlaytestSave.test.ts tests/unit/classFeatL10PlaytestPolicy.test.ts tests/unit/localDungeonFeatAuthority.test.ts tests/unit/shortRunFeatAuthority.test.ts
node tests/tooling/issue-726-durable-ready-witness.mjs
```

- Extend [the existing victory test](../../tests/unit/issue726DurableReady.test.ts#L96) and choice cases for stale, repeated, wrong-hero, future and unsupported picks, changed bytes at equal revision, lock contention, write failure and uncertain readback. Verify refusal leaves both slots intact. Preserve backup, defeat and incompatible-save checks in the same disposable Chromium run.
- Before integration prove XP through 4,200, deferred L10 at levels 11–12 without L12 offers, old capped heroes and unchanged replay fixtures. Verify fresh start, defer, reload, confirm, combat, interrupted save, recovery, stale tabs and rollback in the real app on Chromium and WebKit, including touch and lifecycle cases.
- Apply the [persistence policy](../verification-policy.md), including typechecks, builds and affected core journeys. Require current-head PR verification, independent review and the [risk gate](../pr-risk-gate.md). Use `Refs #726` and `Refs #721` for increments. Keep #726 open through authorized integration and recovery proof.
