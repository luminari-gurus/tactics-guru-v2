import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import type { ContentCatalog, MapRecord, MapId } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { resolveBattlefield } from '../../src/domain/battlefield';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewEntangle } from '../../src/domain/combat';
import { D20_SIDES, RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { encounterBattleCatalog, selectDungeonEncounter, CURRENT_DUNGEON_ENCOUNTER_POLICY } from '../../src/domain/dungeonEncounters';
import { ENTANGLE, ENTANGLE_CANDIDATE, isEntangleVegetation, scopedEntangleProfile } from '../../src/domain/entangle';
import { previewMovement } from '../../src/domain/grid';
import { previewPush } from '../../src/domain/forcedMovement';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { MANYSHOT_CANDIDATE } from '../../src/domain/manyshot';
import { rollDie, seedRng } from '../../src/domain/rng';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { actionCommand, entangleCenters, friendlyFire } from '../../src/ui/battleActions';
import { BattleSelection } from '../../src/ui/battleSelection';
import { eventText, previewText, unitFeedback } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'entangle-mechanics'} as const;
const grant={...scope,revision:6,checkpoint:'reviewed-entangle-fixture'};
const mapId='map:forest_ruins', authored=runContext.catalog, map=authored.maps[mapId];
const cast={type:'useAbility',unitId:2,abilityId:ENTANGLE.id,target:{cell:{x:4,y:3}}} as const;
const unit=(state:BattleState,id:number)=>state.units.find(row=>row.id===id)!;
const tile=(x:number,y:number)=>({x,y});

function fixture(): ContentCatalog {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:5,y:4},{id:2,side:'heroes',unitId:'ranger',x:3,y:3},
    {id:3,side:'heroes',unitId:'mage',x:4,y:2},{id:4,side:'enemies',unitId:'goblin_grunt',x:5,y:3},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:4,y:4},{id:6,side:'enemies',unitId:'goblin_archer',x:2,y:2},
  ];
  return {...authored,
    heroes:{...authored.heroes,mage:{...authored.heroes.mage,stats:{...authored.heroes.mage.stats,move:5}}},
    maps:{...authored.maps,[mapId]:{...map,spawns,cells:map.cells.map(cell=>({...cell,elevation:0,
      terrainId:cell.x===3&&cell.y===4?'forest' as const:cell.x===4&&cell.y===4?'stone' as const:
        cell.x===4&&cell.y===3?'grass_path' as const:'grass' as const,
    }))}},
  };
}
function tagged(picked=true) {
  const fresh=freshLocalDungeonFeatSnapshot(scope.runId,34);
  const party=fresh.party.map(hero=>({...hero,xp:hero.heroId==='ranger'?840:hero.heroId==='mage'?60:0}));
  const context={...scope,revision:grant.revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='ranger'?[
    {earnedTier:2,candidateId:'class-feat:ranger:pinning-shot'},
    {earnedTier:4,candidateId:'class-feat:ranger:point-blank-shot'},
    ...(picked?[{earnedTier:6,candidateId:ENTANGLE_CANDIDATE}]:[]),
  ]:heroId==='mage'?[{earnedTier:2,candidateId:'class-feat:mage:frost-snare'}]:[]}));
  const feats=encodeClassFeatSave(ledgers,context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision:context.revision},featText:feats.text},scope);
  assert(text);
  const loaded=decodeLocalDungeonFeatSnapshot(text,scope);assert(loaded);
  return {checkpoint:grant.checkpoint,context,phase:loaded.snapshot.world.phase,hasActiveBattle:false,
    featText:loaded.snapshot.featText,party:loaded.snapshot.party} as const;
}
function selected(base=fixture()) {
  const result=projectClassFeatBattle(grant,tagged(),base);
  assert(result);
  return result.catalog;
}
function use(state:BattleState,command:Command,catalog:ContentCatalog, log:Command[] = []) {
  const result=dispatch(state,command,catalog); assert(result.ok,JSON.stringify(result));
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  log.push(command);
  return result;
}
function until(state:BattleState,actor:number,catalog:ContentCatalog,log:Command[] = []) {
  for(let i=0;i<=state.units.length;i++) {
    const unitId=state.initiative[state.activeIndex];
    if(unitId===actor)return state;
    state=use(state,{type:'endTurn',unitId},catalog,log).state;
  }
  throw Error('Expected active unit');
}
function begin(catalog:ContentCatalog,id:MapId=mapId) {
  const created=createBattle(id,19,catalog);assert(created.ok);
  const log:Command[]=[];
  const rangerId=created.state.units.find(unit=>unit.defId==='ranger')!.id;
  return {initial:created.state,ranger:until(created.state,rangerId,catalog,log),log,rangerId};
}
function mixedReflexRng() {
  for(let seed=1;seed<5000;seed++) {
    const rng=seedRng(seed), self=rollDie(rng,D20_SIDES), mage=rollDie(self.rng,D20_SIDES), foe=rollDie(mage.rng,D20_SIDES);
    if(self.value<10 && mage.value===11 && foe.value<11) return {rng,self,mage,foe};
  }
  throw Error('Expected deterministic failed/saved/failed Reflex dice');
}

