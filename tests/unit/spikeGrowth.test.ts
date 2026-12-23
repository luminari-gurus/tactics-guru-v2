import { assert, expect, it, vi } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { scopedBarkskinProfile } from '../../src/domain/barkskin';
import { recklessCharge } from '../../src/content/abilities';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { DRIVING_BASH, DRIVING_BASH_CANDIDATE } from '../../src/domain/drivingBash';
import { FALSE_LIFE, FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewSpikeGrowth } from '../../src/domain/combat';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { previewMove, previewMovePosition, previewMovement } from '../../src/domain/grid';
import { undoRecordedMove } from '../../src/domain/movementUndo';
import { rollDie, seedRng } from '../../src/domain/rng';
import { activeSpikeGrowthCells, scopedSpikeGrowthProfile, SPIKE_GROWTH, SPIKE_GROWTH_CANDIDATE } from '../../src/domain/spikeGrowth';
import { previewTacticalPlan } from '../../src/domain/tacticalPlan';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { planEnemyTurn, runEnemyTurn } from '../../src/domain/ai';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { groupCombatFeedback } from '../../src/phaser/combatFeedbackLayout';
import { enemyThreats } from '../../src/domain/threat';
import { actionCommand, friendlyFire, groundSpellCenters, spikeCrossingWarning } from '../../src/ui/battleActions';
import { BattleSelection, selectableSpecials } from '../../src/ui/battleSelection';
import { battleGroundTargetOptions, eventText, previewText, unitFeedback } from '../../src/ui/hud';
import { hudTargetInfo } from '../helpers/hudTargetInfo';
import { runContext } from '../helpers/runItemFixtures';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';

const scope={policy:CLASS_FEAT_PROGRESSION_VERSION,mode:'local-dungeon',runId:'spike-witness',revision:8} as const;
const mapId='map:forest_ruins', base=runContext.catalog, map=base.maps[mapId];
const xy=(x:number,y:number)=>({x,y});
const center=xy(3,3), cross=[xy(3,2),xy(2,3),center,xy(4,3),xy(3,4)];
const cast=(cell=center)=>({type:'useAbility',unitId:2,abilityId:SPIKE_GROWTH.id,target:{cell}} as const);
const move=(unitId:number,x:number,y:number)=>({type:'move',unitId,to:xy(x,y)} as const);
const wait=(unitId:number)=>({type:'endTurn',unitId} as const);
const life={type:'useAbility',unitId:3,abilityId:FALSE_LIFE.id,target:{unitId:3}} as const;
const unit=(state:BattleState,id:number)=>state.units.find(u=>u.id===id)!;
const active=(state:BattleState)=>state.initiative[state.activeIndex];

