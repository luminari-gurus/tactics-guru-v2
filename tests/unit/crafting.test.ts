import { assert, expect, it } from 'vitest';
import { WORKSHOPS, type StarterRecipe } from '../../src/content/recipes';
import { craftResult } from '../../src/domain/crafting';
import { atWorkshop, craftDungeon, currentFloor, DUNGEON_GEAR_RARITY, freshLocalDungeon, readDungeon,
  withMaterials, workshopLocation } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { atCell } from '../helpers/dungeonFixtures';

const charm = 'recipe:warding-charm', potion = 'recipe:healing-draught';
it('pins separate success and fallback rolls for both starter recipes', () => {
  expect(craftResult(0,potion,0)).toMatchObject({success:false,quantity:1});
  expect(craftResult(1,potion,0)).toMatchObject({success:true,quantity:2});
  expect(craftResult(0,charm,0)).toMatchObject({success:true,rarity:'rare'});
  expect(craftResult(2,charm,0)).toMatchObject({success:false,rarity:'common'});
});

it('checks location, capacity, original recipe, index, item and rarity on reload', () => {
  const seen = new Set<string>();
  for(let seed=0;seed<48;seed++) {
    const old = {...withMaterials(freshLocalDungeon('forge',seed)),gearRarity:DUNGEON_GEAR_RARITY} as const;
    const fresh = {...old,workshops:WORKSHOPS} as const;
    const cell = workshopLocation(currentFloor(fresh));
    if(cell===null) continue;
    const state=atCell(fresh,cell);
    expect(atWorkshop(atCell(old,cell))).toBe(false);
    expect(craftDungeon(fresh,potion).ok).toBe(false);
    expect(craftDungeon({...state,phase:'battle'},potion).ok).toBe(false);
    expect(craftDungeon(state,'recipe:revive-kit' as StarterRecipe).ok).toBe(false);
    expect(craftDungeon({...state,ownership:{...state.ownership,consumables:[{itemId:'item:healing_draught',quantity:8}]}},potion))
      .toEqual({ok:false,reason:'capacity'});
    for (const recipe of [charm,potion] as const) {
      const result=craftDungeon(state,recipe);assert(result.ok);
      const expected=craftResult(seed,recipe,0);
      seen.add(recipe+expected.success);
      const saved=encodeDungeon(result.state);assert(saved.ok);
      expect(decodeDungeon(saved.text)).toEqual(result);
      expect(workshopLocation(currentFloor(result.state))).toBe(cell);
      expect(result.state.crafts).toEqual([recipe]);
      expect(result.state.revision).toBe(state.revision+1);
      expect(result.state.floors).toEqual(state.floors);
      expect(readDungeon({...result.state,crafts:['recipe:revive-kit']}).ok).toBe(false);
      expect(readDungeon({...result.state,workshops:'unknown'}).ok).toBe(false);
      const {ownership}=result.state;
      if(recipe===potion) {
        expect(ownership.consumables).toEqual([{itemId:expected.itemId,quantity:expected.quantity}]);
        continue;
      }
      const [piece]=ownership.equipment;
      expect(piece).toEqual({instanceId:'forge:craft:0',itemId:expected.itemId,rarity:expected.rarity});
      for(const patch of [{instanceId:'forge:craft:1'},{instanceId:'forge:craft:00'},{itemId:'item:aiming_charm'},{rarity:'legendary'}])
        expect(readDungeon({...result.state,ownership:{...ownership,equipment:[{...piece,...patch}]}}).ok).toBe(false);
      expect(readDungeon({...result.state,crafts:[potion]}).ok).toBe(false);
    }
    if (seen.size===4) break;
  }
  expect(seen.size).toBe(4);
});
