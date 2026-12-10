import { afterEach, assert, it, expect, vi } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import type { AbilityId, ContentCatalog } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility } from '../../src/domain/combat';
import { emptyItemOwnership } from '../../src/domain/items';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { progressHero, projectProgression, type ProgressHero } from '../../src/domain/progression';
import { decodeShortRunFeatSnapshot, encodeShortRunFeatSnapshot } from '../../src/domain/shortRunFeatEnvelope';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { createRunStorage, RUN_STORAGE_KEYS } from '../../src/persistence/runStorage';
import { shortRunFeatAuthority } from '../../src/persistence/shortRunFeatAuthority';
import { runContext } from '../helpers/runItemFixtures';

const map = runContext.catalog.maps['map:forest_ruins'];
const base = { ...runContext.catalog, maps: { ...runContext.catalog.maps, [map.id]: {
  ...map, cells: map.cells.map(cell => ({ ...cell, terrainId: 'grass' as const })),
  spawns: map.spawns.map(spawn => spawn.id === 4 ? { ...spawn, x: 1, y: 7 }
    : spawn.id === 2 ? { ...spawn, x: 2, y: 7 } : spawn),
} } };
const scope = { policy:CLASS_FEAT_PROGRESSION_VERSION, mode:'short-run', runId:'fighter-pair' } as const;
// Synthetic final preparation after two 30-XP victories; not proof of a completed run.
const party = HERO_IDS.map((heroId,i)=>({ heroId, xp:60, hp:i===0?17:10 }));
const context = { ...scope, revision:4, party:party.map(({heroId,xp})=>({heroId,xp})) };
const pending = party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp}));
const secondWind = { type:'useAbility', unitId:1, abilityId:'ability:second_wind', target:{unitId:1} } as const;
const taunt = { type:'useAbility', unitId:1, abilityId:'ability:taunt', target:{unitId:4} } as const;
const guarded = { ...taunt, abilityId:'ability:guarded_strike' } as const;
const ids = ['class-feat:fighter:second-wind','class-feat:fighter:taunt'] as const;
const wait = (unitId:number)=>({type:'endTurn',unitId} as const);
afterEach(()=>vi.unstubAllGlobals());

function fixture() {
  const encoded=encodeClassFeatSave(pending,context); assert(encoded.ok);
  const text=encodeShortRunFeatSnapshot({ phase:'preparation', seed:17, revision:4, encounterIndex:2, party,
    items:{ offer:null, ownership:emptyItemOwnership(), itemRevision:0 }, featText:encoded.text },scope,runContext);
  assert(text);
  const memory = new Map<string,string>([[RUN_STORAGE_KEYS.primary,text]]);
  const storage = { getItem:(key:string)=>memory.get(key)??null, setItem:(key:string,text:string)=>void memory.set(key,text),
    removeItem:()=>{throw Error('not part of the feat confirmation');} };
  vi.stubGlobal('navigator',{ locks:{ request:async (_key:string,_options:unknown,run:(lock:object)=>unknown)=>run({}) } });
  const authority=()=>shortRunFeatAuthority(createRunStorage(runContext,()=>storage),scope,runContext,{
    optedIn:()=>true, option:(ctx,heroId,id)=>admitClassFeatCombatOption(context,ctx,base,heroId,id),
  });
  const read=async()=>{
    const saved=decodeShortRunFeatSnapshot(memory.get(RUN_STORAGE_KEYS.primary),scope,runContext);
    const source=await authority().read(); assert(saved && source);
    const { checkpoint, context:{ revision } }=source;
    const admission={ ...scope, checkpoint, revision };
    return { admission, source:{...source, party:saved.snapshot.party} };
  };
  return {read, authority, text, memory};
}

function preparedBattle(view: { readonly catalog: ContentCatalog; readonly party: readonly ProgressHero[] }) {
  const created=createBattle(map.id,17,view.catalog); assert(created.ok);
  const initial={ ...created.state, units:created.state.units.map(unit=>unit.side==='player'
    ? { ...unit, hp:view.party.find(hero=>hero.heroId===unit.defId)!.hp } : unit) };
  const log:Command[]=[];
  function advance(state:BattleState, target:number, atLeastOne=false) {
    while (atLeastOne || state.initiative[state.activeIndex] !== target) {
      atLeastOne=false;
      const command=wait(state.initiative[state.activeIndex]), next=dispatch(state,command,view.catalog);
      assert(next.ok);
      log.push(command); state=next.state;
    }
    return state;
  }
  return { initial, fighter:advance(initial,1), advance, log };
}

