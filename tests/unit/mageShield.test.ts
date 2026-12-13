import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticFrostSnareBattle, projectSyntheticMageShieldBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility, previewAttack, previewMagicMissile } from '../../src/domain/combat';
import { RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { combatStats } from '../../src/domain/effects';
import { emptyItemOwnership } from '../../src/domain/items';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { rollDie, seedRng } from '../../src/domain/rng';
import { decodeBattleSave, encodeBattleSave } from '../../src/domain/saveEnvelope';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { actionCommand, actionTargets, friendlyFire, isIssuedPersonalTarget, ownedAbilities } from '../../src/ui/battleActions';
import { BattleSelection, previewAction, selectableSpecials } from '../../src/ui/battleSelection';
import { targetOverlays } from '../../src/ui/targetPreview';
import { eventText, previewText, unitFeedback, unitLabel } from '../../src/ui/hud';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { runContext } from '../helpers/runItemFixtures';

const scope = { policy:CLASS_FEAT_PROGRESSION_VERSION, mode:'local-dungeon', runId:'synthetic-mage-shield', revision:4 } as const;
const mapId = 'map:forest_ruins';
const original=runContext.catalog, map=original.maps[mapId];
const missileId='ability:magic_missile';
const originalMissile=original.abilities[missileId];
assert(originalMissile.kind==='magicMissile');
const enemy='goblin_grunt';
// Fixture-only enemy caster to test the actual incoming-hit boundary. Never
// publish it as Dungeon content or an enemy skill grant in live/default rules.
const base = { ...original, heroes:{...original.heroes, fighter:{...original.heroes.fighter,stats:{...original.heroes.fighter.stats,accuracy:20}}},
  enemies:{...original.enemies,[enemy]:{...original.enemies[enemy],stats:{...original.enemies[enemy].stats,maxHp:1,accuracy:20}}},
  abilities:{...original.abilities,[missileId]:{...originalMissile,owners:['mage',enemy]}},
  maps:{ ...original.maps,[mapId]:{...map,
    cells:map.cells.map(cell=>({...cell,terrainId:'grass',elevation:0})),
    spawns:[
      {id:1,side:'heroes',unitId:'fighter',x:2,y:4},
      {id:2,side:'heroes',unitId:'ranger',x:3,y:2},
      {id:3,side:'heroes',unitId:'mage',x:2,y:2},
      {id:4,side:'enemies',unitId:enemy,x:2,y:3},
    ],
  }},
} as const satisfies ContentCatalog;

function witness(picked = true, mageHp?: number) {
  // Caster level five exercises three assignments; selection still spends L2.
  const party=HERO_IDS.map(heroId=>({heroId,xp:600,hp:heroId==='mage'&&mageHp!==undefined?mageHp:original.heroes[heroId].stats.maxHp}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const encoded=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,
    picks:heroId==='mage'&&picked?[{earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE}]:[],
  })),context);
  assert(encoded.ok);
  const source={checkpoint:'synthetic-shield-checkpoint',context,phase:'ready',hasActiveBattle:false,featText:encoded.text,party} as const;
  return {source,admission:{...scope,checkpoint:source.checkpoint}};
}

const shield={type:'useAbility',unitId:3,abilityId:MAGE_SHIELD.id,target:{unitId:3}} as const;
const melee={type:'useAbility',unitId:4,abilityId:'ability:basic_attack',target:{unitId:3}} as const;
const missile=(...missileTargets:number[])=>({type:'useAbility',unitId:4,abilityId:missileId,target:{missileTargets}} as const);
const mage=(state:BattleState)=>state.units.find(unit=>unit.id===3)!;