function catalogFixture(terrain:'grass'|'dry'|'blocked'='grass', corridor=false):ContentCatalog {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:corridor?3:0,y:corridor?4:0},
    {id:2,side:'heroes',unitId:'ranger',x:1,y:3},
    {id:3,side:'heroes',unitId:'mage',x:2,y:4},
    {id:4,side:'enemies',unitId:'goblin_grunt',x:3,y:1},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:6,y:6},
  ];
  return {...base,maps:{...base.maps,[mapId]:{...map,spawns,cells:map.cells.map(cell=>({...cell,elevation:0,
    terrainId:terrain==='dry'?'stone':terrain==='blocked' && cell.x===2 && cell.y===3 ||
      corridor && cell.x!==3 && cell.y<3?'forest':'grass',
  }))}},enemies:{...base.enemies,goblin_grunt:{...base.enemies.goblin_grunt,
    stats:{...base.enemies.goblin_grunt.stats,dexterity:1},damageTraits:{piercing:'resistant'}}}};
}
function witness(pick:typeof SPIKE_GROWTH_CANDIDATE|'class-feat:ranger:barkskin'|null=SPIKE_GROWTH_CANDIDATE,
  hp:{fighter?:number;ranger?:number;mage?:number}={}) {
  const xp={fighter:840,ranger:1320,mage:360}, party=HERO_IDS.map(heroId=>({heroId,xp:xp[heroId],hp:hp[heroId]??12}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const save=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='ranger'?[
    {earnedTier:2,candidateId:'class-feat:ranger:mark-target'},{earnedTier:4,candidateId:'class-feat:ranger:point-blank-shot'},
    {earnedTier:6,candidateId:'class-feat:ranger:manyshot'},...(pick?[{earnedTier:8 as const,candidateId:pick}]:[]),
  ]:heroId==='mage'?[
    {earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE},
  ]:[{earnedTier:2,candidateId:'class-feat:fighter:second-wind'},{earnedTier:4,candidateId:'class-feat:fighter:total-defense'},
    {earnedTier:6,candidateId:DRIVING_BASH_CANDIDATE}]})),context);
  assert(save.ok);
  const admission={...scope,checkpoint:'isolated-spike-growth-selected-checkpoint'};
  return {admission, source:{context,party,phase:'ready',hasActiveBattle:false,featText:save.text,checkpoint:admission.checkpoint} as const};
}
function fixture(seed=19, baseCatalog=catalogFixture(), hp?:Parameters<typeof witness>[1]) {
  const {admission,source}=witness(SPIKE_GROWTH_CANDIDATE,hp);
  const projected=projectClassFeatBattle(admission,source,baseCatalog);assert(projected);
  const {catalog}=projected;
  const initial=initializeDungeonBattle(mapId,seed,catalog,projected.party,{consumables:[],equipment:[],assignments:[]},false);
  assert(initial);
  return {catalog,initial};
}
function use(state:BattleState,command:Command,catalog:ContentCatalog,history:Command[]=[]){
  const result=dispatch(state,command,catalog);assert(result.ok,JSON.stringify({command,result}));
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  history.push(command);
  return result;
}
function until(state:BattleState,id:number,catalog:ContentCatalog,history:Command[]=[]){
  for(let i=0;i<=state.units.length;i++){
    if(active(state)===id)return state;
    state=use(state,wait(active(state)),catalog,history).state;
  }
  throw Error('Actor not alive or absent');
}
function withFaces(state:BattleState,sides:number,faces:readonly number[]):BattleState {
  for(let i=1;i<100_000;i++){
    const original=seedRng(i);
    let rng=original;
    const rolled=faces.every((face,index)=>{
      const draw=rollDie(rng,index===faces.length-1?20:sides);
      rng=draw.rng;return draw.value===face;
    });
    if(rolled)return {...state,rng:original};
  }
  throw Error('No deterministic test stream found');
}

