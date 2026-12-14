import { SPIKE_GROWTH_CANDIDATE } from '../../src/domain/spikeGrowth';
import { hoverPreview } from '../../src/ui/targetPreview';
import { assert, expect, it, vi } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { releaseTerminalScopedEffects } from '../../src/domain/battleDamage';
import { FALSE_LIFE, FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { readBattleState, readReplay } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticCureLightWoundsBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewCureLightWounds } from '../../src/domain/combat';
import { CURE_LIGHT_WOUNDS, CURE_LIGHT_WOUNDS_CANDIDATE, scopedCureLightWoundsProfile } from '../../src/domain/cureLightWounds';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { previewMovement } from '../../src/domain/grid';
import { rollDie } from '../../src/domain/rng';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleEvent, BattleState, Command } from '../../src/domain/types';
import { REPLAY_FORMAT_VERSION } from '../../src/domain/constants';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { combatPresentationTiming } from '../../src/phaser/combatPace';
import { BattleSelection, selectableSpecials } from '../../src/ui/battleSelection';
import { battleUnitTargetOptions, eventText } from '../../src/ui/hud';
import { actionCommand, actionTargets, friendlyFire, ownedAbilities } from '../../src/ui/battleActions';
import { runContext } from '../helpers/runItemFixtures';

const scope={policy:CLASS_FEAT_PROGRESSION_VERSION,mode:'local-dungeon',runId:'cure-witness',revision:10} as const;
const mapId='map:forest_ruins';
const spawns:MapRecord['spawns']=[
  {id:1,side:'heroes',unitId:'fighter',x:2,y:1},
  {id:2,side:'heroes',unitId:'ranger',x:2,y:2},
  {id:3,side:'heroes',unitId:'mage',x:3,y:1},
  {id:4,side:'enemies',unitId:'goblin_grunt',x:2,y:3},
];
const content=runContext.catalog,map=content.maps[mapId];
const base:ContentCatalog={...content,maps:{...content.maps,[mapId]:{...map,spawns,
  cells:map.cells.map(tile=>({...tile,elevation:0,terrainId:'grass'}))}}};
function checkpoint(learned=true,support=false,tier8='class-feat:ranger:barkskin') {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='ranger'?1800:heroId==='mage'&&support?360:0,hp:heroId==='ranger'?17:8}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const save=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='ranger'?[
    {earnedTier:2,candidateId:'class-feat:ranger:mark-target'},{earnedTier:4,candidateId:'class-feat:ranger:point-blank-shot'},
    {earnedTier:6,candidateId:'class-feat:ranger:manyshot'},{earnedTier:8,candidateId:tier8},
    ...(learned?[{earnedTier:10 as const,candidateId:CURE_LIGHT_WOUNDS_CANDIDATE}]:[]),
  ]:heroId==='mage'&&support?[{earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},
    {earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE}]:[]})),context);
  assert(save.ok);
  const admission={...scope,checkpoint:'cure-synthetic-selected'};
  return {admission,source:{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:save.text,party} as const};
}
const cure=(targetId:number,unitId=2)=>({type:'useAbility',abilityId:CURE_LIGHT_WOUNDS.id,unitId,target:{unitId:targetId}} as const);
const active=(state:BattleState)=>state.initiative[state.activeIndex];