function accepted(state:BattleState,command:Command,catalog:ContentCatalog,log:Command[] = []) {
  const result=dispatch(state,command,catalog);
  assert(result.ok,JSON.stringify(result));
  log.push(command);
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  return result;
}
function until(state:BattleState,next:number,catalog:ContentCatalog, log:Command[] = [], oneTurn=false) {
  for(let i=0;i<=state.units.length;i++) {
    const active=state.initiative[state.activeIndex];
    if (active===next && !oneTurn) return state;
    oneTurn=false;
    state=accepted(state,{type:'endTurn',unitId:active},catalog,log).state;
  }
  throw Error('Expected actor did not get another turn');
}
function prepared(seed = 19, mageHp?: number) {
  const {admission,source}=witness(true,mageHp);
  const projection=projectSyntheticMageShieldBattle(admission,source,base); assert(projection);
  const { catalog }=projection;
  const created=initializeDungeonBattle(mapId,seed,catalog,projection.party,emptyItemOwnership(),true);assert(created);
  return {created,catalog};
}

it('projects only a synthetic selected Shield, with no ordinary choice or copied catalog capability',()=>{
  const {admission,source}=witness();
  expect(admitClassFeatCombatOption(admission,source.context,base,'mage',MAGE_SHIELD_CANDIDATE,source.featText)).toBe('unimplemented');
  expect(admitClassFeatCombatOption(admission,source.context,base,'mage','class-feat:mage:frost-snare',source.featText)).toBe('unimplemented');
  expect(projectClassFeatBattle(admission,source,base)).toBeNull();
  expect(projectSyntheticFrostSnareBattle(admission,source,base)).toBeNull();
  for (const ref of [null,{...admission,revision:3},{...admission,runId:'other'},{...admission,checkpoint:'other'}])
    expect(projectSyntheticMageShieldBattle(ref,source,base)).toBeNull();
  const unpicked=witness(false);
  expect(projectSyntheticMageShieldBattle(unpicked.admission,unpicked.source,base)).toBeNull();
  expect(projectSyntheticMageShieldBattle(admission,{...source,phase:'reward'},base)).toBeNull();
  expect(projectSyntheticMageShieldBattle(admission,{...source,hasActiveBattle:true},base)).toBeNull();
  expect(projectSyntheticMageShieldBattle(admission,source,{...base,abilities:{...base.abilities,[MAGE_SHIELD.id]:MAGE_SHIELD}})).toBeNull();

  const view=projectSyntheticMageShieldBattle(admission,source,base);assert(view);
  expect(view.party[2].learned).toEqual(['ability:basic_attack',missileId,MAGE_SHIELD.id]);
  expect(view.catalog.abilities['ability:frost_snare']).toBeUndefined();
  const {created,catalog}=prepared();
  const copy={...catalog};
  expect(contentVersion(copy)).toBe(contentVersion(catalog));
  expect(readBattleState(created,copy).ok).toBe(false);
  const legacy=projectClassFeatBattle(unpicked.admission,unpicked.source,base);assert(legacy);
  const ordinary=createBattle(mapId,19,legacy.catalog);assert(ordinary.ok);
  const start=until(ordinary.state,3,legacy.catalog);
  expect(dispatch(start,shield,legacy.catalog)).toEqual({ok:false,reason:'unknownAbility'});
  expect(readBattleState(accepted(until(created,3,catalog),shield,catalog).state,legacy.catalog).ok).toBe(false);
});