it('requires the exact picked, isolated local scope and only issues the selected choice',()=>{
  const pending=tagged(false), chosen=tagged(), base=fixture();
  for(const id of [ENTANGLE_CANDIDATE,MANYSHOT_CANDIDATE])
    expect(admitClassFeatCombatOption(grant,pending.context,base,'ranger',id,pending.featText)).toBe('admitted');
  const neutral=projectClassFeatBattle(grant,pending,base);assert(neutral);
  expect(dispatch(begin(neutral.catalog).ranger,cast,neutral.catalog)).toEqual({ok:false,reason:'unknownAbility'});
  for(const admission of [null,{...grant,checkpoint:'other'},{...grant,revision:5},{...grant,runId:'foreign'}])
    expect(projectClassFeatBattle(admission,chosen,base)).toBeNull();
  for(const source of [{...chosen,phase:'reward' as const},{...chosen,hasActiveBattle:true},
    {...chosen,context:{...chosen.context,mode:'short-run' as const}}])
    expect(projectClassFeatBattle(grant,source,base)).toBeNull();
  expect(projectClassFeatBattle(grant,chosen,{...base,abilities:{...base.abilities,[ENTANGLE.id]:ENTANGLE}})).toBeNull();
  const view=projectClassFeatBattle(grant,chosen,base);assert(view);
  const {catalog}=view,{initial,ranger,log}=begin(catalog);
  expect(view.party[1].learned).toEqual(['ability:basic_attack','ability:entangle','ability:high_shot','ability:pinning_shot']);
  expect(scopedEntangleProfile(catalog)).toBe(ENTANGLE);
  expect(Object.isFrozen(catalog.maps[mapId].cells[0])).toBe(true);
  expect(Object.isFrozen(base.maps[mapId].cells[0])).toBe(false);
  const copy={...catalog};
  expect(contentVersion(copy)).toBe(contentVersion(catalog));
  expect(readBattleState(initial,copy).ok).toBe(false);
  expect(replayCommandSequence(initial,[...log,cast],copy).ok).toBe(false);

  const accepted=use(ranger,cast,catalog,log);
  const replay=replayCommandSequence(initial,log,catalog);assert(replay.ok);
  expect(replay.state).toEqual(accepted.state);
  expect(replay.events.slice(-accepted.events.length)).toEqual(accepted.events);
  const withStatus={...accepted.state,versions:begin(neutral.catalog).initial.versions};
  expect(readBattleState(withStatus,neutral.catalog).ok).toBe(false);
  expect(readBattleState({...accepted.state,units:accepted.state.units.map(u=>u.entangled?
    {...u,entangled:{...u.entangled,sourceId:1}}:u)},catalog).ok).toBe(false);
});

