# Issue #641 — Learn a run-only tactic from unique enemies

[Issue #641](https://github.com/luminari-gurus/tactics-guru-v2/issues/641) · [Claim](https://github.com/luminari-gurus/tactics-guru-v2/issues/641#issuecomment-8219638007) · [Previous handoff (#928)](issue-928-reuse-encounter-geometry-plan.md)

Assignee: `moshehbenavraham` · Planning base: `ca3f1d26` · Development branch: `work/issue-641-enemy-lessons`

Status: implemented, as three stacked PRs.

**Simplified while building.** The saved field is `lessons`, in `src/content/lessons.ts` and `src/domain/lessons.ts`, not a shared `boons` list: lessons belong to a hero and #174's blessings to a floor, so one list would need two row shapes. All of these local-only rules share save format 24, whose identity names the rules a dungeon uses, so later rules need no further format. The reader admits them only with the current victory recovery, which ranked and feat dungeons never have, so those four readers need no change.

## Outcome

After beating the Hobgoblin formation or the Shaman ruins fight in a new local dungeon, the player can teach one hero a lesson from that enemy. The lesson lasts for the rest of the run, shows its exact effect before it is confirmed, and can be ignored without blocking anything.

| Lesson | Learned from | Effect | Heroes |
| --- | --- | --- | --- |
| Formation Fighting | `hobgoblin_formation_v1` | +1 accuracy while a living ally is on a cardinally adjacent tile | Fighter or Ranger |
| Exploit Opening | `forest_ruins_shaman_v1` | +1 accuracy against an enemy that is Taunted, Pinned or Snared | Fighter or Ranger |

Each lesson can be learned once per run, by one hero. One hero may learn both.

## Non-goals

- No lesson carries over to another run.
- No change to ranked play, local feat dungeons or existing saves.
- No general system for absorbing enemies, and no new active ability, status or animation.
- No change to how often these encounters appear.

## What the code allows today

- `formationAccuracy` in `src/domain/effects.ts` is the only formation rule. Combat, AI and the HUD all call it, and the attack breakdown already has a `formation` entry. It currently tests for `hobgoblin_warrior` on both units.
- The attack preview in `src/domain/combat.ts` collects accuracy changes in one list, which resolution reuses. A new entry there reaches the preview, the roll and the breakdown together.
- `tauntSource` and `movementBlockSource` already say whether an enemy is Taunted, Pinned or Snared.
- `projectOwnedCatalog` always rebuilds hero records from the base catalog, so projected effects cannot stack after a reload.
- Each floor saves its encounter selection and cleared slots. What the player has beaten can be worked out from them, so no pending offer needs saving.

**How rare the fights are.** In a throwaway probe of 150 seeds over six floors, the Shaman fight appeared in 17 runs and the Hobgoblin formation 23 times. At most about 27% of runs would see a lesson.

## Two changes from the issue's examples

- **Shield Bash is left out.** The Fighter's Driving Bash feat (#740) already covers a push on hit.
- **The Shaman lesson is not Weakened immunity**, which our first comment suggested. Only Shamans inflict Weakened, and they appear only in this one fight, so the immunity would almost never matter. Exploit Opening rewards the control abilities the party already has: Taunt, Pinning Shot and Frost Snare.

The biome guardian `grassland_guardian_arena_1` also contains a Hobgoblin, but only one, so it never uses Formation Fighting. It does not teach the lesson.

## Design

- **Catalog.** `src/content/boons.ts` holds each lesson's ID, label, description, source composition, eligible heroes and tactic. It is called "boons" because #174's blessings will use the same record.
- **Effect.** `HeroRecord` gains an optional `tactics` list. `projectBoons(catalog, boons)` adds the tactic to the hero after equipment is projected. Two small rule functions read it: `formationAccuracy` (now given the catalog) and a new `openingAccuracy`.
- **State.** `DungeonState` gains optional `boons: { id, heroId }[]`. If the field is present, lessons are enabled. New local dungeons on the current policy start with `[]`; every other dungeon has no field.
- **Eligibility.** `availableLessons(state)` returns lessons whose source encounter has been cleared on any visited floor and that no hero has learned.
- **Command.** `learnLesson { lessonId, heroId }` works between fights. It rejects an unearned or already learned lesson, a hero who cannot use it, and a defeated hero, without changing state.
- **Save.** Use the next free format after 22 (23 is deliberately rejected). The reader checks each row's shape, ID, hero, uniqueness, order and that its source encounter was cleared.

## Ablation decisions

| Part | Decision | Reason |
| --- | --- | --- |
| Two lessons | Keep | The issue names both encounters. One lesson would leave the Shaman unanswered. |
| Boon list with hero | Keep | The effect cannot be rebuilt after a reload without knowing who learned it. |
| Checking the source encounter in the reader | Keep | Without it, an edited save could grant a lesson that was never earned. |
| Saved offer and saved "declined" flag | Drop | The offer can be worked out. "Not now" simply closes the card and the lesson stays available. |
| Depth and slot on each lesson | Drop | The reader can confirm eligibility from the cleared floors. |
| Relic item in the inventory | Drop | It would use one of six equipment places and need equip rules for something that is never removed. |
| Lesson random stream | Drop | Nothing is random. |
| Mage as an eligible hero | Drop | Magic Missile never rolls to hit, so +1 accuracy would be a poor choice presented as a good one. |

## Incremental PRs

PRs 1 and 2 use `Refs #641`. PR 3 uses `Closes #641`.

### PR 1 — Lesson effects in combat

Nothing can be learned yet, so play does not change.

- `src/content/types.ts`, `src/content/boons.ts`: the `tactics` field and the validated lesson catalog.
- `src/domain/effects.ts`: the two rules. Hobgoblins keep their current rule: the ally must be another Hobgoblin.
- `src/domain/combat.ts`, `src/domain/ai.ts`, `src/domain/types.ts`: pass the catalog and add the `opening` breakdown entry.
- `src/ui/hud.ts`: show the entry's label and the hero's learned tactic in inspection.
- Tests: `tests/unit/hobgoblin.test.ts` (enemy rule unchanged) and `tests/unit/combatEffects.test.ts` (each lesson on and off; preview and resolution agree; ally or target defeated).

```bash
npx vitest run tests/unit/hobgoblin.test.ts tests/unit/combatEffects.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonV3.test.ts && npm run typecheck
```

### PR 2 — Learn and save

- `src/domain/boons.ts`: `availableLessons`, `projectBoons` and the row reader.
- `src/domain/dungeon.ts`: the field, the command, and projection in `buildDungeonBattle`. `freshLocalDungeon` sets the field only for the current policy.
- `src/domain/dungeonSaveEnvelope.ts`: the new format and identity.
- `src/domain/localDungeonFeatEnvelope.ts`, `rankedDungeon.ts`, `rankedProductionEncounter.ts`, `rankedProductionSave.ts`: reject the field next to the existing optional-flag checks.
- Tests: `tests/unit/dungeon.test.ts`, `tests/unit/dungeonBattle.test.ts`, `tests/unit/localDungeonFeatEnvelope.test.ts`.

```bash
npx vitest run tests/unit/dungeon.test.ts tests/unit/dungeonBattle.test.ts tests/unit/localDungeonFeatEnvelope.test.ts tests/unit/rankedDungeonReplay.test.ts tests/unit/rankedDungeonReplayV2.test.ts tests/unit/rankedDungeonV3.test.ts && npm run typecheck
```

### PR 3 — Lesson card

This is the first PR in which a player can learn a lesson. **Release it together with PR 2**, or have PR 2 leave the field off, so no saved run has lessons without a way to use them.

- `src/ui/dungeon.ts`: a "Lesson available" card between fights. It states the effect and restrictions, lets the player pick an eligible living hero, and offers "Learn" and "Not now". The hero sheet lists learned lessons and uses `projectBoons`.
- `src/app/DungeonSession.ts`: a status message after learning.
- Browser check: one journey in `tests/dungeon-exploration.spec.ts` from a fixture with the Hobgoblin encounter cleared: read the card, choose "Not now", reopen, learn, reload, and see the lesson on the hero sheet.

```bash
npm run typecheck && npm run build
npm run test:regression -- tests/dungeon-exploration.spec.ts
```

## Proof

| Acceptance criterion | Evidence |
| --- | --- |
| Small validated catalog, explicit eligibility, no meta economy | PR 1 catalog tests; PR 2 tests for uncleared, cleared and already learned; the state lives only in the dungeon save |
| Exact preview, and declining does not block | PR 3 card text comes from the catalog; the browser journey declines and continues |
| Preview, resolution, AI and inspection agree; no stacking | PR 1 parity tests; PR 2 builds the same battle twice and compares the catalogs |
| Versioned saves; old saves and ranked unchanged | PR 2 round trip and tampered-row tests; existing golden identities and v1–v3 replays pass, unedited |
| Unit tests plus one browser check | The files and journey above |

## Coordination

- **#174 depends on this.** Its blessings add entries to the same `boons` list. Land PR 2 here first.
- #173, #174 and #175 also need a new save format and touch `freshLocalDungeon` and the reader in `dungeon.ts`. Whichever lands first takes format 24; the others rebase and take the next number.

## Decision for the owner

**Rarity.** Most runs will never offer a lesson. The issue presents that rarity as the reason to hunt these fights, so the plan keeps it. If lessons should be seen more often, the simplest change is to add a lesson for a common encounter, not to change encounter odds.
