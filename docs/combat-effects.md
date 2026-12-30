# Combat effects

Source audit: `b343ab02ae033a57f8c5f613f07883764f0752c0`, extended by qualified Shaman source `f4616ae301da4be133455334d4c2b38e3583c8f7`.

Foundation audit: `2b5a063f4a7e8f4a6329eaf1f80630133754012a`, implemented by the
approved [#161 staged change](../openspec/changes/issue-161-combat-effects/proposal.md).
The #163–#169 and #171 consumers have since enabled every case that
[#161](https://github.com/luminari-gurus/tactics-guru-v2/issues/161) planned.
[Resolution order](#resolution-order) is the shared contract for all of them.

## Enabled combat effects

Issue #163 activates the bounded Heal/Uses/Taunt handoffs below. See [the current Fighter rules](signature-abilities.md#fighter-progression-163). `secondWindUsed?: true` stores one spent Fighter use; `tauntedBy?: number` stores one living opposing Fighter source on a living enemy. Exact readers reject malformed values and ineligible profiles/references. Pure previews, dispatch, AI and inspection share these rules; accepted events drive logs and floating feedback. Taunt expires at target endTurn or source/target defeat. No generic status/resource framework is added.

Issue #164 activates Mark and movement blocking through [the Ranger rules](signature-abilities.md#ranger-progression-164).
`markedBy?: number` references one living opposing Ranger with the learned Mark
profile. Pin and Frost Snare now share `movementBlock?: {sourceId, abilityId}`;
exact readers admit only learned Pin/Ranger and Snare/Mage ownership. Mark grants +2 to the next accepted
player attack roll and is consumed even on miss; automatic missiles do not use it.
Pin/Snare block ordinary movement through target endTurn while permitting attack/Wait.
Either rejects an existing movement block without stacking, replacing or refreshing.
Mark and movement blocks clear on source/target defeat and new-battle construction;
distinct targets and Mark plus one movement block can coexist. Their
previews spend nothing and all damage paths perform defeat cleanup. Current
goblins have no immunity. #166 adds only optional validated `weakened`/`debuff`
immunity IDs for its real consumer.

Issue #166 enables Weakening Hex and Heal Goblin through the existing preview,
dispatch, AI and event surfaces. Hex has hostile range 2–4 and LOS, draws one d20
after full preflight and saves on `d20 + target.will >= 10 + projected caster.power`.
Natural 1/20 have no automatic save outcomes. Failure stores one `weakenedBy`
living opposing Shaman and subtracts two accuracy once in shared projection.
Reapplication replaces/refreshes; a saved cast preserves an existing source.
Target endTurn or source/target defeat expires it. It affects attack rolls, not
Will, AC, movement or automatic Magic Missile. Preview/result/inspection expose
the same exact twenty-face chance arithmetic. Immune effect-only casts reject
before spending or RNG. Skeleton Archer uses both immunity IDs in new local Dungeon runs.

Heal Goblin has allied range 1–4 and LOS, targets only living injured grunt,
archer or Shaman, and applies `min(4, projectedMaxHp-hp)` with one action and no die roll.
In newly entered dungeon battles, each Shaman can cast twice and shows its
remaining casts in inspection (#476). Each accepted heal spends one cast. An
invalid or exhausted cast leaves state, events, action budgets and RNG intact.
Older active battles and replays keep their unlimited casts. Heal Goblin cannot
revive or self-heal, exceed projected max HP, or grant hero-entry HP allowances.

`src/domain/effects.ts` reads one closed `guarded` case with the Fighter instance as both source and target. Guarded Strike applies −2 attack and grants +2 AC after an accepted hit or miss; an active guard and a prospective Guarded Strike never double the penalty. Shared projection supplies combat previews/resolution, enemy expected-damage scoring through those previews, and HUD/inspection. Catalog stats already include equipment, which is not applied again.

The optional `guarded: true` field is a stored effect; it is a finite boolean, not a stack. Grant replaces rather than stacks. It expires before the living Fighter's next turn, including initiative wrap. Accepted damage and turn transitions remove it from defeated units; new battle construction starts without it. Defeat carries its own event, not a second guard-expiry event. Previews, cancellation and rejected commands never grant/expire effects, spend budgets, append events or draw RNG. Resolution preflights before drawing locally and adopting a complete result.

### Hobgoblin Warrior (#167)

Formation Fighting adds +1 accuracy once when at least one other living allied
Hobgoblin Warrior is cardinally adjacent. Elevation does not affect adjacency.
The check uses the current battle cells at attack preview and roll time, including
hypothetical AI moves. Separation or defeat removes the bonus immediately. Nothing
is stored for the passive.

A hero can learn two run-only tactics (#641). `HeroRecord.tactics` on the
projected battle catalog holds them; nothing is stored on the unit.
Formation Fighting gives that hero the same +1 beside any living ally.
Exploit Opening gives +1 accuracy against an enemy that is Taunted, Pinned or
Snared by a living source. Both are ordinary entries in the attack preview,
roll and accuracy breakdown.

Shield Bash uses one action and the ordinary melee d20, height, damage and
critical rules. After damage, a surviving target moves one cardinal cell directly
away from the attacker on a hit. The edge of the board, unwalkable terrain, a
living occupant, an uphill step or a drop greater than one level stops the
displacement. A stop still allows the attack to deal damage. Dead occupants do
not block a push. No chain push, fall damage, movement-point cost or movement
action applies. A miss or defeat produces no entry.

The accepted event sequence reports damage before displacement. A hazard on the
destination then fires its `entry` trigger once, before defeat cleanup and the
outcome; see [Terrain hazards](#terrain-hazards-171). The AI compares ordinary
attack scores and adds one point per die face that can displace a surviving
target. Formation changes the attack score and breaks ties between equally
close approach steps. All candidates go through ordinary movement and targeting.

A separate seeded draw gives the two-Warrior Woodland Crossing roster a one-in-
three chance in the second encounter slot of forest floors from depth two. The
roster and its catalog identity are stored with the encounter selection. Previous
encounter identities still resolve against their original catalog, and only the
Hobgoblin battle loads the additional combat content.

### Orc Berserker (#168)

Encounter policy v9 adds an alternate Quarry patrol. The Orc replaces the
Pit Ogre in its slot and uses its artwork. Reckless Charge needs at least three
legal steps to contact and spends the move and action together. A resolved
charge leaves the Orc at −2 AC even on a miss. Dealing HP damage grants a Blood
Frenzy stack (+1 accuracy each, up to three). Exposure and unrefreshed frenzy
expire at the end of the Orc’s next turn, not on a global round change.

### Skeleton Archer (#169)

Encounter policies v8 through v11 include the Skeleton Archer upgrade. Existing
Graveyard and Winter Tundra rosters place the same units on the same seed.
Only Skeleton Archer trades Shortbow Shot for Bone Arrow, an ordinary hostile
attack with clear line of sight, Manhattan range 2–4, base damage 2, and piercing
damage. Inspection lists the weapon, half piercing damage, double bludgeoning
damage, and immunity to Weakened and debuff-tagged statuses. Earlier policies,
including both ranked rulesets, continue to use the original Shortbow catalog.

For a typed hit, add power and profile modifiers, apply the packet’s critical
multiplier, then halve resistance or double vulnerability. Floor once, enforce
minimum 1, subtract from HP, and clamp HP at zero. A miss deals zero. Each packet
uses its own critical eligibility and target. A cleave checks the new target.
Simultaneous arrows share a roll and only the first can critical. Independent
shots retain separate rolls. The existing untyped rules and automatic force
missiles keep their formulas. Bone Arrow is the only newly typed weapon.

Status immunity rejects a matching effect-only cast before any save roll,
action cost, or event. Weakened is the shipped status tagged `debuff`. Other
control abilities have no such tag. Status immunity has no effect on damage,
including criticals. Content validation accepts only resistance or vulnerability
to piercing or bludgeoning damage; no unit is immune to damage.

The pinned original defines the weapon, class traits, and multipliers.
[Bone Arrow](https://github.com/luminari-gurus/tactics-guru/blob/e9433f6b608ae6b2d95418615cce9cf17dadcf74/content/abilities/bone_arrow.tres) ·
[Skeleton Archer](https://github.com/luminari-gurus/tactics-guru/blob/e9433f6b608ae6b2d95418615cce9cf17dadcf74/content/classes/skeleton_archer.tres) ·
[DamageInteractionService](https://github.com/luminari-gurus/tactics-guru/blob/e9433f6b608ae6b2d95418615cce9cf17dadcf74/scripts/combat/DamageInteractionService.gd)

### Terrain hazards (#171)

A terrain record can carry one hazard: a fixed damage amount from 1 to 10 and
the triggers that fire it. Quarry spike beds deal 2 on `crossing` and `entry`.
Ember Wastes lava fords deal 3 on `crossing`, `entry` and `endOfTurn`. Both are
available from encounter policy v10 onward. Older maps and saves keep their own
terrain, including impassable lava.

| Trigger | Fires | Does not fire |
| --- | --- | --- |
| `crossing` | Once for each hazard cell passed through, in path order | On the starting cell or the destination |
| `entry` | Once on the destination of a move, charge or push | For a Dimension Door landing |
| `endOfTurn` | Once when a living unit ends its own turn on the cell | At the end of another unit's turn |

Hazard damage is untyped. It draws no RNG, cannot critical, and ignores physical
resistance, vulnerability and status immunity. False Life absorbs it before normal
HP. Terrain resolves before Spike Growth on the same cell.

A lethal hit stops the unit on that cell and cancels the rest of the command. A
charge stopped this way makes no attack roll and grants neither Exposure nor Blood
Frenzy. If the battle continues, defeat on a unit's own turn passes the turn once.
An end-of-turn burn resolves before that unit's statuses expire.

Spring Attack rejects a route that would trigger a movement hazard on either leg.
Move, push and charge previews list the exact hits. The interface warns before a
harmful move or turn end, and Undo is unavailable after a move that caused damage.
Enemies never choose a move whose fixed hazard damage would defeat them.

## Closed effect contract

Each case is a named field or profile with a production consumer. Readers and
validators reject unsupported status fields, resource fields and ability kinds.
There is no general effect script, unused resource map or test-only action.

| Case | Semantics | Consumer |
| --- | --- | --- |
| Guarded | One battle-local self status, attack −2/AC +2, granted after an accepted hit or miss; replaces rather than stacks; expires at the source's next turn start; removed on defeat | Guarded Strike |
| Heal | Living eligible target only; rejects full HP; clamps once to projected max HP | #163 Second Wind, #166 Heal Goblin; each owns its amount, uses and action cost |
| Mark | One mark per target, newest replaces; the next player attack roll gains +2 and consumes it even on a miss; previews and automatic missiles do not; target or source defeat removes it | #164 |
| Taunt | One living hostile source; restricts offensive targets to that source; allows an approach or Wait when it is unreachable; ends at the target's turn end or on source/target defeat | #163 |
| Movement block | Keeps only the origin reachable and rejects ordinary moves without spending; permits attack and Wait; ends at the target's turn end or on source/target defeat; a blocked target rejects another block without stacking, replacement or refresh | #164 Pinning Shot, #165 Frost Snare |
| Accuracy or AC debuff | Weakened is −2 accuracy once; the newest source replaces it. Reckless Exposure is −2 AC once; another charge refreshes it. Both add to other modifiers in the shared projection | #166 Weakening Hex, #168 Reckless Charge |
| Finite stack | Blood Frenzy adds +1 accuracy per stack, up to three. Dealing HP damage grants or refreshes it. A gain at the cap stays at three; saved input above the cap is rejected | #168 |
| Uses | Finite per-battle uses, checked before anything is spent; saved mid-battle and reset for a new battle | #163 Second Wind, #166 Heal Goblin |
| Typed damage | One physical type per packet; half damage when resistant, double when vulnerable | #169 Bone Arrow; Spike Growth and Ice Storm use the same traits |
| Status immunity | A matching effect-only command rejects before cost, RNG or events | #169 Skeleton Archer |
| Displacement | One cardinal cell after damage, only for a surviving target with a legal destination | #167 Shield Bash |
| Terrain hazard | Fixed damage on `crossing`, `entry` or `endOfTurn` | #171 |

Source evidence: pinned legacy [resolver](https://github.com/luminari-gurus/tactics-guru/blob/e9433f6b608ae6b2d95418615cce9cf17dadcf74/scripts/combat/CombatResolver.gd) and [status definitions](https://github.com/luminari-gurus/tactics-guru/blob/e9433f6b608ae6b2d95418615cce9cf17dadcf74/scripts/content_defs/StatusEffectDefinition.gd). Approved v2 [signature rules](signature-abilities.md) take precedence over legacy Guarded/Mage behavior.

## Resolution order

One accepted command resolves in this order. Steps that do not apply are skipped.

1. **Preflight.** Check the whole command: actor, budget, uses, target, range, line
   of sight and status immunity. A rejection returns a reason and changes nothing:
   no cost, RNG draw or event.
2. **Approach.** A charge resolves its movement and every hazard on the path. If the
   attacker is defeated, the command ends here.
3. **Modifiers.** Accuracy and AC each add their modifiers once, from the shared
   projection. Class and enemy stats already include equipment.
4. **Rolls.** Draw the attack or save dice. If RNG runs out, the whole command
   rejects.
5. **Mark.** An attack roll consumes the target's Mark, hit or miss.
6. **Damage amount.** Add power and profile bonuses, multiply a critical, then apply
   resistance (½) or vulnerability (×2). Round down once, then raise a hit to at
   least 1. Untyped weapons keep the older rule: raise to at least 1, then multiply.
   A miss deals zero.
7. **Damage applied.** Temporary HP absorbs first. The rest reduces HP, down to zero.
8. **Displacement.** A surviving target is pushed, then a hazard on the new cell
   fires once.
9. **Attacker effects.** Guarded and Reckless Exposure apply on a hit or a miss.
   Blood Frenzy needs lost HP, so damage fully absorbed by temporary HP grants none.
   The Orc gains neither effect once the battle is decided.
10. **Defeat cleanup.** Clear effects on defeated units and effects they caused.
11. **Outcome.** Decide victory or defeat and commit state and events together.

At a turn end, the hazard burn comes first, then the outgoing unit's statuses
expire, then the next unit's turn starts.

Abilities with several packets apply steps 5–7 to each packet in order. Each packet
uses its own target's traits. Cleave cleans up after the first defeat before it rolls
its second attack. Areas and saves round their own way: a Reflex save
halves the rolled total and rounds down. Ice Storm applies physical traits to its
bludgeoning part only and adds the cold part unchanged. Fire, cold and force have no
resistances. Magic Missile stays automatic force damage, range 1–5, 1d4+1 per
missile.

No current ability combines damage with a status that a target can be immune to. An
ability that does must say what happens to the damage when the status is blocked.

## Persistence and acceptance gates

Issue #166 advances battle state to format 5/rules 6, run envelope to 7 and dungeon
envelope to 9 (following #165’s 4/5, 6 and 7, then movement’s dungeon 8).
Standalone wrapper and RNG remain 1. Earlier saves are incompatible and retain recovery/export of original
bytes. Historical defeated-unit `guarded` flags are read without normalization
before digest checking; projection treats them as inactive. Inspection does not
rewrite storage. Unsupported/corrupt/incompatible data uses existing recovery.
Effects are battle-local and never projected into carried party data. Second Wind
admits bounded spent healing above entry HP in aggregate readers/completion. New
effects require reviewed versioning, source/lifetime/resource bounds and recovery.

| #161 criterion | Delivered by | Evidence |
| --- | --- | --- |
| Minimal model | The cases in the [closed effect contract](#closed-effect-contract), each with a production consumer | [abilities](../tests/unit/abilities.test.ts), [hobgoblin](../tests/unit/hobgoblin.test.ts), [berserker](../tests/unit/berserker.test.ts) |
| Typed damage, saves and immunity | Shaman Will save, Weakened/debuff immunity, and Skeleton Archer damage responses | [skeletonArcher](../tests/unit/skeletonArcher.test.ts), [abilities](../tests/unit/abilities.test.ts) |
| Hazard triggers | Crossing, entry and end of turn for moves, pushes and charges | [terrainHazards](../tests/unit/terrainHazards.test.ts), [battleHazards](../tests/unit/battleHazards.test.ts), [pushHazards](../tests/unit/pushHazards.test.ts), [browser hazards](../tests/dungeon-hazards.spec.ts) |
| Order across effects | [Resolution order](#resolution-order) | [combatEffects](../tests/unit/combatEffects.test.ts), [falseLife](../tests/unit/falseLife.test.ts) |
| Shared pure evaluation and preflight | Previews, resolution, AI and interface read the same projection | The suites above compare previews with results |
| Lifecycle, saves and replay | Source, expiry, cap and defeat cleanup for each stored effect | [combatEffects](../tests/unit/combatEffects.test.ts), [berserker](../tests/unit/berserker.test.ts), [battleHazards](../tests/unit/battleHazards.test.ts) |

The [original QA report](qa/issue-161-combat-effects.md) covers only the first Guarded
increment. A new effect needs its own issue, a row in the contract above, and tests
for its place in the resolution order. Browser/device emulation is sufficient;
physical hardware testing is not claimed.