it('binds only the selected Ranger L8 checkpoint and does not grant its alternative',()=>{
  const {admission,source}=witness(), missing=witness(null), other=witness('class-feat:ranger:barkskin');
  const authored=catalogFixture();
  expect(admitClassFeatCombatOption(admission,source.context,authored,'ranger',SPIKE_GROWTH_CANDIDATE,missing.source.featText)).toBe('admitted');
  const pending=projectClassFeatBattle(missing.admission,missing.source,authored);
  const alternative=projectClassFeatBattle(other.admission,other.source,authored);
  assert(pending && alternative);
  expect(scopedSpikeGrowthProfile(pending.catalog)).toBeNull();
  expect(scopedSpikeGrowthProfile(alternative.catalog)).toBeNull();
  expect(scopedBarkskinProfile(alternative.catalog)).not.toBeNull();
  expect(projectClassFeatBattle({...admission,revision:9},source,authored)).toBeNull();
  expect(projectClassFeatBattle({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},authored)).toBeNull();
  expect(projectClassFeatBattle(admission,{...source,hasActiveBattle:true},authored)).toBeNull();
  const {catalog,initial}=fixture();
  expect(scopedSpikeGrowthProfile(catalog)).toBe(SPIKE_GROWTH);
  expect(catalog.abilities['ability:barkskin']).toBeUndefined();
  expect(catalog.abilities[FALSE_LIFE.id]).toBe(FALSE_LIFE);
  expect(scopedSpikeGrowthProfile({...catalog})).toBeNull();
  expect(readBattleState(initial,{...catalog}).ok).toBe(false);
  const checkpoint='different-resting-checkpoint';
  const reissued=projectClassFeatBattle({...admission,checkpoint},{...source,checkpoint},authored);assert(reissued);
  expect(contentVersion(reissued.catalog)).not.toBe(contentVersion(catalog));
  expect(readBattleState(initial,reissued.catalog).ok).toBe(false);
  const stock=createBattle(mapId,19,authored);assert(stock.ok);
  expect(dispatch(until(stock.state,2,authored),cast(),authored)).toEqual({ok:false,reason:'unknownAbility'});
  expect(dispatch(until(initial,3,catalog),{...cast(),unitId:3},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  const forged={...initial,units:initial.units.map(u=>u.id===3?{...u,spikeSlowRound:initial.round}:u)};
  expect(readBattleState(forged,catalog).ok).toBe(false);
});

it('casts an empty visible grass cross with no immediate damage, preserving move and refusing dry, blocked and repeat attempts',()=>{
  const {catalog,initial}=fixture(), started=until(initial,2,catalog);
  const before=structuredClone(started);
  const preview=previewSpikeGrowth(started,cast(),catalog);assert(preview.ok);
  expect(preview.cells).toEqual(cross);
  expect(previewText(preview)).toContain('including allies or the caster');
  expect(started).toEqual(before);
  const after=use(started,cast(),catalog);
  expect(after.events.map(e=>e.type)).toEqual(['abilityUsed','spikeGrowthCast']);
  expect(after.state.rng).toEqual(before.rng);
  expect(unit(after.state,2)).toMatchObject({hasMoved:false,hasActed:true});
  expect(after.state.units.map(u=>u.hp)).toEqual(before.units.map(u=>u.hp));
  expect(activeSpikeGrowthCells(after.state,catalog)).toEqual(cross);
  const walking=use(after.state,move(2,1,4),catalog);
  expect(walking.events).toMatchObject([{type:'moved'}]);
  const next=until(use(walking.state,wait(2),catalog).state,2,catalog);
  expect(dispatch(next,cast(),catalog)).toEqual({ok:false,reason:'useExhausted'});
  for(const [terrain,reason] of [['dry','noVegetation'],['blocked','blockedLos']] as const) {
    const built=fixture(19,catalogFixture(terrain));
    expect(dispatch(until(built.initial,2,built.catalog),cast(),built.catalog)).toEqual({ok:false,reason});
  }
});

it('fully absorbs an actual ally step with False Life, preserving HP but consuming temp HP and RNG and denying both Undo paths',()=>{
  const {catalog,initial}=fixture(), history:Command[]=[];
  const growing=use(until(initial,2,catalog,history),cast(),catalog,history).state;
  const charged=use(until(growing,3,catalog,history),life,catalog,history).state;
  const crossed=move(3,3,4), clean=move(3,2,5);
  const mage=unit(charged,3), temporary=mage.falseLifeHp!;expect(temporary).toBeGreaterThan(4);
  const pre=previewMove(charged,crossed,catalog);assert(pre.ok);
  expect(pre.spikeCells).toEqual([xy(3,4)]);
  expect(previewText(pre)).toContain('Cannot undo');
  expect(previewTacticalPlan(charged,crossed,life,catalog)).toEqual({ok:false,reason:'spikeGrowthMoveFirst'});
  const session=new BattleSession(catalog,charged,charged.seed);
  expect(session.prepare(crossed).ok).toBe(true);
  const resolved=session.confirm();assert(resolved);
  session.finishPresentation(resolved.token);
  const packet=rollDie(charged.rng,4), save=rollDie(packet.rng,20);
  expect(unit(resolved.after,3).hp).toBe(mage.hp);
  expect(unit(resolved.after,3).falseLifeHp).toBe(temporary-packet.value);
  expect(resolved.after.rng).toEqual(save.rng);
  expect(resolved.events.map(e=>e.type).slice(0,4)).toEqual(['moved','spikeGrowthTriggered','temporaryHpAbsorbed','saveRolled']);
  expect(resolved.events.some(e=>e.type==='damaged')).toBe(false);
  const feedback=abilityPresentation(resolved.events,catalog).feedback.map(e=>e.text);
  expect(feedback).toContain('Spike Growth');
  expect(feedback).toContain(`${packet.value} absorbed (False Life)`);
  expect(eventText(resolved.events[1],()=> 'Mage')).toContain('enters Spike Growth');
  expect(session.canUndoMove).toBe(false);
  expect(session.undoMove()).toBeNull();
  expect(undoRecordedMove(charged,resolved.after,crossed,catalog)).toEqual({ok:false,reason:'invalidState'});
  const replay=replayCommandSequence(initial,[...history,crossed],catalog);assert(replay.ok);
  expect(replay.state).toEqual(resolved.after);
  expect(replayCommandSequence(initial,[...history,crossed,{type:'undoMove',unitId:3}],catalog)).toMatchObject({ok:false});

  // Undo is normally unavailable after taking an action (False Life), so use a
  // subsequent turn with the actual temporary HP still in the pool.
  const next=until(use(charged,wait(3),catalog).state,3,catalog);
  expect(unit(next,3).hasActed).toBe(false);
  const atRisk=new BattleSession(catalog,next,next.seed,undefined,true);
  expect(atRisk.prepare(crossed).ok).toBe(true);
  const atRiskMove=atRisk.confirm();assert(atRiskMove);
  atRisk.finishPresentation(atRiskMove.token);
  expect(atRiskMove.events.some(e=>e.type==='temporaryHpAbsorbed')).toBe(true);
  expect(unit(atRiskMove.after,3).hp).toBe(unit(next,3).hp);
  expect(atRiskMove.after.rng.cursor).toBe(next.rng.cursor+2);
  expect(unit(atRiskMove.after,3).falseLifeHp).toBeLessThan(unit(next,3).falseLifeHp!);
  expect(atRisk.canUndoMove).toBe(false);
  expect(atRisk.undoMove()).toBeNull();
  expect(undoRecordedMove(next,atRiskMove.after,crossed,catalog)).toEqual({ok:false,reason:'invalidState'});
  const safe=new BattleSession(catalog,next,next.seed,undefined,true);
  expect(safe.prepare(clean).ok).toBe(true);
  const safeMove=safe.confirm();assert(safeMove);
  safe.finishPresentation(safeMove.token);
  expect(safe.canUndoMove).toBe(true);
  expect(undoRecordedMove(next,safeMove.after,clean,catalog).ok).toBe(true);
  expect(safe.undoMove()).not.toBeNull();
});

it('uses ordered per-tile piercing then one Reflex save, excluding the origin and applying half move only through the next turn',()=>{
  const {catalog,initial}=fixture();
  const growing=use(until(initial,2,catalog),cast(),catalog).state;
  const enemy=until(growing,4,catalog);
  const pre=previewMove(enemy,move(4,3,4),catalog);assert(pre.ok);
  expect(pre.spikeCells).toEqual([xy(3,2),xy(3,3),xy(3,4)]);
  const prepared=withFaces(enemy,4,[4,2,1,4]);
  const speculative=previewMovePosition(prepared,move(4,3,4),catalog);assert(speculative.ok);
  expect(speculative.projectedState.rng).toEqual(prepared.rng);
  expect(unit(speculative.projectedState,4).hp).toBe(unit(prepared,4).hp);
  const after=use(prepared,move(4,3,4),catalog);
  expect(after.events.filter(e=>e.type==='spikeGrowthTriggered').map(e=>[e.cell,e.natural])).toEqual([
    [xy(3,2),4],[xy(3,3),2],[xy(3,4),1],
  ]);
  expect(after.events.filter(e=>e.type==='damaged').map(e=>[e.damage,e.physical])).toEqual([
    [2,{type:'piercing',response:'resistant'}],[1,{type:'piercing',response:'resistant'}],[1,{type:'piercing',response:'resistant'}],
  ]);
  expect(after.events.filter(e=>e.type==='saveRolled')).toMatchObject([{natural:4,modifier:1,dc:12,saved:false}]);
  expect(groupCombatFeedback(abilityPresentation(after.events,catalog).feedback)).toEqual([
    {unitId:4,kind:'guard',text:'Spike Growth\nSlowed · next move'},
    {unitId:4,kind:'result',text:'−2\n−1\n−1\nReflex save fails'},
  ]);
  expect(after.state.rng.cursor).toBe(prepared.rng.cursor+4);
  expect(unit(after.state,4).spikeSlowRound).toBe(after.state.round);
  const status=(state:BattleState)=>unitFeedback(new BattleSession(catalog,state,state.seed),unit(state,4)).status;
  let pending=use(after.state,wait(4),catalog).state;
  while(pending.round===after.state.round) pending=use(pending,wait(active(pending)),catalog).state;
  expect(active(pending)).not.toBe(4);
  expect(status(pending)).toContain('half movement next turn');
  const slow=until(pending,4,catalog);
  expect(status(slow)).toContain('half movement through this turn');
  const reach=previewMovement(slow,4,catalog);assert(reach.ok);
  expect(Math.max(...reach.cells.map(p=>p.cost))).toBe(Math.floor(catalog.enemies.goblin_grunt.stats.move/2));
  // This path starts on a spike, but only its safe destination is entered.
  const leaves=use(slow,move(4,3,5),catalog);
  expect(leaves.events).toMatchObject([{type:'moved'}]);
  expect(leaves.state.rng).toEqual(slow.rng);
  const recovered=use(leaves.state,wait(4),catalog);
  expect(recovered.events.map(e=>e.type)).toContain('spikeGrowthSlowExpired');
  expect(unit(recovered.state,4).spikeSlowRound).toBeUndefined();
  expect(status(recovered.state)).not.toContain('Spike Growth');

  const tie=use(withFaces(enemy,4,[3,3,3,11]),move(4,3,4),catalog);
  expect(tie.events.filter(e=>e.type==='saveRolled')).toMatchObject([{total:12,saved:true}]);
  expect(unit(tie.state,4).spikeSlowRound).toBeUndefined();
});

it('spikes survive the caster dying to their own step and expire at the skipped second Ranger slot',()=>{
  const {catalog,initial}=fixture(19,catalogFixture(),{ranger:1}), history:Command[]=[];
  const growing=use(until(initial,2,catalog,history),cast(),catalog,history).state;
  const losesRanger=use(growing,move(2,2,3),catalog,history);
  const {state}=losesRanger;
  expect(state.outcome).toBe('ongoing');
  expect(unit(state,2).hp).toBe(0);
  expect(active(state)).not.toBe(2);
  expect(state.commandCount).toBe(growing.commandCount+1);
  expect(state.rng.cursor).toBe(growing.rng.cursor+1);
  expect(losesRanger.events.map(e=>e.type)).toEqual(['moved','spikeGrowthTriggered','damaged','defeated','turnEnded','turnStarted']);
  expect(activeSpikeGrowthCells(state,catalog)).toEqual(cross);
  const warning=(snapshot:BattleState)=>{
    const resumed=BattleSession.fromSnapshot(catalog,snapshot);assert(resumed.ok);
    const {info,render}=hudTargetInfo(resumed.session,center);
    render('move');
    return info.textContent;
  };
  expect(warning(state)).toContain(`until the Ranger’s initiative slot in round ${growing.round+2}`);
  let before=state, expired=false;
  const casterSlot=state.initiative.indexOf(2);
  for(let i=0;i<13;i++){
    const next=use(before,wait(active(before)),catalog,history);
    if(next.events.some(e=>e.type==='spikeGrowthExpired')){
      expect(before.round<growing.round+2 || before.activeIndex<casterSlot).toBe(true);
      expect(next.state.round).toBe(growing.round+2);
      expect(next.state.activeIndex).toBeGreaterThan(casterSlot);
      expect(activeSpikeGrowthCells(next.state,catalog)).toEqual([]);
      expect(warning(before)).toContain('Spike Growth');
      expect(unit(next.state,2).spikeGrowth).toBeDefined(); // Spent use, not active terrain.
      expect(warning(next.state)).not.toContain('Spike Growth');
      expect(next.events.filter(e=>e.type==='spikeGrowthExpired')).toMatchObject([{unitId:2,cells:cross}]);
      const forward=use(next.state,wait(active(next.state)),catalog,history);
      expect(forward.events.some(e=>e.type==='spikeGrowthExpired')).toBe(false);
      const replay=replayCommandSequence(initial,history,catalog);assert(replay.ok);
      expect(replay.state).toEqual(forward.state);
      expired=true;break;
    }
    expect(activeSpikeGrowthCells(next.state,catalog)).toEqual(cross);
    before=next.state;
  }
  expect(expired).toBe(true);
});

it.each([1,18])('resolves charge crossings before any attack and replays them at %i HP', maxHp=>{
  const authored=catalogFixture('grass',true), arena=authored.maps[mapId];
  const orc={...authored.enemies.goblin_grunt,id:'orc_berserker' as const,
    stats:{...authored.enemies.goblin_grunt.stats,maxHp,move:5}};
  const spawns=arena.spawns.map(s=>s.id===4 ? {...s,side:'enemies' as const,unitId:orc.id} : s.id===1 ? {...s,y:5} : s);
  const {catalog,initial}=fixture(19,{...authored,
    enemies:{...authored.enemies,[orc.id]:orc},
    abilities:{...authored.abilities,[recklessCharge.id]:recklessCharge},
    maps:{...authored.maps,[mapId]:{...arena,spawns}}});
  const history:Command[]=[];
  const before=until(use(until(initial,2,catalog,history),cast(),catalog,history).state,4,catalog,history);
  const result=use(before,{type:'useAbility',unitId:4,abilityId:recklessCharge.id,target:{unitId:1}},catalog,history);
  const actor=unit(result.state,4), events=result.events.map(e=>e.type);
  expect(result.state.commandCount).toBe(before.commandCount+1);
  if (maxHp===1) {
    expect(actor).toMatchObject({hp:0,cell:xy(3,2)});
    expect(actor.recklessExposure).toBeUndefined();
    expect(events).not.toContain('attackRolled');
    expect(result.state.rng.cursor).toBe(before.rng.cursor+1);
    expect(active(result.state)).not.toBe(4);
  } else {
    expect(events.filter(e=>e==='spikeGrowthTriggered')).toHaveLength(3);
    expect(events.indexOf('attackRolled')).toBeGreaterThan(events.indexOf('saveRolled'));
    expect(actor.recklessExposure).toBe(before.round);
    expect(result.state.rng.cursor).toBe(before.rng.cursor+5);
  }
  expect(replayCommandSequence(initial,history,catalog)).toMatchObject({ok:true,state:result.state});
});

it('stops a lethal enemy path without future rolls or commands and discards its queued attack even on same-side handoff',()=>{
  const authored=catalogFixture('grass',true);
  const low={...authored,enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,
    stats:{...authored.enemies.goblin_grunt.stats,maxHp:1}}}};
  let found=false;
  for(let seed=1;seed<50;seed++){
    const {catalog,initial}=fixture(seed,low);
    const before=until(use(until(initial,2,catalog),cast(),catalog).state,4,catalog);
    if(before.initiative[(before.activeIndex+1)%before.initiative.length]!==5)continue;
    const planned=planEnemyTurn(before,4,catalog);assert(planned.ok);
    expect(planned.commands.map(c=>c.type)).toEqual(['move','useAbility','endTurn']);
    expect(planEnemyTurn({...before,rng:seedRng(seed+111)},4,catalog)).toEqual(planned);
    const simulated=runEnemyTurn(before,4,catalog);assert(simulated.ok);
    expect(simulated.commands).toEqual([planned.commands[0]]);
    expect(active(simulated.state)).toBe(5);
    expect(unit(simulated.state,4)).toMatchObject({hp:0,cell:xy(3,2)});
    expect(simulated.state.rng.cursor).toBe(before.rng.cursor+1);
    expect(simulated.events[0]).toEqual({type:'moved',unitId:4,path:[xy(3,1),xy(3,2)]});
    expect(simulated.events.some(e=>e.type==='saveRolled' || e.type==='abilityUsed')).toBe(false);
    expect(readBattleState(simulated.state,catalog).ok).toBe(true);
    const session=new BattleSession(catalog,before,before.seed,undefined,true);
    const crossing=session.nextEnemy();assert(crossing);
    expect(crossing.after).toEqual(simulated.state);
    session.finishPresentation(crossing.token);
    expect(session.phase).toBe('enemy');
    const next=session.nextEnemy();assert(next);
    expect(next.before).toEqual(crossing.after);
    expect(session.replay?.commands.at(-1)?.unitId).toBe(5);

    // A final enemy dying on a spike ends the battle without handing off.
    const final={...before,units:before.units.map(u=>u.id===5?{...u,hp:0}:u)};
    const finish=use(final,planned.commands[0],catalog);
    expect(finish.state.outcome).toBe('playerWin');
    expect(finish.events.at(-1)).toEqual({type:'battleEnded',outcome:'playerWin'});
    expect(finish.events.some(e=>e.type==='turnStarted')).toBe(false);
    expect(finish.state.units.every(u=>!u.spikeGrowth && u.spikeSlowRound===undefined)).toBe(true);
    found=true;break;
  }
  expect(found).toBe(true);
});

