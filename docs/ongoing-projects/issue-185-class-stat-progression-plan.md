# Issue #185 — Class-stat progression

[Issue #185](https://github.com/luminari-gurus/tactics-guru-v2/issues/185) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/185#issuecomment-8232153154) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `114a063d` · Development branch: `work/issue-185-class-stat-progression`

Status: the proposal and the rule are on this branch, switched off. A follow-up on `work/issue-185-2-enable-class-stats` turns it on. **[Class stat progression](../class-stat-progression.md) has the current rules and results. Where this plan differs, that page is right.**

Changes from the plan below:

- PRs 1 and 2 became one pull request, so the formulas can be reviewed next to the code that uses them.
- Reflex was dropped. No hero rolls Reflex in an ordinary dungeon, so a gain would have done nothing.
- Will gains go straight into `will`, which only the Will save reads. No separate bonus or shared helper was needed.
- The class rates were checked against two SRD copies that allow automated reads.

## Outcome

In new ordinary dungeons, heroes improve their attacks and saves as they level, at rates taken from their D&D 3.5 class tables. The mapping from tabletop to game is written down and approved first.

## Non-goals

- Extra attacks, extra actions, or automatic gains in armor class, damage or HP.
- Ability scores, feats, skills, spell slots, multiclassing or epic levels.
- Short runs, the standalone battle, ranked, and feat dungeons up to level 20. #721 owns that level range.
- Changing dungeons already in progress.

## What the code allows today

- `src/content/progression.ts` has five levels at 0, 60, 180, 360 and 600 XP. Only HP grows (6, 5 or 4 per level).
- A saved hero stores XP, and level is worked out from it. Class bonuses can be worked out the same way, so nothing new is saved per hero.
- `projectDungeonHeroes` in `src/domain/dungeon.ts` rebuilds every stat from fixed starting values: level, then equipment, lessons and blessings. A bonus added there cannot build up over reloads.
- `combatStats` in `src/domain/effects.ts` supplies accuracy to previews, the AI and resolution alike.
- Saves have no field of their own. Reflex rolls add `dexterity`, which also sets initiative. Will rolls (Weakening Hex) add `will`. Nothing rolls Fortitude.
- `LOCAL_RULES` lists the rules used only by ordinary local dungeons. Save format 24 names them in its identity, so a new rule needs no new format.
- Enemy accuracy and armor class do not grow with depth in current dungeons. The code says why: "Hero leveling adds HP and abilities, but no accuracy or armor class."

That last point is the main risk. Extra hero accuracy is pure gain unless something offsets it.

## Proposed mapping, for review in PR 1

The SRD site refused automated reads, so the class rates below come from general knowledge of the rules. **PR 1 must check each one against the linked pages before asking for approval.**

| Tabletop rule | In the game | Kind |
| --- | --- | --- |
| Base attack bonus: Fighter and Ranger +1 per level; Wizard +1 per two levels | Added to accuracy as the gain since level 1 | Adaptation: starting accuracy already covers level 1 |
| Reflex: good for Ranger, poor for Fighter and Wizard | A separate Reflex bonus, used only on Reflex saves | Adaptation: leaves dexterity and initiative alone |
| Will: good for Wizard, poor for Fighter and Ranger | A separate Will bonus, used only on Will saves | Adaptation |
| Fortitude | Omitted until something rolls it | Omitted |
| Iterative attacks | Omitted; one action per turn stays | Omitted |
| Ability score increases | Omitted; the game has no ability scores | Omitted |
| Hit dice | Current fixed HP per level | Unchanged |

Gains since level 1, with good saves at 2 + level ÷ 2 and poor saves at level ÷ 3, rounded down:

| Level | Fighter and Ranger attack | Mage attack | Good save | Poor save |
| --- | --- | --- | --- | --- |
| 1 | 0 | 0 | 0 | 0 |
| 2 | +1 | +1 | +1 | 0 |
| 3 | +2 | +1 | +1 | +1 |
| 4 | +3 | +2 | +2 | +1 |
| 5 | +4 | +2 | +2 | +1 |

Level 1 is always zero, so starting heroes do not change. Level 5 is the cap.

### What it does to hit chance

Against armor class 12 (a Goblin Grunt), with no equipment or effects:

| Hero | Accuracy, level 1 → 5 | Hit chance, level 1 → 5 |
| --- | --- | --- |
| Fighter | 4 → 8 | 65% → 85% |
| Ranger | 5 → 9 | 70% → 90% |
| Mage | 3 → 5 | 60% → 70% |

Equipment, lessons and high ground add to these.

## Incremental PRs

### PR 1 — Mapping for approval (documentation only)

- `docs/class-stat-progression.md`: the checked tables with source links, what is faithful, adapted and omitted, and the balance results.
- Balance: compare scripted dungeon battles at levels 1, 3 and 5 with and without the bonuses, reporting win rate and rounds. `tests/helpers/playerPolicy.ts` already chooses player moves for `battlefieldSimulation.test.ts`. The script stays out of the test suite.
- `Refs #185`. Stop here until the tables are approved.

### PR 2 — Rule and projection, switched off

- `src/content/progression.ts`: the approved table as data.
- `src/domain/dungeon.ts`: a `class-stats-v1` entry in `LOCAL_RULES`, applied in `projectDungeonHeroes`. The reader accepts it only in ordinary local dungeons.
- One helper adds the matching bonus wherever a save reads `dexterity` or `will`: Fireball, Entangle and Weakening Hex in `combat.ts`, `coneOfCold.ts`, Spike Growth in `grid.ts`, and the Weakening Hex odds in `src/ui/hud.ts`, which read `will` directly. Initiative does not use it.
- Tests: a new unit file for every class and level, and additions to `tests/unit/dungeon.test.ts`.

```bash
npx vitest run tests/unit/classStats.test.ts tests/unit/dungeon.test.ts tests/unit/ai.test.ts tests/unit/spikeGrowth.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonReplayV2.test.ts && npm run typecheck
```

### PR 3 — Show it and turn it on (`Closes #185`)

- `levelUpFeedback`: name the gains, for example "Fighter reached level 3: healed to 30 HP; attack +1".
- `src/ui/dungeon.ts`: Reflex and Will on the hero sheet, beside accuracy and armor class.
- `freshLocalDungeon` sets the rule.
- Rule documentation, and one dungeon browser journey that levels a hero, reads the sheet, and reloads.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Work bonuses out from XP | Keep | Nothing to migrate and nothing that can drift |
| One rule flag | Keep | Dungeons in progress stay exactly as they were |
| Separate Reflex and Will bonuses | Keep | Raising dexterity would also change initiative, which the issue forbids conflating |
| Fortitude, ability scores | Drop | Nothing in the game would read them |
| Levels 6–20 | Drop | #721 owns them; the same table can be extended later |
| A class-definition framework | Drop | One small table is enough for three classes |
| Raising enemy armor class to compensate | Investigate | Only if PR 1's results show dungeons becoming too easy |

## Proof

| Criterion | Evidence |
| --- | --- |
| Source-linked mapping with decisions resolved | PR 1, approved by a maintainer |
| Applied once; rebuilding never accumulates | PR 2 builds the same battle repeatedly, with and without equipment, and compares stats |
| Kept across encounters, floors, reload, defeat and revival | PR 2 reads back a save at each point |
| Older saves and ranked unchanged | PR 2: existing save and v1–v2 replay tests pass unedited |
| Previews, AI, resolution and inspection agree | PR 2 compares preview odds with resolution for an attack and for each save |
| Level limits, large awards, malformed data | PR 2 tests each threshold, one below it, a capped award, and a bad rule value |
| Approved signatures unchanged | Existing Magic Missile and signature tests pass unedited |
| Level-up changes are visible | PR 3 browser journey |

## Decisions for the owner

1. **Attack growth.** The proposal follows the class table exactly. If 85–90% against basic enemies is too high, the simplest alternative is half the gain, recorded as a deliberate adaptation.
2. **Scope.** The proposal covers levels 1–5 in ordinary dungeons. Feat dungeons would follow once #721 settles.
