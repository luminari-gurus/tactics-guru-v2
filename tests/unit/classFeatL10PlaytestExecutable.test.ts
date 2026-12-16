import { assert, expect, it } from 'vitest';
import { classFeatCandidates } from '../../src/content/classFeatCandidates';
import { dungeonContent } from '../../src/content/dungeon';
import { createBattle, dispatch } from '../../src/domain/turns';
import { hashCanonical } from '../../src/domain/contentIdentity';
import { readBattleState } from '../../src/domain/battle';
import { encodeClassFeatL10PlaytestSave, CLASS_FEAT_L10_PLAYTEST_SAVE_PINS as pins } from '../../src/domain/classFeatL10PlaytestSave';
import { prepareL10PlaytestCatalogProof } from '../../src/domain/classFeatL10PlaytestExecutable';
import { issueL10PlaytestCatalogProof, ownsL10PlaytestCatalog, L10_PLAYTEST_BATTLE_SCOPE } from '../../src/domain/classFeatL10PlaytestScope';
import { freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { scopedFarShotHighShot } from '../../src/domain/farShot';
import { ownsSpringAttackCatalog } from '../../src/domain/springAttackScope';
import { ownsImprovedCriticalCatalog } from '../../src/domain/improvedCritical';
import { scopedCureLightWoundsProfile } from '../../src/domain/cureLightWounds';
import { scopedIceStormProfile } from '../../src/domain/iceStorm';
import { scopedSolidFogProfile } from '../../src/domain/solidFog';
import { scopedConeOfColdProfile } from '../../src/domain/coneOfCold';
import { scopedDimensionDoorProfile } from '../../src/domain/dimensionDoor';
import { runEnemyTurn } from '../../src/domain/ai';
import { previewMovement } from '../../src/domain/grid';
import { manhattanDistance } from '../../src/domain/targeting';
import { pointBlankShotBonus } from '../../src/domain/pointBlankShot';
import type { BattleState } from '../../src/domain/types';
import { previewAbility } from '../../src/domain/combat';

function fixture(side:0|1,empty=false) {
  const fresh=freshLocalDungeonFeatSnapshot('l10-composite-proof',73);
  const {world}=fresh, party=fresh.party.map(hero=>({...hero,xp:1820,hp:19}));
  const context={mode:pins.policy.mode,policy:pins.policy.progression,runId:world.id,revision:world.revision,
    party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,
    picks:empty?[]:([2,4,6,8,10] as const).map(earnedTier=>({earnedTier,
      candidateId:classFeatCandidates.filter(c=>c.heroId===heroId && c.tier===earnedTier)[side].id}))}));
  const component=encodeClassFeatSave(ledgers,context);assert(component.ok);
  const text=encodeClassFeatL10PlaytestSave({pins,world,party,featText:component.text});assert(text);
  return {kind:'isolated-l10-battle-proof',text,slot:0,descriptor:{runId:world.id,revision:world.revision,
    rules:pins.rules,catalog:pins.catalog,cohort:pins.cohort,checkpoint:hashCanonical(text),slot:0}};
}