it('does not trigger Spike Growth when a real Driving Bash pushes a unit onto the patch',()=>{
  const authored=catalogFixture(), battleMap=authored.maps[mapId];
  const shoveBoard={...authored,maps:{...authored.maps,[mapId]:{...battleMap,spawns:battleMap.spawns.map(spawn=>
    spawn.id===1?{...spawn,x:3,y:0}:spawn)}}};
  const {catalog,initial}=fixture(19,shoveBoard);
  const before=until(use(until(initial,2,catalog),cast(),catalog).state,1,catalog);
  const prepared=withFaces(before,20,[20,1]);
  const push=use(prepared,{type:'useAbility',unitId:1,abilityId:DRIVING_BASH.id,target:{unitId:4}},catalog);
  expect(unit(push.state,4)).toMatchObject({hp:unit(before,4).hp,cell:xy(3,2)});
  expect(push.state.rng.cursor).toBe(prepared.rng.cursor+2);
  expect(push.events.map(e=>e.type)).toEqual(['abilityUsed','pushContested','pushed']);
});

it('reveals a legal empty patch in shared rail and radial controls, with no action on cancel',()=>{
  const {catalog,initial}=fixture(19,catalogFixture('blocked'));
  const state=until(initial,2,catalog), session=new BattleSession(catalog,state,state.seed,undefined,true);
  const controls=new BattleSelection(session);
  const patch=xy(1,4), blocked=xy(3,3);
  const centers=groundSpellCenters(session,SPIKE_GROWTH.id);assert(centers);
  expect(centers).toContainEqual(patch);
  expect(centers).not.toContainEqual(xy(2,3)); // forest, not grass or grass path
  expect(actionCommand(session,SPIKE_GROWTH.id,patch)).toEqual(cast(patch));
  const {document,ElementNode}=syntheticPartyDom();
  vi.stubGlobal('Option',class extends ElementNode {
    constructor(label:string,value:string){super('option');this.textContent=label;this.value=value;}
  });
  try {
    const select=document.createElement('select');
    const options=battleGroundTargetOptions(session,SPIKE_GROWTH.id,null,centers) as unknown as InstanceType<typeof ElementNode>[];
    select.replaceChildren(...options);
    expect(select.options.find(option=>option.value==='1,4')?.textContent).toBe('(1, 4) · Spike Growth');
    expect(select.options.some(option=>option.value==='3,3')).toBe(false); // blocked LOS despite vegetation
  } finally {vi.unstubAllGlobals();}
  controls.setAction(SPIKE_GROWTH.id); controls.selectCell(blocked);
  expect(controls.canConfirm()).toBe(false);
  expect(controls.overlays().find(o=>o.cell.x===3 && o.cell.y===3)).toMatchObject({selected:true,valid:false,reason:'blockedLos'});
  controls.selectCell(patch);
  expect(controls.canConfirm()).toBe(true);
  const area=previewSpikeGrowth(state,cast(patch),catalog);assert(area.ok);
  expect(controls.overlays().map(o=>o.cell)).toEqual(area.cells);
  expect(controls.message).toContain('allies, enemies and the caster');
  expect(friendlyFire(session,cast(patch))).toContain('if they move through');
  controls.clear();
  expect(session.confirm()).toBeNull();
  expect(session.state).toEqual(state);

  // Ground targeting does not require an occupant. Pointer gestures and
  // keyboard shortcuts share the same guarded special selection and intent.
  expect(selectableSpecials(session,patch).some(ability=>ability.id===SPIKE_GROWTH.id)).toBe(true);
  expect(controls.commitSpecial(patch,SPIKE_GROWTH.id)).toMatchObject({ok:true,commit:true});
  expect(session.pending).toEqual(cast(patch));
  const casted=session.confirm();assert(casted);
  session.finishPresentation(casted.token);
  expect(activeSpikeGrowthCells(session.state,catalog)).toEqual(area.cells);
  expect(session.state.rng).toEqual(state.rng);
  controls.clear();expect(activeSpikeGrowthCells(session.state,catalog)).toEqual(area.cells);
});

