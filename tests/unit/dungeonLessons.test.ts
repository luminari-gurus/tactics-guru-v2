import { assert, describe, expect, it } from 'vitest';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { availableLessons, dungeonBattle, dungeonBoundary, dungeonItem, freshLocalDungeon, readDungeon, SURVIVOR_VICTORY_RECOVERY,
  type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import type { HeroId } from '../../src/content/types';
import type { LessonId } from '../../src/content/lessons';
import { atEncounter, checkedDungeon, clearedCompositionDungeon } from '../helpers/dungeonFixtures';

const FORMATION = 'lesson:formation_fighting', OPENING = 'lesson:exploit_opening';
const withLessons = (state: DungeonState): DungeonState => ({ ...state, lessons: [] });
const shaman = withLessons(clearedCompositionDungeon('forest_ruins_shaman_v1', 1));
const hobgoblin = withLessons(clearedCompositionDungeon('hobgoblin_formation_v1', 2));
const learn = (state: DungeonState, lessonId: LessonId, heroId: HeroId) =>
  dungeonItem(state, { ...dungeonBoundary(state), type: 'learnLesson', lessonId, heroId });
const offered = (state: DungeonState) => availableLessons(state).map(({ id }) => id);

describe('enemy lessons (#641)', () => {
  it('offers a lesson only after its encounter is cleared, until one hero learns it', () => {
    expect(offered(withLessons(freshLocalDungeon('untaught', shaman.seed)))).toEqual([]);
    expect(offered(shaman)).toEqual([OPENING]);
    expect(offered(hobgoblin)).toContain(FORMATION);
    const learned = checkedDungeon(learn(shaman, OPENING, 'ranger'));
    expect(learned).toEqual({ ...shaman, revision: shaman.revision + 1, lessons: [{ id: OPENING, heroId: 'ranger' }] });
    expect(offered(learned)).toEqual([]);
    expect(learn(learned, OPENING, 'fighter')).toEqual({ ok: false, reason: 'unavailableLesson' });
  });

  it('rejects unearned, ineligible, defeated and disabled learners without changing anything', () => {
    const before = canonical(shaman), refused = { ok: false, reason: 'unavailableLesson' };
    expect(learn(shaman, FORMATION, 'fighter')).toEqual(refused);
    expect(learn(shaman, OPENING, 'mage')).toEqual(refused);
    const fallen = { ...shaman, party: shaman.party.map(hero => hero.heroId === 'ranger' ? { ...hero, hp: 0 } : hero) };
    expect(learn(fallen, OPENING, 'ranger')).toEqual(refused);
    const { lessons: _, ...disabled } = shaman;
    expect(offered(disabled)).toEqual([]);
    expect(learn(disabled, OPENING, 'ranger')).toEqual(refused);
    expect(dungeonItem(shaman, { ...dungeonBoundary(shaman), revision: 99, type: 'learnLesson', lessonId: OPENING, heroId: 'ranger' }))
      .toEqual({ ok: false, reason: 'staleBoundary' });
    expect(canonical(shaman)).toBe(before);
  });

  it('gives the tactic to its hero in every later battle without stacking', () => {
    const learned = checkedDungeon(learn(shaman, OPENING, 'ranger'));
    const open = [0, 1, 2].find(slot => !learned.floors[0].exploration.cleared!.includes(slot))!;
    const [first, again] = [1, 2].map(() => dungeonBattle(atEncounter(learned, open))!);
    expect(first.catalog.heroes.ranger.tactics).toEqual(['exploitOpening']);
    expect(first.catalog.heroes.fighter).not.toHaveProperty('tactics');
    expect(first.catalog.heroes.ranger.stats).toEqual(dungeonBattle(atEncounter(shaman, open))!.catalog.heroes.ranger.stats);
    expect(canonical(again.catalog)).toBe(canonical(first.catalog));
  });

  it('saves lessons in their own format and rejects edited or unearned rows', () => {
    const learned = checkedDungeon(learn(shaman, OPENING, 'ranger'));
    for (const state of [shaman, learned]) {
      const saved = encodeDungeon(state);
      assert(saved.ok);
      expect(JSON.parse(saved.text).format).toBe(24);
      expect(decodeDungeon(saved.text)).toEqual({ ok: true, state });
    }
    const { lessons: _lessons, lootTiers: _tiers, blessings: _blessings, ...plain } = shaman;
    const signed = (state: unknown, patch: object = {}) => {
      const saved = encodeDungeon(shaman);
      assert(saved.ok);
      const { digest: _digest, ...body } = JSON.parse(saved.text);
      const next = { ...body, ...patch, payload: state };
      return decodeDungeon(canonical({ ...next, digest: hashJson(next) }));
    };
    const old = encodeDungeon(plain);
    assert(old.ok);
    const { format, identity } = JSON.parse(old.text);
    expect(format).toBe(20);
    // The rule and its format always travel together.
    expect(signed(shaman, { format, identity })).toEqual({ ok: false, reason: 'incompatible' });
    expect(signed(plain)).toEqual({ ok: false, reason: 'incompatible' });
    expect(signed(shaman, { identity })).toEqual({ ok: false, reason: 'incompatible' });
    const rows = [{ id: FORMATION, heroId: 'fighter' }, { id: OPENING, heroId: 'mage' }, { id: 'lesson:unknown', heroId: 'ranger' },
      { id: OPENING, heroId: 'ranger', extra: 1 }];
    for (const row of rows) expect(signed({ ...shaman, lessons: [row] })).toEqual({ ok: false, reason: 'invalidLessons' });
    expect(signed({ ...shaman, lessons: ['ranger', 'fighter'].map(heroId => ({ id: OPENING, heroId })) })).toEqual({ ok: false, reason: 'invalidLessons' });
  });

  it('never admits lessons beside the older recovery rule or none, which feat and ranked dungeons use', () => {
    const { victoryRecovery: _, ...ranked } = shaman;
    expect(readDungeon(ranked).ok).toBe(false);
    expect(readDungeon({ ...shaman, victoryRecovery: SURVIVOR_VICTORY_RECOVERY }).ok).toBe(false);
  });
});