it.each([0,1] as const)('executes a sealed catalog for all three selected classes, side %s',async side=>{
  const result=await issueL10PlaytestCatalogProof(fixture(side));assert(result);
  const {catalog,initial,roster}=result;
  expect(ownsL10PlaytestCatalog(catalog)).toBe(true);
  expect(catalog.classFeatBattle.version).toBe(L10_PLAYTEST_BATTLE_SCOPE);
  expect(initial.units.filter(unit=>unit.side==='player').map(unit=>unit.hp)).toEqual([19,19,19]);
  expect(readBattleState(initial,catalog).ok).toBe(true);
  expect(Object.isFrozen(catalog)).toBe(true);
  expect(Object.isFrozen(catalog.maps[initial.mapId].cells)).toBe(true);
  expect(ownsImprovedCriticalCatalog(catalog)).toBe(side===0);
  expect(ownsSpringAttackCatalog(catalog)).toBe(side===1);
  expect(Boolean(scopedFarShotHighShot(catalog))).toBe(side===0);
  expect(Boolean(scopedCureLightWoundsProfile(catalog))).toBe(side===1);
  expect(Boolean(scopedIceStormProfile(catalog))).toBe(side===0);
  expect(Boolean(scopedSolidFogProfile(catalog))).toBe(side===1);
  expect(Boolean(scopedConeOfColdProfile(catalog))).toBe(side===0);
  expect(Boolean(scopedDimensionDoorProfile(catalog))).toBe(side===1);
  expect(Object.hasOwn(catalog.abilities,side===0?'ability:solid_fog':'ability:ice_storm')).toBe(false);
  expect(Object.hasOwn(catalog.abilities,side===0?'ability:dimension_door':'ability:cone_of_cold')).toBe(false);
  expect(catalog.abilities['ability:high_shot'].rangeMax).toBe(side===0?6:5);
  expect(roster[1].learned.filter(id=>id==='ability:high_shot')).toHaveLength(1);
  const ranger=initial.units.find(unit=>unit.defId==='ranger')!;
  expect(pointBlankShotBonus(catalog,ranger,'ability:high_shot',catalog.abilities['ability:high_shot'],2)).toBe(side===0?1:0);
  expect(Object.hasOwn(catalog.abilities,'ability:spring_attack')).toBe(false);

  let state=initial;
  while (state.units.find(unit=>unit.id===state.initiative[state.activeIndex])?.defId!=='mage') {
    const next=dispatch(state,{type:'endTurn',unitId:state.initiative[state.activeIndex]},catalog);assert(next.ok);
    state=next.state;
  }
  const mage=state.units.find(unit=>unit.defId==='mage')!;
  const abilityId=side===0?'ability:cone_of_cold':'ability:dimension_door';
  const map=catalog.maps[state.mapId];
  const command=map.cells.map(({x,y})=>({type:'useAbility',unitId:mage.id,abilityId,target:{cell:{x,y}}} as const))
    .find(command=>previewAbility(state,command,catalog).ok);
  assert(command);
  const accepted=dispatch(state,command,catalog);assert(accepted.ok);
  expect(accepted.events.some(event=>event.type===(side===0?'coneOfColdBurst':'dimensionDoorLanded'))).toBe(true);
  expect(readBattleState(initial,{...catalog})).toEqual({ok:false,reason:'invalidState'});
  expect(readBattleState(initial,dungeonContent.catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(dungeonContent.catalog.abilities['ability:high_shot'].rangeMax).toBe(5);
});

it('fails closed on descriptor or slot mismatch, and copied starter-only catalogs also lack authority',async()=>{
  const request=fixture(0,true);
  for(const descriptor of [{...request.descriptor,runId:'different'},{...request.descriptor,revision:99},
    {...request.descriptor,cohort:'other'},{...request.descriptor,rules:'old'},{...request.descriptor,catalog:'old'},{...request.descriptor,checkpoint:'old'}])
    expect(await issueL10PlaytestCatalogProof({...request,descriptor})).toBeNull();
  expect(await issueL10PlaytestCatalogProof({...request,slot:99})).toBeNull();
  expect(await issueL10PlaytestCatalogProof({...request,text:fixture(1).text})).toBeNull();
  expect(await issueL10PlaytestCatalogProof({...request,text:request.text+' '})).toBeNull();
  expect(await issueL10PlaytestCatalogProof({...request,kind:'ordinary'})).toBeNull();

  const unissued=prepareL10PlaytestCatalogProof(request);assert(unissued);
  expect(unissued.finish()).toBeNull();
  expect(ownsL10PlaytestCatalog(unissued.catalog)).toBe(false);
  const result=await issueL10PlaytestCatalogProof(request);assert(result);
  expect(result.roster.every(hero=>hero.selected.length===0)).toBe(true);
  expect(readBattleState(result.initial,{...result.catalog})).toEqual({ok:false,reason:'invalidState'});
  expect(createBattle(result.initial.mapId,result.initial.seed,{...result.catalog})).toEqual({ok:false,reason:'invalidState'});
});

it.each([true,false])('binds starter-only=%s catalogs to the selected encounter through construction and reads',async empty=>{
  const result=await issueL10PlaytestCatalogProof(fixture(0,empty));assert(result);
  const {catalog,initial}=result;
  const alternateMap=Object.values(catalog.maps).find(map=>map.id!==initial.mapId);assert(alternateMap);
  const alternateSeed=(initial.seed+1)>>>0;
  const bad={ok:false,reason:'invalidState'};
  expect(createBattle(initial.mapId,initial.seed,catalog).ok).toBe(true);
  expect(readBattleState(initial,catalog).ok).toBe(true);
  expect(createBattle(initial.mapId,alternateSeed,catalog)).toEqual(bad);
  expect(createBattle(alternateMap.id,initial.seed,catalog)).toEqual(bad);
  expect(readBattleState({...initial,seed:alternateSeed},catalog)).toEqual(bad);
  expect(readBattleState({...initial,mapId:alternateMap.id},catalog)).toEqual(bad);
});


it('executes the compound Fighter choice through the same distinct catalog',async()=>{
  const proof=await issueL10PlaytestCatalogProof(fixture(1));assert(proof);
  const {catalog}=proof;
  let state=proof.initial, landed:BattleState|undefined;
  for (let i=0;i<30 && state.outcome==='ongoing' && !landed;i++) {
    const actor=state.units.find(unit=>unit.id===state.initiative[state.activeIndex])!;
    if (actor.side==='enemy') {
      const next=runEnemyTurn(state,actor.id,catalog);assert(next.ok);
      state=next.state;
      continue;
    }
    if (actor.defId==='fighter') {
      const reach=previewMovement(state,actor.id,catalog);assert(reach.ok);
      for (const {cell,cost} of reach.cells) {
        if (!cost) continue;
        const enemy=state.units.find(unit=>unit.side==='enemy' && unit.hp>0 && manhattanDistance(cell,unit.cell)===1);
        if (!enemy) continue;
        const next=dispatch(state,{type:'springAttack',unitId:actor.id,approach:cell,targetId:enemy.id,retreat:actor.cell},catalog);
        if (!next.ok) continue;
        expect(next.events.filter(event=>event.type==='moved')).toHaveLength(2);
        expect(next.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
        expect(next.state.commandCount).toBe(state.commandCount+1);
        expect(next.state.units.find(unit=>unit.id===actor.id)).toMatchObject({springAttackUsed:true,cell:actor.cell});
        landed=next.state;
        break;
      }
    }
    if (!landed) {
      const ended=dispatch(state,{type:'endTurn',unitId:actor.id},catalog);assert(ended.ok);
      state=ended.state;
    }
  }
  expect(landed).toBeDefined();
});
