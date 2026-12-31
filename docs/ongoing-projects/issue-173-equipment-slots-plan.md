# Issue #173 — Equipment slots and class gear

[Issue #173](https://github.com/luminari-gurus/tactics-guru-v2/issues/173) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/173#issuecomment-8219630057) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `ca3f1d26` · Development branch: `work/issue-173-equipment-slots`

Status: implemented, as two stacked PRs.

**Simplified while building.**

- **Max HP:** `hero.maxHp` includes the bonus from worn equipment, and the save reader checks it against that equipment. Every place that heals or shows HP already uses that field, so `effectiveMaxHp` is not needed.
- **PRs:** slots, stats, max HP and the interface are PR 1. Class gear drops are PR 2. The gear catalog is complete before anything drops from it, so it needs only one version.
- **Saves:** class gear shares save format 24, whose identity names the rules a dungeon uses. Ranked and feat readers need no change.
- **Odds:** #174's table sets the odds of consumables and equipment for each encounter kind. The 50/50 split is not used.

## Outcome

In a new local dungeon, each hero can wear one weapon, one armor and one charm at the same time. Nine class items drop as ground loot, and each changes a stat that combat already uses. Old saves, the short run and every ranked ruleset behave exactly as they do today.

## Non-goals

- No change to ranked play or local feat dungeons. Signed-in New Game is ranked, so this gear appears only in signed-out (guest) dungeons and the local fallback.
- No short-run gear. The short run is now a development-only page (`dev:run`); its rewards stay as they are.
- No gear rarity (#892), crafting, coins or shops.
- No port of the legacy Mana Charm. Its Ember bonus never worked.

## What the code allows today

- `itemCatalog` is hashed into save identities, and every loot draw picks uniformly from its sorted keys. In a throwaway probe, adding **one** item changed 694 of 2,000 first drops as well as the catalog identity. New gear therefore cannot be added to `itemCatalog`.
- `src/domain/items.ts` assumes one slot per hero in three places: `readItemOwnership`, `changePreparation` and `projectOwnedCatalog`. All three can be generalised without a version flag, because the existing catalog contains only charms.
- `readProgressHero` requires `maxHp` to equal the value earned by XP, and `hp` to be no higher. Max-HP gear breaks that rule. The other four stats do not.
- `localDungeonFeatEnvelope.ts` builds its world with `freshLocalDungeon`, so it would inherit any new flag set there.
- Save formats 9–22 are in use and 23 is deliberately rejected. The next free number is 24.

## Design

### Separate gear catalog, switched on per dungeon

- Leave `itemCatalog` untouched. Add `classGearCatalog` = `itemCatalog` + nine items.
- Add an optional `classGear: 'class-gear-v1'` flag to `DungeonState`. `freshLocalDungeon` sets it only for the current encounter policy; the feat snapshot reader rejects it.
- Add one helper, `dungeonItems(state)`, that returns the right catalog. Use it wherever a dungeon currently reads `dungeonContent.items` for owned or dropped items.
- Save flagged dungeons in the next free format, with an identity hashed from the previous identity, the flag and the gear catalog. A flag without its format, or a format without its flag, is rejected.

### Items

| Hero | Slot | Item | Effect |
| --- | --- | --- | --- |
| Fighter | Weapon | Training Blade | +1 power |
| Fighter | Weapon | Iron Sword | +2 power |
| Fighter | Armor | Padded Cuirass | +1 AC |
| Fighter | Charm | Whetstone | +1 power (see decision 1) |
| Ranger | Weapon | Practice Bow | +1 accuracy |
| Ranger | Armor | Leather Jerkin | +1 AC |
| Ranger | Charm | Trail Kit | +1 move |
| Mage | Weapon | Apprentice Focus | +1 power |
| Mage | Armor | Traveling Garb | +2 max HP |

Each item keeps the existing single `effect`. Slot IDs are `weapon`, `armor` and `charm`; the two current charms still fit every hero.

### Drops

A uniform draw over all 13 items would cut consumables from 50% of drops to about 15%. Flagged dungeons instead draw the group first (50% consumable, 50% equipment) and then the item within it, using the same reward seed. Loot still has one item per victory and the same record shape, so the reader can recompute and check it.

### Max HP

`hero.maxHp` stays the XP-derived value. One helper, `effectiveMaxHp(hero, ownership, items)`, adds equipped bonuses, and these places use it:

| Moment | Rule |
| --- | --- |
| Equip | Raises the maximum. Does not heal. |
| Replace or unequip | Clamps current HP to the new maximum. |
| Draught, revive, victory recovery | Use the effective maximum. |
| Level-up | Heals to the effective maximum. |
| Save reader | Accepts HP up to the effective maximum, checked after ownership is read. |
| Battle | The projected catalog carries the bonus. It is always rebuilt from the base catalog, so it cannot accumulate. |

A defeated hero gets no projected bonus, as today.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Separate catalog and flag | Keep | Without it, existing drops and save identities change (measured above). |
| Multi-slot fixes in `items.ts` | Keep | Without them, equipping armor removes the weapon. |
| Grouped drop draw | Keep | Without it, healing drops fall by about two thirds. |
| Max-HP support | Keep, moved to its own PR | The issue requires it, but only one item uses it. The other eight should not wait for it. |
| Short-run gear and `REWARD_POLICY` change | Drop | The short run is development-only. The issue asks for fresh runs **or** dungeons, and dungeons satisfy it. |
| Several effects per item | Drop | No listed item needs more than one. |
| A larger inventory | Drop | See decision 2. |
| Class-utility slot separate from `charm` | Simplify | The third legacy slot maps onto `charm`; a fourth slot has no item. |

## Incremental PRs

Each PR uses `Refs #173`. The last uses `Closes #173`. Only PR 3 makes gear appear in play.

### PR 1 — Slots, stats and validation

- `src/content/itemTypes.ts`, `src/content/validateItems.ts`: add the slots, the `power`, `move` and `maxHp` stats, and per-stat bounds.
- `src/ui/itemEffectText.ts`: describe all five stats.
- `src/ui/dungeon.ts`: the hero sheet already loops over every slot, so show only slots that an item in the current catalog can fill. Otherwise empty Weapon and Armor rows appear too early.
- `src/domain/items.ts`: allow one assignment per hero **and slot**, sort by hero then slot, replace only the matching slot, and add up all equipped slots.
- Tests: `tests/unit/items.test.ts`, `tests/unit/itemCommands.test.ts`. Assert that the hashes of `itemCatalog` and `previousItemCatalog` have not changed.

```bash
npx vitest run tests/unit/items.test.ts tests/unit/itemCommands.test.ts tests/unit/RunItemSession.test.ts tests/unit/shortRunEquipmentValidation.test.ts && npm run typecheck
```

### PR 2 — Equipment UI for several slots

- `src/ui/dungeon.ts`, `src/ui/runItems.ts`: show every slot per hero, take effect text from `itemEffectText`, and say "equipment" instead of "charm" for capacity and discard. Explain why a hero cannot use an item.
- It lands before the drops so a player never holds gear they cannot manage.
- Tests: `tests/unit/dungeonLootPresentation.test.ts`, including keyboard use and focus after a change.

```bash
npx vitest run tests/unit/dungeonLootPresentation.test.ts tests/unit/itemCommands.test.ts && npm run typecheck && npm run build
```

### PR 3 — Class gear in new local dungeons

- `src/content/items.ts`: add `classGearCatalog` with the eight items that do not need max HP.
- `src/domain/dungeon.ts`: add the flag, `dungeonItems` and the grouped draw. Add the flag to the `checkedFloors` cache key, and let that cache accept the gear catalog; today it works only when `items === dungeonContent.items`, so flagged dungeons would recheck every floor on every step.
- `src/domain/dungeonSaveEnvelope.ts`: add the new format.
- `src/domain/localDungeonFeatEnvelope.ts`, `rankedDungeon.ts`, `rankedProductionEncounter.ts`, `rankedProductionSave.ts`: reject the flag next to the existing optional-flag checks.
- `src/app/DungeonSession.ts`, `src/app/dungeonProgressTelemetry.ts`, `src/ui/dungeon.ts`, `src/ui/dungeonMap.ts`: look items up through `dungeonItems`.
- Browser check: extend `tests/dungeon-loot.spec.ts` with one journey that equips two slots, replaces one, reloads and enters a battle.

```bash
npx vitest run tests/unit/dungeonLoot.test.ts tests/unit/dungeon.test.ts tests/unit/dungeonBattle.test.ts tests/unit/runSaveEnvelope.test.ts tests/unit/localDungeonFeatEnvelope.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonReplayV2.test.ts tests/unit/rankedDungeonV3.test.ts && npm run typecheck && npm run build
npm run test:regression -- tests/dungeon-loot.spec.ts
```

### PR 4 — Max HP and Traveling Garb

- Add `effectiveMaxHp` and use it at each moment in the table above: `src/domain/items.ts`, `src/domain/dungeon.ts`, `src/ui/dungeon.ts`.
- Adding Traveling Garb changes the gear catalog, so it also changes drops. If PR 3 has already been released, this needs `class-gear-v2` and another format. **Release PRs 3 and 4 together to avoid that.**

```bash
npx vitest run tests/unit/itemCommands.test.ts tests/unit/dungeon.test.ts tests/unit/dungeonBattle.test.ts tests/unit/dungeonLoot.test.ts && npm run typecheck
```

## Proof

| Requirement | Evidence |
| --- | --- |
| Typed slots, five stats, bounds | PR 1 validation tests for bad slots, wrong class and out-of-range values |
| Slots do not disturb each other | PR 1 equip, replace and unequip tests; PR 2 DOM tests |
| No accumulation | PR 1: project the same party twice and compare. PR 4: equip and unequip repeatedly, and HP never rises. |
| Max-HP ordering | PR 4: one test per row of the max-HP table, plus a save round trip above base HP |
| Fresh acquisition | PR 3: fixed-seed drops and a check that about half are consumables |
| Old saves unchanged | PR 3: existing golden save identities in `tests/unit/dungeon.test.ts` still pass, unedited |
| Ranked unchanged | PR 3: v1, v2 and v3 replay tests pass, unedited |
| Usable UI | PR 2 DOM tests and the PR 3 emulated browser journey |

## Coordination

- #174, #175 and #641 also need a new save format and touch `freshLocalDungeon` and the reader in `dungeon.ts`. Whichever lands first takes format 24; the others rebase and take the next number.
- #174 changes loot odds by encounter kind. It should replace the 50/50 group weights here, not add a second draw.

## Decisions for the owner

The plan proceeds with the default in each case.

1. **Whetstone.** In the legacy game it added 1 damage to Guarded Strike only. The issue allows only stat bonuses, so the default is +1 power, which helps every Fighter attack. With an Iron Sword that is +3 power on a base of 3; if that is too strong, use +1 accuracy.
2. **Inventory size.** The party can hold 6 equipment items but would have 9 slots. The default keeps 6, so players must choose. Ranked play shares this limit, so raising it would have to apply only to flagged dungeons.
