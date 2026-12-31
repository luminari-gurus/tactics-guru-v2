import { assert, describe, expect, it } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import { dungeonContent } from '../../src/content/dungeon';
import type { HeroId } from '../../src/content/types';
import { previewAbility, previewAttack } from '../../src/domain/combat';
import { canonical } from '../../src/domain/contentIdentity';
import { dungeonBattle, freshLocalDungeon, projectDungeonHeroes, readDungeon, travelDungeon, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { awardHero, progressHero } from '../../src/domain/progression';
import { dispatch } from '../../src/domain/turns';
import { unitFeedback } from '../../src/ui/hud';
import { BattleSession } from '../../src/app/BattleSession';
import { atDownstairs, checkedDungeon, clearedCompositionDungeon, clearedLocalDungeon, contactBattle, format20Dungeon } from '../helpers/dungeonFixtures';

const base = dungeonContent.catalog, RULE = 'class-stats-v1';
/** `[accuracy, will]` at levels 1–5, written out so a changed table fails here. */
const expected: Record<HeroId, readonly (readonly [number, number])[]> = {
  fighter: [[4, 1], [5, 1], [6, 2], [7, 2], [8, 2]],
  ranger: [[5, 0], [6, 0], [7, 1], [8, 1], [9, 1]],
  mage: [[3, 2], [4, 3], [4, 3], [5, 4], [5, 4]],
};
const partyAt = (xp: number) => HERO_IDS.map(id => { const hero = progressHero(id, xp, 0, base); return { ...hero, hp: hero.maxHp }; });
/** A cleared first floor with everyone at this XP. */
function leveled(xp: number): DungeonState {
  return checkedDungeon(readDungeon({ ...clearedLocalDungeon(4, [[1, 2]]), party: partyAt(xp), classStats: RULE }));
}
const statsOf = (state: DungeonState) => projectDungeonHeroes(state, base).heroes;

describe('class stats (#185)', () => {
  it.each([[0, 1], [59, 1], [60, 2], [179, 2], [180, 3], [359, 3], [360, 4], [599, 4], [600, 5]])('at %i XP gives each class its level %i attack and Will', (xp, level) => {
    const heroes = statsOf(leveled(xp));
    for (const id of HERO_IDS) {
      const [accuracy, will] = expected[id][level - 1], { maxHp: _, ...authored } = base.heroes[id].stats;
      expect(heroes[id].stats).toMatchObject({ ...authored, accuracy, will });
    }
  });

  it('stops at level 5 however large the award', () => {
    const state = leveled(0), party = state.party.map(hero => awardHero(hero, Number.MAX_SAFE_INTEGER, base));
    for (const id of HERO_IDS) expect(statsOf({ ...state, party })[id].stats).toMatchObject({ accuracy: expected[id][4][0], will: expected[id][4][1] });
  });

  it('adds gear and blessings on top once, through rebuilt battles, travel and reload', () => {
    const plain = leveled(600), charm = `${plain.id}:floor:1:reward:1:option:0`;
    const state = checkedDungeon(readDungeon({ ...plain, blessings: ['blessing:aim'], ownership: { consumables: [],
      equipment: [{ instanceId: charm, itemId: 'item:aiming_charm' }], assignments: [{ heroId: 'fighter', slot: 'charm', instanceId: charm }] } }));
    const accuracies = (from: DungeonState) => HERO_IDS.map(id => statsOf(from)[id].stats.accuracy);
    const once = HERO_IDS.map(id => expected[id][4][0] + 1 + (id === 'fighter' ? 1 : 0));
    expect(accuracies(state)).toEqual(once);

    const battle = contactBattle(state, 0), saved = encodeDungeon(battle); assert(saved.ok);
    const loaded = decodeDungeon(saved.text); assert(loaded.ok);
    expect(canonical(loaded.state)).toBe(canonical(battle));
    for (const entry of [battle, battle, loaded.state])
      expect(HERO_IDS.map(id => dungeonBattle(entry)!.catalog.heroes[id].stats.accuracy)).toEqual(once);

    const cleared = clearedLocalDungeon(4, [[0, 1, 2]]);
    const below = checkedDungeon(travelDungeon(atDownstairs({ ...cleared, party: partyAt(600), classStats: RULE }), 'descend', cleared.revision));
    expect(accuracies(below)).toEqual(HERO_IDS.map(id => expected[id][4][0]));
    // A defeated hero keeps the level's stats for when they are revived.
    const fallen = checkedDungeon(readDungeon({ ...below, party: below.party.map(hero => hero.heroId === 'mage' ? { ...hero, hp: 0 } : hero) }));
    expect(accuracies(fallen)).toEqual(accuracies(below));
  });

  it('uses the same attack bonus in the preview, the inspection and the roll', () => {
    const entry = contactBattle(leveled(600), 0), { catalog } = dungeonBattle(entry)!, battle = entry.activeBattle!;
    const fighter = battle.units.find(unit => unit.defId === 'fighter')!, enemy = battle.units.find(unit => unit.side === 'enemy')!;
    const cells = catalog.maps[battle.mapId].cells.filter(cell => Math.abs(cell.x - enemy.cell.x) + Math.abs(cell.y - enemy.cell.y) === 1 &&
      cell.elevation === catalog.maps[battle.mapId].cells.find(at => at.x === enemy.cell.x && at.y === enemy.cell.y)!.elevation &&
      catalog.terrains[cell.terrainId].walkable && !battle.units.some(unit => unit.cell.x === cell.x && unit.cell.y === cell.y));
    const state = { ...battle, activeIndex: battle.initiative.indexOf(fighter.id),
      units: battle.units.map(unit => unit === fighter ? { ...unit, cell: { x: cells[0].x, y: cells[0].y } } : unit) };
    const command = { type: 'useAbility', unitId: fighter.id, abilityId: 'ability:basic_attack', target: { unitId: enemy.id } } as const;
    const preview = previewAttack(state, command, catalog), result = dispatch(state, command, catalog);
    assert(preview.ok && result.ok);
    expect(preview.bonus).toBe(expected.fighter[4][0]);
    expect(result.events.find(event => event.type === 'attackRolled')).toMatchObject({ bonus: preview.bonus });
    const session = new BattleSession(catalog, state, state.seed);
    expect(unitFeedback(session, session.state.units.find(unit => unit.id === fighter.id)!).accuracy).toBe(preview.bonus);
  });

  it('uses the same Will bonus in the preview, the displayed odds and the roll', () => {
    const cleared = clearedCompositionDungeon('forest_ruins_shaman_v1', 1), local = freshLocalDungeon('hex', cleared.seed);
    const slot = cleared.floors[0].exploration.cleared![0], entry = contactBattle(checkedDungeon(readDungeon({ ...local, party: partyAt(600), classStats: RULE })), slot);
    const { catalog } = dungeonBattle(entry)!, battle = entry.activeBattle!;
    const shaman = battle.units.find(unit => unit.defId === 'goblin_shaman')!, mage = battle.units.find(unit => unit.defId === 'mage')!;
    const command = { type: 'useAbility', unitId: shaman.id, abilityId: 'ability:weakening_hex', target: { unitId: mage.id } } as const;
    const state = catalog.maps[battle.mapId].cells.map(({ x, y }) => ({ ...battle, activeIndex: battle.initiative.indexOf(shaman.id),
      units: battle.units.map(unit => unit === mage ? { ...unit, cell: { x, y } } : unit) })).find(staged => previewAbility(staged, command, catalog).ok);
    assert(state);
    const preview = previewAbility(state, command, catalog), result = dispatch(state, command, catalog);
    assert(preview.ok && 'savedFaces' in preview && result.ok);
    expect(preview.modifier).toBe(expected.mage[4][1]);
    expect(result.events.find(event => event.type === 'saveRolled')).toMatchObject({ modifier: preview.modifier });
    const session = new BattleSession(catalog, state, state.seed);
    expect(unitFeedback(session, session.state.units.find(unit => unit.id === shaman.id)!).support).toContain(`Mage #${mage.id} ${preview.savedFaces * 5}%`);
  });

  it('applies to new ordinary dungeons', () => {
    expect(freshLocalDungeon('class-stats', 4).classStats).toBe(RULE);
  });

  it('leaves dungeons without the rule alone and rejects a wrong or misplaced one', () => {
    const { classStats: _, ...before } = leveled(600), saved = encodeDungeon(before); assert(saved.ok);
    expect(decodeDungeon(saved.text)).toEqual({ ok: true, state: before });
    for (const id of HERO_IDS) expect(statsOf(before)[id].stats).toMatchObject({ accuracy: base.heroes[id].stats.accuracy, will: base.heroes[id].stats.will });

    expect(readDungeon({ ...before, classStats: 'class-stats-v2' })).toEqual({ ok: false, reason: 'invalidState' });
    expect(readDungeon({ ...before, classStats: null }).ok).toBe(false);
    // Older rules and ranked dungeons have no victory recovery, which every local rule needs.
    const { victoryRecovery: _recovery, ...ranked } = format20Dungeon('class-stats', 4);
    expect(readDungeon(ranked).ok).toBe(true);
    expect(readDungeon({ ...ranked, classStats: RULE })).toEqual({ ok: false, reason: 'invalidState' });
    // The rule is part of the save's identity, so removing it by hand is refused too.
    const ruled = encodeDungeon({ ...before, classStats: RULE }); assert(ruled.ok);
    expect(decodeDungeon(ruled.text.replace(`"classStats":"${RULE}",`, ''))).toEqual({ ok: false, reason: 'incompatible' });
  });
});
