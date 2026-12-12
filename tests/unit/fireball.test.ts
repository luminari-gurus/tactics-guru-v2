import { assert, expect, it, vi } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog, MapRecord, TerrainId } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility, previewFireball, previewMagicMissile } from '../../src/domain/combat';
import { RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { initializeDungeonBattle } from '../../src/domain/dungeon';
import { FALSE_LIFE, FALSE_LIFE_CANDIDATE } from '../../src/domain/falseLife';
import { FIREBALL, FIREBALL_CANDIDATE, scopedFireballProfile } from '../../src/domain/fireball';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE } from '../../src/domain/mageShield';
import { rollDie, seedRng } from '../../src/domain/rng';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { enemyThreats } from '../../src/domain/threat';
import { actionCommand, actionTargets, friendlyFire, groundSpellCenters, ownedAbilities } from '../../src/ui/battleActions';
import { BattleSelection, selectableSpecials } from '../../src/ui/battleSelection';
import { battleGroundTargetOptions, eventText, previewText } from '../../src/ui/hud';
import { previewTacticalPlan } from '../../src/domain/tacticalPlan';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { groupCombatFeedback } from '../../src/phaser/combatFeedbackLayout';
import { drawFireballImpact, fireballImpactAlpha, fireballImpactCells } from '../../src/phaser/fireballImpact';
import { runContext } from '../helpers/runItemFixtures';

const scope={policy:CLASS_FEAT_PROGRESSION_VERSION,mode:'local-dungeon',runId:'fireball-scope',revision:9} as const;
const mapId='map:forest_ruins', before=runContext.catalog, map=before.maps[mapId];
const xy=(x:number,y:number)=>({x,y}), center=xy(3,3);
const cast=(cell=center)=>({type:'useAbility',unitId:3,abilityId:FIREBALL.id,target:{cell}} as const);
const shield={type:'useAbility',unitId:3,abilityId:MAGE_SHIELD.id,target:{unitId:3}} as const;
const life={type:'useAbility',unitId:3,abilityId:FALSE_LIFE.id,target:{unitId:3}} as const;
const move=(unitId:number,x:number,y:number)=>({type:'move',unitId,to:xy(x,y)} as const);
const wait=(unitId:number)=>({type:'endTurn',unitId} as const);
const active=(state:BattleState)=>state.initiative[state.activeIndex];
const unit=(state:BattleState,id:number)=>state.units.find(u=>u.id===id)!;
const ownership={consumables:[],equipment:[],assignments:[]};

type Health={fighter?:number;ranger?:number;mage?:number};
function authored({terrain,foe=25,farFoe=true}:{
  terrain?:(x:number,y:number)=>TerrainId;foe?:number;farFoe?:boolean}={}):ContentCatalog {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:2,y:2},
    {id:2,side:'heroes',unitId:'ranger',x:1,y:5},
    {id:3,side:'heroes',unitId:'mage',x:1,y:3},
    {id:4,side:'enemies',unitId:'goblin_grunt',x:4,y:3},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:5,y:3},
    ...(farFoe?[{id:6,side:'enemies',unitId:'goblin_grunt',x:7,y:6} as const]:[]),
  ];
  return {...before,
    maps:{...before.maps,[mapId]:{...map,spawns,cells:map.cells.map(tile=>({...tile,elevation:0,terrainId:terrain?.(tile.x,tile.y)??'grass'}))}},
    enemies:{...before.enemies,goblin_grunt:{...before.enemies.goblin_grunt,damageTraits:{piercing:'resistant',bludgeoning:'vulnerable'},
      stats:{...before.enemies.goblin_grunt.stats,maxHp:foe,dexterity:2}}},
  };
}
function witness(pick:typeof FIREBALL_CANDIDATE|'class-feat:mage:haste'|null=FIREBALL_CANDIDATE,hp:Health={}) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='mage'?840:0,hp:hp[heroId]??12}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const save=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='mage'?[
    {earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE},
    ...(pick?[{earnedTier:6 as const,candidateId:pick}]:[]),
  ]:[]})),context);
  assert(save.ok);
  const admission={...scope,checkpoint:'exact-isolated-fireball-ready-9'};
  return {admission,source:{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:save.text,party} as const};
}
function fixture(seed=19,base=authored(),hp?:Health) {
  const {admission,source}=witness(FIREBALL_CANDIDATE,hp);
  const projected=projectClassFeatBattle(admission,source,base);assert(projected);
  const {catalog}=projected;
  const initial=initializeDungeonBattle(mapId,seed,catalog,projected.party,ownership,false);assert(initial);
  return {catalog,initial};
}
function use(state:BattleState,command:Command,catalog:ContentCatalog,history:Command[]=[]){
  const result=dispatch(state,command,catalog);assert(result.ok,JSON.stringify({command,result}));
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  history.push(command);return result;
}
function until(state:BattleState,id:number,catalog:ContentCatalog,history:Command[]=[]){
  for(let i=0;i<=state.units.length;i++){
    if(active(state)===id)return state;
    state=use(state,wait(active(state)),catalog,history).state;
  }
  throw Error('No living actor');
}