function fixture(support=false,tier8?:string) {
  const {admission,source}=checkpoint(true,support,tier8);
  const authored=support?{...base,maps:{...base.maps,[mapId]:{...base.maps[mapId],
    spawns:spawns.map(spawn=>spawn.id===3?{...spawn,y:2}:spawn)}}}:base;
  const projection=projectSyntheticCureLightWoundsBattle(admission,source,authored);assert(projection);
  const {catalog,party}=projection;
  const initial=initializeDungeonBattle(mapId,19,catalog,party,{consumables:[],equipment:[],assignments:[]},false);assert(initial);
  const commands:Command[]=[],events:BattleEvent[]=[];
  const use=(state:BattleState,command:Command)=>{
    const accepted=dispatch(state,command,catalog);assert(accepted.ok);
    expect(readBattleState(accepted.state,catalog).ok).toBe(true);
    commands.push(command);events.push(...accepted.events);return accepted;
  };
  const until=(state:BattleState,id:number)=>{
    for(let index=0;index<state.units.length+1&&active(state)!==id;index++)state=use(state,{type:'endTurn',unitId:active(state)}).state;
    expect(active(state)).toBe(id);return state;
  };
  return {catalog,initial,ready:until(initial,2),use,until,commands,events};
}
it('requires a selected exact synthetic Ranger checkpoint and excludes normal, short-run and forged catalogs',()=>{
  const {admission,source}=checkpoint(), pending=checkpoint(false);
  expect(projectSyntheticCureLightWoundsBattle(pending.admission,pending.source,base)).toBeNull();
  expect(projectClassFeatBattle(admission,source,base)).toBeNull();
  expect(admitClassFeatCombatOption(pending.admission,pending.source.context,base,'ranger',CURE_LIGHT_WOUNDS_CANDIDATE,pending.source.featText)).not.toBe('admitted');
  expect(projectSyntheticCureLightWoundsBattle({...admission,checkpoint:'other-checkpoint'},source,base)).toBeNull();
  expect(projectSyntheticCureLightWoundsBattle(admission,{...source,hasActiveBattle:true},base)).toBeNull();
  expect(projectSyntheticCureLightWoundsBattle({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},base)).toBeNull();
  const {catalog,ready}=fixture();
  expect(scopedCureLightWoundsProfile(catalog)).toBe(CURE_LIGHT_WOUNDS);
  expect(readBattleState(ready,{...catalog})).toEqual({ok:false,reason:'invalidState'});
  const ordinary=projectClassFeatBattle(pending.admission,pending.source,base);assert(ordinary);
  expect(ordinary.catalog.abilities[CURE_LIGHT_WOUNDS.id]).toBeUndefined();
  const normal=initializeDungeonBattle(mapId,19,ordinary.catalog,ordinary.party,{consumables:[],equipment:[],assignments:[]},false);assert(normal);
  expect(readReplay({format:REPLAY_FORMAT_VERSION,versions:normal.versions,initial:normal,commands:[cure(2)]},ordinary.catalog)).toEqual({ok:false,reason:'invalidReplay'});
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true);
  expect(ownedAbilities(session)).toContain(CURE_LIGHT_WOUNDS);
  const unissued:BattleSession=Object.create(session,{catalog:{value:{...catalog}}});
  expect(ownedAbilities(unissued)).not.toContain(CURE_LIGHT_WOUNDS);
  expect(actionCommand(unissued,CURE_LIGHT_WOUNDS.id,session.active.cell)).toBeNull();
});

it('heals self with one deterministic d8, retains unused move and stays consumed after the turn cycles',()=>{
  const {catalog,initial,ready,commands,events,use,until}=fixture();
  const expected=rollDie(ready.rng,8), naturalHealing=expected.value+5;
  const snapshot=structuredClone(ready);
  expect(previewCureLightWounds(ready,cure(2),catalog)).toMatchObject({kind:'cureLightWounds',minimumHealing:6,maximumHealing:13});
  expect(ready).toEqual(snapshot);
  const healed=use(ready,cure(2));
  expect(healed.events).toEqual([{type:'abilityUsed',unitId:2,abilityId:CURE_LIGHT_WOUNDS.id,target:{unitId:2}},
    {type:'healed',unitId:2,healing:naturalHealing,hp:17+naturalHealing}]);
  expect(healed.state.rng).toEqual(expected.rng);
  expect(healed.state.units.find(u=>u.id===2)).toMatchObject({hasMoved:false,hasActed:true,cureLightWoundsCastRound:ready.round});
  expect(dispatch(healed.state,cure(2),catalog)).toEqual({ok:false,reason:'alreadyActed'});
  const movement=previewMovement(healed.state,2,catalog);assert(movement.ok);
  const destination=movement.cells.find(point=>point.cost>0)?.cell;assert(destination);
  const moved=use(healed.state,{type:'move',unitId:2,to:destination});
  const next=until(use(moved.state,{type:'endTurn',unitId:2}).state,2);
  expect(dispatch(next,cure(2),catalog)).toEqual({ok:false,reason:'useExhausted'});
  expect(readReplay({format:REPLAY_FORMAT_VERSION,versions:initial.versions,initial,commands},catalog).ok).toBe(true);
  expect(replayCommandSequence(initial,commands,catalog)).toEqual({ok:true,state:next,events});
  expect(releaseTerminalScopedEffects([...next.units],'playerWin').find(unit=>unit.id===2)).not.toHaveProperty('cureLightWoundsCastRound');
  const wrongMarker={...next,units:next.units.map(unit=>unit.id===1?{...unit,cureLightWoundsCastRound:1}:unit)};
  expect(readBattleState(wrongMarker,catalog)).toEqual({ok:false,reason:'invalidState'});
});

