import { assert, expect, it } from 'vitest';
import { boneArrow } from '../../src/content/abilities';
import { validateContent } from '../../src/content/validate';
import type { ContentCatalog, MapRecord, PhysicalDamageType } from '../../src/content/types';
import { planEnemyTurn } from '../../src/domain/ai';
import { previewAbility } from '../../src/domain/combat';
import { dungeonBattle, freshDungeon, freshLocalDungeon, startDungeonBattle } from '../../src/domain/dungeon';
import { CURRENT_DUNGEON_ENCOUNTER_POLICY, encounterBattleCatalog, selectDungeonEncounter } from '../../src/domain/dungeonEncounters';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { rankedDungeonV1, rankedDungeonV2 } from '../../src/domain/rankedDungeonVersions';
import { rollDie, seedRng } from '../../src/domain/rng';
import { createBattle, dispatch } from '../../src/domain/turns';
import { atEncounter, checkedDungeon } from '../helpers/dungeonFixtures';

const selection = selectDungeonEncounter(66, 1, 0, CURRENT_DUNGEON_ENCOUNTER_POLICY);
const catalog = encounterBattleCatalog(selection);
const archer = catalog.enemies.skeleton_archer;

it('selects one archer from the authored Graveyard patrol and validates its exclusive weapon and traits', () => {
  expect(selection).toMatchObject({ biome:'graveyard', compositionId:'graveyard_patrol_1' });
  expect(selection.encounter.roster.filter(u => u.side === 'enemies').map(u => u.unitId))
    .toEqual(['bone_pickman','bone_porter','skeleton_archer']);
  expect(validateContent(catalog).ok).toBe(true);
  expect(Object.values(catalog.abilities).filter(a => a.owners.includes('skeleton_archer'))).toEqual([boneArrow]);
  expect(archer).toMatchObject({ damageTraits:{ piercing:'resistant', bludgeoning:'vulnerable' }, immunities:['weakened','debuff'] });
  expect(Object.values(catalog.enemies).filter(e => e.damageTraits || e.immunities).map(e => e.id)).toEqual(['skeleton_archer']);
  for (const override of [{ rangeMin:1 }, { rangeMax:5 }, { owners:['shard_hurler'] }, { damageType:'bludgeoning' }, { baseDamage:3 }]) {
    expect(validateContent({ ...catalog, abilities:{ ...catalog.abilities, [boneArrow.id]:{ ...boneArrow,...override } } }).ok).toBe(false);
  }
  for (const override of [{ damageTraits:{ piercing:'vulnerable', bludgeoning:'resistant' } }, { immunities:['debuff'] },
    { damageTraits:{ piercing:'resistant', bludgeoning:'vulnerable', force:'immune' } }]) {
    expect(validateContent({ ...catalog, enemies:{ ...catalog.enemies, skeleton_archer:{ ...archer,...override } } }).ok).toBe(false);
  }
});

it.each([rankedDungeonV1, rankedDungeonV2])('continues $id on its pre-change Graveyard content hash and weapon', ruleset => {
  const start = freshDungeon('archer', 66, ruleset.encounterPolicy, true);
  const entry = checkedDungeon(startDungeonBattle(atEncounter(start)));
  const encoded = encodeDungeon(entry);
  assert(encoded.ok);
  const restored = checkedDungeon(decodeDungeon(encoded.text));
  const battle = dungeonBattle(restored)!;
  expect(restored.activeBattle).toEqual(entry.activeBattle);
  expect(battle.state.versions.content).toBe('sha256:c6dd3f09b5ae583f8db0ec84ddca58f281441ad3835a2678cb6a0e0f956222b2');
  expect(battle.catalog.enemies.skeleton_archer.damageTraits).toBeUndefined();
  expect(battle.catalog.enemies.skeleton_archer.immunities).toBeUndefined();
  expect(Object.values(battle.catalog.abilities).filter(a => a.owners.includes('skeleton_archer')).map(a => a.id)).toEqual(['ability:shortbow_shot']);
  const current = dungeonBattle(freshLocalDungeon('archer',66))!;
  expect(current.battlefield).toEqual(battle.battlefield);
  expect(current.state.rng).toEqual(battle.state.rng);
  expect(current.state.versions.content).not.toBe(battle.state.versions.content);
});

// Use a typed fixture weapon to test incoming damage without assigning new types to player weapons.
function attackFixture(damageType?: PhysicalDamageType, baseDamage = 2) {
  const map: MapRecord = { id:'map:archer_fixture', width:6, height:2,
    cells:Array.from({length:12}, (_, i) => ({ x:i%6, y:Math.floor(i/6), elevation:0, terrainId:'grass' })),
    spawns:[{ id:1, side:'heroes', unitId:'fighter', x:0,y:0 }, { id:2, side:'enemies', unitId:'skeleton_archer', x:2,y:0 },
      { id:3, side:'enemies', unitId:'bone_porter', x:5,y:1 }, { id:4, side:'heroes', unitId:'mage', x:0,y:1 }] };
  const probe = { id:'ability:fixture_attack', kind:'attack', owners:['fighter'], baseDamage, uphillDamage:0,
    rangeMin:1, rangeMax:4, ...(damageType ? { damageType } : {}) } as const;
  const content: ContentCatalog = { ...catalog, maps:{ [map.id]:map }, abilities:{ ...catalog.abilities, [probe.id]:probe },
    heroes:{ ...catalog.heroes, fighter:{ ...catalog.heroes.fighter, stats:{ ...catalog.heroes.fighter.stats, power:3 } } } };
  const created = createBattle(map.id,10,content);
  assert(created.ok);
  const state = { ...created.state, activeIndex:created.state.initiative.indexOf(1) };
  return { content, state, command:{ type:'useAbility', unitId:1, abilityId:probe.id, target:{unitId:2} } as const };
}

