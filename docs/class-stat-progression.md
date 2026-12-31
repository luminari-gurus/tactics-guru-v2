# Class stat progression

Heroes gain attack and Will as they level, at the rates in their D&D 3.5 class tables ([#185](https://github.com/luminari-gurus/tactics-guru-v2/issues/185)). The rule is `class-stats-v1`. Only dungeons saved with it use it, and no dungeon starts with it yet.

**These formulas are a proposal.** Merging the pull request that adds this page approves them.

## The table

Gains since level 1, added to the hero's starting stats. The numbers are `CLASS_STAT_GAINS` in `src/content/progression.ts`.

| Level | Total XP | Fighter and Ranger accuracy | Mage accuracy | Fighter and Ranger Will | Mage Will |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 0 | 0 | 0 | 0 | 0 |
| 2 | 60 | +1 | +1 | 0 | +1 |
| 3 | 180 | +2 | +1 | +1 | +1 |
| 4 | 360 | +3 | +2 | +1 | +2 |
| 5 | 600 | +4 | +2 | +1 | +2 |

- **Attack:** Fighters and Rangers have the good base attack bonus, equal to level. Wizards have the poor one, level ÷ 2.
- **Will:** a good save (Wizard) is 2 + level ÷ 2. A poor save (Fighter and Ranger) is level ÷ 3.
- Each result is rounded down, and then the level 1 value is subtracted, because the starting stats already include it. Level 1 heroes are unchanged.
- Level 5 is the cap. XP stops at 600, so later awards add nothing.

The class tables were checked against two copies of the System Reference Document: [Fighter](http://dndsrd.net/fighter.html), [Ranger](http://dndsrd.net/ranger.html) and [Wizard](http://dndsrd.net/wizard.html), and the [same](https://srd.dndtools.org/srd/classes/baseCore/fighter.html) [three](https://srd.dndtools.org/srd/classes/baseCore/ranger.html) [pages](https://srd.dndtools.org/srd/classes/baseCore/wizard.html) on another site. The issue links d20srd.org ([Fighter](https://www.d20srd.org/srd/classes/fighter.htm), [Ranger](https://www.d20srd.org/srd/classes/ranger.htm), [Wizard](https://www.d20srd.org/srd/classes/sorcererWizard.htm)), which refuses automated reads, so those pages were not compared.

## Tabletop to game

| Tabletop rule | In the game | Kind |
| --- | --- | --- |
| Base attack bonus | Its growth is added to accuracy | Adaptation: accuracy is one number that also covers ability and equipment |
| Will save | Its growth is added to `will` | Adaptation: `will` is not a Wisdom score. The game uses it only as the Will save modifier |
| Reflex save | None | Omitted: no hero rolls Reflex in an ordinary dungeon. `dexterity` also sets initiative, so a later Reflex gain needs its own number |
| Fortitude save | None | Omitted: nothing rolls it |
| Extra attacks at +6 | None | Omitted: one action per turn stays |
| Ability score increases | None | Omitted: the game has no ability scores |
| Hit dice | The fixed HP per level in [Hero progression](hero-progression.md) | Unchanged |
| Armor class and damage | No automatic gain | As in the class tables |
| Feats, skills, spells per day | None | Omitted. Class feats belong to [#721](https://github.com/luminari-gurus/tactics-guru-v2/issues/721) |

Magic Missile keeps its own caster-level rule and never rolls to hit, so the Mage's accuracy only affects Basic Attack. The one Will save heroes face is Weakening Hex. Its difficulty rises with the Goblin Shaman's power, which already grows with depth.

## How it is applied

`projectDungeonHeroes` starts from the authored stats every time, adds the gains for the hero's level, then equipment, lessons and blessings. A hero's level comes from their saved XP, so the save stores only the rule's name and nothing can add up over reloads. Previews, enemy choices, dice, inspection and the character sheet all read that one result.

Short runs, standalone battles, ranked dungeons, feat dungeons and dungeons already in progress keep their current stats. Changing a number in the table needs a new rule version, because saved battles are rebuilt from it.

## Balance

Hit chance against a Goblin Grunt (armor class 12), without equipment or height:

| Hero | Level 1 | Level 3 | Level 5 |
| --- | ---: | ---: | ---: |
| Fighter | 65% | 75% | 85% |
| Ranger | 70% | 80% | 90% |
| Mage | 60% | 65% | 70% |

A script then played the same dungeons with no gains, half the attack gains, and the full table. It covers 50 seeds, no equipment, and a simple policy that moves and uses each hero's attacks.

**Single battles**, three per seed (150 per cell), starting at full HP and the level the party would have on that floor:

| Floor (level) | Won: none / half / full | Party HP left: none / half / full | Attacks that hit: none / half / full |
| --- | --- | --- | --- |
| 1 (1) | 85% / 85% / 85% | 52% / 52% / 52% | 60% / 60% / 60% |
| 2 (2) | 93% / 93% / 94% | 58% / 58% / 60% | 58% / 58% / 63% |
| 3 (3) | 98% / 99% / 100% | 67% / 69% / 70% | 59% / 63% / 67% |
| 5 (5) | 99% / 99% / 99% | 75% / 75% / 75% | 63% / 70% / 76% |
| 8 (5) | 99% / 99% / 99% | 73% / 73% / 72% | 62% / 70% / 76% |

**Whole descents**, 50 per column, carrying wounds from fight to fight and never using items:

| | None | Half | Full |
| --- | ---: | ---: | ---: |
| Median floor of defeat | 2 | 2 | 3 |
| Mean floor of defeat | 2.8 | 2.9 | 3.4 |
| Battles won | 6.5 | 6.8 | 8.2 |

Rested parties already win nearly every battle from level 3, with or without the gains. The full table makes heroes hit more often and carries a wounded party a little further. It does not remove the difficulty of a descent, so this proposal uses it unchanged and leaves enemies alone. The script plays worse than a person and finds no equipment, so it compares the options but does not predict real win rates.

**The alternative** is half the attack gain (+2 at level 5 for Fighters and Rangers, +1 for the Mage). It feels closer to the current game, but it no longer matches the class tables and barely changed the results above. Choosing it changes only the `accuracy` rows of the table.