it('caps adjacent ally healing, and denied targets do not spend any resources or RNG',()=>{
  const {catalog,ready}=fixture();
  const altered=(id:number,hp:number)=>({...ready,units:ready.units.map(u=>u.id===id?{...u,hp}:u)});
  const fighterMax=catalog.heroes.fighter.stats.maxHp;
  const barelyWounded=altered(1,fighterMax-2);
  const healed=dispatch(barelyWounded,cure(1),catalog);assert(healed.ok);
  expect(healed.events.at(-1)).toEqual({type:'healed',unitId:1,healing:2,hp:fighterMax});
  expect(healed.state.units.find(u=>u.id===2)?.hp).toBe(17);
  expect(healed.state.rng).toEqual(rollDie(barelyWounded.rng,8).rng);
  for (const [state,cmd,reason] of [
    [altered(1,fighterMax),cure(1),'fullHealth'],[altered(1,0),cure(1),'targetDefeated'],[ready,cure(3),'outOfRange'],
    [ready,cure(4),'ineligibleAlly'],[ready,cure(45),'missingTarget'],[ready,cure(2,1),'notActiveUnit'],
    [ready,{...cure(2),target:{cell:{x:2,y:2}}},'wrongTargetKind'],
  ] as const) {
    const bytes=structuredClone(state);
    expect(dispatch(state,cmd,catalog)).toEqual({ok:false,reason});
    expect(state).toEqual(bytes);
  }
});

it('adds only ordinary HP alongside an existing temporary HP effect',()=>{
  const {catalog,ready,use,until}=fixture(true);
  const mage=until(ready,3);
  const wrongActor=dispatch(mage,cure(3,3),catalog);
  expect(wrongActor).toEqual({ok:false,reason:'abilityNotOwned'});
  const shielded=use(mage,{type:'useAbility',unitId:3,abilityId:FALSE_LIFE.id,target:{unitId:3}}).state;
  const ranger=until(shielded,2), target=ranger.units.find(unit=>unit.id===3)!;
  expect(target.falseLifeHp).toBeGreaterThan(0);
  const healed=use(ranger,cure(3));
  expect(healed.state.units.find(unit=>unit.id===3)).toMatchObject({
    hp:Math.min(catalog.heroes.mage.stats.maxHp,target.hp+rollDie(ranger.rng,8).value+5),falseLifeHp:target.falseLifeHp,
  });
});

it('keeps Cure out of generic movement hover and leaves other target overlays intact',()=>{
  const {catalog,ready}=fixture(false,SPIKE_GROWTH_CANDIDATE); // Do not mask Cure with Barkskin's allied footprint.
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true);
  const origin=session.active.cell;
  const ally=ready.units.find(unit=>unit.id===1)!, enemy=ready.units.find(unit=>unit.id===4)!;
  // At this origin Cure could genuinely target both participants.
  expect(previewCureLightWounds(ready,cure(2),catalog).ok).toBe(true);
  expect(previewCureLightWounds(ready,cure(1),catalog).ok).toBe(true);
  const hover=hoverPreview(session,origin);assert(hover);
  expect(hover.cells).not.toContainEqual(origin);
  expect(hover.targets).not.toContainEqual(ally.cell);
  expect(hover.targets).toContainEqual(enemy.cell);
});

