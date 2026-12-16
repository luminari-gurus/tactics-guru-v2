import { assert, describe, expect, it } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { acceptDungeonBattle, currentFloor, DUNGEON_GEAR_RARITY, floorMap, FOUND_GEAR_RARITY, freshDungeon, freshLocalDungeon,
  readDungeon, startDungeonBattle, stepDungeon, type DungeonResult, type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon, GATHERING_SAVE_FORMAT, GEAR_RARITY_SAVE_FORMAT } from '../../src/domain/dungeonSaveEnvelope';
import { hashJson } from '../../src/domain/contentIdentity';
import { neighbors, poiCell } from '../../src/domain/exploration';
import { freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { atCell, ratedLocalDungeon } from '../helpers/dungeonFixtures';

const good = (result: DungeonResult) => { assert(result.ok, result.ok ? '' : result.reason); return result.state; };

/** A real local dungeon after winning slot 0 and stepping onto its pile, for the first seed whose drop matches. */
function collected(kind: 'equipment' | 'consumable') {
  for (let seed = 0; seed < 80; seed++) {
    const fresh = ratedLocalDungeon(`rarity-${seed}`, seed), floor = currentFloor(fresh), map = floorMap(floor.descriptor);
    const target = poiCell(floor.exploration.pois[0], map.width);
    const live = new Set(floor.exploration.pois.map(poi => poiCell(poi, map.width)));
    const approach = neighbors(target, map.width, map.height).find(cell => map.cells[cell] && !live.has(cell));
    if (approach === undefined) continue;
    const entered = startDungeonBattle(good(readDungeon(atCell(fresh, approach))), target);
    if (!entered.ok) continue;
    const battle = entered.state.activeBattle!;
    const won = good(acceptDungeonBattle(entered.state, { ...battle, outcome: 'playerWin',
      units: battle.units.map(unit => unit.side === 'enemy' ? { ...unit, hp: 0 } : unit) }));
    const pile = currentFloor(won).loot![0];
    if (dungeonContent.items[pile.itemId].kind !== kind) continue;
    const stepped = stepDungeon(won, { id: won.id, depth: won.depth, revision: won.revision, destination: pile.cell });
    if (!stepped.ok || currentFloor(stepped.state).loot![0].remaining !== 0) continue;
    return { state: stepped.state, pile };
  }
  throw Error(`No seed drops ${kind}`);
}
const withEquipment = (state: DungeonState, equipment: object[]) => ({ ...state, ownership: { ...state.ownership, equipment } });

describe('dungeon gear rarity', () => {
  it('stays off in ordinary local, ranked, legacy and class-feat starts until crafting rolls out', () => {
    expect(freshLocalDungeon('unrated', 3).gearRarity).toBeUndefined();
    expect(ratedLocalDungeon('rated', 3).gearRarity).toBe(DUNGEON_GEAR_RARITY);
    expect(DUNGEON_GEAR_RARITY).toBe('gear-rarity-v1');
    expect(freshDungeon('plain', 3).gearRarity).toBeUndefined();
    expect(freshLocalDungeonFeatSnapshot('feat-run', 3).world).not.toHaveProperty('gearRarity');
  });

  it('found equipment is Common; found consumables have no rarity', () => {
    const { state, pile } = collected('equipment');
    expect(FOUND_GEAR_RARITY).toBe('common');
    expect(state.ownership.equipment).toEqual([{ instanceId: pile.id, itemId: pile.itemId, rarity: 'common' }]);
    const draught = collected('consumable');
    expect(draught.state.ownership.consumables).toEqual([{ itemId: draught.pile.itemId, quantity: 1 }]);
    expect(JSON.stringify(draught.state.ownership.consumables)).not.toContain('rarity');
  });

  it('saves as format 23 and reloads the rarity unchanged', () => {
    const { state } = collected('equipment'), saved = encodeDungeon(state); assert(saved.ok);
    expect(JSON.parse(saved.text).format).toBe(GEAR_RARITY_SAVE_FORMAT);
    expect(decodeDungeon(saved.text)).toEqual({ ok: true, state });
  });

  it('rejects missing, unknown or non-Common found gear, and rarity outside a rarity dungeon', () => {
    const { state, pile } = collected('equipment'), found = { instanceId: pile.id, itemId: pile.itemId };
    for (const rarity of [undefined, 'rare', 'legendary', 'uncommon', 'mythic', 'Common'])
      expect(readDungeon(withEquipment(state, [{ ...found, ...(rarity === undefined ? {} : { rarity }) }])).ok, String(rarity)).toBe(false);
    const { gearRarity: _, ...unrated } = state;
    expect(readDungeon(withEquipment(unrated, [found])).ok).toBe(true);
    expect(readDungeon(withEquipment(unrated, [{ ...found, rarity: 'common' }])).ok).toBe(false);
    expect(readDungeon({ ...state, gearRarity: 'gear-rarity-v2' }).ok).toBe(false);
    const { gathering: _g, ...noGathering } = state;
    expect(readDungeon({ ...noGathering, floors: noGathering.floors.map(({ nodes: _n, ...f }) => f) }).ok).toBe(false);
  });

  it('never passes rated state off as format 22, or unrated state as format 23', () => {
    const { state } = collected('equipment'), rated = encodeDungeon(state); assert(rated.ok);
    const { gearRarity: _, ...rest } = state;
    const unrated = encodeDungeon(withEquipment(rest, state.ownership.equipment.map(({ rarity: _r, ...e }) => e))); assert(unrated.ok);
    expect(JSON.parse(unrated.text).format).toBe(GATHERING_SAVE_FORMAT);
    const swap = (text: string, from: string) => {
      const { digest: _d, ...body } = { ...JSON.parse(text), format: JSON.parse(from).format, identity: JSON.parse(from).identity };
      return JSON.stringify({ ...body, digest: hashJson(body) });
    };
    expect(decodeDungeon(swap(rated.text, unrated.text))).toEqual({ ok: false, reason: 'incompatible' });
    expect(decodeDungeon(swap(unrated.text, rated.text))).toEqual({ ok: false, reason: 'incompatible' });
  });
});