it.each([
  ['piercing', 2, 5], ['bludgeoning', 10, 20], [undefined, 5, 10],
] as const)('resolves %s against the archer with the previewed hit and critical after rounding', (type, hit, critical) => {
  const { content,state,command } = attackFixture(type);
  expect(validateContent(content).ok).toBe(true);
  const original = structuredClone(state);
  expect(previewAbility(state,command,content)).toMatchObject({ ok:true,damage:hit,criticalDamage:critical });
  for (const [natural,damage] of [[1,0],[19,hit],[20,critical]]) {
    let seed = 0;
    while (rollDie(seedRng(seed),20).value !== natural) seed++;
    const rng = seedRng(seed);
    const result = dispatch({ ...state,rng },command,content);
    assert(result.ok);
    expect(result.state.rng).toEqual(rollDie(rng,20).rng);
    const hp = Math.max(0, archer.stats.maxHp - damage);
    expect(result.state.units.find(u => u.id === 2)?.hp).toBe(hp);
    expect(result.events.filter(e => e.type === 'damaged')).toEqual(damage ? [{
      type:'damaged',unitId:2,damage,hp, ...(type ? { physical:{ type,response:archer.damageTraits![type] } } : {}),
    }] : []);
  }
  expect(state).toEqual(original);
});

it('uses Bone Arrow range and chooses the better typed damage target without rolling', () => {
  const fixture = attackFixture();
  // Equal AC, equal distance, same firing cell. The lower ID wins the ordinary tie.
  const fighter = fixture.content.heroes.fighter;
  const mage = { ...fixture.content.heroes.mage, stats:{ ...fixture.content.heroes.mage.stats,armorClass:fighter.stats.armorClass } };
  const content = { ...fixture.content, heroes:{ ...fixture.content.heroes,mage } };
  const shoot = (catalog: ContentCatalog, naturalTarget: number) => {
    const initial = createBattle(fixture.state.mapId,10,catalog);
    assert(initial.ok);
    const archer = initial.state.units[1];
    const state = { ...initial.state, activeIndex:initial.state.initiative.indexOf(archer.id),
      units:initial.state.units.map(u => u.id === archer.id ? { ...u,hasMoved:true } : u.id === 4 ? { ...u,cell:{x:4,y:0} } : u) };
    const command = { type:'useAbility',unitId:archer.id,abilityId:boneArrow.id,target:{unitId:naturalTarget} } as const;
    const before = structuredClone(state);
    expect(planEnemyTurn(state,archer.id,catalog)).toEqual({ ok:true, commands:[command,{ type:'endTurn',unitId:archer.id }] });
    for (const distance of [1,2,3,4,5]) {
      const units = state.units.map(u => u.id === archer.id ? { ...u,cell:{x:distance,y:0} } :
        u.id === 4 ? { ...u,cell:{x:0,y:1} } : u);
      expect(previewAbility({ ...state,units },{ ...command,target:{unitId:1} },catalog).ok).toBe(distance >= 2 && distance <= 4);
    }
    expect(state).toEqual(before);
  };
  shoot(content,1);
  shoot({ ...content, heroes:{ ...content.heroes, fighter:{ ...fighter, damageTraits:{piercing:'resistant'} } } },4);
});

it('keeps a minimum one on a resisted hit and rejects an already defeated target', () => {
  const { content,state,command } = attackFixture('piercing',1);
  const minimum = { ...content, heroes:{ ...content.heroes, fighter:{ ...content.heroes.fighter, stats:{ ...content.heroes.fighter.stats,power:0 } } } };
  const initial = createBattle(state.mapId,state.seed,minimum);
  assert(initial.ok);
  const turn = { ...initial.state, activeIndex:initial.state.initiative.indexOf(1) };
  expect(previewAbility(turn,command,minimum)).toMatchObject({ ok:true,damage:1,criticalDamage:1 });
  const dead = { ...turn, units:turn.units.map(u => u.id === 2 ? { ...u,hp:0 } : u) };
  expect(previewAbility(dead,command,minimum)).toEqual({ ok:false,reason:'targetDefeated' });
  expect(dispatch(dead,command,minimum)).toEqual({ ok:false,reason:'targetDefeated' });
});

it('applies force to each Magic Missile assignment even against the archer', () => {
  const { content,state } = attackFixture();
  const ability = content.abilities['ability:magic_missile'];
  assert(ability.kind === 'magicMissile');
  const learned = { ...content, abilities:{ ...content.abilities, [ability.id]:{ ...ability,casterLevel:3 } } };
  const initial = createBattle(state.mapId,state.seed,learned);
  assert(initial.ok);
  const turn = { ...initial.state, activeIndex:initial.state.initiative.indexOf(4) };
  const command = { type:'useAbility',unitId:4,abilityId:ability.id,target:{missileTargets:[2,2]} } as const;
  const first = rollDie(turn.rng,4), second = rollDie(first.rng,4);
  const result = dispatch(turn,command,learned);
  assert(result.ok);
  expect(result.events.filter(e => e.type === 'damaged').map(e => e.damage)).toEqual([first.value+1,second.value+1]);
  expect(result.state.rng).toEqual(second.rng);
});
