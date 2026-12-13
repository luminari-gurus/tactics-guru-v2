import { assert, expect, it } from 'vitest';
import { DungeonSession } from '../../src/app/DungeonSession';
import { freshDungeonTutorial, TUTORIAL_PREFIX } from '../../src/app/dungeonTutorial';
import { HEALING_DRAUGHT_ID } from '../../src/content/items';
import { currentFloor, dungeonBoundary, dungeonStairStatus, freshLocalDungeon, stepDungeon } from '../../src/domain/dungeon';
import { DUNGEON_KEYS, createDungeonStorage } from '../../src/persistence/dungeonStorage';
import { atCell } from '../helpers/dungeonFixtures';
import { fighterDecision } from '../helpers/playerPolicy';

function device() {
  const data = new Map<string, string>();
  const access = () => ({
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  });
  const open = () => DungeonSession.tutorial('initial', undefined, access);
  return { data, access, open };
}

it('gates the Guardian in practice only, not in a seeded dungeon with the same seed', () => {
  const initial = freshDungeonTutorial('practice'), exit = currentFloor(initial).descriptor.downstairs;
  const adjacent = atCell(initial, exit);
  const command = { id: initial.id, revision: initial.revision, depth: 1, destination: exit - 1 };
  expect(stepDungeon(adjacent, command, 'tutorial')).toEqual({ ok: false, reason: 'guardianLocked' });
  expect(stepDungeon(adjacent, command)).toMatchObject({ ok: true, state: { phase: 'battle' } });
  expect(currentFloor(freshLocalDungeon('ordinary', initial.seed)).completed).toBe(0);
});

it('isolates practice recovery, stale writes, repeat starts and ending from a real run', async () => {
  const { data, access, open } = device();
  const ordinary = createDungeonStorage(access);
  assert(ordinary.save(freshLocalDungeon('ordinary', 648)).ok);
  const before = [...data];
  const first = open();
  expect(first.history).toBeNull();
  assert(await first.replace(first.inspect(), 'practice', 648));
  const stale = open();
  assert(stale.continue(stale.inspect()));
  assert(await first.replace(first.inspect(), 'again', 648));
  expect(await stale.step({ ...stale.spatialBoundary, destination: currentFloor(stale.snapshot).position + 1 })).toBe(false);
  expect(first.snapshot).toEqual(freshDungeonTutorial('again'));
  expect(data.has(TUTORIAL_PREFIX + DUNGEON_KEYS.primary)).toBe(true);
  expect(await first.endRun()).toBe('ended');
  const reopened = open();
  expect(reopened.continue(reopened.inspect())).toBe(false);
  expect(data.has(TUTORIAL_PREFIX + DUNGEON_KEYS.primary)).toBe(false);
  expect([...data].filter(([key]) => !key.startsWith(TUTORIAL_PREFIX))).toEqual(before);
});

it('resumes the authored fights and healing lesson, then stops at the saved stair arrival', async () => {
  const { open } = device();
  let session = open();
  assert(await session.replace(session.inspect(), 'practice', 648));
  function reload() {
    const before = session.snapshot;
    session.dispose();
    session = open();
    assert(session.continue(session.inspect()));
    expect(session.snapshot).toEqual(before);
  }
  const east = () => session.step({ ...session.spatialBoundary, destination: currentFloor(session.snapshot).position + 1 });
  assert(await east());
  reload();
  let taunted = false;
  for (const slot of [0, 2]) {
    expect(dungeonStairStatus(session.snapshot, 'descend')).toBe('encounters');
    assert(await east());
    expect(session.snapshot.encounterEntry?.slot).toBe(slot);
    expect(session.snapshot.battlefield?.kind).toBe('authored');
    reload();
    const battle = await session.startEncounter();
    assert(battle);
    for (let i = 0; i < 200 && battle.state.outcome === 'ongoing'; i++) {
      if (battle.phase === 'enemy') {
        const presentation = battle.nextEnemy();
        assert(presentation);
        battle.finishPresentation(presentation.token);
      } else {
        const command = fighterDecision(battle.state, battle.catalog, taunted);
        assert(battle.prepare(command).ok);
        const presentation = battle.confirm();
        assert(presentation);
        battle.finishPresentation(presentation.token);
        taunted ||= command.type === 'useAbility' && command.abilityId === 'ability:taunt';
      }
    }
    expect(battle.state.outcome).toBe('playerWin');
    expect(session.phase).toBe('ready');
    if (slot === 0) {
      expect(session.explorationStatus).toContain('recovered');
      expect(currentFloor(session.snapshot).loot?.[0].itemId).toBe(HEALING_DRAUGHT_ID);
      reload();
      assert(await east());
      const injured = session.snapshot.party.find(hero => hero.hp < hero.maxHp)!;
      assert(await session.dispatch({ ...dungeonBoundary(session.snapshot), type: 'useItem',
        itemId: HEALING_DRAUGHT_ID, heroId: injured.heroId }));
      expect(session.snapshot.party.find(hero => hero.heroId === injured.heroId)!.hp).toBeGreaterThan(injured.hp);
      reload();
    }
  }
  expect(dungeonStairStatus(session.snapshot, 'descend')).toBe('available');
  assert(await east());
  assert(await east());
  reload();
  expect(session.tutorialComplete).toBe(true);
  expect(await east()).toBe(false);
}, 15_000);