it.each(ids)('confirms and reloads %s as the only new Fighter action, then actually resolves it', async candidateId=>{
  const f=fixture(), old=await f.read();
  const show=projectClassFeatBattle(old.admission,old.source,base); assert(show);
  expect(show.party[0]).toMatchObject({ level:2, learned:['ability:basic_attack','ability:guarded_strike'] });
  expect(nextClassFeatOffer(pending[0])?.options.map(({id})=>id)).toEqual(ids);
  for (const id of ids) expect(admitClassFeatCombatOption(context,context,base,'fighter',id)).toBe('admitted');
  const {fighter:start}=preparedBattle(show);
  expect(previewAbility(start,guarded,show.catalog).ok).toBe(true);
  for (const command of [secondWind,taunt])
    expect(dispatch(start,command,show.catalog)).toEqual({ok:false,reason:'unknownAbility'});

  const request={ mode:scope.mode, runId:scope.runId, revision:4, heroId:'fighter', earnedTier:2, candidateId };
  expect(await commitClassFeatChoice(f.authority(),request)).toEqual({ok:true,revision:5});
  expect(await commitClassFeatChoice(f.authority(),{...request,revision:5})).toEqual({ok:false,reason:'noPendingPick'});
  expect(f.memory.get(RUN_STORAGE_KEYS.backup)).toBe(f.text);

  const {admission,source}=await f.read();
  expect(projectClassFeatBattle(old.admission,source,base)).toBeNull();
  const view=projectClassFeatBattle(admission,source,base); assert(view);
  const {fighter,initial,log,advance}=preparedBattle(view), {catalog}=view;
  const wind=candidateId===ids[0], command=wind?secondWind:taunt, other=wind?taunt:secondWind;
  expect(view.party[0].learned).toEqual(['ability:basic_attack','ability:guarded_strike',command.abilityId]);
  expect(previewAbility(fighter,guarded,catalog).ok).toBe(true);
  expect(dispatch(fighter,other,catalog)).toEqual({ok:false,reason:'unknownAbility'});
  expect(dispatch(fighter,{...command,abilityId:'ability:forged'},catalog)).toEqual({ok:false,reason:'unknownAbility'});
  expect(dispatch(fighter,{...command,unitId:2},catalog)).toEqual({ok:false,reason:'notActiveUnit'});
  const frozen=structuredClone(fighter);
  expect(dispatch(fighter,{...command,target:{unitId:2}},catalog)).toEqual({ok:false,reason:wind?'selfTargetRequired':'sameSide'});
  if (!wind) expect(dispatch(fighter,{...command,target:{unitId:5}},catalog)).toEqual({ok:false,reason:'outOfRange'});
  const preview=previewAbility(fighter,command,catalog);
  expect(preview).toMatchObject(wind?{ok:true,kind:'secondWind',healing:7,hp:24}:{ok:true,kind:'taunt',sourceId:1,targetId:4});
  const result=dispatch(fighter,command,catalog); assert(result.ok);
  expect(fighter).toEqual(frozen);
  expect(result.state.rng).toEqual(fighter.rng);
  expect(result.state.units.find(unit=>unit.id===1)?.hasActed).toBe(true);
  expect(result.events).toEqual([{type:'abilityUsed',unitId:1,abilityId:command.abilityId,target:command.target},
    wind?{type:'healed',unitId:1,healing:7,hp:24}:{type:'taunted',unitId:4,sourceId:1}]);
  expect(dispatch(result.state,command,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  expect(replayCommandSequence(initial,[...log,command],catalog)).toMatchObject({ok:true,state:result.state});

  const ranger=advance(result.state,2);
  expect(dispatch(ranger,{...command,unitId:2},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  if (wind) {
    const again=advance(ranger,1);
    expect(dispatch(again,secondWind,catalog)).toEqual({ok:false,reason:'useExhausted'});
  } else {
    const grunt=advance(result.state,4);
    expect(dispatch(grunt,{type:'useAbility',unitId:4,abilityId:'ability:basic_attack',target:{unitId:2}},catalog))
      .toEqual({ok:false,reason:'tauntedTargetRequired'});
    const expired=dispatch(grunt,wait(4),catalog); assert(expired.ok);
    expect(expired.events).toContainEqual({type:'tauntExpired',unitId:4,sourceId:1});
    expect(expired.state.units.find(unit=>unit.id===4)?.tauntedBy).toBeUndefined();
  }

  // L2 Second Wind can have the exact same actions/stats as legacy. The
  // new-only content identity still bars cross-policy state/replay admission.
  const legacy=projectProgression(HERO_IDS.map(heroId=>progressHero(heroId,60,10,base)),base);
  expect(legacy.abilities[taunt.abilityId]).toBeUndefined();
  expect(contentVersion(catalog)).not.toBe(contentVersion(legacy));
  expect(readBattleState(result.state,legacy).ok).toBe(false);
  const { classFeatBattle: _, ...untagged } = catalog;
  expect(contentVersion(untagged)).not.toBe(contentVersion(catalog));
  expect(readBattleState(result.state,untagged).ok).toBe(false);
  const legacyL3=projectProgression(HERO_IDS.map(heroId=>progressHero(heroId,180,10,base)),base);
  expect(legacyL3.abilities[taunt.abilityId]?.requiredLevel).toBe(3);
  const original=preparedBattle({catalog:legacyL3,party:view.party});
  expect(dispatch(original.fighter,taunt,legacyL3).ok).toBe(true);
});

it('fails closed on inactive/mixed entry, wrong-class/unsupported options and invalid saved choices', async()=>{
  const f=fixture(), {admission,source}=await f.read();
  expect(projectClassFeatBattle(null,source,base)).toBeNull();
  for (const gate of [{ ...admission, checkpoint:'another' },{ ...admission, revision:5 },
    { ...admission, runId:'other' },{ ...admission, mode:'local-dungeon' as const }])
    expect(projectClassFeatBattle(gate,source,base)).toBeNull();
  expect(projectClassFeatBattle(admission,{ ...source, phase:'reward' },base)).toBeNull();
  expect(projectClassFeatBattle(admission,{ ...source, phase:'battle', hasActiveBattle:true },base)).toBeNull();
  expect(projectClassFeatBattle(admission,{ ...source, party:[{...party[0],xp:0},...party.slice(1)] },base)).toBeNull();
  expect(admitClassFeatCombatOption(null,context,base,'fighter',ids[0])).toBe('inactive');
  expect(admitClassFeatCombatOption(admission,context,base,'ranger',ids[0])).toBe('unimplemented');
  expect(admitClassFeatCombatOption(admission,context,base,'fighter','class-feat:fighter:power-attack')).toBe('unimplemented');
  const incomplete={...base,abilities:{...base.abilities}};
  delete incomplete.abilities[taunt.abilityId];
  expect(admitClassFeatCombatOption(admission,context,incomplete,'fighter',ids[0])).toBe('unimplemented');
  const alteredTaunt=base.abilities[taunt.abilityId]; assert(alteredTaunt?.kind==='taunt');
  const mismatched={...base,abilities:{...base.abilities,[taunt.abilityId]:{...alteredTaunt,rangeMax:2}}};
  expect(admitClassFeatCombatOption(admission,context,mismatched,'fighter',ids[0])).toBe('unimplemented');
  expect(admitClassFeatCombatOption(admission,context,mismatched,'fighter',ids[1])).toBe('unimplemented');

  const chosen=[{...pending[0],picks:[{earnedTier:2 as const,candidateId:ids[0]}]},...pending.slice(1)];
  const duplicate=[{...chosen[0],picks:[...chosen[0].picks,...chosen[0].picks]},...pending.slice(1)];
  expect(encodeClassFeatSave(duplicate,context).ok).toBe(false);
  const encoded=encodeClassFeatSave(chosen,context); assert(encoded.ok);
  const forged=encoded.text.replace(ids[0],'class-feat:ranger:mark-target');
  expect(projectClassFeatBattle(admission,{...source,featText:forged},base)).toBeNull();

  // A structurally valid design choice is not necessarily implemented yet.
  const unsupported=encodeClassFeatSave([pending[0],{...pending[1],
    picks:[{earnedTier:2,candidateId:'class-feat:ranger:mark-target'}]},pending[2]],context); assert(unsupported.ok);
  expect(decodeClassFeatSave(unsupported.text,context).ok).toBe(true);
  expect(projectClassFeatBattle(admission,{...source,featText:unsupported.text},base)).toBeNull();
  expect(projectClassFeatBattle(admission,{...source,featText:encoded.text},incomplete)).toBeNull();
  expect(projectClassFeatBattle(admission,{...source,featText:encoded.text},mismatched)).toBeNull();
});

it('keeps only starting actions for a high-level Dungeon party with deferred choices',()=>{
  const local={...scope,mode:'local-dungeon' as const}, fresh=freshLocalDungeonFeatSnapshot(local.runId,17);
  const earned=fresh.party.map(hero=>({...hero,xp:4200}));
  const ctx={...local,revision:fresh.world.revision,party:earned.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=earned.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp}));
  const component=encodeClassFeatSave(ledgers,ctx); assert(component.ok);
  const tagged=encodeLocalDungeonFeatSnapshot({...fresh,party:earned,featText:component.text},local); assert(tagged);
  const loaded=decodeLocalDungeonFeatSnapshot(tagged,local); assert(loaded);
  const {party,featText,world}=loaded.snapshot, checkpoint='fixture-reviewed-local-save';
  const view=projectClassFeatBattle({...local,revision:ctx.revision,checkpoint},
    { checkpoint,context:ctx,phase:world.phase,party,featText,hasActiveBattle:false },base); assert(view);
  expect(view.party.map(hero=>[hero.level,...hero.learned])).toEqual([
    [20,'ability:basic_attack','ability:guarded_strike'],
    [20,'ability:basic_attack','ability:high_shot'],
    [20,'ability:basic_attack','ability:magic_missile'],
  ]);
  expect(view.catalog.abilities['ability:magic_missile']).toMatchObject({casterLevel:20});
  const automatic: readonly AbilityId[] = [secondWind.abilityId,taunt.abilityId,'ability:mark_target','ability:pinning_shot','ability:frost_snare'];
  for (const id of automatic) expect(view.catalog.abilities[id]).toBeUndefined();
});
