# Issue #893 — Crafting at a workshop

[Issue #893](https://github.com/luminari-gurus/tactics-guru-v2/issues/893) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/893#issuecomment-8264485307) · Builds on [gathering (#890)](issue-890-player-gathering-plan.md), [the stash (#892)](issue-892-kept-gear-stash-plan.md), [shops (#897)](issue-897-shops.md) and [profiles (#899)](issue-899-profile-inventory.md)

Assignee: `moshehbenavraham` · Planning base: `b7234915` · Development branch: `work/issue-893-crafting-workshop`

The five changes cover local play and a private ranked rehearsal. Public activation remains separate.

## Outcome

Some Dungeon floors have a workshop. Standing on it, a player can turn account materials into a Healing Draught or a Warding Charm. A craft always uses up its materials and always gives something: the good result, or a weaker one. No reload, crash or retry can charge twice, change the result or lose it.

## Non-goals

- Crafting skill, XP and better odds (#894), finding new recipes (#895), and salvage (#896).
- Buying recipes in the shop.
- New items. Both starter recipes make items the game already has.
- Workshops in dungeons that are already under way.
- Opening a ranked season with crafting. That rollout belongs to #898.

## What already exists

- `planShop` and `shopLocation` place the merchant from the floor seed, and `atShop` checks the player is there. The workshop follows the same pattern.
- `LOCAL_RULES` in `src/domain/dungeon.ts` versions the rules of a local dungeon. The save identity in format 24 already includes them.
- `spendMaterials` in `src/domain/accountInventory.ts` spends a whole list or nothing. Each dungeon has a ledger there, removed once the dungeon can no longer collect.
- `keepDungeonGear` moves Rare or better gear to the device's stash when a local dungeon ends. It already accepts an ID such as `<dungeon>:craft:0`.
- `src/content/recipeIds.ts` reserves four recipe IDs, but there are no recipes yet.
- Ranked v5 replays trades and pickups against a frozen copy of the account. It is private to staging.

## Design

### 1. Where a workshop is

`workshopLocation(floor)` sits beside `shopLocation` and uses its own seed policy, `workshop-v1`. One draw decides whether the floor has a workshop (1 in 2). Another picks a reachable cell that is not a stair, a starting encounter, a cache, a trap, a gathering node or the shop.

Nothing is saved on the floor, because the seed always gives the same answer. No existing draw changes. `atWorkshop(state)` is true only while exploring and standing on that cell. Encounter markers can roam over it, as they can over the shop.

### 2. Recipes

| Recipe | Materials | Good result | Weaker result |
| --- | --- | --- | --- |
| Healing Draught | 2 Leather Scrap, 1 Arcane Dust | 70%: two draughts | One draught |
| Warding Charm | 4 Leather Scrap, 2 Arcane Dust | 50%: a Rare charm | A Common charm |

Both materials drop in every biome, so any run can pay for either recipe. I ran the real drop tables over 4,000 seeds, assuming the party wins every fight and gathers every node. A floor gives about 4 Leather Scrap and 0.6 Arcane Dust. Starting from nothing:

| Can pay for | After floor 1 | After floor 2 | After floor 3 |
| --- | --- | --- | --- |
| Healing Draught | 39% | 71% | 86% |
| Warding Charm | 6% | 33% | 58% |

Selling spare scrap to buy dust raises these, and materials carry over between runs.

The recipes live in one table, `src/content/recipes.ts`, that states each recipe's costs, odds and both results. Every player knows these two, so nothing is written to the account's recipe list. Aiming Charm and Revive Kit stay reserved for #895. Changing any number needs a new rule version, because saved crafts are checked against the table.

### 3. The roll

The result depends only on the dungeon seed, the recipe, and how many crafts that dungeon has made. It has its own seed policy, `craft-v1`. The same craft gives the same result however often it is repeated.

### 4. The dungeon save

- A new local rule, `workshops: 'workshop-v1'`. Only new dungeons get it, and it requires `gearRarity`.
- An optional `crafts` list holding the recipe of each finished craft, in order. It is absent until the first one.
- Crafted gear has the ID `<dungeon>:craft:<n>`. The reader works out what craft `n` must have produced and rejects any other item or rarity.

Crafted gear is then ordinary run equipment. It can be equipped, discarded, or moved to the stash at the end of the run if it is Rare.

### 5. Charging once

Materials are in the account and the item is in the dungeon save, so a crash can fall between the two writes. The account's ledger for the dungeon therefore gains a `crafts` list of what has been paid for. For each craft:

1. Check the materials, room for *either* result, and that the finished dungeon can be saved. If any check fails, nothing changes.
2. In one account write, spend the materials and add the recipe to the ledger.
3. Save the dungeon with the result.

If the ledger lists a craft the dungeon lacks, the player has paid but has not received it. Continue, or opening the workshop, delivers it without charging or rolling again. If there is no room it waits, and no new craft starts until it is delivered.

End Run checks the local ledger under the dungeon writer lock. A missing provider, a profile provider or an outstanding order prevents closing the local run. Return signed out on the same device and continue the dungeon to recover an order. New Game and sign-in warn that an interrupted delivery may be lost.

The account uses format 7 only while a ledger lists crafts. Older builds leave an unknown format alone.

Two rare cases are accepted:

- Restoring the account backup by hand can return the materials of the last craft. The restored ledger can then be shorter than the dungeon's list, so the next craft continues from the longer one.
- A paid craft is lost if the game stops between steps 2 and 3 and the player then starts a New Game or signs in instead of continuing. `mergeLedgers` leaves craft lists behind, because a signed-in player cannot craft in a device dungeon.

### 6. What the player sees

- A map marker and label once the cell is revealed, and a **Craft at workshop** button while standing on it.
- A dialog listing both recipes: materials owned and needed, the chance, and both results. A recipe that cannot be made says why.
- A confirmation that says the materials are used up either way, then the result.

The session shares one "still at this visit" check between shop and workshop, instead of a second copy.

### 7. Ranked

The issue asks for a new ruleset, so this adds `ranked-dungeon-v6`: v5 plus `workshops: 'workshop-v1'` and a `{ type: 'craft', recipeId }` action. v1 to v5 keep their exact readers. v6 dungeons use save format 25 with their own identity, and v6 can be issued only under the private staging settings that already limit v5.

- **Replay.** The opening account copy is already frozen at issue, and pickups and trades are already replayed. A craft checks and spends from that replayed balance, never the live account.
- **Server.** One transaction replays the run so far, then stores the craft, spends the materials and adds a Rare charm to the profile stash.
- **Rare gear is stored when it is crafted, not when the run ends.** An abandoned ranked run never reports an ending, so waiting would lose the piece. The party still uses it as normal gear during the run.
- **The device stash is skipped.** `keepDungeonGear` ignores dungeons with `profileStash`, or the piece would land in the guest stash as well.
- **Lost reply.** The server's accepted history shows a craft the device lacks. The client applies it, as in section 5. At a ranked workshop the client checks the accepted history under the writer lock before moving or changing inventory. If a paid order is missing, reopen the workshop to receive it first. If the service is unavailable, reconnect or use Save recovery to abandon ranking and continue locally.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Separate workshop seed and roll | Keep | Required, and floors, loot and the shop must not change |
| Paid list in the ledger | Keep | Without it, a crash between the two writes takes the materials and gives nothing |
| `crafts` list in the dungeon | Keep | It numbers the next roll and lets the reader check crafted gear |
| Ranked v6 | Keep | The issue requires a new ruleset. Extending v5 would also depend on nobody having a private v5 run |
| Saved workshop cell or "used" state | Drop | The seed gives the cell, and nothing limits crafts except materials |
| Craft receipts with results | Drop | The result can always be worked out again |
| Recipe unlock state and locked recipes in the dialog | Drop | Both starters are always known. #895 adds the rest |
| Skill or XP fields | Drop | #894 owns them and will need its own rule version |
| New storage key or settle screen | Drop | The ledger and Continue already do this job |
| Second copy of the shop's visit check | Simplify | Share one |
| Repeated `trade` or `gather` checks in the ranked code | Simplify | One helper, instead of adding `craft` in about six places |
| Carrying craft lists into a profile | Drop | Only a device dungeon can use them |

## Incremental PRs

All are `Refs #893` except the last. None gets `risk:low`, because #898 rules it out for crafting.

### PR 1 — Recipes, placement and the save rule

Nothing changes for players.

- `src/content/recipes.ts`: the table.
- `src/domain/crafting.ts`: the roll and the craft step.
- `src/domain/dungeonSpawn.ts`, `src/domain/dungeon.ts`: placement, the rule, `crafts`, and the reader's checks.

```bash
npx vitest run tests/unit/crafting.test.ts tests/unit/shopLocation.test.ts tests/unit/dungeonGearRarity.test.ts && npm run typecheck
```

### PR 2 — Charge, deliver and recover

- `src/domain/accountInventory.ts`, `src/domain/profileInventory.ts`: ledger crafts and format 7.
- `src/app/DungeonSession.ts`: craft, deliver on Continue, and the shared visit check.

```bash
npx vitest run tests/unit/dungeonCrafting.test.ts tests/unit/accountInventory.test.ts tests/unit/accountStorage.test.ts tests/unit/dungeonShop.test.ts tests/unit/profileInventory.test.ts && npm run typecheck
```

### PR 3 — Show it and turn it on for signed-out players

- `src/ui/dungeonWorkshop.ts`, `src/ui/dungeonMap.ts`, `src/ui/dungeon.ts`, `src/ui/dungeon.css`, `src/app/startDungeonApp.ts`, `docs/dungeon.md`.
- New local dungeons get the rule wherever they already get the shop.

```bash
npm run build
npm run test:regression -- tests/dungeon-loot.spec.ts tests/dungeon-end-run.spec.ts
npx --no-install playwright test -c playwright.exploration.config.ts tests/dungeon-loot.spec.ts tests/dungeon-end-run.spec.ts
npm run test:records-account
```

### PR 4 — Ranked v6 replay and server

- `src/domain/rankedDungeonVersions.ts`, `src/domain/rankedDungeonReplay.ts`, `src/domain/rankedShop.ts`, and the other places that compare with v5.
- `src/server/leaderboard/profileShop.ts`, `profileShopLedger.ts` and `runtime.ts`: the transaction and staging-only issue.

```bash
npx vitest run tests/unit/rankedCrafting.test.ts tests/unit/rankedMaterials.test.ts tests/unit/rankedShops.test.ts tests/unit/profileShop.test.ts tests/unit/profileShopLedger.test.ts tests/unit/profileOpening.test.ts && npm run typecheck && npm run test:leaderboard
```

### PR 5 — Ranked crafting in the browser (`Closes #893`)

- `src/persistence/rankedDungeonCapture.ts`, `rankedShopClient.ts`, `rankedFinishOutbox.ts` and `dungeonEndReceipt.ts`; the session's ranked branch.
- `docs/ongoing-projects/issue-899-profile-inventory.md` and `deploy/leaderboard/README.md`: v6 in the staging steps.

```bash
npm run build && npx --no-install playwright test -c playwright.ranked-finish-witness.config.ts tests/ranked-finish-witness.spec.ts
```

Each PR also runs `npm run verify:pr`.

## Proof

| Acceptance criterion | Evidence |
| --- | --- |
| Some floors have a workshop and some do not; never on a stair or live encounter | PR 1, over fixed seeds and all three layouts. It also checks caches, traps, nodes, the shop, reachability, and that floors are otherwise unchanged |
| Starter recipes work with enough materials and room; otherwise nothing changes | PR 1 for the rule. PR 2 compares both stores byte for byte after each refusal |
| Success and failure both spend the full list; failure gives the weaker result | PR 1 with one fixed seed for each outcome of each recipe. PR 2 checks the account |
| Draughts stay in the run; Rare gear is run equipment until the end | PR 2 ends a run holding both, by End Run, defeat and New Game. Only the Rare charm reaches the stash |
| A reload keeps the cell and does not reroll | PR 2 stops between the two writes, then continues: one charge, one item, same result. PR 3 reloads in the browser |
| `/map`, `/battle`, `/run` and `/dungeon` never write account materials; tests can fund a craft | PR 3 checks the account keys on those routes. Unit tests use an in-memory account |
| Ranked placement and rolls come from their own streams and replay; v1 and v2 unchanged | PR 4 replays a v6 run with both outcomes. Existing v1 to v5 replay tests pass unedited |
| Ranked replays capture the account inputs | PR 4 changes the live account after issue and gets the same replay. A craft the opening cannot pay for is rejected |
| Signed-in crafted gear goes only to the profile (issue comment) | PR 5 crafts a Rare charm in a signed-in run, finishes it, and finds it once in the profile and not in the device stash |
| Restoring an account backup after a spend (from #890) | PR 2 restores one, then crafts again without a repeated ID |
| Browser smoke on an emulated phone | PR 3 opens the workshop and crafts by touch and by keyboard, in Chromium and WebKit |

## Coordination

- This branch is linked to the issue, so merging any PR from it closes #893, even one that says `Refs`. PRs 1 to 4 use their own branches. PR 1 starts from this one, so the plan lands with it. PR 5 uses this branch.
- PRs 1 to 3 are complete without PRs 4 and 5: signed-out players can craft while ranked is still in progress.
- When the work is done, rename this file to `issue-893-crafting-workshop-plan.md`.

## Questions, with the default I will use

1. **How common are workshops?** 1 floor in 2.
2. **Are the starter recipes, costs and odds right?** The table in section 2. They are easy to change until PR 3 turns them on. After that, each change needs a new rule version.
3. **Is it right to store ranked Rare gear when it is crafted?** Yes, for the reason in section 7. The issue says "until run end", which local dungeons follow exactly.