it('casts on self for one standard action, lasts through the first later Mage turn, and cannot be refreshed',()=>{
  const {created,catalog}=prepared(), history:Command[]=[];
  const before=until(created,3,catalog,history);
  const unrelated=until(created,1,catalog);
  expect(dispatch(unrelated,{...shield,unitId:1,target:{unitId:1}},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  expect(dispatch(before,{...shield,target:{unitId:2}},catalog)).toEqual({ok:false,reason:'selfTargetRequired'});
  expect(dispatch(before,{...shield,target:{cell:mage(before).cell}},catalog)).toEqual({ok:false,reason:'wrongTargetKind'});
  const preview=previewAbility(before,shield,catalog);assert(preview.ok);
  expect(preview).toMatchObject({kind:'mageShield',shieldBonus:4,turns:2});
  const cast=accepted(before,shield,catalog,history);
  const initialArmor=catalog.heroes.mage.stats.armorClass;
  expect(cast.state.rng).toEqual(before.rng);
  expect(cast.state.commandCount).toBe(before.commandCount+1);
  expect(mage(cast.state)).toMatchObject({hasActed:true,hasMoved:false,mageShield:{castRound:before.round,remaining:2}});
  expect(combatStats(mage(cast.state),catalog).armorClass).toBe(initialArmor+4);
  expect(combatStats(cast.state.units[1],catalog).armorClass).toBe(catalog.heroes.ranger.stats.armorClass);
  expect(dispatch(cast.state,shield,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  const incoming=until(cast.state,4,catalog,history);
  expect(previewAttack(incoming,melee,catalog)).toMatchObject({armorClass:initialArmor+4});
  expect(mage(incoming)).toMatchObject({hasActed:true,mageShield:{remaining:2}});
  const reopenedAction={ ...incoming, units:incoming.units.map(unit=>unit.id===3?{...unit,hasActed:false}:unit) };
  expect(readBattleState(reopenedAction,catalog).ok).toBe(false);
  const next=until(incoming,3,catalog,history);
  expect(next.round).toBe(before.round+1);
  expect(mage(next)).toMatchObject({hasActed:false,mageShield:{remaining:1}});
  expect(combatStats(mage(next),catalog).armorClass).toBe(initialArmor+4);
  expect(dispatch(next,shield,catalog)).toEqual({ok:false,reason:'useExhausted'});
  const beforeExpiry=until(next,4,catalog,history);
  expect(combatStats(mage(beforeExpiry),catalog).armorClass).toBe(initialArmor+4);
  const expired=until(beforeExpiry,3,catalog,history);
  expect(expired.round).toBe(before.round+2);
  expect(mage(expired)).toMatchObject({hasActed:false,mageShield:{remaining:0}});
  expect(combatStats(mage(expired),catalog).armorClass).toBe(initialArmor);
  expect(dispatch(expired,shield,catalog)).toEqual({ok:false,reason:'useExhausted'});
  const repeated=replayCommandSequence(created,history,catalog);
  assert(repeated.ok);
  expect(repeated.state).toEqual(expired);
  const fresh=createBattle(mapId,19,catalog);assert(fresh.ok);
  expect(mage(fresh.state)).not.toHaveProperty('mageShield');
  expect(previewAbility(until(fresh.state,3,catalog),shield,catalog).ok).toBe(true);
});

it('negates only the shielded assignments and keeps the same seeded slots for unshielded Magic Missile damage',()=>{
  const {created,catalog}=prepared(), history:Command[]=[];
  const start=until(created,3,catalog,history);
  const cast=accepted(start,shield,catalog,history).state;
  const blocked=until(cast,4,catalog,history), unblocked=until(start,4,catalog);
  const split=missile(3,2,3);
  const preview=previewMagicMissile(blocked,split,catalog);assert(preview.ok);
  expect(preview.blockedMissiles).toEqual([1,3]);
  expect(previewText(preview)).toContain('Shield blocks 2 of 3');
  const control=accepted(unblocked,split,catalog);
  const protectedResult=accepted(blocked,split,catalog,history);
  expect(protectedResult.events.filter(event=>event.type==='missileBlocked')).toEqual([
    {type:'missileBlocked',unitId:4,targetId:3,missile:1}, {type:'missileBlocked',unitId:4,targetId:3,missile:3},
  ]);
  expect(protectedResult.events.filter(event=>event.type==='missileRolled')).toEqual(
    control.events.filter(event=>event.type==='missileRolled' && event.missile===2));
  expect(protectedResult.state.rng).toEqual(control.state.rng);
  expect(protectedResult.state.units[1].hp).toBe(control.state.units[1].hp);
  expect(mage(protectedResult.state).hp).toBe(mage(blocked).hp);
  const mixedImpact=abilityPresentation(protectedResult.events,catalog), ordinary=abilityPresentation(control.events,catalog);
  const unaffected=ordinary.feedback.filter(label=>label.unitId!==3);
  expect(mixedImpact.signature).toEqual({...ordinary.signature,targetId:2});
  expect(mixedImpact.feedback).toEqual([...unaffected,{unitId:3,kind:'result',text:'Shield blocked 2 missiles'}]);
  expect(ordinary.signature?.kind).toBe('magic_missile');
  expect(ordinary.feedback.every(label=>!label.text.includes('Shield'))).toBe(true);
  const singleBlock=accepted(blocked,missile(2,2,3),catalog);
  expect(abilityPresentation(singleBlock.events,catalog).feedback.filter(label=>label.unitId===3))
    .toEqual([{unitId:3,kind:'result',text:'Shield blocked 1 missile'}]);
  const replay=replayCommandSequence(created,history,catalog);assert(replay.ok);
  expect(replay.state).toEqual(protectedResult.state);
  expect(replay.events.slice(-protectedResult.events.length)).toEqual(protectedResult.events);
  const all=accepted(blocked,missile(3,3,3),catalog);
  expect(all.events.map(event=>event.type)).toEqual(['abilityUsed','missileBlocked','missileBlocked','missileBlocked']);
  expect(abilityPresentation(all.events,catalog)).toEqual({
    signature:null,feedback:[{unitId:3,kind:'result',text:'Shield blocked 3 missiles'}],
  });
  expect(all.state.rng).toEqual(control.state.rng);
  expect(all.state.units.find(unit=>unit.id===4)?.hasActed).toBe(true);
  expect(eventText(all.events[1],(id)=>`Unit ${id}`)).toBe('Missile 1: blocked by Unit 3’s Shield');
  expect(previewMagicMissile(blocked,missile(3,3),catalog)).toEqual({ok:false,reason:'wrongMissileCount'});
  expect(previewMagicMissile(blocked,missile(3,9,3),catalog)).toEqual({ok:false,reason:'missingTarget'});
  const distant={...blocked,units:blocked.units.map(unit=>unit.id===3?{...unit,cell:{x:10,y:2}}:unit)};
  expect(previewMagicMissile(distant,missile(3,3,3),catalog)).toEqual({ok:false,reason:'outOfRange'});
  const cursor=RULE_BOUNDS.cursor.max-1;
  const exhausted={...blocked,rng:{cursor, words:[0,0,0,(cursor % UINT32_RANGE + RNG_WARMUP_DRAWS + 1) % UINT32_RANGE] as const}};
  const unchanged=structuredClone(exhausted);
  expect(previewMagicMissile(exhausted,missile(3,3,3),catalog).ok).toBe(true);
  expect(dispatch(exhausted,missile(3,3,3),catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(exhausted).toEqual(unchanged);
});

it('does not label Shield activation, targeting or an ordinary miss as an interception',()=>{
  const {created,catalog}=prepared();
  const ready=until(created,3,catalog);
  const cast=accepted(ready,shield,catalog);
  expect(abilityPresentation(cast.events,catalog)).toEqual({signature:null,feedback:[]});
  const casterTurn=until(cast.state,4,catalog);
  expect(previewMagicMissile(casterTurn,missile(3,3,3),catalog)).toMatchObject({ok:true,blockedMissiles:[1,2,3]});
  expect(abilityPresentation([],catalog)).toEqual({signature:null,feedback:[]});
  const naturalOne=Array.from({length:100},(_,i)=>seedRng(i+1)).find(rng=>rollDie(rng,20).value===1);
  assert(naturalOne);
  const missed=accepted({...casterTurn,rng:naturalOne},melee,catalog);
  const dodge=abilityPresentation(missed.events,catalog);
  expect(dodge).toEqual({signature:null,feedback:[{unitId:3,kind:'result',text:'Miss'}]});
});

it('rejects malformed status, releases protection on defeat and terminal victory, and preserves active-use replay scope',()=>{
  const {created,catalog}=prepared();
  const history:Command[]=[];
  const start=until(created,3,catalog,history);
  const active=accepted(start,shield,catalog,history).state;
  function altered(state:BattleState,mageShield:unknown,unitId=3) {
    return {...state,units:state.units.map(unit=>unit.id===unitId?{...unit,mageShield}:unit)};
  }
  for (const forged of [altered(created,{castRound:created.round,remaining:2}),
    altered(active,{castRound:active.round+1,remaining:2}),altered(active,{castRound:active.round,remaining:0}),
    altered(active,{castRound:active.round,remaining:2},2),altered(active,{castRound:active.round,remaining:3})])
    expect(readBattleState(forged,catalog).ok).toBe(false);
  // A separate canonical encounter starts with an already injured Mage;
  // Shield, the lethal attack, and cleanup still use the ordinary reducer.
  const injured=prepared(19,1);
  const injuredCast=accepted(until(injured.created,3,injured.catalog),shield,injured.catalog).state;
  const lethal=until(injuredCast,4,injured.catalog);
  const killed=accepted(lethal,melee,injured.catalog);
  expect(mage(killed.state)).toMatchObject({hp:0,mageShield:{remaining:0}});
  const defeatedSession=new BattleSession(injured.catalog,killed.state,killed.state.seed);
  expect(unitFeedback(defeatedSession,mage(defeatedSession.state)).status).toBe('Defeated');
  const attack=until(active,1,catalog);
  const won=accepted(attack,{type:'useAbility',unitId:1,abilityId:'ability:basic_attack',target:{unitId:4}},catalog);
  expect(won.state.outcome).toBe('playerWin');
  expect(mage(won.state)).not.toHaveProperty('mageShield');
  const scopedSave=encodeBattleSave(active,catalog);assert(scopedSave.ok);
  expect(decodeBattleSave(scopedSave.text,catalog).ok).toBe(true);
  expect(decodeBattleSave(scopedSave.text,{...catalog}).ok).toBe(false);
  expect(decodeBattleSave(scopedSave.text,base).ok).toBe(false);
});

it('offers issued Shield only on its caster and commits a legal move plus self cast from the control model',()=>{
  const {admission,source}=witness();
  // Use ordinary selected local L2 projection, not the synthetic enemy-caster scope.
  const trusted={...base,abilities:{...base.abilities,[missileId]:originalMissile}};
  const view=projectClassFeatBattle(admission,source,trusted);assert(view);
  const {catalog}=view;
  const initial=initializeDungeonBattle(mapId,19,catalog,view.party,emptyItemOwnership(),true);assert(initial);
  const ready=until(initial,3,catalog);
  const session=new BattleSession(catalog,ready,ready.seed);
  const caster=session.active, ally=session.state.units.find(u=>u.id===2)!;
  const plan={type:'move',unitId:caster.id,to:{x:2,y:1}} as const;
  expect(unitFeedback(session,caster).status).toBe('No status effects');
  expect(actionTargets(session,MAGE_SHIELD.id)).toEqual([caster]);
  expect(actionCommand(session,MAGE_SHIELD.id,caster.cell)).toEqual(shield);
  expect(friendlyFire(session,shield)).toBe('');
  expect(targetOverlays(session,MAGE_SHIELD.id,caster.cell)).toEqual([
    {cell:caster.cell,valid:true,selected:true,reason:null},
  ]);
  expect(previewAction(session,MAGE_SHIELD.id,ally.cell).preview).toEqual({ok:false,reason:'selfTargetRequired'});
  expect(selectableSpecials(session,ally.cell).some(a=>a.id===MAGE_SHIELD.id)).toBe(false);
  expect(selectableSpecials(session,plan.to,plan).some(a=>a.id===MAGE_SHIELD.id)).toBe(true);
  const occupied={...plan,to:ally.cell};
  expect(selectableSpecials(session,occupied.to,occupied).some(a=>a.id===MAGE_SHIELD.id)).toBe(false);

  const controls=new BattleSelection(session);
  controls.startPlan();
  expect(controls.choosePlanDestination(ally.cell)).toBe(false);
  expect(controls.choosePlanDestination(plan.to)).toBe(true);
  expect(controls.slices(plan.to).find(slice=>slice.id==='special')?.disabled).toBe(false);
  expect(controls.commitSpecial(plan.to,MAGE_SHIELD.id)).toMatchObject({ok:true,commit:true});
  expect(controls.overlays()).toEqual([{cell:caster.cell,valid:true,selected:true,reason:null}]);
  expect(controls.message).toContain('Shield');
  expect(controls.message).not.toContain('Friendly fire');
  expect(session.pendingPlan).toEqual({move:plan,ability:shield});
  expect(session.state).toEqual(ready);
  const relocation=session.confirmPlan();assert(relocation);
  session.finishPresentation(relocation.token);
  const ward=session.confirmPlannedAbility();assert(ward);
  expect(session.active).toMatchObject({cell:plan.to,hasMoved:true,hasActed:true,mageShield:{remaining:2}});
  expect(ward.after.rng).toEqual(ready.rng);
  expect(ward.events).toEqual([{type:'abilityUsed',unitId:3,abilityId:MAGE_SHIELD.id,target:{unitId:3}}]);

  // Normal selected combat uses the same plain text for the actor HUD, inspection
  // and the rail target labels. Reconstructing a session does not reset expiry.
  const current=unitFeedback(session,mage(session.state));
  expect(current.status).toBe('Shield (+4 AC, blocks Magic Missile; expires at the start of this unit’s second turn from now)');
  expect(current.armorClass).toBe(catalog.heroes.mage.stats.armorClass+4);
  expect(unitLabel(session,mage(session.state))).toContain(current.status);
  session.finishPresentation(ward.token);
  expect(selectableSpecials(session,plan.to).some(a=>a.id===MAGE_SHIELD.id)).toBe(false);
  const spent=until(session.state,3,catalog,[],true);
  const restored=BattleSession.fromSnapshot(catalog,spent); assert(restored.ok);
  const next=restored.session;
  expect(unitFeedback(next,next.active).status)
    .toBe('Shield (+4 AC, blocks Magic Missile; expires at the start of this unit’s next turn)');
  expect(actionTargets(next,MAGE_SHIELD.id)).toEqual([]);
  expect(previewAction(next,MAGE_SHIELD.id,next.active.cell).preview).toEqual({ok:false,reason:'useExhausted'});
  expect(targetOverlays(next,MAGE_SHIELD.id,next.active.cell)[0]).toMatchObject({valid:false,reason:'useExhausted'});
  const expired=until(spent,3,catalog,[],true);
  const expiredSession=new BattleSession(catalog,expired,expired.seed);
  expect(mage(expiredSession.state).mageShield?.remaining).toBe(0);
  expect(unitFeedback(expiredSession,mage(expiredSession.state)).status).toBe('No status effects');
  expect(unitLabel(expiredSession,mage(expiredSession.state))).not.toContain('Shield');
  const otherTurn=until(ready,2,catalog);
  const ranger=new BattleSession(catalog,otherTurn,ready.seed);
  expect(actionTargets(ranger,MAGE_SHIELD.id)).toEqual([]);
  expect(actionCommand(ranger,MAGE_SHIELD.id,ranger.active.cell)).toBeNull();
  const unissued={...catalog};
  expect(isIssuedPersonalTarget(unissued,MAGE_SHIELD.id)).toBe(false);
  expect(BattleSession.fromSnapshot(unissued,ready).ok).toBe(false);
  const pending=witness(false), unpicked=projectClassFeatBattle(pending.admission,pending.source,trusted);assert(unpicked);
  const ordinary=initializeDungeonBattle(mapId,19,unpicked.catalog,unpicked.party,emptyItemOwnership(),true);assert(ordinary);
  const without=new BattleSession(unpicked.catalog,until(ordinary,3,unpicked.catalog),19);
  expect(ownedAbilities(without).some(a=>a.id===MAGE_SHIELD.id)).toBe(false);
  expect(selectableSpecials(without,without.active.cell).some(a=>a.id===MAGE_SHIELD.id)).toBe(false);
});
