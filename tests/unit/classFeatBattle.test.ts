import { FIREBALL, FIREBALL_CANDIDATE } from '../../src/domain/fireball';
import { HASTE, HASTE_CANDIDATE } from '../../src/domain/haste';
import { BARKSKIN, BARKSKIN_CANDIDATE, scopedBarkskinProfile } from '../../src/domain/barkskin';
import { SPIKE_GROWTH, SPIKE_GROWTH_CANDIDATE, scopedSpikeGrowthProfile } from '../../src/domain/spikeGrowth';
import { afterEach, assert, it, expect, vi } from 'vitest';
import { TOTAL_DEFENSE } from '../../src/domain/totalDefense';
import { BattleSession } from '../../src/app/BattleSession';
import { actionCommand, actionTargets, friendlyFire, isIssuedPersonalTarget } from '../../src/ui/battleActions';
import { BattleSelection, previewAction, selectableSpecials } from '../../src/ui/battleSelection';
import { BattleLog } from '../../src/ui/battleLog';
import { displayName, eventText, unitFeedback, unitLabel } from '../../src/ui/hud';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { HERO_IDS } from '../../src/content/constants';
import type { AbilityId, ContentCatalog } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectLocalDungeonFeatParty, projectSyntheticFrostSnareBattle } from '../../src/domain/classFeatBattle';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS, chooseClassFeatCandidate, freshClassFeatLedger, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { CLEAVE_CANDIDATE, ownsCleaveCatalog } from '../../src/domain/cleave';
import { ENTANGLE, ENTANGLE_CANDIDATE } from '../../src/domain/entangle';
import { MANYSHOT, MANYSHOT_CANDIDATE } from '../../src/domain/manyshot';
import { DRIVING_BASH, DRIVING_BASH_CANDIDATE, scopedDrivingBashProfile } from '../../src/domain/drivingBash';
import { FALSE_LIFE, FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { SCORCHING_RAY, SCORCHING_RAY_CANDIDATE, scopedScorchingRayProfile } from '../../src/domain/scorchingRay';
import { previewAbility } from '../../src/domain/combat';
import { ownsScopedPointBlankShot } from '../../src/domain/pointBlankShot';
import { combatStats } from '../../src/domain/effects';
import { RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { emptyItemOwnership } from '../../src/domain/items';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { rollDie, seedRng } from '../../src/domain/rng';
import { progressHero, projectProgression, type ProgressHero } from '../../src/domain/progression';
import { decodeShortRunFeatSnapshot, encodeShortRunFeatSnapshot } from '../../src/domain/shortRunFeatEnvelope';
import { decodeBattleSave, encodeBattleSave } from '../../src/domain/saveEnvelope';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import { TRIPPING_STRIKE, TRIPPING_STRIKE_CANDIDATE, scopedTrippingStrikeProfile } from '../../src/domain/trippingStrike';
import { ownsWeaponSpecializationCatalog, WEAPON_SPECIALIZATION } from '../../src/domain/weaponSpecialization';
import type { BattleState, Command } from '../../src/domain/types';
import { createDungeonStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { localDungeonFeatAuthority } from '../../src/persistence/localDungeonFeatAuthority';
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

it('keeps both Mage L2 options unavailable to the short-run authority',async()=>{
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

const power = { ...guarded, abilityId:'ability:power_attack' } as const;
const basic = { ...guarded, abilityId:'ability:basic_attack' } as const;
const powerId = 'class-feat:fighter:power-attack', defenseId = 'class-feat:fighter:total-defense';
const fighterL8Ids=[WEAPON_SPECIALIZATION.id,TRIPPING_STRIKE_CANDIDATE] as const;
const fighterL8Xp=CLASS_FEAT_XP_THRESHOLDS[7];
const fighterL4Scope = { ...scope, mode:'local-dungeon', runId:'fighter-level-four' } as const;

async function fighterL4Fixture({ xp=360, prior=ids[0] as typeof ids[number] | null,
  l4Prior, l6Prior, unsupportedMage=false }:{xp?:number; prior?:typeof ids[number]|null;
    l4Prior?:typeof powerId|typeof defenseId; l6Prior?:typeof CLEAVE_CANDIDATE|typeof DRIVING_BASH_CANDIDATE; unsupportedMage?:boolean} = {}) {
  const scope=fighterL4Scope, fresh=freshLocalDungeonFeatSnapshot(scope.runId,17);
  // Trusted resting fixture only. It is not an earned-level witness.
  const party=fresh.party.map(hero=>hero.heroId==='fighter'?{...hero,xp}:hero.heroId==='mage'&&unsupportedMage?{...hero,xp:1320}:hero);
  const context={...scope,revision:5,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='fighter' && prior
    ? [{earnedTier:2 as const,candidateId:prior}, ...(l4Prior ? [{earnedTier:4 as const,candidateId:l4Prior}] : []),
      ...(l6Prior ? [{earnedTier:6 as const,candidateId:l6Prior}] : [])]
    : heroId==='mage'&&unsupportedMage ? [{earnedTier:2,candidateId:shieldCandidate},{earnedTier:4,candidateId:frostCandidate},
        {earnedTier:6,candidateId:FIREBALL_CANDIDATE},{earnedTier:8,candidateId:'class-feat:mage:ice-storm'}] : []}));
  const featText=encodeClassFeatSave(ledgers,context); assert(featText.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision:context.revision},featText:featText.text},scope);
  assert(text);
  const writes:string[]=[], held:string[]=[];
  const memory=new Map<string,string>([[DUNGEON_KEYS.primary,text]]);
  let allowedRevision=context.revision, currentBase=base, onPrimaryLock=()=>{};
  const store={getItem:(key:string)=>memory.get(key)??null,
    setItem:(key:string,value:string)=>{
      expect(held).toEqual([DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]);
      writes.push(key);memory.set(key,value);
    },
    removeItem:()=>{throw Error('choice must not remove slots');}};
  vi.stubGlobal('navigator',{locks:{request:async (name:string,_options:unknown,run:(lock:object)=>unknown)=>{
    if (name===DUNGEON_KEYS.primary) onPrimaryLock();
    held.push(name);
    try { return await run({name}); } finally { held.pop(); }
  }}});
  const authority=()=>localDungeonFeatAuthority(createDungeonStorage(()=>store),scope,{
    localOnly:()=>true,option:(ctx,heroId,id,text)=>admitClassFeatCombatOption({...scope,revision:allowedRevision},ctx,currentBase,heroId,id,text),
  });
  const read=async()=>{
    const saved=decodeLocalDungeonFeatSnapshot(memory.get(DUNGEON_KEYS.primary),scope);
    const source=await authority().read(); assert(saved && source);
    return {admission:{...scope,revision:allowedRevision,checkpoint:source.checkpoint},source:{...source,party:saved.snapshot.party}};
  };
  const request={mode:scope.mode,runId:scope.runId,revision:context.revision,heroId:'fighter',earnedTier:4} as const;
  const confirm=async(candidateId:typeof powerId | typeof defenseId | typeof ids[number] | typeof CLEAVE_CANDIDATE | typeof DRIVING_BASH_CANDIDATE | typeof fighterL8Ids[number], earnedTier:4|6|8=4)=>{
    const result=await commitClassFeatChoice(authority(),{...request,revision:allowedRevision,candidateId,earnedTier});
    assert(result.ok,JSON.stringify(result));
    allowedRevision=result.revision; // A trusted host observes the exact successful write.
    return read();
  };
  return { authority, confirm, read, request, writes, memory, text, ledgers,
    changeBaseOnLock:(next:typeof base)=>{onPrimaryLock=()=>{currentBase=next;};} };
}

it('offers the full Fighter L4 pair and the unchosen L2 option, but grants nothing before selection',async()=>{
  const f=await fighterL4Fixture(), current=await f.read();
  const view=projectClassFeatBattle(current.admission,current.source,base); assert(view);
  expect(view.party[0].learned).toEqual(['ability:basic_attack','ability:guarded_strike','ability:second_wind']);
  const snapshot=preparedBattle(view).fighter;
  for (const command of [power,defend])
    expect(dispatch(snapshot,command,view.catalog)).toEqual({ok:false,reason:'unknownAbility'});

  const offer=nextClassFeatOffer(f.ledgers[0]); assert(offer);
  expect(offer.earnedTier).toBe(4);
  const options=offer.options.filter(({id})=>admitClassFeatCombatOption(current.admission,current.source.context,base,'fighter',id)==='admitted');
  expect(options.map(({id})=>id)).toEqual([ids[1],powerId,defenseId]);
  const shortContext={...current.source.context,mode:'short-run' as const};
  for (const candidateId of [powerId,defenseId]) {
    expect(admitClassFeatCombatOption(shortContext,shortContext,base,'fighter',candidateId)).toBe('unimplemented');
    expect(admitClassFeatCombatOption(null,current.source.context,base,'fighter',candidateId)).toBe('inactive');
  }
  const early=await fighterL4Fixture({xp:180});
  expect(nextClassFeatOffer(early.ledgers[0])).toBeNull();
  expect(await commitClassFeatChoice(early.authority(),{...early.request,candidateId:powerId})).toEqual({ok:false,reason:'noPendingPick'});
  const older=await fighterL4Fixture({prior:null});
  expect(nextClassFeatOffer(older.ledgers[0])?.earnedTier).toBe(2);
  expect(await commitClassFeatChoice(older.authority(),{...older.request,candidateId:defenseId})).toEqual({ok:false,reason:'wrongTier'});
  expect(await commitClassFeatChoice(f.authority(),{...f.request,mode:'short-run',candidateId:powerId})).toEqual({ok:false,reason:'scopeMismatch'});
  expect(await commitClassFeatChoice(f.authority(),{...f.request,candidateId:power.abilityId})).toEqual({ok:false,reason:'unknownCandidate'});
  expect(await commitClassFeatChoice(f.authority(),{...f.request,heroId:'ranger',candidateId:powerId})).toEqual({ok:false,reason:'noPendingPick'});

  // Neither legacy/catalog collisions nor changing pair availability under
  // the writer lock can publish a one-option tier.
  for (const abilityId of [power.abilityId,defend.abilityId]) {
    const occupied={...base,abilities:{...base.abilities,[abilityId]:{...base.abilities[basic.abilityId],id:abilityId}}};
    for (const candidateId of [powerId,defenseId])
      expect(admitClassFeatCombatOption(current.admission,current.source.context,occupied,'fighter',candidateId)).toBe('unimplemented');
  }
  const lockFixture=await fighterL4Fixture();
  const collision={...base,abilities:{...base.abilities,[defend.abilityId]:{...base.abilities[basic.abilityId],id:defend.abilityId}}};
  lockFixture.changeBaseOnLock(collision);
  expect(await commitClassFeatChoice(lockFixture.authority(),{...lockFixture.request,candidateId:powerId})).toEqual({ok:false,reason:'writeFailed'});
  expect(lockFixture.writes).toEqual([]);

  const priorFixture=await fighterL4Fixture();
  const incompleteEarlierPair={...base,abilities:{...base.abilities}};
  delete incompleteEarlierPair.abilities[taunt.abilityId];
  for (const candidateId of [powerId,defenseId])
    expect(admitClassFeatCombatOption(current.admission,current.source.context,incompleteEarlierPair,'fighter',candidateId))
      .toBe('unimplemented');
  priorFixture.changeBaseOnLock(incompleteEarlierPair);
  expect(await commitClassFeatChoice(priorFixture.authority(),{...priorFixture.request,candidateId:defenseId}))
    .toEqual({ok:false,reason:'writeFailed'});
  expect(priorFixture.writes).toEqual([]);
});

it('allows a carried L4 option in the next slot but not a second spend of the same choice',async()=>{
  const f=await fighterL4Fixture({xp:840});
  await f.confirm(powerId);
  expect(await commitClassFeatChoice(f.authority(),{...f.request,revision:6,earnedTier:6,candidateId:powerId}))
    .toEqual({ok:false,reason:'alreadyChosen'});
  const {admission,source}=await f.confirm(defenseId,6);
  const view=projectClassFeatBattle(admission,source,base); assert(view);
  expect(view.party[0].learned).toEqual(['ability:basic_attack','ability:guarded_strike','ability:power_attack',
    'ability:second_wind','ability:total_defense']);
  const {fighter}=preparedBattle(view);
  expect(dispatch(fighter,power,view.catalog).ok).toBe(true);
  expect(dispatch(fighter,defend,view.catalog).ok).toBe(true);

  const earlier=await fighterL4Fixture(), leftover=await earlier.confirm(ids[1]);
  const earlierView=projectClassFeatBattle(leftover.admission,leftover.source,base); assert(earlierView);
  expect(earlierView.party[0].learned).toEqual(['ability:basic_attack','ability:guarded_strike','ability:second_wind','ability:taunt']);
  expect(earlierView.catalog.abilities[power.abilityId]).toBeUndefined();
  expect(earlierView.catalog.abilities[defend.abilityId]).toBeUndefined();
});

function seededFace(face:number) {
  for (let seed=0;seed<1_000;seed++) {
    const rng=seedRng(seed);
    if (rollDie(rng,20).value===face) return rng;
  }
  throw Error('No test seed found for this face');
}

it('confirms, reloads and executes only the selected Power Attack with its original seeded trade',async()=>{
  const f=await fighterL4Fixture({prior:ids[1]}), pending=await f.read();
  // A valid patch for the other option must not pass as this requested pick.
  const wrong=chooseClassFeatCandidate(f.ledgers[0],{heroId:'fighter',earnedTier:4,candidateId:defenseId}); assert(wrong.ok);
  const forgedSelection=encodeClassFeatSave([wrong.ledger,...f.ledgers.slice(1)],{...pending.source.context,revision:6}); assert(forgedSelection.ok);
  expect(await f.authority().compareAndSwap(pending.admission.checkpoint,{featText:forgedSelection.text,revision:6},
    {...f.request,candidateId:powerId})).not.toBe('committed');
  expect(f.writes).toEqual([]);
  const selected=await f.confirm(powerId);
  expect(projectClassFeatBattle(pending.admission,selected.source,base)).toBeNull();
  const view=projectClassFeatBattle(selected.admission,selected.source,base); assert(view);
  expect(f.memory.get(DUNGEON_KEYS.backup)).toBe(f.text);
  expect(await commitClassFeatChoice(f.authority(),{...f.request,candidateId:defenseId})).toEqual({ok:false,reason:'stale'});
  expect(await commitClassFeatChoice(f.authority(),{...f.request,revision:6,candidateId:defenseId})).toEqual({ok:false,reason:'noPendingPick'});
  expect(f.writes).toEqual([DUNGEON_KEYS.primary,DUNGEON_KEYS.backup]);
  expect(view.catalog.abilities[defend.abilityId]).toBeUndefined();
  const { catalog }=view, {initial,fighter,advance}=preparedBattle(view);
  expect(view.party[0].learned).toEqual(['ability:basic_attack','ability:guarded_strike','ability:power_attack','ability:taunt']);
  const ordinary=previewAbility(fighter,basic,catalog), paid=previewAbility(fighter,power,catalog);
  assert(ordinary.ok && 'bonus' in ordinary && paid.ok && 'bonus' in paid);
  expect(paid).toMatchObject({bonus:ordinary.bonus-2,armorClass:ordinary.armorClass,
    damage:ordinary.damage+2,criticalDamage:ordinary.criticalDamage+4});
  expect(previewAbility(fighter,guarded,catalog)).toMatchObject({ok:true,damage:ordinary.damage});

  const sameSide={...power,target:{unitId:2}}, distant={...power,target:{unitId:5}}, cell={...power,target:{cell:{x:1,y:7}}};
  expect(dispatch(fighter,sameSide,catalog)).toEqual({ok:false,reason:'sameSide'});
  expect(dispatch(fighter,distant,catalog)).toEqual({ok:false,reason:'outOfRange'});
  expect(dispatch(fighter,cell,catalog)).toEqual({ok:false,reason:'wrongTargetKind'});
  const ranger=advance(fighter,2);
  expect(dispatch(ranger,{...power,unitId:2},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});

  const threshold=ordinary.armorClass-ordinary.bonus;
  for (const [face,result,damage] of [[1,'miss',0],[threshold,'miss',0],
    [threshold+2,'hit',paid.damage],[20,'critical',paid.criticalDamage]] as const) {
    const snapshot={...fighter,rng:seededFace(face)}, before=structuredClone(snapshot);
    expect(previewAbility(snapshot,power,catalog)).toEqual(paid);
    const struck=dispatch(snapshot,power,catalog); assert(struck.ok);
    expect(struck.events.find(event=>event.type==='attackRolled')).toMatchObject({natural:face,bonus:paid.bonus,result});
    expect(struck.events.find(event=>event.type==='damaged')).toEqual(damage===0?undefined:
      {type:'damaged',unitId:4,damage,hp:Math.max(0,snapshot.units.find(unit=>unit.id===4)!.hp-damage)});
    expect(struck.state.rng).toEqual(rollDie(snapshot.rng,20).rng);
    expect(struck.state.units.find(unit=>unit.id===1)).toMatchObject({hasActed:true});
    expect(struck.state.units.find(unit=>unit.id===1)?.guarded).toBeUndefined();
    expect(dispatch(struck.state,power,catalog)).toEqual({ok:false,reason:'alreadyActed'});
    expect(snapshot).toEqual(before);
    if (face===threshold) {
      const normal=dispatch(snapshot,basic,catalog); assert(normal.ok);
      expect(normal.events.find(event=>event.type==='attackRolled')).toMatchObject({result:'hit'});
    }
  }

  const {log:replayLog}=preparedBattle(view);
  const accepted=dispatch(fighter,power,catalog); assert(accepted.ok);
  expect(replayCommandSequence(initial,[...replayLog,power],catalog)).toMatchObject({ok:true,state:accepted.state});
  const {classFeatBattle:_,...untagged}=catalog;
  const disabled=preparedBattle({catalog:untagged,party:view.party});
  expect(dispatch(disabled.fighter,power,untagged)).toEqual({ok:false,reason:'unknownAbility'});
  const profile=catalog.abilities[power.abilityId]; assert(profile?.kind==='powerAttack');
  const copied={...catalog,abilities:{...catalog.abilities,[power.abilityId]:{...profile,owners:[...profile.owners]}}};
  expect(contentVersion(copied)).toBe(contentVersion(catalog));
  expect(dispatch(fighter,power,copied)).toEqual(accepted);
  const unissued={...copied,classFeatBattle:{...copied.classFeatBattle}};
  expect(contentVersion(unissued)).toBe(contentVersion(catalog));
  expect(dispatch(fighter,power,unissued)).toEqual({ok:false,reason:'unknownAbility'});
  const hero=catalog.heroes.fighter;
  const differentRules={...copied,heroes:{...copied.heroes,
    fighter:{...hero,stats:{...hero.stats,accuracy:hero.stats.accuracy+1}}}};
  const changed=preparedBattle({catalog:differentRules,party:view.party});
  expect(dispatch(changed.fighter,power,differentRules)).toEqual({ok:false,reason:'unknownAbility'});
  const altered={...catalog,abilities:{...catalog.abilities,[power.abilityId]:{...profile,rangeMax:2}}};
  const forged=preparedBattle({catalog:altered,party:view.party});
  expect(dispatch(forged.fighter,power,altered)).toEqual({ok:false,reason:'unknownAbility'});
  expect(readBattleState(accepted.state,untagged).ok).toBe(false);
  expect(base.abilities[power.abilityId]).toBeUndefined();
});

const defend = {type:'useAbility',unitId:1,abilityId:'ability:total_defense',target:{unitId:1}} as const;
const enemyStrike = {type:'useAbility',unitId:4,abilityId:'ability:basic_attack',target:{unitId:1}} as const;
const friendlyMissile = {type:'useAbility',unitId:3,abilityId:'ability:magic_missile',target:{unitId:1}} as const;
function patchFighter(state:BattleState, patch:Partial<BattleState['units'][number]>) {
  return {...state,units:state.units.map(unit=>unit.id===1?{...unit,...patch} as typeof unit:unit)};
}

it('uses the same checked personal control for issued Total Defense',async()=>{
  const f=await fighterL4Fixture();
  const {admission,source}=await f.confirm(defenseId);
  const view=projectClassFeatBattle(admission,source,base);assert(view);
  const {catalog}=view, {fighter}=preparedBattle(view);
  const session=new BattleSession(catalog,fighter,fighter.seed), caster=session.active;
  const ally=session.state.units.find(u=>u.id===2)!;
  const move={type:'move',unitId:caster.id,to:{x:0,y:8}} as const;
  expect(actionTargets(session,defend.abilityId)).toEqual([caster]);
  expect(actionCommand(session,defend.abilityId,caster.cell)).toEqual(defend);
  expect(friendlyFire(session,defend)).toBe('');
  expect(previewAction(session,defend.abilityId,ally.cell).preview).toEqual({ok:false,reason:'selfTargetRequired'});
  expect(selectableSpecials(session,ally.cell).some(a=>a.id===defend.abilityId)).toBe(false);
  expect(selectableSpecials(session,ally.cell,{...move,to:ally.cell}).some(a=>a.id===defend.abilityId)).toBe(false);
  expect(selectableSpecials(session,move.to,move).some(a=>a.id===defend.abilityId)).toBe(true);
  const controls=new BattleSelection(session);
  controls.startPlan();expect(controls.choosePlanDestination(move.to)).toBe(true);
  expect(controls.commitSpecial(move.to,defend.abilityId)).toMatchObject({ok:true,commit:true});
  expect(controls.overlays()).toEqual([{cell:move.to,valid:true,selected:true,reason:null}]);
  expect(session.pendingPlan).toEqual({move,ability:defend});
  const prefix=session.confirmPlan();assert(prefix);session.finishPresentation(prefix.token);
  const protectedTurn=session.confirmPlannedAbility();assert(protectedTurn);
  expect(protectedTurn.events).toEqual([{type:'abilityUsed',unitId:caster.id,abilityId:defend.abilityId,target:{unitId:caster.id}}]);
  expect(session.active).toMatchObject({totalDefense:true,hasMoved:true,hasActed:true,cell:move.to});
  const forged={...catalog,classFeatBattle:{...catalog.classFeatBattle}};
  expect(isIssuedPersonalTarget(forged,defend.abilityId)).toBe(false);
});

it('confirms, reloads and executes only the selected Total Defense with no roll',async()=>{
  const f=await fighterL4Fixture();
  const {admission,source}=await f.confirm(defenseId);
  expect(f.memory.get(DUNGEON_KEYS.backup)).toBe(f.text);
  expect(projectClassFeatBattle({...admission,checkpoint:'other'},source,base)).toBeNull();
  expect(projectClassFeatBattle(admission,{...source,phase:'reward'},base)).toBeNull();
  const view=projectClassFeatBattle(admission,source,base); assert(view);
  // Character sheet presentation may show exactly the learned roster at a
  // reward screen; that is not admission to start or resume combat there.
  const reward={...source,phase:'reward' as const};
  expect(projectLocalDungeonFeatParty(admission,reward,base)).toEqual({party:view.party,cleave:false,pointBlank:false,weaponSpecialization:false});
  expect(projectLocalDungeonFeatParty({...admission,checkpoint:'other'},reward,base)).toBeNull();
  expect(projectLocalDungeonFeatParty(admission,{...reward,hasActiveBattle:true},base)).toBeNull();
  expect(projectLocalDungeonFeatParty(admission,{...reward,phase:'battle'},base)).toBeNull();
  const {catalog}=view,{initial,fighter,log,advance}=preparedBattle(view);
  expect(view.party[0].learned).toEqual(['ability:basic_attack','ability:guarded_strike','ability:second_wind','ability:total_defense']);
  expect(catalog.abilities[power.abilityId]).toBeUndefined();
  expect(dispatch(fighter,{...defend,target:{unitId:2}},catalog)).toEqual({ok:false,reason:'selfTargetRequired'});
  expect(dispatch(fighter,{...defend,target:{cell:{x:1,y:8}}},catalog)).toEqual({ok:false,reason:'wrongTargetKind'});
  expect(dispatch(fighter,{...defend,unitId:2},catalog)).toEqual({ok:false,reason:'notActiveUnit'});
  expect(previewAbility(fighter,defend,catalog)).toMatchObject({ok:true,kind:'totalDefense',dodgeBonus:4});
  const chosen=dispatch(fighter,defend,catalog); assert(chosen.ok);
  expect(chosen.events).toEqual([{type:'abilityUsed',unitId:1,abilityId:defend.abilityId,target:defend.target}]);
  expect(chosen.state).toEqual(patchFighter({...fighter,commandCount:fighter.commandCount+1},{totalDefense:true,hasActed:true}));
  expect(fighter.units.find(unit=>unit.id===1)).not.toHaveProperty('totalDefense');
  expect(replayCommandSequence(initial,[...log,defend],catalog)).toMatchObject({ok:true,state:chosen.state});
  expect(dispatch(chosen.state,defend,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  expect(dispatch(chosen.state,guarded,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  const moved=dispatch(chosen.state,{type:'move',unitId:1,to:{x:0,y:8}},catalog); assert(moved.ok);
  expect(moved.state.units.find(unit=>unit.id===1)).toMatchObject({totalDefense:true,hasMoved:true,hasActed:true});
  const rival=advance(chosen.state,2);
  expect(dispatch(rival,{...defend,unitId:2,target:{unitId:2}},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});

  const save=encodeBattleSave(chosen.state,catalog); assert(save.ok);
  expect(decodeBattleSave(save.text,catalog)).toEqual({ok:true,state:chosen.state});
  const forged={...catalog,classFeatBattle:{...catalog.classFeatBattle}};
  expect(contentVersion(forged)).toBe(contentVersion(catalog));
  expect(decodeBattleSave(save.text,forged).ok).toBe(false);
  expect(dispatch(fighter,defend,forged)).toEqual({ok:false,reason:'unknownAbility'});
  expect(readBattleState(patchFighter(chosen.state,{guarded:true}),catalog).ok).toBe(false);
  expect(readBattleState(patchFighter(chosen.state,{hasActed:false}),catalog).ok).toBe(false);
  expect(readBattleState(patchFighter(chosen.state,{hp:0}),catalog).ok).toBe(false);
  expect(readBattleState({...chosen.state,commandCount:0},catalog).ok).toBe(false);
  const beforeFighterTurn=dispatch(initial,wait(initial.initiative[initial.activeIndex]),catalog);
  assert(beforeFighterTurn.ok);
  expect(beforeFighterTurn.state.activeIndex).toBeLessThan(beforeFighterTurn.state.initiative.indexOf(1));
  expect(readBattleState(patchFighter(beforeFighterTurn.state,{hasActed:true,totalDefense:true}),catalog).ok).toBe(false);
  expect(readBattleState({...chosen.state,units:chosen.state.units.map(unit=>unit.id===4?
    {...unit,totalDefense:true,hasActed:true}:unit)},catalog).ok).toBe(false);
  const legacy=projectProgression(view.party,base), old=preparedBattle({catalog:legacy,party:view.party}).fighter;
  expect(dispatch(old,defend,legacy)).toEqual({ok:false,reason:'unknownAbility'});
  expect(readBattleState(patchFighter({...old,commandCount:1},{hasActed:true,totalDefense:true}),legacy).ok).toBe(false);
  const custom={...legacy,abilities:{...legacy.abilities,[defend.abilityId]:{...legacy.abilities[basic.abilityId],id:defend.abilityId}}};
  const customActor=preparedBattle({catalog:custom,party:view.party}).fighter;
  const ordinaryNamedLikeDefense=dispatch(customActor,{...basic,abilityId:defend.abilityId},custom); assert(ordinaryNamedLikeDefense.ok);
  expect(ordinaryNamedLikeDefense.events.some(event=>event.type==='attackRolled')).toBe(true);
  expect(ordinaryNamedLikeDefense.state.units.find(unit=>unit.id===1)).not.toHaveProperty('totalDefense');
});

it('adds exactly four dodge AC until the Fighter starts a new turn; automatic hits still land',async()=>{
  const f=await fighterL4Fixture({prior:ids[1]});
  const {admission,source}=await f.confirm(defenseId);
  const view=projectClassFeatBattle(admission,source,base); assert(view);
  const {catalog}=view,{fighter,advance}=preparedBattle(view);
  const defending=dispatch(fighter,defend,catalog); assert(defending.ok);
  const attacking=advance(defending.state,4), undefended=advance(fighter,4);
  const normal=previewAbility(undefended,enemyStrike,catalog), protectedAttack=previewAbility(attacking,enemyStrike,catalog);
  assert(normal.ok && 'bonus' in normal && protectedAttack.ok && 'bonus' in protectedAttack);
  expect(protectedAttack).toMatchObject({armorClass:normal.armorClass+4,bonus:normal.bonus,damage:normal.damage});
  const rng=seededFace(normal.armorClass-normal.bonus);
  const hit=dispatch({...undefended,rng},enemyStrike,catalog), missed=dispatch({...attacking,rng},enemyStrike,catalog);
  assert(hit.ok && missed.ok);
  expect(hit.events.find(event=>event.type==='attackRolled')).toMatchObject({result:'hit'});
  expect(missed.events.find(event=>event.type==='attackRolled')).toMatchObject({result:'miss'});
  expect(missed.state.rng).toEqual(hit.state.rng);
  expect(missed.state.units.find(unit=>unit.id===1)?.totalDefense).toBe(true);
  const restored=BattleSession.fromSnapshot(catalog,missed.state); assert(restored.ok);
  const protectedFighter=restored.session.state.units.find(unit=>unit.id===1)!;
  const activeDefense='Total Defense (+4 dodge AC; expires at the start of this unit’s next turn)';
  expect(unitFeedback(restored.session,protectedFighter).status).toBe(activeDefense);
  expect(unitLabel(restored.session,protectedFighter)).toContain(activeDefense);
  expect(unitLabel(restored.session,protectedFighter)).not.toContain('Guarded');
  const start=advance(missed.state,1), fighterReady=start.units.find(unit=>unit.id===1)!;
  expect(fighterReady).not.toHaveProperty('totalDefense');
  expect(fighterReady).toMatchObject({hasActed:false});
  expect(combatStats(fighterReady,catalog).armorClass).toBe(normal.armorClass);
  const nextTurn=new BattleSession(catalog,start,start.seed);
  expect(unitFeedback(nextTurn,nextTurn.active).status).not.toContain('Total Defense');
  const renewed=dispatch(start,defend,catalog); assert(renewed.ok);
  expect(combatStats(renewed.state.units.find(unit=>unit.id===1)!,catalog).armorClass).toBe(normal.armorClass+4);

  // The exact defense never prevents automatic-hit damage. Both damage paths
  // remove its marker on defeat immediately, rather than waiting a dead turn.
  const mage=advance(defending.state,3);
  for (const [snapshot,command] of [[mage,friendlyMissile],[{...attacking,rng:seededFace(20)},enemyStrike]] as const) {
    const lethal=dispatch(patchFighter(snapshot,{hp:1}),command,catalog); assert(lethal.ok);
    expect(lethal.state.units.find(unit=>unit.id===1)).toMatchObject({hp:0});
    expect(lethal.state.units.find(unit=>unit.id===1)).not.toHaveProperty('totalDefense');
    expect(readBattleState(lethal.state,catalog).ok).toBe(true);
    const after=new BattleSession(catalog,lethal.state,lethal.state.seed);
    const defeatedFighter=after.state.units.find(unit=>unit.id===1)!;
    expect(unitFeedback(after,defeatedFighter).status).toBe('Defeated');
    expect(unitLabel(after,defeatedFighter)).not.toContain('Total Defense');
  }
});

const pointBlank='class-feat:ranger:point-blank-shot', rapid='class-feat:ranger:rapid-shot';
const rangerL4Scope={...fighterL4Scope,runId:'ranger-level-four'};
async function rangerL4Fixture(selected?: typeof pointBlank | typeof rapid, prior=rangerIds[0] as typeof rangerIds[number],
  {xp=360, unsupportedMage=false, mageXp=0, magePrior, mageL4Prior, l4Prior, l6Prior}:{xp?:number;unsupportedMage?:boolean;mageXp?:number;
    magePrior?:typeof frostCandidate|typeof shieldCandidate;mageL4Prior?:typeof FALSE_LIFE_CANDIDATE;l4Prior?:typeof pointBlank|typeof rapid;l6Prior?:typeof MANYSHOT_CANDIDATE|typeof ENTANGLE_CANDIDATE} = {}) {
  const scope=rangerL4Scope, fresh=freshLocalDungeonFeatSnapshot(scope.runId,17);
  const party=fresh.party.map(hero=>hero.heroId==='ranger'?{...hero,xp}:hero.heroId==='mage'?{...hero,xp:unsupportedMage?1320:mageXp}:hero);
  const context={...scope,revision:5,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='ranger'?
    [{earnedTier:2,candidateId:prior}, ...(l4Prior?[{earnedTier:4,candidateId:l4Prior}]:[]),
      ...(l6Prior?[{earnedTier:6,candidateId:l6Prior}]:[])] :unsupportedMage&&heroId==='mage'?
      [{earnedTier:2,candidateId:shieldCandidate},{earnedTier:4,candidateId:frostCandidate},
        {earnedTier:6,candidateId:FIREBALL_CANDIDATE},{earnedTier:8,candidateId:'class-feat:mage:ice-storm'}]:heroId==='mage'&&magePrior?[{earnedTier:2,candidateId:magePrior},...(mageL4Prior?[{earnedTier:4,candidateId:mageL4Prior}]:[])]:[]}));
  const featText=encodeClassFeatSave(ledgers,context); assert(featText.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision:context.revision},featText:featText.text},scope);
  assert(text);

  const writes:string[]=[], held:string[]=[];
  const memory=new Map<string,string>([[DUNGEON_KEYS.primary,text]]);
  let allowedRevision=context.revision, currentBase=base, onPrimaryLock=()=>{};
  const storage=createDungeonStorage(()=>({getItem:key=>memory.get(key)??null,
    setItem:(key,value)=>{
      expect(held).toEqual([DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]);
      writes.push(key);memory.set(key,value);
    },removeItem:()=>{throw Error('choice must not remove slots');}}));
  vi.stubGlobal('navigator',{locks:{request:async (name:string,_opts:unknown,run:(lock:object)=>unknown)=>{
    if (name===DUNGEON_KEYS.primary) onPrimaryLock();
    held.push(name);
    try { return await run({name}); } finally { held.pop(); }
  }}});
  const authority=()=>localDungeonFeatAuthority(storage,scope,{
    localOnly:()=>true,option:(ctx,heroId,id,reviewed)=>
      admitClassFeatCombatOption({...scope,revision:allowedRevision},ctx,currentBase,heroId,id,reviewed),
  });
  const read=async()=>{
    const loaded=decodeLocalDungeonFeatSnapshot(memory.get(DUNGEON_KEYS.primary),scope), source=await authority().read(); assert(loaded && source);
    return {admission:{...scope,revision:allowedRevision,checkpoint:source.checkpoint},source:{...source,party:loaded.snapshot.party}};
  };
  const request={mode:scope.mode,runId:scope.runId,revision:context.revision,heroId:'ranger',earnedTier:4} as const;
  const confirm=async(candidateId:typeof pointBlank|typeof rapid|typeof rangerIds[number]|typeof MANYSHOT_CANDIDATE|typeof ENTANGLE_CANDIDATE|typeof BARKSKIN_CANDIDATE|typeof SPIKE_GROWTH_CANDIDATE, earnedTier:4|6|8=4)=>{
    const result=await commitClassFeatChoice(authority(),{...request,revision:allowedRevision,candidateId,earnedTier}); assert(result.ok);
    allowedRevision=result.revision;
    return read();
  };
  const current=selected?await confirm(selected):await read();
  return { ...current, authority, confirm, read, request, writes, memory, text,
    changeBaseOnLock:(next:typeof base)=>{onPrimaryLock=()=>{currentBase=next;};} };
}

function relocate(state:BattleState,id:number,x:number,y:number):BattleState {
  return { ...state, units:state.units.map(u=>u.id===id?{...u,cell:{x,y}}:u) };
}

it('qualifies the full Ranger L4 pair and retains the remaining L2 option without granting any yet',async()=>{
  const pending=await rangerL4Fixture(), normal=projectClassFeatBattle(pending.admission,pending.source,base); assert(normal);
  expect(normal.catalog).not.toHaveProperty('classFeatPassive');
  expect(normal.catalog.abilities['ability:rapid_shot']).toBeUndefined();
  const ledgers=decodeClassFeatSave(pending.source.featText,pending.source.context); assert(ledgers.ok);
  const offer=nextClassFeatOffer(ledgers.ledgers[1]); assert(offer);
  expect(offer.options.filter(({id})=>admitClassFeatCombatOption(pending.admission,pending.source.context,base,
    'ranger',id,pending.source.featText)==='admitted').map(({id})=>id)).toEqual([rangerIds[1],pointBlank,rapid]);

  for (const candidateId of [pointBlank,rapid]) {
    expect(admitClassFeatCombatOption(pending.admission,pending.source.context,base,'ranger',candidateId)).toBe('inactive');
    const short={...pending.source.context,mode:'short-run' as const};
    expect(admitClassFeatCombatOption(short,short,base,'ranger',candidateId,pending.source.featText)).toBe('unimplemented');
  }
  const leftover=await pending.confirm(rangerIds[1]);
  const withL2=projectClassFeatBattle(leftover.admission,leftover.source,base); assert(withL2);
  expect(withL2.party[1].learned).toEqual(['ability:basic_attack','ability:high_shot','ability:mark_target','ability:pinning_shot']);
  expect(withL2.catalog).not.toHaveProperty('classFeatPassive');
  const early=await rangerL4Fixture(undefined,rangerIds[0],{xp:180});
  expect(await commitClassFeatChoice(early.authority(),{...early.request,candidateId:pointBlank}))
    .toEqual({ok:false,reason:'noPendingPick'});
});

it('refuses unsupported prior picks, pair drift and forged or stale Ranger selection under the Dungeon writer',async()=>{
  const prior=await rangerL4Fixture(undefined,rangerIds[0],{unsupportedMage:true});
  expect(await commitClassFeatChoice(prior.authority(),{...prior.request,candidateId:pointBlank}))
    .toEqual({ok:false,reason:'optionNotActive'});
  expect(await commitClassFeatChoice(prior.authority(),{...prior.request,candidateId:rangerIds[1]}))
    .toEqual({ok:false,reason:'optionNotActive'});
  const blockedLedger=decodeClassFeatSave(prior.source.featText,prior.source.context); assert(blockedLedger.ok);
  const carried=chooseClassFeatCandidate(blockedLedger.ledgers[1],{heroId:'ranger',earnedTier:4,candidateId:rangerIds[1]});
  assert(carried.ok);
  const carriedPatch=encodeClassFeatSave([blockedLedger.ledgers[0],carried.ledger,blockedLedger.ledgers[2]],
    {...prior.source.context,revision:6}); assert(carriedPatch.ok);
  expect(await prior.authority().compareAndSwap(prior.source.checkpoint,{revision:6,featText:carriedPatch.text},
    {...prior.request,candidateId:rangerIds[1]})).toBe('failed');
  const proposed=chooseClassFeatCandidate(blockedLedger.ledgers[1],{heroId:'ranger',earnedTier:4,candidateId:pointBlank});
  assert(proposed.ok);
  const patchedPrior=encodeClassFeatSave([blockedLedger.ledgers[0],proposed.ledger,blockedLedger.ledgers[2]],
    {...prior.source.context,revision:6}); assert(patchedPrior.ok);
  // Even bypassing the advisory choice does not authorize the exact but unsupported prior ledger.
  expect(await prior.authority().compareAndSwap(prior.source.checkpoint,{revision:6,featText:patchedPrior.text},
    {...prior.request,candidateId:pointBlank})).toBe('failed');
  expect(prior.writes).toEqual([]);

  const current=await rangerL4Fixture(), shot=base.abilities[highShot.abilityId]; assert(shot?.kind==='attack');
  const wrongBow={...base,abilities:{...base.abilities,[highShot.abilityId]:{...shot,rangeMin:1}}};
  const reserved={...base,abilities:{...base.abilities,'ability:rapid_shot':{...shot,id:'ability:rapid_shot' as const}}};
  const earlier={...base,abilities:{...base.abilities}};
  delete earlier.abilities[pin.abilityId];
  for (const blocked of [wrongBow,reserved,earlier]) for (const id of [pointBlank,rapid])
    expect(admitClassFeatCombatOption(current.admission,current.source.context,blocked,'ranger',id,current.source.featText))
      .toBe('unimplemented');
  const saved=decodeClassFeatSave(current.source.featText,current.source.context); assert(saved.ok);
  const wrong=chooseClassFeatCandidate(saved.ledgers[1],{heroId:'ranger',earnedTier:4,candidateId:rapid}); assert(wrong.ok);
  const patched=encodeClassFeatSave([saved.ledgers[0],wrong.ledger,saved.ledgers[2]],{...current.source.context,revision:6});
  assert(patched.ok);
  expect(await current.authority().compareAndSwap(current.source.checkpoint,{revision:6,featText:patched.text},
    {...current.request,candidateId:pointBlank})).toBe('failed');
  expect(await commitClassFeatChoice(current.authority(),{...current.request,heroId:'fighter',candidateId:rapid})).toMatchObject({ok:false});
  expect(await commitClassFeatChoice(current.authority(),{...current.request,mode:'short-run',candidateId:rapid}))
    .toEqual({ok:false,reason:'scopeMismatch'});
  expect(await commitClassFeatChoice(current.authority(),{...current.request,candidateId:'ability:rapid_shot'}))
    .toEqual({ok:false,reason:'unknownCandidate'});
  expect(current.writes).toEqual([]);
  current.changeBaseOnLock(earlier);
  expect(await commitClassFeatChoice(current.authority(),{...current.request,candidateId:pointBlank}))
    .toEqual({ok:false,reason:'writeFailed'});
  expect(current.writes).toEqual([]);

  const chosen=await rangerL4Fixture(pointBlank);
  expect(await commitClassFeatChoice(chosen.authority(),{...chosen.request,candidateId:rapid})).toEqual({ok:false,reason:'stale'});
  expect(await commitClassFeatChoice(chosen.authority(),{...chosen.request,revision:6,candidateId:rapid})).toEqual({ok:false,reason:'noPendingPick'});
  expect(projectClassFeatBattle({...chosen.admission,revision:5},chosen.source,base)).toBeNull();
  expect(projectClassFeatBattle(chosen.admission,{...chosen.source,phase:'reward'},base)).toBeNull();
  expect(projectClassFeatBattle(chosen.admission,chosen.source,earlier)).toBeNull();
  expect(chosen.writes).toEqual([DUNGEON_KEYS.primary,DUNGEON_KEYS.backup]);
});

it('adds only the selected Ranger passive at High Shot range 2–3, with no extra RNG or action',async()=>{
  const f=await rangerL4Fixture(pointBlank), pending=await rangerL4Fixture();
  const baseMap=(base as ContentCatalog).maps[map.id];
  const raised={...base,maps:{...base.maps,[map.id]:{...baseMap,
    cells:baseMap.cells.map(cell=>({...cell,elevation:cell.x===2&&cell.y===7?1:0}))}}};
  const selected=projectClassFeatBattle(f.admission,f.source,raised);
  const neutral=projectClassFeatBattle(pending.admission,pending.source,raised); assert(selected && neutral);
  const {catalog}=selected, combat=preparedBattle(selected), baseline=preparedBattle(neutral);
  const active=combat.advance(combat.fighter,2), plain=baseline.advance(baseline.fighter,2);
  expect(selected.party[1].learned).toEqual(['ability:basic_attack','ability:high_shot','ability:mark_target']);
  expect(catalog.abilities).toEqual(neutral.catalog.abilities);
  expect(dispatch(active,{...highShot,abilityId:'ability:point_blank_shot'},catalog)).toEqual({ok:false,reason:'unknownAbility'});

  for (const distance of [2,3,4,5]) {
    const moved=relocate(active,6,2+distance,7), comparison=relocate(plain,6,2+distance,7);
    const near=distance<=3?1:0, preview=previewAbility(moved,highShot,catalog), basePreview=previewAbility(comparison,highShot,neutral.catalog);
    assert(preview.ok && 'bonus' in preview && basePreview.ok && 'bonus' in basePreview);
    expect(preview).toMatchObject({bonus:basePreview.bonus+near,damage:basePreview.damage+near,
      criticalDamage:basePreview.criticalDamage+near*2});
  }
  expect(dispatch(active,{...highShot,target:{unitId:4}},catalog)).toEqual({ok:false,reason:'outOfRange'}); // 1 tile
  expect(dispatch(relocate(active,6,8,7),highShot,catalog)).toEqual({ok:false,reason:'outOfRange'}); // 6 tiles
  expect(dispatch(active,{...highShot,target:{unitId:5}},catalog)).toEqual({ok:false,reason:'blockedLos'});
  const melee={...highShot,abilityId:'ability:basic_attack',target:{unitId:4}} as const;
  expect(previewAbility(active,melee,catalog)).toEqual(previewAbility(plain,melee,neutral.catalog));
  expect(previewAbility(combat.fighter,{...highShot,unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});

  const selectedPreview=previewAbility(active,highShot,catalog), plainPreview=previewAbility(plain,highShot,neutral.catalog);
  assert(selectedPreview.ok && 'bonus' in selectedPreview && plainPreview.ok && 'bonus' in plainPreview);
  expect(plainPreview).toMatchObject({bonus:catalog.heroes.ranger.stats.accuracy+2,damage:2+catalog.heroes.ranger.stats.power+2});
  const unissued={...catalog,classFeatBattle:{...catalog.classFeatBattle}};
  expect(contentVersion(unissued)).toBe(contentVersion(catalog));
  expect(readBattleState(active,unissued).ok).toBe(false);
  expect(previewAbility(active,highShot,unissued)).toEqual({ok:false,reason:'invalidState'});
  expect(replayCommandSequence(combat.initial,[...combat.log,highShot],unissued).ok).toBe(false);

  const markMove={...highShot,abilityId:mark.abilityId};
  const marked=dispatch(active,markMove,catalog); assert(marked.ok);
  expect(marked.state.rng).toEqual(active.rng);
  expect(marked.state.units.map(u=>u.hp)).toEqual(active.units.map(u=>u.hp));
  const markedRanger=combat.advance(marked.state,2,true);
  const preview=previewAbility(markedRanger,highShot,catalog);
  expect(preview).toMatchObject({ok:true,bonus:plainPreview.bonus+3,markBonus:2,damage:plainPreview.damage+1});
  for (const [face,result] of [[1,'miss'],[20,'critical']] as const) {
    const before={...markedRanger,rng:seededFace(face)};
    const shot=dispatch(before,highShot,catalog); assert(shot.ok);
    expect(shot.state.rng).toEqual(rollDie(before.rng,20).rng);
    expect(shot.events.find(event=>event.type==='attackRolled')).toMatchObject({natural:face,result,bonus:plainPreview.bonus+3});
    expect(shot.events).toContainEqual({type:'markConsumed',unitId:6,sourceId:2});
    expect(shot.state.units.find(unit=>unit.id===6)?.markedBy).toBeUndefined();
    if (face===20) expect(shot.events.find(event=>event.type==='damaged')).toMatchObject({damage:plainPreview.criticalDamage+2});
  }

  const frozen=preparedBattle(selected);
  const initialRanger=frozen.advance(frozen.fighter,2), firstShot=dispatch(initialRanger,highShot,catalog); assert(firstShot.ok);
  expect(replayCommandSequence(frozen.initial,[...frozen.log,highShot],catalog)).toMatchObject({ok:true,state:firstShot.state});
});

it('does not change selected Pinning Shot into an attack or a damage bonus',async()=>{
  const f=await rangerL4Fixture(pointBlank,rangerIds[1]);
  const view=projectClassFeatBattle(f.admission,f.source,base); assert(view);
  const battle=preparedBattle(view), ranger=battle.advance(battle.fighter,2);
  const cast=dispatch(ranger,pin,view.catalog); assert(cast.ok);
  expect(cast.state.rng).toEqual(ranger.rng);
  expect(cast.state.units.map(u=>u.hp)).toEqual(ranger.units.map(u=>u.hp));
  expect(cast.events).toContainEqual({type:'movementBlocked',unitId:6,sourceId:2,abilityId:pin.abilityId});
});

const rapidAttack = { ...highShot, abilityId:'ability:rapid_shot' } as const;
const rangerMove = { type:'move', unitId:2, to:{x:2,y:6} } as const;
function seededArrows(firstFace:number, secondFace:number) {
  for (let seed=0;seed<5_000;seed++) {
    const rng=seedRng(seed), first=rollDie(rng,20), second=rollDie(first.rng,20);
    if (first.value===firstFace && second.value===secondFace) return rng;
  }
  throw Error('No seed for the ordered pair');
}

it('keeps Rapid Shot scoped to the selected Ranger witness and fails closed on unissued replay catalogs',async()=>{
  const choice=await rangerL4Fixture(rapid);
  expect(choice.memory.get(DUNGEON_KEYS.backup)).toBe(choice.text);
  expect(projectClassFeatBattle(choice.admission,{...choice.source,phase:'reward'},base)).toBeNull();
  expect(projectClassFeatBattle({...choice.admission,revision:5},choice.source,base)).toBeNull();
  const view=projectClassFeatBattle(choice.admission,choice.source,base); assert(view);
  const {catalog}=view, {fighter,advance,initial,log}=preparedBattle(view), ranger=advance(fighter,2);
  expect(view.party[1].learned).toEqual(['ability:basic_attack','ability:high_shot','ability:mark_target','ability:rapid_shot']);
  expect(catalog).not.toHaveProperty('classFeatPassive');
  const unissued={...catalog,classFeatBattle:{...catalog.classFeatBattle}};
  expect(contentVersion(unissued)).toBe(contentVersion(catalog));
  expect(readBattleState(initial,unissued).ok).toBe(false);
  expect(replayCommandSequence(initial,[...log,highShot],unissued)).toMatchObject({ok:false,reason:'invalidReplay'});
  const copy={...catalog,abilities:{...catalog.abilities}};
  const accepted=dispatch(ranger,rapidAttack,catalog); assert(accepted.ok);
  expect(dispatch(ranger,rapidAttack,copy)).toEqual(accepted);
  expect(replayCommandSequence(initial,[...log,rapidAttack],catalog)).toMatchObject({ok:true,state:accepted.state});

  // A previously legal custom attack sharing the reserved name still behaves
  // as an ordinary attack; it cannot be overwritten by the synthetic grant.
  const custom={...base,abilities:{...base.abilities,[rapidAttack.abilityId]:{
    ...base.abilities[highShot.abilityId],id:rapidAttack.abilityId}}};
  expect(projectClassFeatBattle(choice.admission,choice.source,custom)).toBeNull();
  const old=preparedBattle({catalog:custom,party:view.party});
  const oldRanger=old.advance(old.fighter,2), shot=dispatch(oldRanger,rapidAttack,custom); assert(shot.ok);
  expect(shot.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
  expect(shot.state.units.find(unit=>unit.id===2)).toMatchObject({hasMoved:false,hasActed:true});
  expect(abilityPresentation(shot.events, custom).feedback[0].text).not.toContain('Arrow');
});

it('fires ordered same-target arrows with both budgets and consumes Mark on the first miss only',async()=>{
  const f=await rangerL4Fixture(rapid);
  const mapBase=(base as ContentCatalog).maps[map.id];
  const raised={...base,maps:{...base.maps,[map.id]:{...mapBase,
    cells:mapBase.cells.map(cell=>({...cell,elevation:cell.x===2&&cell.y===7?1:0}))}}};
  const view=projectClassFeatBattle(f.admission,f.source,raised); assert(view);
  const {catalog}=view, battle=preparedBattle(view), active=battle.advance(battle.fighter,2);
  const rapidPreview=previewAbility(active,rapidAttack,catalog), highPreview=previewAbility(active,highShot,catalog);
  assert(rapidPreview.ok && 'bonus' in rapidPreview && highPreview.ok && 'bonus' in highPreview);
  expect(rapidPreview).toMatchObject({bonus:highPreview.bonus-2, damage:highPreview.damage-2,
    rapidShot:{shots:2,followUpBonus:highPreview.bonus-2}});

  const moved=dispatch(active,rangerMove,catalog); assert(moved.ok);
  expect(dispatch(moved.state,rapidAttack,catalog)).toEqual({ok:false,reason:'alreadyMoved'});
  expect(dispatch(active,{...rapidAttack,target:{unitId:4}},catalog)).toEqual({ok:false,reason:'outOfRange'});
  expect(dispatch(active,{...rapidAttack,target:{unitId:5}},catalog)).toEqual({ok:false,reason:'blockedLos'});
  expect(dispatch(active,{...rapidAttack,target:{unitId:1}},catalog)).toEqual({ok:false,reason:'sameSide'});
  expect(dispatch(active,{...rapidAttack,target:{missileTargets:[6,4]}},catalog)).toEqual({ok:false,reason:'wrongTargetKind'});
  expect(dispatch(battle.fighter,{...rapidAttack,unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});

  const marked=dispatch(active,mark,catalog); assert(marked.ok);
  const markedTurn=battle.advance(marked.state,2,true), rng=seededArrows(1,20);
  const before={...markedTurn,rng}, original=structuredClone(before);
  const preview=previewAbility(before,rapidAttack,catalog);
  expect(preview).toMatchObject({ok:true,bonus:rapidPreview.bonus+2,markBonus:2,
    rapidShot:{shots:2,followUpBonus:rapidPreview.bonus}});
  expect(before).toEqual(original);
  const struck=dispatch(before,rapidAttack,catalog); assert(struck.ok);
  expect(before).toEqual(original);
  expect(struck.state.rng).toEqual(rollDie(rollDie(rng,20).rng,20).rng);
  const actorBefore=before.units.find(unit=>unit.id===2)!, actor=struck.state.units.find(unit=>unit.id===2)!;
  expect(actor).toEqual({...actorBefore,hasMoved:true,hasActed:true});
  expect(struck.state.commandCount).toBe(before.commandCount+1);
  expect(struck.events.map(event=>event.type)).toEqual(['abilityUsed','attackRolled','markConsumed','attackRolled','damaged']);
  expect(struck.events.filter(event=>event.type==='attackRolled')).toMatchObject([
    {targetId:6,natural:1,bonus:rapidPreview.bonus+2,result:'miss',
      bonusBreakdown:{modifiers:[{kind:'elevation',amount:2},{kind:'mark',amount:2},{kind:'rapidShot',amount:-2}]}},
    {targetId:6,natural:20,bonus:rapidPreview.bonus,result:'critical',bonusBreakdown:rapidPreview.bonusBreakdown},
  ]);
  expect(struck.events).toContainEqual({type:'damaged',unitId:6,damage:rapidPreview.criticalDamage,hp:1});
  const session = new BattleSession(catalog, before, before.seed);
  const selection = new BattleSelection(session);
  selection.setAction(rapidAttack.abilityId);
  selection.selectCell(before.units.find(unit => unit.id === 6)!.cell);
  expect(selection.message).toContain('Arrow 1: 80% to hit · Arrow 2: 70% to hit if the target survives');
  expect(selection.message).toContain('uses movement and action');
  expect(selection.message).toContain('Mark +2 (first roll only)');
  expect(selection.message).toContain('Rapid Shot −2');
  const confirmed = session.confirm(); assert(confirmed);
  expect(confirmed.events).toEqual(struck.events);
  expect(abilityPresentation(confirmed.events, catalog).feedback).toEqual([
    {unitId:6, kind:'result', text:'Arrow 1: Miss / 2: Critical −8'},
  ]);
  expect(struck.state.units.find(unit=>unit.id===6)?.markedBy).toBeUndefined();
  expect(dispatch(struck.state,rapidAttack,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  expect(dispatch(struck.state,rangerMove,catalog)).toEqual({ok:false,reason:'alreadyMoved'});
  const next=battle.advance(struck.state,2,true).units.find(unit=>unit.id===2);
  expect(next).toMatchObject({hasActed:false,hasMoved:false});
});

it('reserves both seeded rolls without redirecting or duplicating defeat, and rejects exhaustion atomically',async()=>{
  const f=await rangerL4Fixture(rapid), view=projectClassFeatBattle(f.admission,f.source,base); assert(view);
  const {catalog}=view, battle=preparedBattle(view), active=battle.advance(battle.fighter,2);
  const marked=dispatch(active,mark,catalog); assert(marked.ok);
  const markTurn=battle.advance(marked.state,2,true), rng=seededFace(20);
  const fragile={...markTurn,rng,units:markTurn.units.map(unit=>unit.id===6?{...unit,hp:1}:unit)};
  const struck=dispatch(fragile,rapidAttack,catalog); assert(struck.ok);
  expect(struck.state.rng).toEqual(rollDie(rollDie(rng,20).rng,20).rng);
  expect(struck.events.map(event=>event.type)).toEqual(['abilityUsed','attackRolled','markConsumed','damaged','defeated']);
  expect(struck.events).toContainEqual({type:'defeated',unitId:6});
  expect(struck.state.units.filter(unit=>unit.id!==6 && unit.side==='enemy'))
    .toEqual(fragile.units.filter(unit=>unit.id!==6 && unit.side==='enemy'));
  const last={...fragile,units:fragile.units.map(unit=>unit.side==='enemy' && unit.id!==6?{...unit,hp:0}:unit)};
  const win=dispatch(last,rapidAttack,catalog); assert(win.ok);
  expect(win.events.filter(event=>event.type==='battleEnded')).toEqual([{type:'battleEnded',outcome:'playerWin'}]);
  expect(win.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);

  expect(abilityPresentation(win.events, catalog).feedback).toEqual([
    {unitId:6,kind:'result',text:'Arrow 1: Critical −8'},
    {unitId:6,kind:'defeat',text:'Defeated'},
  ]);

  const cursor=RULE_BOUNDS.cursor.max-1;
  const oneLeft={cursor,words:[0,0,0,(cursor%UINT32_RANGE+RNG_WARMUP_DRAWS+1)%UINT32_RANGE] as const};
  expect(rollDie(oneLeft,20).rng.cursor).toBe(RULE_BOUNDS.cursor.max);
  const exhausted={...fragile,rng:oneLeft}, before=structuredClone(exhausted);
  expect(readBattleState(exhausted,catalog).ok).toBe(true);
  expect(dispatch(exhausted,rapidAttack,catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(exhausted).toEqual(before);
});

it('shows each Rapid Shot roll with its own damage packet', async () => {
  const fixture = await rangerL4Fixture(rapid);
  const view = projectClassFeatBattle(fixture.admission, fixture.source, base); assert(view);
  const battle = preparedBattle(view);
  const ranger = battle.advance(battle.fighter, 2);
  for (const [first, second, text] of [
    [1, 19, 'Arrow 1: Miss / 2: Hit −4'],
    [19, 18, 'Arrow 1: Hit −4 / 2: Hit −4'],
    [20, 1, 'Arrow 1: Critical −8 / 2: Miss'],
    [19, 20, 'Arrow 1: Hit −4 / 2: Critical −8'],
  ] as const) {
    const result = dispatch({...ranger, rng:seededArrows(first, second)}, rapidAttack, view.catalog);
    assert(result.ok);
    const feedback = abilityPresentation(result.events, view.catalog).feedback;
    expect(feedback.filter(item => item.kind === 'result')).toEqual([{unitId:6, kind:'result', text}]);
    const log=new BattleLog(ranger,false,displayName,eventText);
    log.append(ranger,result.events);
    expect(log.snapshot().entries.some(entry=>entry.text.includes('Cleave'))).toBe(false);
  }
});

it('allows carrying the other Ranger L4 option into L6 and applies Point Blank once to each close Rapid arrow',async()=>{
  const f=await rangerL4Fixture(undefined,rangerIds[0],{xp:840});
  const closeOnly=await f.confirm(pointBlank);
  const pd=projectClassFeatBattle(closeOnly.admission,closeOnly.source,base); assert(pd);
  expect(pd.catalog.abilities[rapidAttack.abilityId]).toBeUndefined();
  expect(await commitClassFeatChoice(f.authority(),{...f.request,revision:6,earnedTier:6,candidateId:pointBlank}))
    .toEqual({ok:false,reason:'alreadyChosen'});
  const both=await f.confirm(rapid,6);
  const view=projectClassFeatBattle(both.admission,both.source,base); assert(view);
  expect(view.party[1].learned).toEqual(['ability:basic_attack','ability:high_shot','ability:mark_target','ability:rapid_shot']);
  expect(f.writes).toEqual([DUNGEON_KEYS.primary,DUNGEON_KEYS.backup,DUNGEON_KEYS.primary,DUNGEON_KEYS.backup]);

  const noPassive=await rangerL4Fixture(rapid,rangerIds[0],{xp:840});
  const noPoint=projectClassFeatBattle(noPassive.admission,noPassive.source,base); assert(noPoint);
  const battle=preparedBattle(view), ordinary=preparedBattle(noPoint);
  const active=battle.advance(battle.fighter,2), plain=ordinary.advance(ordinary.fighter,2);
  const close=previewAbility(active,rapidAttack,view.catalog), normal=previewAbility(plain,rapidAttack,noPoint.catalog);
  assert(close.ok && 'rapidShot' in close && close.rapidShot && normal.ok && 'rapidShot' in normal && normal.rapidShot);
  expect(close).toMatchObject({bonus:normal.bonus+1,damage:normal.damage+1,criticalDamage:normal.criticalDamage+2,
    rapidShot:{shots:2,followUpBonus:normal.rapidShot.followUpBonus+1}});
  expect(previewAbility(relocate(active,6,6,7),rapidAttack,view.catalog))
    .toEqual(previewAbility(relocate(plain,6,6,7),rapidAttack,noPoint.catalog));

  const marked=dispatch(active,mark,view.catalog); assert(marked.ok);
  const ready=battle.advance(marked.state,2,true);
  const before={...ready,rng:seededArrows(1,20)};
  const arrows=dispatch(before,rapidAttack,view.catalog); assert(arrows.ok);
  expect(arrows.events.filter(event=>event.type==='attackRolled')).toMatchObject([
    {targetId:6,natural:1,bonus:normal.bonus+3,result:'miss'},
    {targetId:6,natural:20,bonus:normal.rapidShot.followUpBonus+1,result:'critical'},
  ]);
  expect(arrows.events.filter(event=>event.type==='markConsumed')).toEqual([{type:'markConsumed',unitId:6,sourceId:2}]);
  expect(arrows.events).toContainEqual({type:'damaged',unitId:6,damage:normal.criticalDamage+2,hp:0});
  expect(arrows.state.rng).toEqual(rollDie(rollDie(before.rng,20).rng,20).rng);
});

it('refuses a Mage L2 write if a party starter disappears under the Dungeon locks',async()=>{
  const f=await rangerL4Fixture(undefined,rangerIds[0],{mageXp:60});
  const noHighShot={...base,abilities:{...base.abilities}};
  delete noHighShot.abilities[highShot.abilityId];
  expect(projectClassFeatBattle(f.admission,f.source,noHighShot)).toBeNull();
  for (const id of [frostCandidate,shieldCandidate]) {
    expect(admitClassFeatCombatOption(f.admission,f.source.context,base,'mage',id,f.source.featText)).toBe('admitted');
    expect(admitClassFeatCombatOption(f.admission,f.source.context,noHighShot,'mage',id,f.source.featText)).toBe('inactive');
  }
  f.changeBaseOnLock(noHighShot);
  expect(await commitClassFeatChoice(f.authority(),{...f.request,heroId:'mage',earnedTier:2,candidateId:shieldCandidate}))
    .toEqual({ok:false,reason:'writeFailed'});
  expect(f.writes).toEqual([]);
  expect(f.memory.get(DUNGEON_KEYS.primary)).toBe(f.text);
});

it('admits only the complete Mage L4 offer and rechecks both reserved IDs and the entire prior roster under lock',async()=>{
  const pending=await rangerL4Fixture(undefined,rangerIds[0],{mageXp:360,magePrior:frostCandidate});
  const {admission,source}=pending;
  const admit=(candidateId:string,current=base)=>admitClassFeatCombatOption(admission,source.context,current,'mage',candidateId,source.featText);
  const offer=decodeClassFeatSave(source.featText,source.context);assert(offer.ok);
  expect(nextClassFeatOffer(offer.ledgers[2])?.options.map(({id})=>id)).toEqual([shieldCandidate,SCORCHING_RAY_CANDIDATE,FALSE_LIFE_CANDIDATE]);
  const choices=[SCORCHING_RAY_CANDIDATE,FALSE_LIFE_CANDIDATE,shieldCandidate] as const;
  for (const id of choices) expect(admit(id)).toBe('admitted');
  const foreign={...source.context,mode:'short-run' as const};
  expect(admitClassFeatCombatOption({...admission,mode:'short-run'},foreign,base,'mage',FALSE_LIFE_CANDIDATE,source.featText)).toBe('unimplemented');
  const earlier=await rangerL4Fixture(undefined,rangerIds[0],{mageXp:180,magePrior:frostCandidate});
  expect(admitClassFeatCombatOption(earlier.admission,earlier.source.context,base,'mage',FALSE_LIFE_CANDIDATE,earlier.source.featText)).toBe('inactive');
  const noHighShot={...base,abilities:{...base.abilities}};
  delete noHighShot.abilities[highShot.abilityId];
  const noFrost={...base,abilities:{...base.abilities}};
  delete noFrost.abilities['ability:frost_snare'];
  for (const blocked of [noHighShot,noFrost,...[SCORCHING_RAY,FALSE_LIFE].map(profile=>
    ({...base,abilities:{...base.abilities,[profile.id]:profile}}))]) {
    // Use separate writers: the first lock attrition changes this fixture's live base.
    const f=await rangerL4Fixture(undefined,rangerIds[0],{mageXp:360,magePrior:frostCandidate});
    for (const id of choices)
      expect(admitClassFeatCombatOption(f.admission,f.source.context,blocked,'mage',id,f.source.featText)).not.toBe('admitted');
    const bytes=new Map(f.memory);
    f.changeBaseOnLock(blocked);
    expect(await commitClassFeatChoice(f.authority(),{...f.request,heroId:'mage',candidateId:FALSE_LIFE_CANDIDATE}))
      .toEqual({ok:false,reason:'writeFailed'});
    expect(f.writes).toEqual([]);
    expect(f.memory).toEqual(bytes);
  }
  const carry=await rangerL4Fixture(undefined,rangerIds[0],{mageXp:840,magePrior:frostCandidate});
  expect(await commitClassFeatChoice(carry.authority(),{...carry.request,heroId:'mage',candidateId:shieldCandidate})).toEqual({ok:true,revision:6});
  const reread=await carry.read();
  const renewed={...reread.admission,revision:reread.source.context.revision};
  const carried=projectClassFeatBattle(renewed,reread.source,base);assert(carried);
  expect(carried.party[2].learned).toEqual(['ability:basic_attack','ability:frost_snare','ability:magic_missile','ability:shield']);
  for (const id of [SCORCHING_RAY_CANDIDATE,FALSE_LIFE_CANDIDATE])
    expect(admitClassFeatCombatOption(renewed,reread.source.context,base,'mage',id,reread.source.featText)).toBe('admitted');

  const mixed=await rangerL4Fixture(undefined,rangerIds[0],{mageXp:360,magePrior:shieldCandidate,l4Prior:pointBlank});
  expect(await commitClassFeatChoice(mixed.authority(),{...mixed.request,heroId:'mage',candidateId:SCORCHING_RAY_CANDIDATE})).toEqual({ok:true,revision:6});
  const both=await mixed.read();
  const composed=projectClassFeatBattle({...both.admission,revision:both.source.context.revision},both.source,base);assert(composed);
  expect(scopedScorchingRayProfile(composed.catalog)).toBe(SCORCHING_RAY);
  expect(ownsScopedPointBlankShot(composed.catalog)).toBe(true);

});


const fighterL6Ids=[CLEAVE_CANDIDATE,DRIVING_BASH_CANDIDATE] as const;
const bash={type:'useAbility',unitId:1,abilityId:DRIVING_BASH.id,target:{unitId:4}} as const;
const melee={...bash,abilityId:'ability:basic_attack'} as const;

function cleaveAndBashCatalog(): ContentCatalog {
  return {...base,maps:{...base.maps,[map.id]:{...map, cells:map.cells.map(cell=>({...cell,elevation:0,terrainId:'grass' as const})),
    spawns:[
      {id:1,side:'heroes',unitId:'fighter',x:3,y:3},
      {id:2,side:'heroes',unitId:'ranger',x:5,y:4},
      {id:3,side:'heroes',unitId:'mage',x:1,y:4},
      {id:4,side:'enemies',unitId:'goblin_grunt',x:3,y:4},
      {id:5,side:'enemies',unitId:'goblin_grunt',x:4,y:3},
    ],
  }},enemies:{...base.enemies,goblin_grunt:{...base.enemies.goblin_grunt,
    stats:{...base.enemies.goblin_grunt.stats,maxHp:1}}}};
}

it.each(fighterL6Ids)('qualifies, persists and reloads only %s, then replays its deterministic effect',async candidateId=>{
  const fixture=await fighterL4Fixture({xp:840,l4Prior:powerId});
  const before=await fixture.read();
  const base=cleaveAndBashCatalog(), loadout={ownership:emptyItemOwnership(),items:runContext.items};
  const unpicked=projectClassFeatBattle(before.admission,before.source,base,loadout); assert(unpicked);
  expect(ownsCleaveCatalog(unpicked.catalog)).toBe(false);
  expect(unpicked.catalog.abilities[DRIVING_BASH.id]).toBeUndefined();
  const offer=nextClassFeatOffer(fixture.ledgers[0]); assert(offer);
  expect(offer.earnedTier).toBe(6);
  expect(offer.options.filter(({id})=>admitClassFeatCombatOption(before.admission,before.source.context,base,
    'fighter',id,before.source.featText)==='admitted').map(({id})=>id)).toEqual([ids[1],defenseId,...fighterL6Ids]);

  const {admission,source}=await fixture.confirm(candidateId,6);
  const reloaded=decodeClassFeatSave(source.featText,source.context); assert(reloaded.ok);
  expect(reloaded.ledgers[0].picks).toEqual([...fixture.ledgers[0].picks,{earnedTier:6,candidateId}]);
  expect(fixture.writes).toEqual([DUNGEON_KEYS.primary,DUNGEON_KEYS.backup]);
  expect(fixture.memory.get(DUNGEON_KEYS.backup)).toBe(fixture.text);
  expect(projectClassFeatBattle(before.admission,source,base,loadout)).toBeNull();
  expect(projectClassFeatBattle(admission,{...source,hasActiveBattle:true},base,loadout)).toBeNull();
  expect(projectClassFeatBattle(admission,{...source,phase:'reward'},base,loadout)).toBeNull();

  const chosen=projectClassFeatBattle(admission,source,base,loadout); assert(chosen);
  const isCleave=candidateId===CLEAVE_CANDIDATE, {catalog}=chosen;
  expect(chosen.party[0].learned).toEqual(isCleave?unpicked.party[0].learned:
    ['ability:basic_attack','ability:driving_bash','ability:guarded_strike','ability:power_attack','ability:second_wind']);
  expect(ownsCleaveCatalog(catalog)).toBe(isCleave);
  expect(scopedDrivingBashProfile(catalog)).toBe(isCleave?null:DRIVING_BASH);
  expect(catalog.abilities[DRIVING_BASH.id]).toBe(isCleave?undefined:DRIVING_BASH);
  expect(Object.isFrozen(catalog.heroes.fighter.stats)).toBe(true);
  expect(Object.isFrozen(base.heroes.fighter.stats)).toBe(false);

  // A new seeded fight on ordinary geometry, using only legal commands.
  let accepted: ReturnType<typeof dispatch> | null=null;
  for (let seed=1;seed<=5_000;seed++) {
    const created=createBattle(map.id,seed,catalog); assert(created.ok);
    const initial=created.state, commands:Command[]=[];
    const first=rollDie(initial.rng,20), second=rollDie(first.rng,20);
    if (isCleave ? first.value!==20 || second.value!==20 : first.value!==20 || second.value!==1) continue;
    let start=initial;
    while (start.initiative[start.activeIndex]!==1) {
      const command=wait(start.initiative[start.activeIndex]), stepped=dispatch(start,command,catalog); assert(stepped.ok);
      commands.push(command); start=stepped.state;
    }
    const action=isCleave?melee:bash;
    expect(previewAbility(start,guarded,catalog).ok).toBe(true);
    if (isCleave) expect(dispatch(start,bash,catalog)).toEqual({ok:false,reason:'unknownAbility'});
    else {
      const ordinary=dispatch(start,melee,catalog); assert(ordinary.ok);
      expect(ordinary.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
    }
    accepted=dispatch(start,action,catalog); assert(accepted.ok);
    expect(accepted.state.rng).toEqual(second.rng);
    if (isCleave) expect(accepted.events.filter(event=>event.type==='defeated')).toEqual([
      {type:'defeated',unitId:4},{type:'defeated',unitId:5}]);
    else {
      expect(accepted.events).toContainEqual({type:'pushed',unitId:4,path:[{x:3,y:4},{x:3,y:5}]});
      expect(accepted.state.units.map(unit=>unit.hp)).toEqual(start.units.map(unit=>unit.hp));
    }
    expect(replayCommandSequence(initial,[...commands,action],catalog)).toMatchObject({ok:true,state:accepted.state});
    const unissued={...catalog};
    expect(contentVersion(unissued)).toEqual(contentVersion(catalog));
    expect(replayCommandSequence(initial,[...commands,action],unissued).ok).toBe(false);
    break;
  }
  expect(accepted?.ok).toBe(true);
  expect(await commitClassFeatChoice(fixture.authority(),{...fixture.request,earnedTier:6,candidateId})).toEqual({ok:false,reason:'stale'});
  expect(await commitClassFeatChoice(fixture.authority(),{...fixture.request,revision:6,earnedTier:6,
    candidateId:isCleave?DRIVING_BASH_CANDIDATE:CLEAVE_CANDIDATE})).toEqual({ok:false,reason:'noPendingPick'});
});

it('will not write a half-qualified L6 pair, unsupported prior roster, or a premature or forged selection',async()=>{
  const f=await fighterL4Fixture({xp:840,l4Prior:powerId}), {admission,source}=await f.read();
  const request={...f.request,earnedTier:6,candidateId:CLEAVE_CANDIDATE} as const;
  const occupied={...base,abilities:{...base.abilities,[DRIVING_BASH.id]:DRIVING_BASH}};
  const wrongStarter={...base,abilities:{...base.abilities,
    [guarded.abilityId]:{...base.abilities[guarded.abilityId],rangeMax:2}}};
  for (const blocked of [occupied,wrongStarter]) for (const id of [...fighterL6Ids,ids[1],defenseId])
    expect(admitClassFeatCombatOption(admission,source.context,blocked,'fighter',id,source.featText)).toBe('unimplemented');
  for (const candidateId of fighterL6Ids) {
    const short={...source.context,mode:'short-run' as const};
    expect(admitClassFeatCombatOption(short,short,base,'fighter',candidateId,source.featText)).toBe('unimplemented');
    expect(admitClassFeatCombatOption(admission,source.context,base,'fighter',candidateId)).toBe('inactive');
    expect(admitClassFeatCombatOption({...admission,runId:'other'},source.context,base,'fighter',candidateId,source.featText)).toBe('inactive');
  }
  const other=chooseClassFeatCandidate(f.ledgers[0],{heroId:'fighter',earnedTier:6,candidateId:DRIVING_BASH_CANDIDATE}); assert(other.ok);
  const patch=encodeClassFeatSave([other.ledger,...f.ledgers.slice(1)],{...source.context,revision:6}); assert(patch.ok);
  expect(await f.authority().compareAndSwap(source.checkpoint,{revision:6,featText:patch.text},request)).toBe('failed');
  expect(await commitClassFeatChoice(f.authority(),{...request,candidateId:DRIVING_BASH.id})).toEqual({ok:false,reason:'unknownCandidate'});
  f.changeBaseOnLock(occupied);
  expect(await commitClassFeatChoice(f.authority(),request)).toEqual({ok:false,reason:'writeFailed'});
  expect(f.writes).toEqual([]);

  const prior=await fighterL4Fixture({xp:840,l4Prior:powerId,unsupportedMage:true});
  for (const id of [...fighterL6Ids,ids[1],defenseId]) expect(await commitClassFeatChoice(prior.authority(),{...request,candidateId:id}))
    .toEqual({ok:false,reason:'optionNotActive'});
  expect(prior.writes).toEqual([]);

  const future=await fighterL4Fixture({xp:CLASS_FEAT_XP_THRESHOLDS[9],l4Prior:powerId,l6Prior:CLEAVE_CANDIDATE});
  const picked=await future.confirm(DRIVING_BASH_CANDIDATE,8);
  const ledgers=decodeClassFeatSave(picked.source.featText,picked.source.context); assert(ledgers.ok);
  const futureSlot=chooseClassFeatCandidate(ledgers.ledgers[0],
    {heroId:'fighter',earnedTier:10,candidateId:'class-feat:fighter:improved-critical'}); assert(futureSlot.ok);
  const unqualified=encodeClassFeatSave([futureSlot.ledger,...ledgers.ledgers.slice(1)],picked.source.context); assert(unqualified.ok);
  expect(projectClassFeatBattle(picked.admission,{...picked.source,featText:unqualified.text},base)).toBeNull();
  expect(admitClassFeatCombatOption(picked.admission,picked.source.context,base,'fighter',ids[1],picked.source.featText)).toBe('inactive');

  const carried=await fighterL4Fixture({xp:840,l4Prior:powerId});
  const olderPick=await carried.confirm(ids[1],6);
  const carries=projectClassFeatBattle(olderPick.admission,olderPick.source,base); assert(carries);
  expect(carries.party[0].learned).toContain(taunt.abilityId);
  expect(ownsCleaveCatalog(carries.catalog)).toBe(false);
  expect(carries.catalog.abilities[DRIVING_BASH.id]).toBeUndefined();

  const older=await fighterL4Fixture({xp:840});
  expect(await commitClassFeatChoice(older.authority(),request)).toEqual({ok:false,reason:'wrongTier'});
  const early=await fighterL4Fixture({xp:839,l4Prior:powerId});
  expect(await commitClassFeatChoice(early.authority(),request)).toEqual({ok:false,reason:'noPendingPick'});
});

it('requires the whole preceding roster and both reserved Fighter L8 options at confirm and under lock',async()=>{
  const setup={xp:fighterL8Xp,l4Prior:powerId,l6Prior:CLEAVE_CANDIDATE} as const;
  const f=await fighterL4Fixture(setup), {admission,source}=await f.read();
  const request={...f.request,earnedTier:8,candidateId:TRIPPING_STRIKE_CANDIDATE} as const;
  const choices=[...fighterL8Ids,ids[1],defenseId,DRIVING_BASH_CANDIDATE];
  for (const candidate of choices)
    expect(admitClassFeatCombatOption(admission,source.context,base,'fighter',candidate,source.featText)).toBe('admitted');
  for (const candidate of fighterL8Ids) {
    const short={...source.context,mode:'short-run' as const};
    expect(admitClassFeatCombatOption(short,short,base,'fighter',candidate,source.featText)).toBe('unimplemented');
    expect(admitClassFeatCombatOption(admission,source.context,base,'fighter',candidate)).toBe('inactive');
  }
  const pending=projectClassFeatBattle(admission,source,base); assert(pending);
  expect(ownsWeaponSpecializationCatalog(pending.catalog)).toBe(false);
  expect(scopedTrippingStrikeProfile(pending.catalog)).toBeNull();
  expect(pending.party[0].learned).toContain(power.abilityId);
  const other=chooseClassFeatCandidate(f.ledgers[0],{heroId:'fighter',earnedTier:8,candidateId:WEAPON_SPECIALIZATION.id}); assert(other.ok);
  const patch=encodeClassFeatSave([other.ledger,...f.ledgers.slice(1)],{...source.context,revision:6}); assert(patch.ok);
  expect(await f.authority().compareAndSwap(source.checkpoint,{revision:6,featText:patch.text},request)).toBe('failed');
  expect(await commitClassFeatChoice(f.authority(),{...request,candidateId:TRIPPING_STRIKE.id})).toEqual({ok:false,reason:'unknownCandidate'});
  expect(await commitClassFeatChoice(f.authority(),{...request,revision:4})).toEqual({ok:false,reason:'stale'});
  expect(f.writes).toEqual([]);

  const missingAllyStarter={...base,abilities:{...base.abilities}};
  delete missingAllyStarter.abilities['ability:high_shot'];
  const boxed=[
    {...base,abilities:{...base.abilities,[TRIPPING_STRIKE.id]:TRIPPING_STRIKE}},
    {...base,classFeatWeaponSpecialization:WEAPON_SPECIALIZATION},
    {...base,abilities:{...base.abilities,'ability:weapon_specialization':{...base.abilities[basic.abilityId],id:'ability:weapon_specialization' as const}}},
    {...base,abilities:{...base.abilities,[DRIVING_BASH.id]:DRIVING_BASH}},
    missingAllyStarter,
  ];
  for(const blocked of boxed) {
    const locked=await fighterL4Fixture(setup), initial=await locked.read();
    for(const candidate of choices)
      expect(admitClassFeatCombatOption(initial.admission,initial.source.context,blocked,'fighter',candidate,initial.source.featText))
        .not.toBe('admitted');
    locked.changeBaseOnLock(blocked);
    expect(await commitClassFeatChoice(locked.authority(),{...request,candidateId:defenseId})).toEqual({ok:false,reason:'writeFailed'});
    expect(locked.writes).toEqual([]);
    expect(locked.memory.get(DUNGEON_KEYS.primary)).toBe(locked.text);
  }

  const unsupported=await fighterL4Fixture({...setup,unsupportedMage:true});
  expect(await commitClassFeatChoice(unsupported.authority(),request)).toEqual({ok:false,reason:'optionNotActive'});
  const younger=await fighterL4Fixture({...setup,xp:fighterL8Xp-1});
  expect(await commitClassFeatChoice(younger.authority(),request)).toEqual({ok:false,reason:'noPendingPick'});
  const earlier=await fighterL4Fixture({...setup,l6Prior:undefined});
  expect(await commitClassFeatChoice(earlier.authority(),request)).toEqual({ok:false,reason:'wrongTier'});
  for(const bad of [unsupported,younger,earlier]) expect(bad.writes).toEqual([]);
});

it('allows a prior L6 option to spend the qualified Fighter L8 slot without either new effect',async()=>{
  const f=await fighterL4Fixture({xp:fighterL8Xp,l4Prior:powerId,l6Prior:CLEAVE_CANDIDATE});
  const chosen=await f.confirm(DRIVING_BASH_CANDIDATE,8);
  const view=projectClassFeatBattle(chosen.admission,chosen.source,base); assert(view);
  expect(ownsWeaponSpecializationCatalog(view.catalog)).toBe(false);
  expect(scopedTrippingStrikeProfile(view.catalog)).toBeNull();
  expect(ownsCleaveCatalog(view.catalog)).toBe(true);
  expect(scopedDrivingBashProfile(view.catalog)).toBe(DRIVING_BASH);
  expect(f.writes).toEqual([DUNGEON_KEYS.primary,DUNGEON_KEYS.backup]);
  expect(f.memory.get(DUNGEON_KEYS.backup)).toBe(f.text);
  const saved=decodeClassFeatSave(chosen.source.featText,chosen.source.context); assert(saved.ok);
  expect(saved.ledgers[0].picks.at(-1)).toEqual({earnedTier:8,candidateId:DRIVING_BASH_CANDIDATE});
  expect(await commitClassFeatChoice(f.authority(),{...f.request,revision:6,earnedTier:8,candidateId:TRIPPING_STRIKE_CANDIDATE}))
    .toEqual({ok:false,reason:'noPendingPick'});
});

it('requires a complete Ranger L6 pair and prior roster again under the Dungeon writer lock',async()=>{
  const choices=[MANYSHOT_CANDIDATE,ENTANGLE_CANDIDATE] as const;
  const f=await rangerL4Fixture(undefined,rangerIds[0],{xp:840,l4Prior:pointBlank});
  const request={...f.request,earnedTier:6,candidateId:MANYSHOT_CANDIDATE} as const;
  const {admission,source}=f;
  const read=decodeClassFeatSave(source.featText,source.context);assert(read.ok);
  const offer=nextClassFeatOffer(read.ledgers[1]);assert(offer && offer.earnedTier===6);
  const options=[rangerIds[1],rapid,...choices];
  expect(offer.options.map(option=>option.id)).toEqual(options);
  for(const id of options)
    expect(admitClassFeatCombatOption(admission,source.context,base,'ranger',id,source.featText)).toBe('admitted');
  for(const id of choices) {
    const short={...source.context,mode:'short-run' as const};
    expect(admitClassFeatCombatOption(short,short,base,'ranger',id,source.featText)).toBe('unimplemented');
    expect(admitClassFeatCombatOption({...admission,runId:'foreign'},source.context,base,'ranger',id,source.featText)).toBe('inactive');
    expect(admitClassFeatCombatOption(admission,source.context,base,'ranger',id)).toBe('inactive');
  }
  for (const profile of [MANYSHOT,ENTANGLE]) {
    const occupied={...base,abilities:{...base.abilities,[profile.id]:profile}};
    for(const id of options)
      expect(admitClassFeatCombatOption(admission,source.context,occupied,'ranger',id,source.featText)).toBe('unimplemented');
  }
  const other=chooseClassFeatCandidate(read.ledgers[1],{heroId:'ranger',earnedTier:6,candidateId:ENTANGLE_CANDIDATE});assert(other.ok);
  const patch=encodeClassFeatSave([read.ledgers[0],other.ledger,read.ledgers[2]],{...source.context,revision:6});assert(patch.ok);
  expect(await f.authority().compareAndSwap(source.checkpoint,{revision:6,featText:patch.text},request)).toBe('failed');
  f.changeBaseOnLock({...base,abilities:{...base.abilities,[ENTANGLE.id]:ENTANGLE}});
  expect(await commitClassFeatChoice(f.authority(),request)).toEqual({ok:false,reason:'writeFailed'});
  expect(f.writes).toEqual([]);

  const unsupported=await rangerL4Fixture(undefined,rangerIds[0],{xp:840,l4Prior:pointBlank,unsupportedMage:true});
  for (const id of options) expect(await commitClassFeatChoice(unsupported.authority(),{...request,candidateId:id}))
    .toEqual({ok:false,reason:'optionNotActive'});
  expect(unsupported.writes).toEqual([]);
  const tooEarly=await rangerL4Fixture(undefined,rangerIds[0],{xp:839,l4Prior:pointBlank});
  expect(await commitClassFeatChoice(tooEarly.authority(),request)).toEqual({ok:false,reason:'noPendingPick'});
  const olderSlot=await rangerL4Fixture(undefined,rangerIds[0],{xp:840});
  expect(await commitClassFeatChoice(olderSlot.authority(),{...request,earnedTier:4})).toEqual({ok:false,reason:'futureCandidate'});
});

it('can carry an earlier Ranger option into L6 without granting a new action free',async()=>{
  const f=await rangerL4Fixture(undefined,rangerIds[0],{xp:840,l4Prior:pointBlank});
  const selected=await f.confirm(rangerIds[1],6), view=projectClassFeatBattle(selected.admission,selected.source,base);assert(view);
  expect(view.party[1].learned).toEqual(['ability:basic_attack','ability:high_shot','ability:mark_target','ability:pinning_shot']);
  for(const profile of [MANYSHOT,ENTANGLE]) expect(view.catalog.abilities[profile.id]).toBeUndefined();
  expect(await commitClassFeatChoice(f.authority(),{...f.request,earnedTier:6,candidateId:MANYSHOT_CANDIDATE}))
    .toEqual({ok:false,reason:'stale'});
  expect(await commitClassFeatChoice(f.authority(),{...f.request,revision:6,earnedTier:6,candidateId:ENTANGLE_CANDIDATE}))
    .toEqual({ok:false,reason:'noPendingPick'});

});

it('does not spend or reload a carried Ranger L2 choice in an unqualified L4 slot',async()=>{
  const f=await rangerL4Fixture(), carry={...f.request,candidateId:rangerIds[1]};
  const blocked={...base,abilities:{...base.abilities,'ability:rapid_shot':{...base.abilities[highShot.abilityId],id:'ability:rapid_shot' as const}}};
  const chosen=await f.confirm(rangerIds[1]);
  expect(projectClassFeatBattle(chosen.admission,chosen.source,base)).not.toBeNull();
  expect(projectClassFeatBattle(chosen.admission,chosen.source,blocked)===null).toBe(true);

  const pending=await rangerL4Fixture();
  pending.changeBaseOnLock(blocked);
  expect(await commitClassFeatChoice(pending.authority(),carry)).toEqual({ok:false,reason:'writeFailed'});
  expect(pending.writes).toEqual([]);
});

it.each([4,6] as const)('refuses a carried Fighter L2 pick when its earned L%s pair drifts',async tier=>{
  const f=await fighterL4Fixture(tier===6?{xp:840,l4Prior:powerId}:{});
  const id=tier===6?DRIVING_BASH.id:TOTAL_DEFENSE.id;
  const blocked={...base,abilities:{...base.abilities,[id]:tier===6?DRIVING_BASH:TOTAL_DEFENSE}};
  const read=await f.confirm(ids[1],tier);
  expect(projectClassFeatBattle(read.admission,read.source,base)!==null).toBe(true);
  expect(projectClassFeatBattle(read.admission,read.source,blocked)===null).toBe(true);
  const pending=await fighterL4Fixture(tier===6?{xp:840,l4Prior:powerId}:{});
  pending.changeBaseOnLock(blocked);
  expect(await commitClassFeatChoice(pending.authority(),{...pending.request,earnedTier:tier,candidateId:ids[1]}))
    .toEqual({ok:false,reason:'writeFailed'});
  expect(pending.writes).toEqual([]);
});

it('requires both Ranger L8 profiles and the whole preceding roster at confirm and again under the writer locks',async()=>{
  const prior={xp:1320,l4Prior:pointBlank,l6Prior:MANYSHOT_CANDIDATE} as const;
  const f=await rangerL4Fixture(undefined,rangerIds[0],prior);
  const {admission,source}=f;
  const read=decodeClassFeatSave(source.featText,source.context);assert(read.ok);
  const offer=nextClassFeatOffer(read.ledgers[1]);assert(offer && offer.earnedTier===8);
  const ids=[rangerIds[1],rapid,ENTANGLE_CANDIDATE,BARKSKIN_CANDIDATE,SPIKE_GROWTH_CANDIDATE];
  expect(offer.options.map(o=>o.id)).toEqual(ids);
  for(const id of ids) expect(admitClassFeatCombatOption(admission,source.context,base,'ranger',id,source.featText)).toBe('admitted');
  for(const id of [BARKSKIN_CANDIDATE,SPIKE_GROWTH_CANDIDATE]){
    const short={...source.context,mode:'short-run' as const};
    expect(admitClassFeatCombatOption(short,short,base,'ranger',id,source.featText)).toBe('unimplemented');
    expect(admitClassFeatCombatOption(admission,source.context,base,'ranger',id)).toBe('inactive');
    expect(admitClassFeatCombatOption({...admission,revision:4},source.context,base,'ranger',id,source.featText)).toBe('inactive');
  }
  for(const blocked of [BARKSKIN,SPIKE_GROWTH]){
    const occupied={...base,abilities:{...base.abilities,[blocked.id]:blocked}};
    for(const id of ids) expect(admitClassFeatCombatOption(admission,source.context,occupied,'ranger',id,source.featText)).toBe('unimplemented');
  }
  const task={...f.request,earnedTier:8,candidateId:BARKSKIN_CANDIDATE} as const;
  // The non-chosen peer becoming unavailable after review also blocks this write.
  f.changeBaseOnLock({...base,abilities:{...base.abilities,[SPIKE_GROWTH.id]:SPIKE_GROWTH}});
  expect(await commitClassFeatChoice(f.authority(),task)).toEqual({ok:false,reason:'writeFailed'});
  expect(f.writes).toEqual([]);
  const unsupported=await rangerL4Fixture(undefined,rangerIds[0],{...prior,unsupportedMage:true});
  expect(await commitClassFeatChoice(unsupported.authority(),task)).toEqual({ok:false,reason:'optionNotActive'});
  expect(unsupported.writes).toEqual([]);
  const young=await rangerL4Fixture(undefined,rangerIds[0],{...prior,xp:1319});
  expect(await commitClassFeatChoice(young.authority(),task)).toEqual({ok:false,reason:'noPendingPick'});
  expect(young.writes).toEqual([]);
});

it('carries Entangle into a qualified Ranger L8 earned slot without granting either new ability',async()=>{
  const f=await rangerL4Fixture(undefined,rangerIds[0],{xp:1320,l4Prior:pointBlank,l6Prior:MANYSHOT_CANDIDATE});
  const picked=await f.confirm(ENTANGLE_CANDIDATE,8);
  const view=projectClassFeatBattle(picked.admission,picked.source,base);assert(view);
  expect(view.party[1].learned).toEqual(['ability:basic_attack','ability:entangle','ability:high_shot','ability:manyshot','ability:mark_target']);
  expect(scopedBarkskinProfile(view.catalog)).toBeNull();
  expect(scopedSpikeGrowthProfile(view.catalog)).toBeNull();
  expect(f.writes).toEqual([DUNGEON_KEYS.primary,DUNGEON_KEYS.backup]);
  expect(f.memory.get(DUNGEON_KEYS.backup)).toBe(f.text);
  const saved=decodeClassFeatSave(picked.source.featText,picked.source.context);assert(saved.ok);
  expect(saved.ledgers[1].picks.at(-1)).toEqual({earnedTier:8,candidateId:ENTANGLE_CANDIDATE});
  expect(await commitClassFeatChoice(f.authority(),{...f.request,revision:6,earnedTier:8,candidateId:SPIKE_GROWTH_CANDIDATE}))
    .toEqual({ok:false,reason:'noPendingPick'});
  const reserved={...base,abilities:{...base.abilities,[SPIKE_GROWTH.id]:SPIKE_GROWTH}};
  expect(projectClassFeatBattle(picked.admission,picked.source,reserved)).toBeNull();
});

it('qualifies the whole Mage L6 pair and its carried options, rechecking both spells and the preceding roster under lock',async()=>{
  const prior={mageXp:840,magePrior:shieldCandidate,mageL4Prior:FALSE_LIFE_CANDIDATE} as const;
  const fixture=await rangerL4Fixture(undefined,rangerIds[0],prior);
  const {admission,source}=fixture;
  const options=[FIREBALL_CANDIDATE,HASTE_CANDIDATE,frostCandidate,SCORCHING_RAY_CANDIDATE];
  const avail=(id:string,current=base)=>admitClassFeatCombatOption(admission,source.context,current,'mage',id,source.featText);
  for(const id of options) expect(avail(id)).toBe('admitted');
  const young=await rangerL4Fixture(undefined,rangerIds[0],{...prior,mageXp:839});
  expect(admitClassFeatCombatOption(young.admission,young.source.context,base,'mage',HASTE_CANDIDATE,young.source.featText)).toBe('inactive');
  const wrongMode={...source.context,mode:'short-run' as const};
  expect(admitClassFeatCombatOption(wrongMode,wrongMode,base,'mage',FIREBALL_CANDIDATE,source.featText)).toBe('unimplemented');

  const missingStarter={...base,abilities:{...base.abilities}};
  delete missingStarter.abilities['ability:high_shot'];
  const basic=base.abilities['ability:basic_attack'];
  const driftedWeapon={...base,abilities:{...base.abilities,[basic.id]:{...basic,rangeMax:2}}};
  const conflict=(profile:typeof FIREBALL|typeof HASTE)=>({...base,abilities:{...base.abilities,[profile.id]:profile}});
  for(const [candidateId,blocked] of [
    [HASTE_CANDIDATE,conflict(FIREBALL)],
    [FIREBALL_CANDIDATE,conflict(HASTE)],
    [frostCandidate,driftedWeapon],
    [SCORCHING_RAY_CANDIDATE,missingStarter],
  ] as const){
    const pending=await rangerL4Fixture(undefined,rangerIds[0],prior), saved=new Map(pending.memory);
    for(const id of options) expect(avail(id,blocked)).not.toBe('admitted');
    pending.changeBaseOnLock(blocked);
    expect(await commitClassFeatChoice(pending.authority(),{...pending.request,heroId:'mage',earnedTier:6,candidateId}))
      .toEqual({ok:false,reason:'writeFailed'});
    expect(pending.writes).toEqual([]);
    expect(pending.memory).toEqual(saved);
  }
  const writer=await rangerL4Fixture(undefined,rangerIds[0],prior);
  expect(await commitClassFeatChoice(writer.authority(),{...writer.request,heroId:'mage',earnedTier:6,candidateId:frostCandidate})).toEqual({ok:true,revision:6});
  const carried=await writer.read(), renewed={...carried.admission,revision:6};
  const projection=projectClassFeatBattle(renewed,carried.source,base);assert(projection);
  expect(projection.party[2].learned).toEqual(['ability:basic_attack',FALSE_LIFE.id,'ability:frost_snare','ability:magic_missile','ability:shield']);
  expect(projection.catalog.abilities[FIREBALL.id]).toBeUndefined();
  expect(projection.catalog.abilities[HASTE.id]).toBeUndefined();
  expect(projectClassFeatBattle(renewed,carried.source,conflict(HASTE))).toBeNull();
});