it('issues only the exact saved Mage L6 choice, not a pending, opposite, copied or foreign choice',()=>{
  const base=authored(), {admission,source}=witness(), pending=witness(null), other=witness('class-feat:mage:haste');
  expect(admitClassFeatCombatOption(admission,source.context,base,'mage',FIREBALL_CANDIDATE,pending.source.featText)).toBe('admitted');
  expect(admitClassFeatCombatOption(admission,source.context,base,'mage','class-feat:mage:haste',pending.source.featText)).toBe('admitted');
  const unpicked=projectClassFeatBattle(pending.admission,pending.source,base);assert(unpicked);
  expect(unpicked.catalog.abilities[FIREBALL.id]).toBeUndefined();
  const peer=projectClassFeatBattle(other.admission,other.source,base);assert(peer);
  expect(peer.catalog.abilities[FIREBALL.id]).toBeUndefined();
  expect(peer.catalog.abilities['ability:haste']).toBeDefined();
  for(const rejected of [null,{...admission,runId:'other'},{...admission,revision:8},{...admission,checkpoint:'other'}])
    expect(projectClassFeatBattle(rejected,source,base)).toBeNull();
  expect(projectClassFeatBattle(admission,{...source,phase:'reward'},base)).toBeNull();
  expect(projectClassFeatBattle(admission,{...source,hasActiveBattle:true},base)).toBeNull();
  expect(projectClassFeatBattle({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},base)).toBeNull();
  expect(projectClassFeatBattle(admission,source,{...base,abilities:{...base.abilities,[FIREBALL.id]:FIREBALL}})).toBeNull();
  const checkpoint='another-issued-checkpoint';
  const reissued=projectClassFeatBattle({...admission,checkpoint},{...source,checkpoint},base);assert(reissued);
  const {catalog,initial}=fixture();
  expect(scopedFireballProfile(catalog)).toBe(FIREBALL);
  expect(catalog.abilities[MAGE_SHIELD.id]).toBe(MAGE_SHIELD);
  expect(catalog.abilities[FALSE_LIFE.id]).toBe(FALSE_LIFE);
  expect(catalog.abilities['ability:magic_missile'].kind).toBe('magicMissile');
  expect(catalog.abilities['ability:haste']).toBeUndefined();
  expect(readBattleState(initial,reissued.catalog).ok).toBe(false);
  expect(contentVersion({...catalog})).toBe(contentVersion(catalog));
  expect(readBattleState(initial,{...catalog}).ok).toBe(false);
  expect(dispatch(until(initial,1,catalog),{...cast(),unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  const spoof={...initial,units:initial.units.map(u=>u.id===1?{...u,fireballCastRound:initial.round}:u)};
  expect(readBattleState(spoof,catalog).ok).toBe(false);
});

it('clips the deterministic radius through terrain, sharing the exact cells and living occupants with a read-only friendly warning',()=>{
  const wall=(x:number,y:number)=>x===3&&y===2 || x===4&&y===2 || x===3&&y===4 || x===4&&y===4;
  const {catalog,initial}=fixture(19,authored({terrain:(x,y)=>wall(x,y)?'forest':'grass'}));
  const ready=until(initial,3,catalog), state=structuredClone(ready);
  const preview=previewFireball(ready,cast(),catalog);assert(preview.ok);
  expect(preview.cells).toEqual([xy(2,2),xy(1,3),xy(2,3),xy(3,3),xy(4,3),xy(5,3),xy(2,4)]);
  expect(preview.targets.map(t=>t.unitId)).toEqual([1,3,4,5]);
  expect(previewText(preview)).toMatch(/Friendly fire:.*Fighter #1 \(ally\).*Mage #3 \(caster\)/);
  expect(previewAbility(ready,cast(),catalog)).toEqual(preview);
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true);
  expect(session.prepare(cast())).toEqual(preview);
  session.cancel();
  expect(session.confirm()).toBeNull();
  expect(session.state).toEqual(state);
  expect(previewFireball(ready,cast(xy(3,2)),catalog)).toEqual({ok:false,reason:'blockedBlastCenter'});
  expect(previewFireball(ready,cast(xy(4,1)),catalog)).toEqual({ok:false,reason:'blockedLos'});
  expect(previewFireball(ready,cast(xy(1,3)),catalog)).toEqual({ok:false,reason:'outOfRange'});
  expect(previewFireball(ready,cast(xy(20,20)),catalog)).toEqual({ok:false,reason:'outOfBounds'});
  expect(ready).toEqual(state);
  const result=use(ready,cast(),catalog);
  expect(result.events.find(event=>event.type==='fireballBurst')).toMatchObject({cells:preview.cells});
  expect(result.events.filter(e=>e.type==='saveRolled').map(e=>e.unitId)).toEqual(preview.targets.map(t=>t.unitId));
});

it('uses one committed footprint, never an aimed, canceled, or remounted cast',()=>{
  const {catalog,initial}=fixture(19,authored({foe:1}),{mage:1,fighter:1});
  const ready=until(initial,3,catalog);
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true);
  const preview=session.prepare(cast()); assert(preview.ok && 'kind' in preview && preview.kind==='fireball');
  expect(fireballImpactCells(session.events)).toEqual([]);
  session.cancel();
  expect(session.confirm()).toBeNull();
  expect(fireballImpactCells(session.events)).toEqual([]);
  expect(session.prepare(cast()).ok).toBe(true);
  const step=session.confirm(); assert(step);
  const committed=step.events.find(event=>event.type==='fireballBurst'); assert(committed);
  const readOnly=Object.freeze([...step.events,committed]);
  expect(fireballImpactCells(readOnly)).toBe(committed.cells);
  expect(fireballImpactCells(readOnly)).toEqual(preview.cells);
  expect(step.events.filter(e=>e.type==='defeated').map(e=>e.unitId)).toContain(3);
  // This result has one visual footprint even with simultaneous friendly/self
  // outcomes, or if a duplicated event is accidentally inspected.
  expect(step.events.filter(e=>e.type==='saveRolled').map(e=>e.unitId)).toEqual([1,3,4,5]);
  expect(session.confirm()).toBeNull();
  session.finishPresentation(step.token);
  const remount=BattleSession.fromSnapshot(catalog,step.after); assert(remount.ok);
  expect(fireballImpactCells(remount.session.events)).toEqual([]);
});

it('renders the same clearly shaped flare in reduced motion without fading',()=>{
  const calls:string[]=[];
  const graphics=new Proxy({}, { get:(_target,method)=>()=>{
    calls.push(String(method)); return graphics;
  }});
  drawFireballImpact(graphics as Parameters<typeof drawFireballImpact>[0]);
  expect(calls.filter(name=>name==='closePath')).toHaveLength(2);
  expect(calls.filter(name=>name==='strokePath')).toHaveLength(3);
  expect([0,0.5,1].map(progress=>fireballImpactAlpha(progress,true))).toEqual([1,1,1]);
  expect([0,0.5,1].map(progress=>fireballImpactAlpha(progress,false))).toEqual([1,0.75,0]);
});

it('rolls one typed 4d6 pool and stable Dexterity saves, ignores armor and physical reactions, consumes only action, and replays',()=>{
  const {catalog,initial}=fixture(19,authored(),{mage:31}), log:Command[]=[];
  const ready=until(initial,3,catalog,log);
  const missile={type:'useAbility',unitId:3,abilityId:'ability:magic_missile',target:{missileTargets:[4,4,4]}} as const;
  const old=previewMagicMissile(ready,missile,catalog);assert(old.ok);expect(old.missileCount).toBe(3);
  const casted=use(ready,cast(),catalog,log);
  let rng=ready.rng;
  const dice=Array.from({length:4},()=>{
    const draw=rollDie(rng,6);rng=draw.rng;return draw.value;
  });
  const damage=dice.reduce((sum,face)=>sum+face,0);
  expect(casted.events.find(e=>e.type==='fireballBurst')).toMatchObject({dice,damage});
  const saves=casted.events.filter(e=>e.type==='saveRolled');
  expect(saves.map(e=>e.unitId)).toEqual([1,3,4,5]);
  for(const save of saves){
    const draw=rollDie(rng,20);rng=draw.rng;
    expect(save).toMatchObject({natural:draw.value,dc:12,saved:draw.value+save.modifier>=12});
    expect(casted.events.find(e=>e.type==='damaged' && e.unitId===save.unitId)).toEqual({
      type:'damaged',unitId:save.unitId,damageType:'fire',damage:save.saved?Math.floor(damage/2):damage,hp:unit(casted.state,save.unitId).hp,
    });
  }
  expect(casted.events.some(e=>e.type==='attackRolled' || e.type==='markConsumed')).toBe(false);
  const labels=groupCombatFeedback(abilityPresentation(casted.events,catalog).feedback);
  expect(labels).toEqual(saves.map(({unitId,saved})=>({
    unitId,kind:'result',text:`Reflex save ${saved?'succeeds':'fails'}\n−${saved?Math.floor(damage/2):damage}`,
  })));
  for(const id of [2,6])expect(unit(casted.state,id)).toEqual(unit(ready,id));
  expect(casted.state.rng).toEqual(rng);
  expect(unit(casted.state,3)).toMatchObject({hasActed:true,hasMoved:false,fireballCastRound:ready.round});
  const damageEvent=casted.events.find(e=>e.type==='damaged');assert(damageEvent);
  expect(eventText(damageEvent,()=> 'unit')).toContain('fire damage');
  const walked=use(casted.state,move(3,1,2),catalog,log);
  const next=until(use(walked.state,wait(3),catalog,log).state,3,catalog,log);
  expect(dispatch(next,cast(),catalog)).toEqual({ok:false,reason:'useExhausted'});
  expect(replayCommandSequence(initial,log,catalog)).toMatchObject({ok:true,state:next});
});

it('clips odd damage at a tied save after a true prior False Life cast, and does not let Shield block Fireball',()=>{
  const {catalog,initial}=fixture(19,authored(),{mage:31});
  const ready=until(initial,3,catalog);
  const castLife=use(ready,life,catalog).state;
  const mageTurn=until(use(castLife,wait(3),catalog).state,3,catalog);
  const castShield=use(mageTurn,shield,catalog).state;
  const charged=until(use(castShield,wait(3),catalog).state,3,catalog);
  expect(unit(charged,3).mageShield).toBeTruthy();
  const temp=unit(charged,3).falseLifeHp!;
  const modifier=catalog.heroes.mage.stats.dexterity;
  let exact:BattleState|undefined;
  for(let seed=1;seed<1000;seed++){
    const original=seedRng(seed);let rng=original,total=0;
    for(let i=0;i<4;i++){const roll=rollDie(rng,6);total+=roll.value;rng=roll.rng;}
    const first=rollDie(rng,20), mage=rollDie(first.rng,20);
    if(total%2===1 && Math.floor(total/2)<=temp && mage.value+modifier===12){exact={...charged,rng:original};break;}
  }
  assert(exact);
  const result=use(exact,cast(),catalog);
  const burst=result.events.find(e=>e.type==='fireballBurst');assert(burst);
  expect(result.events).toContainEqual(expect.objectContaining({type:'saveRolled',unitId:3,total:12,saved:true}));
  expect(result.events).toContainEqual(expect.objectContaining({type:'temporaryHpAbsorbed',unitId:3,amount:Math.floor(burst.damage/2)}));
  expect(result.events.some(e=>e.type==='missileBlocked' || e.type==='damaged' && e.unitId===3)).toBe(false);
  expect(unit(result.state,3).hp).toBe(unit(exact,3).hp);
  expect(unit(result.state,3).falseLifeHp).toBe(temp-Math.floor(burst.damage/2));
  expect(groupCombatFeedback(abilityPresentation(result.events,catalog).feedback).filter(label=>label.unitId===3))
    .toEqual([{unitId:3,kind:'result',text:`Reflex save succeeds\n${Math.floor(burst.damage/2)} absorbed (False Life)`}]);
});

it('adopts all packets despite lethal self-cast, advances to a living actor once, and keeps the next session phase valid',()=>{
  const {catalog,initial}=fixture(19,authored({foe:1}),{fighter:1,mage:1});
  const log:Command[]=[];
  const ready=until(initial,3,catalog,log);
  const session=new BattleSession(catalog,ready,ready.seed,undefined,true);
  expect(session.prepare(cast()).ok).toBe(true);
  const acted=session.confirm();assert(acted);
  session.finishPresentation(acted.token);
  const result=use(ready,cast(),catalog,log);
  expect(result.events.filter(e=>e.type==='defeated').map(e=>e.unitId)).toEqual([1,3,4,5]);
  const labels=groupCombatFeedback(abilityPresentation(acted.events,catalog).feedback);
  for (const id of [1,3,4,5]) {
    expect(labels.filter(label=>label.unitId===id)).toEqual([
      {unitId:id,kind:'result',text:expect.stringMatching(/^Reflex save (?:succeeds|fails)\n−\d+$/)},
      {unitId:id,kind:'defeat',text:'Defeated'},
    ]);
  }
  expect(result.state.outcome).toBe('ongoing');
  expect(result.state.commandCount).toBe(ready.commandCount+1);
  expect(result.state.rng.cursor).toBe(ready.rng.cursor+8);
  const afterCaster=[...ready.initiative.slice(ready.activeIndex+1),...ready.initiative.slice(0,ready.activeIndex)];
  const newActor=afterCaster.find(id=>[2,6].includes(id))!;
  expect(active(result.state)).toBe(newActor);
  expect(result.state.round).toBe(ready.round+Number(ready.initiative.indexOf(newActor)<ready.activeIndex));
  expect(result.events.filter(e=>e.type==='turnStarted')).toEqual([{type:'turnStarted',unitId:newActor,round:result.state.round}]);
  expect(unit(result.state,newActor)).toMatchObject({hasMoved:false,hasActed:false});
  expect(session.phase).toBe(newActor===2?'player':'enemy');
  expect(session.state).toEqual(result.state);
  expect(replayCommandSequence(initial,log,catalog)).toMatchObject({ok:true,state:result.state,events:expect.any(Array)});
});

it('ends terminal and mutual defeats without manufacturing a turn and fails atomically near the RNG limit',()=>{
  for(const ranger of [0,12]){
    const {catalog,initial}=fixture(19,authored({foe:1,farFoe:false}),{fighter:1,mage:1,ranger});
    const ready=until(initial,3,catalog), blast=use(ready,cast(),catalog);
    expect(blast.state.outcome).toBe(ranger?'playerWin':'playerLoss');
    expect(blast.events.at(-1)).toEqual({type:'battleEnded',outcome:blast.state.outcome});
    expect(blast.events.some(e=>e.type==='turnStarted')).toBe(false);
    expect(unit(blast.state,3).fireballCastRound).toBeUndefined();
  }
  const {catalog,initial}=fixture(), ready=until(initial,3,catalog);
  const cursor=RULE_BOUNDS.cursor.max-5;
  const [a,b,c]=ready.rng.words;
  const capped={...ready,rng:{cursor,words:[a,b,c,(cursor%UINT32_RANGE+RNG_WARMUP_DRAWS+1)%UINT32_RANGE] as const}};
  const preserved=structuredClone(capped);
  expect(readBattleState(capped,catalog).ok).toBe(true);
  expect(previewFireball(capped,cast(),catalog).ok).toBe(true);
  expect(dispatch(capped,cast(),catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(capped).toEqual(preserved);
});

it('previews planned range from the moved cell and gracefully permits a legal empty blast',()=>{
  const {catalog,initial}=fixture(), ready=until(initial,3,catalog);
  const nearer=move(3,2,3), distant=cast(xy(7,3));
  expect(previewFireball(ready,distant,catalog)).toEqual({ok:false,reason:'outOfRange'});
  const plan=previewTacticalPlan(ready,nearer,distant,catalog);assert(plan.ok);
  const moved=use(ready,nearer,catalog).state;
  expect(plan.preview).toEqual(previewFireball(moved,distant,catalog));
  const empty=cast(xy(1,8)), preview=previewFireball(ready,empty,catalog);assert(preview.ok);
  expect(preview.targets).toEqual([]);
  const result=use(ready,empty,catalog);
  expect(result.events.map(e=>e.type)).toEqual(['abilityUsed','fireballBurst']);
  expect(fireballImpactCells(result.events)).toEqual(preview.cells);
  expect(result.state.rng.cursor).toBe(ready.rng.cursor+4);
  expect(unit(result.state,3).hasActed).toBe(true);
});

it('offers only issued Fireball ground targets and shows the clipped preview before rail or radial confirmation',()=>{
  const {catalog,initial}=fixture(19,authored({terrain:(x,y)=>x===3 && y===2?'forest':'grass'}));
  const state=until(initial,3,catalog), session=new BattleSession(catalog,state,state.seed,undefined,true);
  const controls=new BattleSelection(session);
  const snapshot=structuredClone(state);
  const area=previewFireball(state,cast(),catalog); assert(area.ok);
  expect(ownedAbilities(session)).toContain(FIREBALL);
  expect(actionTargets(session,FIREBALL.id)).toEqual([]);
  expect(actionCommand(session,FIREBALL.id,center)).toEqual(cast());
  const centers=groundSpellCenters(session,FIREBALL.id);assert(centers);
  expect(centers).toContainEqual(center);
  expect(centers).not.toContainEqual(xy(3,2));
  vi.stubGlobal('Option',class {constructor(readonly label:string,readonly value:string){}});
  try {
    const options=battleGroundTargetOptions(session,FIREBALL.id,null,centers);
    expect(options.find(o=>o.value==='3,3')?.label).toContain('Fireball');
    expect(options.find(o=>o.value==='4,1')).toBeUndefined(); // blocked line of sight
  } finally {vi.unstubAllGlobals();}
  controls.setAction(FIREBALL.id);
  controls.selectCell(xy(3,2));
  expect(controls.canConfirm()).toBe(false);
  expect(controls.overlays().find(o=>o.selected)?.reason).toBe('blockedBlastCenter');
  controls.selectCell(center);
  expect(session.pending).toEqual(cast());
  expect(controls.overlays().map(o=>o.cell)).toEqual(area.cells);
  expect(controls.message.match(/Friendly fire/g)).toHaveLength(1);
  expect(controls.message).toMatch(/Fighter #1 \(ally\).*Mage #3 \(caster\).*Goblin Grunt #4.*Goblin Grunt #5/);
  expect(friendlyFire(session,cast())).toContain('Friendly fire');
  controls.clear();
  expect(session.confirm()).toBeNull();
  expect(selectableSpecials(session,center)).toContain(FIREBALL);
  expect(controls.commitSpecial(center,FIREBALL.id)).toMatchObject({ok:true,commit:true});
  expect(session.pending).toEqual(cast());
  controls.clear();
  expect(session.state).toEqual(snapshot);
  expect(session.events).toEqual([]);
  expect(friendlyFire(session,cast(xy(5,3)))).toBe('');
  expect(friendlyFire(session,cast(xy(1,8)))).toBe('');
  const unissued:BattleSession=Object.create(session,{catalog:{value:{...catalog}}});
  expect(ownedAbilities(unissued)).not.toContain(FIREBALL);
  expect(groundSpellCenters(unissued,FIREBALL.id)).toBeNull();
  expect(actionCommand(unissued,FIREBALL.id,center)).toBeNull();
});

it('warns about the moved caster, not the vacated tile, and cancels a planned Fireball without spending either budget',()=>{
  const {catalog,initial}=fixture(), before=until(initial,3,catalog);
  const session=new BattleSession(catalog,before,before.seed,undefined,true), controls=new BattleSelection(session);
  const step=move(3,2,3), near=xy(4,3);
  expect(friendlyFire(session,cast(near))).toBe('');
  controls.startPlan();expect(controls.choosePlanDestination(step.to)).toBe(true);
  expect(controls.commitSpecial(step.to,FIREBALL.id)).toMatchObject({ok:true,commit:false});
  controls.selectCell(near);
  expect(session.pendingPlan).toEqual({move:step,ability:cast(near)});
  expect(friendlyFire(session,cast(near))).toContain('Friendly fire');
  expect(controls.message).toContain('Mage #3 (caster)');
  const expected=previewFireball(use(before,step,catalog).state,cast(near),catalog); assert(expected.ok);
  expect(controls.overlays().map(o=>o.cell)).toEqual(expected.cells);
  controls.clear();
  expect(session.confirmPlan()).toBeNull();
  expect(session.state).toEqual(before);
});

it('keeps Danger truthful for a pre-caster enemy whose next legal turn wraps past this cast round',()=>{
  const {catalog,initial}=fixture(19,authored(),{mage:31});
  const ready=until(initial,3,catalog);
  const after=use(ready,cast(xy(1,8)),catalog).state, retained=structuredClone(after);
  const enemy=4;
  expect(after.initiative.indexOf(enemy),JSON.stringify(after.initiative)).toBeLessThan(after.activeIndex);
  expect(readBattleState({...after,activeIndex:after.initiative.indexOf(enemy)},catalog).ok).toBe(false);
  const forecast=enemyThreats(after,catalog);assert(forecast.ok);
  const next=until(use(after,wait(3),catalog).state,enemy,catalog);
  expect(next.round).toBe(after.round+1);
  const walk=move(enemy,3,2);
  const melee={type:'useAbility',unitId:enemy,abilityId:'ability:basic_attack',target:{unitId:1}} as const;
  expect(previewTacticalPlan(next,walk,melee,catalog).ok).toBe(true);
  expect(forecast.threats.find(row=>row.targetId===1)?.enemyIds).toContain(enemy);
  expect(enemyThreats({...after,rng:seedRng(555)},catalog)).toEqual(forecast);
  expect(after).toEqual(retained);
});