it('previews the real post-move origin and demands standalone confirmation for an exposed walk',()=>{
  const {catalog,initial}=fixture();
  const before=until(initial,2,catalog);
  const ranger=new BattleSession(catalog,before,before.seed,undefined,true), controls=new BattleSelection(ranger);
  const nearer=move(2,1,4), distant=xy(1,8);
  const plain=previewSpikeGrowth(before,cast(distant),catalog);
  expect(plain).toEqual({ok:false,reason:'outOfRange'});
  controls.startPlan();
  expect(controls.choosePlanDestination(nearer.to)).toBe(true);
  expect(controls.commitSpecial(nearer.to,SPIKE_GROWTH.id)).toMatchObject({ok:true,commit:false});
  controls.selectCell(distant);
  expect(ranger.pendingPlan).toEqual({move:nearer,ability:cast(distant)});
  const expected=previewSpikeGrowth(use(before,nearer,catalog).state,cast(distant),catalog);assert(expected.ok);
  expect(controls.overlays().map(o=>o.cell)).toEqual(expected.cells);
  expect(ranger.state).toEqual(before);

  const mageTurn=until(use(before,cast(),catalog).state,3,catalog);
  const mage=new BattleSession(catalog,mageTurn,mageTurn.seed,undefined,true), movement=new BattleSelection(mage);
  const risky=move(3,3,4), safe=move(3,2,5);
  expect(spikeCrossingWarning(mage,safe)).toBe('');
  movement.startPlan();
  expect(movement.choosePlanDestination(risky.to)).toBe(false);
  expect(movement.message).toContain('Cancel the plan');
  expect(mage.pendingPlan).toBeNull();
  movement.clear();
  expect(movement.aimSlice(risky.to,'move')).toMatchObject({ok:true,commit:true});
  expect(spikeCrossingWarning(mage,risky)).toMatch(/1 Spike Growth tile\..*cannot be undone/);
  movement.clear();
  expect(mage.confirm()).toBeNull();
  expect(mage.state).toEqual(mageTurn);
});

