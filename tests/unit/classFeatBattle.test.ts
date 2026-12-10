import { afterEach, assert, it, expect, vi } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import type { AbilityId, ContentCatalog } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticFrostSnareBattle } from '../../src/domain/classFeatBattle';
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
  ...map, cells: map.cells.map(cell => ({ ...cell, terrainId: cell.x === 3 && cell.y === 6 ? 'forest' as const : 'grass' as const })),
  spawns: map.spawns.map(spawn => spawn.id === 4 ? { ...spawn, x: 1, y: 7 }
    : spawn.id === 2 ? { ...spawn, x: 2, y: 7 }
    : spawn.id === 5 ? { ...spawn, x: 5, y: 5 }
    : spawn.id === 6 ? { ...spawn, x: 4, y: 7 } : spawn),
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

function fixture(runId: string = scope.runId, syntheticMagePick?: 'class-feat:mage:frost-snare') {
  const expected = { ...scope, runId }, original = { ...context, runId, revision:syntheticMagePick?5:4 };
  const ledgers=syntheticMagePick?[...pending.slice(0,2),{...pending[2],picks:[{earnedTier:2,candidateId:syntheticMagePick}]}]:pending;
  const encoded=encodeClassFeatSave(ledgers,original); assert(encoded.ok);
  const text=encodeShortRunFeatSnapshot({ phase:'preparation', seed:17, revision:original.revision, encounterIndex:2, party,
    items:{ offer:null, ownership:emptyItemOwnership(), itemRevision:0 }, featText:encoded.text },expected,runContext);
  assert(text);
  const memory = new Map<string,string>([[RUN_STORAGE_KEYS.primary,text]]);
  const storage = { getItem:(key:string)=>memory.get(key)??null, setItem:(key:string,text:string)=>void memory.set(key,text),
    removeItem:()=>{throw Error('not part of the feat confirmation');} };
  let profile=base, onLock=()=>{};
  vi.stubGlobal('navigator',{ locks:{ request:async (_key:string,_options:unknown,run:(lock:object)=>unknown)=>{
    onLock(); return run({});
  } } });
  const authority=()=>shortRunFeatAuthority(createRunStorage(runContext,()=>storage),expected,runContext,{
    optedIn:()=>true, option:(ctx,heroId,id)=>admitClassFeatCombatOption(original,ctx,profile,heroId,id),
  });
  const read=async()=>{
    const saved=decodeShortRunFeatSnapshot(memory.get(RUN_STORAGE_KEYS.primary),expected,runContext);
    const source=await authority().read(); assert(saved && source);
    const { checkpoint, context:{ revision } }=source;
    const admission={ ...expected, checkpoint, revision };
    return { admission, source:{...source, party:saved.snapshot.party} };
  };
  return {read, authority, text, memory, replaceProfileOnLock:(next:typeof base)=>{onLock=()=>{profile=next;};}};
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
  const unsupported=encodeClassFeatSave([...pending.slice(0,2),{...pending[2],
    picks:[{earnedTier:2,candidateId:'class-feat:mage:shield'}]}],context); assert(unsupported.ok);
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

const mark = { type:'useAbility', unitId:2, abilityId:'ability:mark_target', target:{unitId:6} } as const;
const pin = { ...mark, abilityId:'ability:pinning_shot' } as const;
const highShot = { ...mark, abilityId:'ability:high_shot' } as const;
const rangerIds = ['class-feat:ranger:mark-target','class-feat:ranger:pinning-shot'] as const;
const rangerRun = 'ranger-pair';

it.each(rangerIds)('confirms and reloads %s, admitting exactly that Ranger action', async candidateId=>{
  const f=fixture(rangerRun), old=await f.read();
  const starting=projectClassFeatBattle(old.admission,old.source,base); assert(starting);
  expect(starting.party[1].learned).toEqual(['ability:basic_attack','ability:high_shot']);
  const ready=preparedBattle(starting), ranger=ready.advance(ready.fighter,2);
  expect(previewAbility(ranger,highShot,starting.catalog).ok).toBe(true);
  for (const command of [mark,pin])
    expect(dispatch(ranger,command,starting.catalog)).toEqual({ok:false,reason:'unknownAbility'});
  expect(nextClassFeatOffer(pending[1])?.options.map(({id})=>id)).toEqual(rangerIds);
  for (const id of rangerIds)
    expect(admitClassFeatCombatOption(old.admission,old.source.context,base,'ranger',id)).toBe('admitted');

  const request={ mode:scope.mode, runId:rangerRun, revision:4, heroId:'ranger', earnedTier:2, candidateId };
  expect(await commitClassFeatChoice(f.authority(),{...request,heroId:'fighter'})).toEqual({ok:false,reason:'wrongHero'});
  expect(await commitClassFeatChoice(f.authority(),request)).toEqual({ok:true,revision:5});
  expect(f.memory.get(RUN_STORAGE_KEYS.backup)).toBe(f.text);
  const {admission,source}=await f.read();
  const view=projectClassFeatBattle(admission,source,base); assert(view);
  const {catalog}=view, {initial,fighter,log,advance}=preparedBattle(view);
  const active=advance(fighter,2), isMark=candidateId===rangerIds[0];
  const command=isMark?mark:pin, other=isMark?pin:mark;
  expect(projectClassFeatBattle(old.admission,source,base)).toBeNull();
  expect(view.party[1].learned).toEqual(['ability:basic_attack','ability:high_shot',command.abilityId]);
  expect(catalog.abilities[command.abilityId]?.requiredLevel).toBe(2);
  expect(catalog.abilities['ability:high_shot']).toEqual(base.abilities['ability:high_shot']);
  expect(dispatch(active,other,catalog)).toEqual({ok:false,reason:'unknownAbility'});
  expect(dispatch(fighter,{...command,unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});

  const before=structuredClone(active);
  for (const [target,reason] of [[1,'sameSide'],[4,'outOfRange'],[5,'blockedLos']] as const) {
    const invalid={...command,target:{unitId:target}};
    expect(previewAbility(active,invalid,catalog)).toEqual({ok:false,reason});
    expect(dispatch(active,invalid,catalog)).toEqual({ok:false,reason});
  }
  expect(previewAbility(active,command,catalog)).toMatchObject({ok:true,kind:isMark?'markTarget':'pinningShot',sourceId:2,targetId:6});
  const cast=dispatch(active,command,catalog); assert(cast.ok);
  expect(active).toEqual(before);
  expect(cast.state.rng).toEqual(active.rng);
  expect(cast.state.units.map(u=>u.hp)).toEqual(active.units.map(u=>u.hp));
  expect(cast.events).toEqual([{type:'abilityUsed',unitId:2,abilityId:command.abilityId,target:command.target},
    isMark?{type:'marked',unitId:6,sourceId:2}:{type:'movementBlocked',unitId:6,sourceId:2,abilityId:pin.abilityId}]);
  expect(dispatch(cast.state,command,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  expect(replayCommandSequence(initial,[...log,command],catalog)).toMatchObject({ok:true,state:cast.state});

  if (isMark) {
    const next=advance(cast.state,2,true);
    expect(previewAbility(next,highShot,catalog)).toMatchObject({ok:true,markBonus:2});
    const hit=dispatch(next,highShot,catalog); assert(hit.ok);
    expect(hit.events).toContainEqual({type:'markConsumed',unitId:6,sourceId:2});
    expect(hit.state.units.find(unit=>unit.id===6)?.markedBy).toBeUndefined();
  } else {
    const next=advance(cast.state,6);
    const move={type:'move',unitId:6,to:{x:4,y:8}} as const;
    expect(dispatch(next,move,catalog)).toEqual({ok:false,reason:'immobilized'});
    const expired=dispatch(next,wait(6),catalog); assert(expired.ok);
    expect(expired.events).toContainEqual({type:'movementBlockExpired',unitId:6,sourceId:2,abilityId:pin.abilityId});
    expect(dispatch(advance(expired.state,6),move,catalog).ok).toBe(true);
  }

  const oldParty=HERO_IDS.map(heroId=>progressHero(heroId,60,10,base)), legacy=projectProgression(oldParty,base);
  expect(legacy.abilities[mark.abilityId]?.requiredLevel).toBe(2);
  expect(legacy.abilities[pin.abilityId]).toBeUndefined();
  expect(progressHero('ranger',180,10,base).learned).toContain(pin.abilityId);
  expect(base.abilities[pin.abilityId]?.requiredLevel).toBe(3);
});

it('revokes a Ranger candidate before the existing writer can persist it',async()=>{
  const f=fixture(rangerRun), {admission,source}=await f.read();
  const profile=base.abilities[pin.abilityId]; assert(profile?.kind==='pinningShot');
  const changed={...base,abilities:{...base.abilities,[pin.abilityId]:{...profile,rangeMin:1}}};
  for (const candidateId of rangerIds)
    expect(admitClassFeatCombatOption(admission,source.context,changed,'ranger',candidateId)).toBe('unimplemented');
  expect(admitClassFeatCombatOption(admission,source.context,changed,'fighter',ids[0])).toBe('admitted');

  f.replaceProfileOnLock(changed);
  const result=await commitClassFeatChoice(f.authority(),{
    mode:scope.mode,runId:rangerRun,revision:4,heroId:'ranger',earnedTier:2,candidateId:rangerIds[0],
  });
  expect(result).toEqual({ok:false,reason:'writeFailed'});
  expect(f.memory.get(RUN_STORAGE_KEYS.primary)).toBe(f.text);
  expect(f.memory.has(RUN_STORAGE_KEYS.backup)).toBe(false);
});

const snare = { type:'useAbility', unitId:3, abilityId:'ability:frost_snare', target:{unitId:4} } as const;
const missile = { ...snare, abilityId:'ability:magic_missile' } as const;
const mageRun='mage-pair', frostCandidate='class-feat:mage:frost-snare', shieldCandidate='class-feat:mage:shield';

it('admits neither Mage L2 option while the pair is incomplete',async()=>{
  const f=fixture(mageRun), {admission,source}=await f.read();
  const view=projectClassFeatBattle(admission,source,base); assert(view);
  expect(view.party[2].learned).toEqual(['ability:basic_attack','ability:magic_missile']);
  const {fighter,advance}=preparedBattle(view), active=advance(fighter,3);
  expect(previewAbility(active,missile,view.catalog)).toMatchObject({ok:true,missileCount:1});
  expect(dispatch(active,snare,view.catalog)).toEqual({ok:false,reason:'unknownAbility'});
  for (const candidateId of [frostCandidate,shieldCandidate]) {
    expect(admitClassFeatCombatOption(admission,source.context,base,'mage',candidateId)).toBe('unimplemented');
    expect(await commitClassFeatChoice(f.authority(),{
      mode:scope.mode,runId:mageRun,revision:4,heroId:'mage',earnedTier:2,candidateId,
    })).toEqual({ok:false,reason:'optionNotActive'});
  }
  expect(f.memory.get(RUN_STORAGE_KEYS.primary)).toBe(f.text);
  expect(f.memory.has(RUN_STORAGE_KEYS.backup)).toBe(false);
});

it('resolves only a selected Frost Snare in a reviewed synthetic Mage ledger',async()=>{
  const f=fixture(mageRun,frostCandidate), {admission,source}=await f.read();
  expect(projectSyntheticFrostSnareBattle(null,source,base)).toBeNull();
  expect(projectSyntheticFrostSnareBattle({...admission,revision:4},source,base)).toBeNull();
  expect(projectClassFeatBattle(admission,source,base)).toBeNull();
  const view=projectSyntheticFrostSnareBattle(admission,source,base); assert(view);
  expect(view.party[2].learned).toEqual(['ability:basic_attack','ability:frost_snare','ability:magic_missile']);
  expect(view.catalog.abilities[snare.abilityId]?.requiredLevel).toBe(2);
  expect(view.catalog.classFeatBattle.version).toBe('synthetic-frost-snare-combat-preview-v1');
  const {catalog}=view, {initial,fighter,log,advance}=preparedBattle(view);
  const active=advance(fighter,3);
  expect(previewAbility(active,missile,catalog)).toMatchObject({ok:true,missileCount:1});
  expect(dispatch(fighter,{...snare,unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  expect(dispatch(active,{...snare,target:{unitId:2}},catalog)).toEqual({ok:false,reason:'sameSide'});
  expect(dispatch(active,{...snare,target:{unitId:6}},catalog)).toEqual({ok:false,reason:'outOfRange'});
  expect(previewAbility(active,snare,catalog)).toMatchObject({ok:true,kind:'frostSnare',targetId:4,sourceId:3});
  const cast=dispatch(active,snare,catalog); assert(cast.ok);
  expect(cast.state.rng).toEqual(active.rng);
  expect(cast.state.units.map(unit=>unit.hp)).toEqual(active.units.map(unit=>unit.hp));
  expect(cast.events).toEqual([{type:'abilityUsed',unitId:3,abilityId:snare.abilityId,target:snare.target},
    {type:'movementBlocked',unitId:4,sourceId:3,abilityId:snare.abilityId}]);
  expect(dispatch(cast.state,snare,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  expect(replayCommandSequence(initial,[...log,snare],catalog)).toMatchObject({ok:true,state:cast.state});

  const next=advance(cast.state,4), move={type:'move',unitId:4,to:{x:0,y:7}} as const;
  expect(dispatch(next,move,catalog)).toEqual({ok:false,reason:'immobilized'});
  const expired=dispatch(next,wait(4),catalog); assert(expired.ok);
  expect(expired.events).toContainEqual({type:'movementBlockExpired',unitId:4,sourceId:3,abilityId:snare.abilityId});
  expect(dispatch(advance(expired.state,4),move,catalog).ok).toBe(true);

  const profile=base.abilities[snare.abilityId]; assert(profile?.kind==='frostSnare');
  const altered={...base,abilities:{...base.abilities,[snare.abilityId]:{...profile,rangeMax:5}}};
  expect(projectSyntheticFrostSnareBattle(admission,source,altered)).toBeNull();
  expect(profile.requiredLevel).toBe(3);
  expect(progressHero('mage',60,10,base).learned).not.toContain(snare.abilityId);
  const legacyParty=HERO_IDS.map(id=>progressHero(id,180,10,base));
  const legacy=projectProgression(legacyParty,base), original=preparedBattle({catalog:legacy,party:legacyParty});
  expect(dispatch(original.advance(original.fighter,3),snare,legacy).ok).toBe(true);
});
