# Balance decision for #313

## Context

Since #320, fresh ordinary local dungeons revive every fallen hero at 1 HP after victory but give that hero no XP. A Revive Kit needs a fallen target; changing its percentage would not help these runs. Enemy AI scores expected damage across d20 faces, so low armor can attract fire as well as make hits more likely.

## Goals / Non-Goals

Reduce Mage knockouts across both early floors. Keep HP growth, recovery, feats, items, AI and encounter selection intact. No changes to the global hero catalog or ranked identities.

## Decisions

In a disposable domain simulation on 6bbf1108, start seed 1 through 50 for each variant. Walk to the nearest marker (`walkWitness`), include optional vaults, resolve `BattleSession` using `playerDecision(..., true)` and normal enemies, settle via `acceptDungeonBattle`, collect the drop, apply `journeyPreparation` and take the stairs. Stop on defeat or the last fight on floor 2. The first floor covered all 11 biomes. Count a Mage standing at battle end **before** recovery, not a 1 HP revival. The second-floor sample depends on first-floor clears.

| Rules | Mage standing / fights F1 | F2 | Full clears F1 / F2 (50 starts) | Cleared with Mage standing F1 / F2 |
| --- | --- | --- | --- | --- |
| v9 with survivor-only recovery (quarter-missing-hp-v1) | 42/132 | 11/75 | 25 / 17 | 6 / 3 |
| v9 with revive-at-one (current baseline) | 59/135 | 48/103 | 32 / 23 | 14 / 12 |
| Raise Mage HP to 13 | 71/146 | 48/108 | 34 / 23 | 16 / 12 |
| Raise Mage HP to 15 | 79/157 | 57/114 | 35 / 26 | 19 / 14 |
| Raise Mage AC to 12 | 83/137 | 43/79 | 26 / 17 | 16 / 11 |
| Raise Mage AC to 13 | 101/142 | 57/88 | 27 / 20 | 23 / 15 |

Choose AC 13: it produced the most runs clearing floor 2 with the Mage standing in the last encounter, without giving the Mage more HP than the Ranger. The Mage also acted in 142/142 and 87/88 fights vs. 125/135 and 96/103 at baseline. Preserve the v9 patrol catalog and selection streams. Project base armor in one place for v10 combat and the Party sheet, before equipment.

## Risks / Trade-offs

Higher armor can shift enemy focus to other heroes. The scripted party cleared both floors three fewer times than at baseline, even though more Mages survived. With a second strategy (use `fighterDecision` with Second Wind and up to one Taunt per battle), Mage survival rose from 56/135 and 29/94 to 104/142 and 59/97, and two-floor clears changed from 20 to 21. These are scripted results, not human win rates or a guaranteed buff to party clears. If the trade-off is too costly, revert the default to v9 but retain v10 support for existing runs.