it('uses the same legal self/ally targets in rail and radial, shows actual healing, and reports spent use',()=>{
  const {catalog,ready}=fixture();
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true), controls=new BattleSelection(session);
  const ranger=ready.units.find(u=>u.id===2)!, fighter=ready.units.find(u=>u.id===1)!, enemy=ready.units.find(u=>u.id===4)!;
  const id=CURE_LIGHT_WOUNDS.id;
  expect(actionTargets(session,id).map(u=>u.id)).toEqual([fighter.id,ranger.id]);
  vi.stubGlobal('Option',class {constructor(readonly label:string,readonly value:string){}});
  try {
    expect(battleUnitTargetOptions(session,id,null).map(o=>o.value)).toEqual(['2,1','2,2']);
  } finally {vi.unstubAllGlobals();}
  controls.setAction(id);controls.selectCell(fighter.cell);
  expect(session.pending).toEqual(cure(fighter.id));
  expect(controls.message).toMatch(/Restore 6–10 HP.*keeps unused movement/);
  expect(friendlyFire(session,cure(fighter.id))).toBe('');
  controls.selectCell(enemy.cell);
  expect(controls.message).toContain('Unavailable');
  expect(session.pending).toBeNull();
  controls.clear();
  expect(selectableSpecials(session,enemy.cell)).not.toContain(CURE_LIGHT_WOUNDS);
  expect(controls.commitSpecial(fighter.cell,id)).toMatchObject({ok:true,commit:true});
  expect(session.pending).toEqual(cure(fighter.id));
  controls.clear();
  expect(session.confirm()).toBeNull();
  expect(session.state).toEqual(ready);
  expect(controls.commitSpecial(ranger.cell,id)).toMatchObject({ok:true,commit:true});
  const full={...ready,units:ready.units.map(unit=>unit.id===1?{...unit,hp:catalog.heroes.fighter.stats.maxHp}:unit)};
  const healthy=new BattleSession(catalog,full,full.seed,undefined,true), invalid=new BattleSelection(healthy);
  invalid.setAction(id);invalid.selectCell(fighter.cell);
  expect(invalid.message).toContain('Full Health');
  expect(healthy.pending).toBeNull();
  expect(actionTargets(healthy,id).map(unit=>unit.id)).toEqual([ranger.id]);
  const result=session.confirm();assert(result);
  const heal=result.events.find(event=>event.type==='healed');assert(heal);
  const name=(unitId:number)=>unitId===2?'Ranger':'Fighter';
  expect(result.events.map(event=>eventText(event,name))).toEqual([
    'Ranger casts Cure Light Wounds on Ranger',`Ranger heals ${heal.healing} HP · ${heal.hp} HP`,
  ]);
  expect(abilityPresentation(result.events,catalog)).toMatchObject({signature:null,feedback:[
    {unitId:ranger.id,text:`Cure Light Wounds · +${heal.healing} HP`},
  ]});
  expect(combatPresentationTiming({kind:'feedback',hasFeedback:true},'normal',true)).toMatchObject({reducedMotion:true,durationMs:180});
  session.finishPresentation(result.token);
  expect(actionTargets(session,id)).toEqual([]);
  expect(selectableSpecials(session,ranger.cell)).not.toContain(CURE_LIGHT_WOUNDS);
});

it('uses the planned move forecast for self and nearby injured allies without changing live HP or position before confirmation',()=>{
  const {catalog,ready}=fixture();
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true), controls=new BattleSelection(session);
  const mage=ready.units.find(u=>u.id===3)!;
  const to={x:3,y:2}, move={type:'move',unitId:2,to} as const, id=CURE_LIGHT_WOUNDS.id;
  controls.startPlan();
  expect(controls.choosePlanDestination(to)).toBe(true);
  expect(actionTargets(session,id,move).map(u=>[u.id,u.cell])).toEqual([[2,to],[3,mage.cell]]);
  expect(controls.commitSpecial(to,id)).toMatchObject({ok:true,commit:false});
  controls.selectCell(to);
  expect(session.pendingPlan).toEqual({move,ability:cure(2)});
  controls.selectCell(mage.cell);
  expect(session.pendingPlan).toEqual({move,ability:cure(3)});
  expect(session.state).toEqual(ready);
  controls.clear();
  expect(session.confirmPlan()).toBeNull();
  expect(session.state).toEqual(ready);
});