it('previews the same foliage cross, caster, ally and hostile that the accepted seeded cast affects',()=>{
  const catalog=selected(), {ranger}=begin(catalog);
  const {rng,self,mage,foe}=mixedReflexRng(), before={...ranger,rng}, unchanged=structuredClone(before);
  const planned=previewEntangle(before,cast,catalog);assert(planned.ok);
  expect(planned.cells).toEqual([tile(4,2),tile(3,3),tile(4,3),tile(5,3)]);
  expect(planned.targets.map(target=>[target.unitId,target.modifier,target.failedSaveFaces])).toEqual([[2,2,9],[3,1,10],[4,1,10]]);
  const session=new BattleSession(catalog,before,before.seed,undefined,true), ui=new BattleSelection(session);
  expect(actionCommand(session,ENTANGLE.id,cast.target.cell)).toEqual(cast); // Empty ground is a valid anchor.
  ui.setAction(ENTANGLE.id); ui.selectCell(cast.target.cell);
  expect(ui.canConfirm()).toBe(true);
  expect(ui.message).toContain('Friendly fire: Entangle also affects allies or the caster.');
  expect(ui.message).toContain('Ranger #2 (self)');
  expect(ui.message).toContain('Mage #3 (ally)');
  expect(ui.message).toContain('Goblin Grunt #4');
  expect(ui.overlays().map(overlay=>overlay.cell)).toEqual(planned.cells);
  expect(session.state).toEqual(unchanged);
  expect(friendlyFire(session,cast)).not.toBe('');
  const presentation=session.confirm(); assert(presentation);
  const accepted=use(before,cast,catalog);
  expect(presentation.after).toEqual(accepted.state);
  expect(presentation.events).toEqual(accepted.events);
  expect(eventText(accepted.events[1],String)).toContain('Reflex save');
  expect(accepted.events.filter(event=>event.type==='saveRolled')).toMatchObject([
    {unitId:2,natural:self.value,saved:false},{unitId:3,natural:mage.value,total:12,saved:true},{unitId:4,natural:foe.value,saved:false},
  ]);
  expect(accepted.events.filter(event=>event.type==='entangled')).toEqual([
    {type:'entangled',unitId:2,sourceId:2,effect:'restrained'},
    {type:'entangled',unitId:3,sourceId:2,effect:'slowed'},
    {type:'entangled',unitId:4,sourceId:2,effect:'restrained'},
  ]);
  expect(accepted.state.units.filter(u=>u.entangled).map(u=>u.id)).toEqual(planned.targets.map(t=>t.unitId));
  expect(accepted.state.units.map(u=>[u.cell,u.hp])).toEqual(before.units.map(u=>[u.cell,u.hp]));
  expect(accepted.state.rng).toEqual(foe.rng);
  expect(unit(accepted.state,2)).toMatchObject({hasActed:true,hasMoved:false,entangleUsed:true});
});

it('previews friendly effects against the legal post-move position before confirming a compound action',()=>{
  const catalog=selected(), {ranger}=begin(catalog);
  const session=new BattleSession(catalog,ranger,ranger.seed,undefined,true), ui=new BattleSelection(session);
  const area={...cast,target:{cell:tile(3,1)}};
  expect(previewEntangle(ranger,area,catalog)).toEqual({ok:false,reason:'noEntangleTargets'});
  ui.startPlan();
  expect(ui.choosePlanDestination(tile(3,2))).toBe(true);
  ui.setAction(ENTANGLE.id); ui.selectCell(area.target.cell);
  expect(ui.canConfirm()).toBe(true);
  expect(ui.message).toContain('Friendly fire');
  expect(ui.message).toContain('Ranger #2 (self)');
  expect(friendlyFire(session,area)).not.toBe('');
  expect(session.state).toEqual(ranger);
  const move=session.confirmPlan(); assert(move);
  session.finishPresentation(move.token);
  const settled=session.confirmPlannedAbility(); assert(settled);
  expect(settled.events.flatMap(event=>event.type==='entangled'?[event.unitId]:[])).toEqual([2]);
});

