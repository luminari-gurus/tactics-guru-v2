# Issue #174 — Encounter rewards and run upgrades

[Issue #174](https://github.com/luminari-gurus/tactics-guru-v2/issues/174) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/174#issuecomment-8219632066) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `ca3f1d26` · Development branch: `work/issue-174-encounter-rewards`

Status: implemented, as three stacked PRs.

**Simplified while building.** Blessings are saved as their own `blessings` list of IDs. Every guardian offers the same three, so the list cannot be longer than the number of guardians beaten, and no depth is saved or sent. Loot tiers, lessons and blessings share save format 24, whose identity names the rules a dungeon uses, so none needs a new format. Ranked and feat readers need no change: they never have the victory recovery policy that these rules require.

## Outcome

In a new local dungeon:

1. What drops depends on who was beaten. Normal fights favour healing, vaults never drop a healing draught, and guardians favour Revive Kits.
2. After beating a floor's guardian, the player may trade one owned item for one blessing that lasts the run or heals the party at once.

Old saves and every ranked ruleset behave exactly as they do today.

## Non-goals

- No coins, renown, score, shops or crafting (see "Coins and score").
- No carry-over between runs.
- No change to ranked play, local feat dungeons or the development-only short run.
- No class upgrades that repeat the class feats in #721.
- No shrine marker on the map. #175 owns new map objects.

## What the code allows today

- `dungeonLootReward` in `src/domain/dungeon.ts` picks uniformly from four items, so a guardian drops the same things as a normal fight. The save reader runs the same function again to check each record.
- Every encounter already saves its kind: `normal`, `elite`, `vault` or `boss`. On the current policy a floor has one normal, one elite and one guardian fight, and sometimes a vault.
- Vaults already give extra XP (70). Local dungeons already restore some HP after each victory (#405).
- #641 adds a saved `boons` list and applies it to hero stats. Blessings can use both.

## Design

### Loot by encounter kind

Each victory still drops one item with the same record shape. Only the odds change, from one table in `src/content/dungeonLootTiers.ts`:

| Kind | Healing Draught | Revive Kit | Warding Charm | Aiming Charm |
| --- | --- | --- | --- | --- |
| Today, all kinds | 25% | 25% | 25% | 25% |
| Normal | 50% | 10% | 20% | 20% |
| Elite | 30% | 20% | 25% | 25% |
| Vault | 0% | 30% | 35% | 35% |
| Guardian | 20% | 40% | 20% | 20% |

These are starting values for balance review. They move rewards around more than they add or remove them. Using the vault rate from a throwaway probe (442 of 900 floors), the expected drops per floor are:

| | Today | Planned |
| --- | --- | --- |
| Healing Draughts | 0.87 | 1.00 |
| Revive Kits | 0.87 | 0.85 |
| Charms | 1.75 | 1.64 |

The draw keeps its existing reward seed, which is separate from combat and map generation. An optional `lootTiers: 'loot-tiers-v1'` flag turns it on for new local dungeons.

### Blessings

| Blessing | Effect | What uses it |
| --- | --- | --- |
| Field Medicine | Restores every hero to full HP now, including defeated heroes | Party HP, which starts the next battle |
| Blessing of Aim | +1 accuracy for each hero | Attack preview and roll, hero sheet, battle inspection |
| Blessing of Warding | +1 AC for each hero | Enemy attack preview and roll, enemy AI, hero sheet, battle inspection |

- **When:** between fights, on any visited floor whose guardian is beaten and whose blessing has not been taken. That includes returning to a finished floor.
- **Cost:** one consumable, or one piece of equipment nobody is wearing.
- **Limit:** one blessing per guardian, and each blessing once per run. The dungeon is endless, so without the second limit the stat bonuses would grow for ever.
- **Record:** `{ id, depth }` in the `boons` list. That row is what stops a second grant, including Field Medicine after a reload.
- **Command:** `takeBlessing { blessingId, depth, payment }` removes the item, applies the effect and adds the row in one step. If anything is invalid, nothing changes. It then retries ground loot, as discarding an item already does.
- **Not taking one:** the player closes the card or walks on. The offer stays available, and because it is worked out from cleared encounters, nothing pending is saved.

### Coins and score

**Decision: none.** Nothing in this game would accept coins, and the issue rules out inventing a shop to use them. Ranked play already has its own score. Legacy payouts (8–18 coins per fight, 3 renown for a boss, 35 coins and 2 renown from Vault Spoils) become the item odds above plus the guardian blessing.

Rarity weighting means these per-kind odds. Gear rarity (#892) stays off.

### Legacy effects

| Legacy item | Decision |
| --- | --- |
| Field Medicine | Kept as a blessing |
| Shrine trade | Kept as the blessing cost |
| Scouting Notes, Disarm Traps | Not a reward. #175 gives every party Scout, and a living Ranger can disarm. |
| Mage Drill | Omitted. Its unlock did not match its effect, and spells are now class feats. |
| Lingering Mark | Omitted. The longer duration never worked. |
| `supply_cache` | Omitted. It was never handled. #175 adds real caches. |
| Rare loot without a floor index | Does not carry over. The seed always includes the depth. |
| Ember upgrades | Omitted. That mechanic does not exist here. |
| Other class upgrades | Omitted. They overlap the feats in #721. |

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Odds per encounter kind | Keep | Without them, all kinds still give the same reward. |
| Three blessings | Keep | They cover a chosen reward and one immediate and two lasting effects. Fewer would leave a run's second and third guardians with little to offer. |
| Separate loot flag | Keep | Existing dungeons must keep their recorded drops, or their saves are rejected. |
| A second item from guardians or vaults | Drop | The blessing already sets guardians apart, vaults already give more XP, and an extra record would complicate the one-row-per-victory check. |
| Saved pending offers | Simplify | The issue asks for them to survive a reload. An offer that is worked out from saved facts does. |
| Its own state for upgrades | Drop | #641's `boons` list and stat projection already do this. |
| A ward that blocks one hit per battle | Drop | It would need new combat state, AI and save rules. +1 AC needs none. |

## Incremental PRs

PRs 1 and 2 use `Refs #174`. PR 3 uses `Closes #174`.

### PR 1 — Loot by encounter kind

This does not depend on #641.

- `src/content/dungeonLootTiers.ts`: the table, checked to cover every kind and item and to total 100.
- `src/domain/dungeon.ts`: the flag; `dungeonLootReward` takes the encounter kind when the flag is set. Add the flag to the `checkedFloors` cache key. `freshLocalDungeon` sets it only for the current policy.
- `src/domain/dungeonSaveEnvelope.ts`: the next free format after 22 (23 is deliberately rejected).
- `src/domain/localDungeonFeatEnvelope.ts`, `rankedDungeon.ts`, `rankedProductionEncounter.ts`, `rankedProductionSave.ts`: reject the flag next to the existing optional-flag checks.
- Tests: `tests/unit/dungeonLoot.test.ts`, `tests/unit/dungeonVault.test.ts`.

```bash
npx vitest run tests/unit/dungeonLoot.test.ts tests/unit/dungeonVault.test.ts tests/unit/dungeon.test.ts tests/unit/dungeonAutoCollect.test.ts tests/unit/localDungeonFeatEnvelope.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonReplayV2.test.ts tests/unit/rankedDungeonV3.test.ts && npm run typecheck
```

### PR 2 — Blessing rules

**Needs #641 PR 2.**

- `src/content/boons.ts`: the three blessings.
- `src/domain/boons.ts`: `availableBlessings`, stat projection for the two lasting blessings, and the reader rule for `{ id, depth }` rows (known ID, guardian beaten at that depth, one per depth, one per ID).
- `src/domain/dungeon.ts`: the command.
- Adding rows to a released `boons` format would make older builds reject the save. If #641 has already been released, use a new format.
- Tests: `tests/unit/dungeon.test.ts`, `tests/unit/dungeonBattle.test.ts`.

```bash
npx vitest run tests/unit/dungeon.test.ts tests/unit/dungeonBattle.test.ts tests/unit/dungeonLoot.test.ts tests/unit/localDungeonFeatEnvelope.test.ts && npm run typecheck
```

### PR 3 — Blessing card

- `src/ui/dungeon.ts`: a card in the rewards area with each blessing's exact effect, the item to trade, a confirmation and "Not now". The hero sheet lists active blessings.
- `src/app/DungeonSession.ts`: a status message naming what was traded and gained.
- Release it together with PR 2.
- Browser check: one journey in `tests/dungeon-loot.spec.ts` from a fixture with the guardian beaten: open, choose "Not now", reopen, trade an item, reload, and see the blessing on the hero sheet with the offer gone.

```bash
npm run typecheck && npm run build
npm run test:regression -- tests/dungeon-loot.spec.ts
```

## Proof

| Acceptance criterion | Evidence |
| --- | --- |
| Distinct automatic and chosen rewards by kind, granted once, offers survive a reload | PR 1 fixed-seed drops per kind and a check of the odds; PR 2 tests that a second claim at the same depth fails, before and after a reload |
| Working run-only effects | PR 2 tests party HP, attack accuracy and AC in a built battle, and builds it twice to show nothing stacks |
| Coin, score and rarity decision | "Coins and score" above |
| Capacity, separate random streams, old saves, ranked | PR 1 checks that battle seeds and maps are unchanged; existing golden identities and v1–v3 replays pass, unedited |
| Return to finished floors | PR 2 takes a blessing after coming back up the stairs |
| Every modifier has a real use; dead effects resolved | The "What uses it" column, tested in PR 2, and "Legacy effects" above |

## Coordination

- **#641 first**, for PRs 2 and 3. PR 1 can start now.
- **#173** adds class gear and its own 50/50 split between consumables and equipment. When both exist, this table sets the odds of each group by kind, and #173 picks the item within the group. Do not stack two sets of odds.
- **#175** adds caches and scouting. It shares no state with this plan.
- #173, #175 and #641 also need a new save format. Whichever lands first takes format 24; the others rebase and take the next number.

## Decisions for the owner

The plan proceeds with the default in each case.

1. **Loot odds.** The table above is a starting point and needs a balance opinion before PR 1 merges.
2. **Field Medicine.** A full heal for the price of one item is strong. The default limits it to once per run. If that is still too strong, exclude defeated heroes.