it('forecasts true scoped next enemy turns across initiative wrap without revealing seeded rolls',()=>{
  const authored=catalogFixture('grass',true);
  // The only immediate attack route to the Fighter is across the patch.
  const wounded={...authored,enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,
    stats:{...authored.enemies.goblin_grunt.stats,maxHp:1}}}};
  const seed=1;
  const {catalog,initial}=fixture(seed,wounded);
  const before=until(initial,2,catalog);
  expect(initial.initiative.indexOf(4)).toBeLessThan(initial.initiative.indexOf(2));
  const threatBefore=enemyThreats(before,catalog);assert(threatBefore.ok);
  expect(threatBefore.threats.find(t=>t.targetId===1)?.enemyIds).toContain(4);
  const growing=use(before,cast(),catalog).state, retained=structuredClone(growing);
  expect(activeSpikeGrowthCells(growing,catalog)).toEqual(cross);
  const crossed=enemyThreats(growing,catalog);assert(crossed.ok);
  expect(crossed.threats.find(t=>t.targetId===1)?.enemyIds??[]).not.toContain(4);
  expect(growing).toEqual(retained);

  // A living enemy who can survive must still be shown as possible even
  // when its earliest turn is in the next round, not an invalid rewound slot.
  const normal=fixture(seed,authored);
  const normalCast=use(until(normal.initial,2,normal.catalog),cast(),normal.catalog).state;
  const falseEarlier={...normalCast,activeIndex:normalCast.initiative.indexOf(4)};
  expect(readBattleState(falseEarlier,normal.catalog).ok).toBe(false);
  const laterThreat=enemyThreats(normalCast,normal.catalog);assert(laterThreat.ok);
  expect(laterThreat.threats.find(t=>t.targetId===1)?.enemyIds).toContain(4);
  expect(enemyThreats({...normalCast,rng:seedRng(77)},normal.catalog)).toEqual(laterThreat);

  let after=growing;
  while(after.round<growing.round+2 || active(after)!==2) {
    after=use(after,wait(active(after)),catalog).state;
  }
  expect(activeSpikeGrowthCells(after,catalog)).toEqual([]);
  const reopened=enemyThreats(after,catalog);assert(reopened.ok);
  expect(reopened.threats.find(t=>t.targetId===1)?.enemyIds).toContain(4);

  // At this snapshot the patch is still marked. It will, however, expire
  // before the upcoming enemy's slot, so the same 1 HP foe can be a threat.
  const opensSoon=fixture(4,wounded);
  const castsSoon=use(until(opensSoon.initial,2,opensSoon.catalog),cast(),opensSoon.catalog).state;
  let prior=castsSoon;
  while(prior.round<castsSoon.round+2 || active(prior)!==3) {
    prior=use(prior,wait(active(prior)),opensSoon.catalog).state;
  }
  expect(prior.initiative).toEqual([3,2,5,1,4]);
  expect(activeSpikeGrowthCells(prior,opensSoon.catalog)).toEqual(cross);
  const opensOnTurn=enemyThreats(prior,opensSoon.catalog);assert(opensOnTurn.ok);
  expect(opensOnTurn.threats.find(t=>t.targetId===1)?.enemyIds).toContain(4);
  expect(activeSpikeGrowthCells(prior,opensSoon.catalog)).toEqual(cross);
});

it('keeps the Spike Growth warning when a Move destination has only a defeated occupant',()=>{
  const {initial,catalog}=fixture();
  const growing=use(until(initial,2,catalog),cast(),catalog).state;
  const units=growing.units.map(u=>u.id===4?{...u,hp:0,cell:center}:u);
  const session=new BattleSession(catalog,{...growing,units},growing.seed);
  const {info,inspect,render}=hudTargetInfo(session,center);
  render('move');
  expect(info.textContent).toBe(`Spike Growth: entering harms either side until the Ranger’s initiative slot in round ${growing.round+2}.`);
  expect(inspect.hidden).toBe(true);
  expect(inspect.dataset.unitId).toBe('');
});