it('changes movement only, preserves attacks and forced pushes, then expires per recipient without refunding the cast',()=>{
  const catalog=selected(), {ranger}=begin(catalog);
  const applied=use({...ranger,rng:mixedReflexRng().rng},cast,catalog);
  const status=(state:BattleState,id:number)=>{
    const session=new BattleSession(catalog,state,state.seed);
    return unitFeedback(session,unit(session.state,id)).status;
  };
  expect(applied.state.initiative[applied.state.activeIndex]).toBe(2);
  const rootedStatus='Entangle: movement blocked until this unit ends its turn. Ends early if this unit or the caster is defeated.';
  expect(status(applied.state,4)).toContain(rootedStatus);
  expect(status(applied.state,3)).toContain('Entangle: half movement until this unit ends its turn.');
  expect(previewMovement(applied.state,2,catalog)).toEqual({ok:true,cells:[{cell:tile(3,3),cost:0}]});
  expect(previewPush(applied.state,unit(applied.state,1),unit(applied.state,4),catalog)).toMatchObject({ok:true,to:tile(5,2)});
  const selfEnds=use(applied.state,{type:'endTurn',unitId:2},catalog);
  expect(unit(selfEnds.state,2)).not.toHaveProperty('entangled');
  expect(unit(selfEnds.state,2)).toHaveProperty('entangleUsed',true);
  for (const id of [3,4]) expect(unit(selfEnds.state,id)).toHaveProperty('entangled');
  expect(status(selfEnds.state,2)).not.toContain('Entangle');
  expect(status(selfEnds.state,4)).toContain(rootedStatus);
  // Inspect each recipient's separate turn from the same post-cast state.
  const slowed=until(selfEnds.state,3,catalog), reachable=previewMovement(slowed,3,catalog);assert(reachable.ok);
  expect(Math.max(...reachable.cells.map(cell=>cell.cost))).toBe(2); // Move 5, rounded down.
  expect(dispatch(slowed,{type:'move',unitId:3,to:tile(1,2)},catalog)).toEqual({ok:false,reason:'unreachable'});
  const moved=use(slowed,{type:'move',unitId:3,to:tile(3,1)},catalog);
  expect(moved.state.units.find(u=>u.id===3)?.entangled?.effect).toBe('slowed');
  const makesReady=use(moved.state,{type:'endTurn',unitId:3},catalog);
  expect(unit(makesReady.state,3)).not.toHaveProperty('entangled');
  expect(status(makesReady.state,3)).not.toContain('Entangle');
  const nextMage=until(makesReady.state,3,catalog), normal=previewMovement(nextMage,3,catalog);assert(normal.ok);
  expect(Math.max(...normal.cells.map(cell=>cell.cost))).toBe(5);
  const rooted=until(selfEnds.state,4,catalog);
  expect(dispatch(rooted,{type:'move',unitId:4,to:tile(5,2)},catalog)).toEqual({ok:false,reason:'immobilized'});
  const strike={type:'useAbility',unitId:4,abilityId:'ability:basic_attack',target:{unitId:1}} as const;
  expect(use(rooted,strike,catalog).events.some(event=>event.type==='attackRolled')).toBe(true);

  const again=until(selfEnds.state,2,catalog);
  expect(dispatch(again,cast,catalog)).toEqual({ok:false,reason:'useExhausted'});
  const movedFirst=use(ranger,{type:'move',unitId:2,to:tile(3,2)},catalog);
  expect(use(movedFirst.state,cast,catalog).state.units.find(u=>u.id===2)).toMatchObject({hasMoved:true,hasActed:true});
});

