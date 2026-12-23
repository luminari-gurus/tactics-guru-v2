# Balance decision for #313

## Context

Since #320, fresh ordinary local dungeons revive every fallen hero at 1 HP after victory but give that hero no XP. A Revive Kit needs a fallen target; changing its percentage would not help these runs. Enemy AI scores expected damage across d20 faces, so low armor can attract fire as well as make hits more likely.

## Goals / Non-Goals

Reduce Mage knockouts across both early floors. Keep HP growth, recovery, feats, items, AI and encounter selection intact. No changes to the global hero catalog or ranked identities.

## Decisions

Initial comparison: disposable domain runs on 6bbf1108, seeds 1–50 for each variant. Walk to the nearest marker (`walkWitness`), include optional vaults, resolve `BattleSession` using `playerDecision(..., true)` and normal enemies, settle via `acceptDungeonBattle`, collect the drop, apply `journeyPreparation` and take the stairs. Stop on defeat or the last fight on floor 2. The first floor covered all 11 biomes. Count a Mage standing at battle end **before** recovery, not a 1 HP revival. The second-floor sample depends on first-floor clears.

| Rules | Mage standing / fights F1 | F2 | Full clears F1 / F2 (50 starts) | Cleared with Mage standing F1 / F2 |
| --- | --- | --- | --- | --- |
| v9 with survivor-only recovery (quarter-missing-hp-v1) | 42/132 | 11/75 | 25 / 17 | 6 / 3 |
| v9 with revive-at-one (current baseline) | 59/135 | 48/103 | 32 / 23 | 14 / 12 |
| Raise Mage HP to 13 | 71/146 | 48/108 | 34 / 23 | 16 / 12 |
| Raise Mage HP to 15 | 79/157 | 57/114 | 35 / 26 | 19 / 14 |
| Raise Mage AC to 12 | 83/137 | 43/79 | 26 / 17 | 16 / 11 |
| Raise Mage AC to 13 | 101/142 | 57/88 | 27 / 20 | 23 / 15 |

Choose AC 13: among the fixed stat changes this produced the most floor 2 clears with the Mage standing in the last encounter, without giving the Mage more HP than the Ranger. The Mage also acted in 142/142 and 87/88 fights vs. 125/135 and 96/103 at baseline. Preserve the hazard catalog and selection streams from v10. Project base armor in one place for v11 combat and the Party sheet, before equipment.

## Risks / Trade-offs

The first 50 runs lost three two-floor clears. With a second strategy (`fighterDecision`, Second Wind and up to one Taunt per battle), Mage survival rose from 56/135 and 29/94 to 104/142 and 59/97, and two-floor clears changed from 20 to 21. A conditional bonus for starting injured also helped (77/133 and 64/94), but would leave the first fight unchanged and penalize healing to full.

Replaying seeds **1–100** through v9 and the original pre-hazard armor candidate with automatic revival reproduced the original 50 pairs and added 50 new ones. These are survival counts, not targeting telemetry or human win rates.

| Outcome | Floor 1 v9 → candidate | Floor 2 v9 → candidate |
| --- | --- | --- |
| Mage standing / fights | 120/287 → 210/294 | 71/190 → 124/181 |
| Ranger standing / fights | 211/287 → 138/294 | 135/190 → 95/181 |
| Fighter standing / fights | 226/287 → 234/294 | 157/190 → 160/181 |
| Floor cleared / 100 starts | 61 → 57 | 41 → 42 |
| All three standing in final fight / 100 starts | 21 → 29 | 11 → 18 |

The Ranger is the main trade-off: it now has the lowest base AC and falls more often. The party finished intact more often on both floors but this does not make every run easier. To roll back, select v10 as default while retaining the v11 reader for existing saves.

## Integration with the v10 hazard policy

The shipped v10 already defines hazards. The armor change uses v11 so saved v10 battles retain AC 11. Both versions share the same encounter registry, selection stream and optional vault behavior.

The two-floor simulation ran again at `8f9cd421` for seeds 1–100, using the v10 hazard policy with revive-at-one and the v11 local default. Counts reflect scripted outcomes before recovery. Earlier wipes change the number of fights and the party reaching floor 2.

| Outcome | Floor 1 v10 → v11 | Floor 2 v10 → v11 |
| --- | --- | --- |
| Mage standing / fights | 123/292 → 205/293 | 75/196 → 118/174 |
| Ranger standing / fights | 214/292 → 134/293 | 140/196 → 92/174 |
| Floor cleared / 100 starts | 62 → 55 | 42 → 41 |
| All three standing in the last fight of a cleared floor / 100 starts | 21 → 29 | 12 → 17 |

The AC change met the Mage survival goal on both floors. The Ranger fell more often and fewer parties cleared floor 1. This sample supports the targeted armor change while leaving Ranger balance for separate evaluation.