it('rejects invalid targeting and exhaustion before spending any action, use, state or die',()=>{
  const catalog=selected(), {ranger,initial}=begin(catalog);
  for(const [target,reason] of [[{unitId:4},'wrongTargetKind'],[{cell:tile(4,4)},'noVegetation'],
    [{cell:tile(1,3)},'noEntangleTargets'],[{cell:tile(3,5)},'blockedLos'],[{cell:tile(0,0)},'outOfRange']] as const)
    expect(dispatch(ranger,{...cast,target},catalog)).toEqual({ok:false,reason});
  expect(dispatch(until(initial,1,catalog),{...cast,unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  const cursor=RULE_BOUNDS.cursor.max-2;
  const almost={...ranger,rng:{cursor,words:[0,0,0,(cursor%UINT32_RANGE+RNG_WARMUP_DRAWS+1)%UINT32_RANGE] as const}}, copy=structuredClone(almost);
  expect(previewEntangle(almost,cast,catalog).ok).toBe(true);
  expect(dispatch(almost,cast,catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(almost).toEqual(copy);
});

it('cleans effect-source defeat and does not borrow legacy enemy-only movement markers',()=>{
  const catalog=selected();
  let ranger:BattleState|undefined;
  for (let seed=1;seed<=50;seed++) {
    const created=createBattle(mapId,seed,catalog);assert(created.ok);
    const order=created.state.initiative, first=order.indexOf(2), after=(id:number)=>(order.indexOf(id)-first+order.length)%order.length;
    if (after(3)<after(4)) { ranger=until(created.state,2,catalog);break; }
  }
  assert(ranger);
  const applied=use({...ranger,rng:mixedReflexRng().rng},cast,catalog);
  const rangerPin={...cast,abilityId:'ability:pinning_shot',target:{unitId:3}} as const;
  expect(dispatch(ranger,rangerPin,catalog)).toEqual({ok:false,reason:'sameSide'});
  const mage=until(applied.state,3,catalog);
  const pin={type:'useAbility',unitId:3,abilityId:'ability:frost_snare',target:{unitId:4}} as const;
  expect(dispatch(mage,{...pin,target:{unitId:2}},catalog)).toEqual({ok:false,reason:'sameSide'});
  const snared=use(mage,pin,catalog);
  expect(unit(snared.state,4)).toHaveProperty('movementBlock',{sourceId:3,abilityId:'ability:frost_snare'});
  expect(unit(snared.state,4)).toHaveProperty('entangled',{sourceId:2,effect:'restrained'});
  const targetFragile={...mage,units:mage.units.map(u=>u.id===4?{...u,hp:1}:u)};
  const defeated=use(targetFragile,{...pin,abilityId:'ability:magic_missile'},catalog);
  expect(defeated.events).toContainEqual({type:'entangleExpired',unitId:4,sourceId:2,effect:'restrained'});
  expect(unit(defeated.state,4)).not.toHaveProperty('entangled');
  expect(unit(defeated.state,3)).toHaveProperty('entangled');
  const fragile={...mage,units:mage.units.map(u=>u.id===2?{...u,hp:1}:u)};
  const kill=use(fragile,{...pin,abilityId:'ability:magic_missile',target:{unitId:2}},catalog);
  expect(kill.events.some(event=>event.type==='entangleExpired')).toBe(true);
  expect(kill.state.units.every(unit=>!unit.entangled)).toBe(true);
});

function generated(biome:'forest'|'desert') {
  for(let seed=1;seed<80;seed++) {
    const selection=selectDungeonEncounter(seed,1,0,CURRENT_DUNGEON_ENCOUNTER_POLICY);
    if (selection.biome!==biome || selection.encounter.source.kind!=='generated') continue;
    const base=encounterBattleCatalog(selection), resolved=resolveBattlefield(selection.encounter,seed,base);assert(resolved.ok);
    return {catalog:selected({...base,maps:{...base.maps,[resolved.map.id]:resolved.map}}),map:resolved.map};
  }
  throw Error('Expected actual generated biome');
}

it('uses actual generated forest terrain and cannot spend the spell on a generated desert',()=>{
  const forest=generated('forest'), forestTurn=begin(forest.catalog,forest.map.id);
  const session=new BattleSession(forest.catalog,forestTurn.ranger,forestTurn.ranger.seed,undefined,true);
  const centers=entangleCenters(session,ENTANGLE.id);assert(centers?.length);
  const command=centers.map(cell=>actionCommand(session,ENTANGLE.id,cell))
    .find((candidate):candidate is Extract<Command,{type:'useAbility'}>=>candidate?.type==='useAbility' &&
      previewEntangle(session.state,candidate,forest.catalog).ok);
  assert(command);
  const planned=previewEntangle(session.state,command,forest.catalog);assert(planned.ok);
  expect(planned.cells.every(cell=>isEntangleVegetation(forest.map.cells.find(row=>row.x===cell.x&&row.y===cell.y)!.terrainId))).toBe(true);
  expect(use(session.state,command,forest.catalog).events.flatMap(event=>event.type==='entangled'?[event.unitId]:[]))
    .toEqual(planned.targets.map(target=>target.unitId));

  const desert=generated('desert'), dry=begin(desert.catalog,desert.map.id);
  const arid=new BattleSession(desert.catalog,dry.ranger,dry.ranger.seed,undefined,true);
  expect(new Set(desert.map.cells.map(cell=>cell.terrainId))).toEqual(new Set(['sand','rock']));
  expect(entangleCenters(arid,ENTANGLE.id)).toEqual([]);
  const {x,y}=arid.active.cell, cell=desert.map.cells.find(tile=>Math.abs(tile.x-x)+Math.abs(tile.y-y)===1)!;
  const attempt={...cast,unitId:dry.rangerId,target:{cell:{x:cell.x,y:cell.y}}};
  const before=arid.state, why=arid.prepare(attempt);
  expect(previewText(why)).toBe('Unavailable: choose a vegetated tile');
  expect(arid.confirm()).toBeNull();
  expect(arid.state).toBe(before);
  expect(arid.active).not.toHaveProperty('entangleUsed');
});
