import { assert, expect, it, vi } from 'vitest';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility } from '../../src/domain/combat';
import { D20_SIDES, HEIGHT_ATTACK_MODIFIER, RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE, scopedMageShieldProfile } from '../../src/domain/mageShield';
import { rollDie, seedRng } from '../../src/domain/rng';
import { SCORCHING_RAY, SCORCHING_RAY_CANDIDATE, scopedScorchingRayProfile } from '../../src/domain/scorchingRay';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { BoardRenderer } from '../../src/phaser/BoardRenderer';
import { combatPresentationTiming } from '../../src/phaser/combatPace';
import { previewText } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

vi.mock('phaser', () => ({ default: {} }));
vi.mock('../../src/ui/combatPacePreference', () => ({ readCombatPacePreference: () => 'normal' }));

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'scorching-ray-mechanics'} as const;
const grant={...scope,revision:4,checkpoint:'reviewed-scorching-ray'};
const mapId='map:forest_ruins', authored=runContext.catalog;
const ray={type:'useAbility',unitId:3,abilityId:SCORCHING_RAY.id,target:{unitId:4}} as const;
const missile={...ray,abilityId:'ability:magic_missile'} as const;
const mark={...ray,unitId:2,abilityId:'ability:mark_target'} as const;
const move={type:'move',unitId:3,to:{x:3,y:2}} as const;
const unit=(state:BattleState,id:number)=>state.units.find(row=>row.id===id)!;

function baseAt(power=16):ContentCatalog {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:2,y:3},{id:2,side:'heroes',unitId:'ranger',x:5,y:5},
    {id:3,side:'heroes',unitId:'mage',x:3,y:3},{id:4,side:'enemies',unitId:'goblin_grunt',x:5,y:3},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:7,y:3},{id:6,side:'enemies',unitId:'goblin_grunt',x:8,y:3},
    {id:7,side:'enemies',unitId:'goblin_archer',x:3,y:5},{id:8,side:'enemies',unitId:'goblin_grunt',x:4,y:3},
  ];
  const map=authored.maps[mapId];
  return {...authored,maps:{...authored.maps,[mapId]:{...map,spawns,cells:map.cells.map(cell=>({...cell,
    terrainId:cell.x===3&&cell.y===4?'forest' as const:'grass' as const,
    elevation:cell.x===3&&cell.y===3?1:0,
  }))}},heroes:{...authored.heroes,mage:{...authored.heroes.mage,stats:{...authored.heroes.mage.stats,power}}},
  enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,
    stats:{...authored.enemies.goblin_grunt.stats,maxHp:60,armorClass:17}}}};
}

function selectedSource({rayPick=true,falseLife=false,shield=true,marked=false,revision=grant.revision,level5=false}={}) {
  const fresh=freshLocalDungeonFeatSnapshot(scope.runId,34);
  const party=fresh.party.map(hero=>({...hero,xp:hero.heroId==='mage'?(level5?600:360):hero.heroId==='ranger'&&marked?60:0}));
  const context={...scope,revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const seeded=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='mage'?[
    {earnedTier:2,candidateId:shield?MAGE_SHIELD_CANDIDATE:'class-feat:mage:frost-snare'},
    ...(rayPick?[{earnedTier:4,candidateId:falseLife?'class-feat:mage:false-life':SCORCHING_RAY_CANDIDATE}]:[]),
  ]:heroId==='ranger'&&marked?[{earnedTier:2,candidateId:'class-feat:ranger:mark-target'}]:[]}));
  const feats=encodeClassFeatSave(seeded,context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision},featText:feats.text},scope);
  assert(text);
  const loaded=decodeLocalDungeonFeatSnapshot(text,scope);assert(loaded);
  return {checkpoint:grant.checkpoint,context,phase:loaded.snapshot.world.phase,hasActiveBattle:false,
    featText:loaded.snapshot.featText,party:loaded.snapshot.party} as const;
}
function selected(options?:Parameters<typeof selectedSource>[0],base=baseAt()) {
  const projection=projectClassFeatBattle(grant,selectedSource(options),base);assert(projection);
  return projection.catalog;
}
function use(state:BattleState,command:Command,catalog:ContentCatalog,log:Command[] = []) {
  const result=dispatch(state,command,catalog);assert(result.ok,JSON.stringify(result));
  expect(readBattleState(result.state,catalog).ok).toBe(true);
  log.push(command);
  return result;
}
function until(state:BattleState,actor:number,catalog:ContentCatalog,log:Command[] = []) {
  for (let i=0;i<=state.units.length;i++) {
    const unitId=state.initiative[state.activeIndex];
    if (unitId===actor) return state;
    state=use(state,{type:'endTurn',unitId},catalog,log).state;
  }
  throw Error('Expected active unit');
}
function begin(catalog:ContentCatalog) {
  const created=createBattle(mapId,19,catalog);assert(created.ok);
  const log:Command[]=[];
  return {initial:created.state,mage:until(created.state,3,catalog,log),log};
}
function seededFace(face:number) {
  for (let seed=1;seed<1000;seed++) {
    const rng=seedRng(seed);
    if (rollDie(rng,D20_SIDES).value===face) return rng;
  }
  throw Error('Expected seeded d20 face');
}

it('projects an exact saved L4 Ray plus its L2 predecessor only in the issued local battle',()=>{
  const base=baseAt(), pending=selectedSource({rayPick:false}), saved=selectedSource();
  const ordinary=projectClassFeatBattle(grant,pending,base);assert(ordinary);
  expect(ordinary.catalog.abilities[SCORCHING_RAY.id]).toBeUndefined();
  expect(dispatch(begin(ordinary.catalog).mage,ray,ordinary.catalog)).toEqual({ok:false,reason:'unknownAbility'});
  for (const id of [SCORCHING_RAY_CANDIDATE,'class-feat:mage:false-life'])
    expect(admitClassFeatCombatOption(grant,pending.context,base,'mage',id,pending.featText)).toBe('admitted');
  const alternative=projectClassFeatBattle(grant,selectedSource({falseLife:true}),base);assert(alternative);
  expect(alternative.catalog.abilities[SCORCHING_RAY.id]).toBeUndefined();
  for (const admission of [null,{...grant,checkpoint:'other'},{...grant,revision:1},{...grant,runId:'other'}])
    expect(projectClassFeatBattle(admission,saved,base)).toBeNull();
  for (const source of [{...saved,phase:'reward' as const},{...saved,hasActiveBattle:true},
    {...saved,context:{...saved.context,mode:'short-run' as const}}])
    expect(projectClassFeatBattle(grant,source,base)).toBeNull();
  const collision={...base,abilities:{...base.abilities,[SCORCHING_RAY.id]:SCORCHING_RAY}};
  expect(projectClassFeatBattle(grant,saved,collision)).toBeNull();
  const missing={...base,abilities:{...base.abilities}};
  delete missing.abilities['ability:frost_snare'];
  expect(projectClassFeatBattle(grant,saved,missing)).toBeNull();
  expect(createBattle(mapId,19,collision)).toEqual({ok:false,reason:'invalidState'});
  const markerOnly={...base,classFeatMageL4:{abilityId:SCORCHING_RAY.id,checkpointDigest:'unissued'}};
  expect(createBattle(mapId,19,markerOnly)).toEqual({ok:false,reason:'invalidState'});

  const projection=projectClassFeatBattle(grant,saved,base);assert(projection);
  expect(projection.party[2].learned).toEqual(['ability:basic_attack','ability:magic_missile','ability:scorching_ray','ability:shield']);
  const {catalog}=projection, {initial,mage,log}=begin(catalog);
  expect(scopedScorchingRayProfile(catalog)).toBe(SCORCHING_RAY);
  expect(scopedMageShieldProfile(catalog)).toBe(MAGE_SHIELD);
  expect(catalog.abilities['ability:frost_snare']).toBeUndefined();
  expect(catalog.abilities['ability:magic_missile']).toMatchObject({casterLevel:4,rangeMin:1,rangeMax:5});
  expect(Object.isFrozen(catalog.maps[mapId].cells[0])).toBe(true);
  expect(Object.isFrozen(base.maps[mapId].cells[0])).toBe(false);
  const copy=Object.freeze({...catalog});
  expect(contentVersion(copy)).toBe(contentVersion(catalog));
  expect(readBattleState(mage,copy).ok).toBe(false);
  expect(dispatch(mage,ray,copy)).toEqual({ok:false,reason:'invalidState'});
  const next=projectClassFeatBattle({...grant,revision:5},selectedSource({revision:5}),base);assert(next);
  expect(readBattleState(mage,next.catalog).ok).toBe(false);
  const other={...grant,checkpoint:'other-valid-checkpoint'};
  const changed=projectClassFeatBattle(other,{...saved,checkpoint:other.checkpoint},base);assert(changed);
  expect(readBattleState(mage,changed.catalog).ok).toBe(false);
  const selfShield={...ray,abilityId:MAGE_SHIELD.id,target:{unitId:3}} as const;
  const warded=use(mage,selfShield,catalog,log);
  expect(unit(warded.state,3).mageShield).toMatchObject({remaining:2});
  const accepted=use(until(use(warded.state,{type:'endTurn',unitId:3},catalog,log).state,3,catalog,log),ray,catalog,log);
  const replay=replayCommandSequence(initial,log,catalog);assert(replay.ok);
  expect(replay.state).toEqual(accepted.state);
  expect(replay.events.slice(-accepted.events.length)).toEqual(accepted.events);
  expect(replayCommandSequence(initial,log,copy).ok).toBe(false);
});

it('uses one action without charging movement, and rejects unrelated targets without spending its use',()=>{
  const catalog=selected({shield:false}), {initial,mage}=begin(catalog);
  expect(catalog.abilities['ability:frost_snare']).toMatchObject({requiredLevel:2});
  expect(catalog.abilities[MAGE_SHIELD.id]).toBeUndefined();
  const planned=previewAbility(mage,ray,catalog);
  expect(planned).toMatchObject({ok:true,kind:'scorchingRay',scorchingRay:{dice:4,sides:6,damageType:'fire'},
    roll:{armorClass:17,bonus:catalog.heroes.mage.stats.accuracy+HEIGHT_ATTACK_MODIFIER}});
  expect(previewText(planned)).toContain('4d6 fire damage (double on critical)');
  for (const target of [5,8]) expect(previewAbility(mage,{...ray,target:{unitId:target}},catalog).ok).toBe(true);
  const saved=structuredClone(mage);
  for (const [target,reason] of [[{unitId:1},'sameSide'],[{unitId:3},'sameSide'],[{unitId:6},'outOfRange'],
    [{unitId:7},'blockedLos'],[{unitId:9},'missingTarget'],[{missileTargets:[4,5]},'wrongTargetKind'],
    [{cell:{x:4,y:3}},'wrongTargetKind']] as const)
    expect(dispatch(mage,{...ray,target},catalog)).toEqual({ok:false,reason});
  const corpse={...mage,units:mage.units.map(u=>u.id===4?{...u,hp:0}:u)};
  expect(dispatch(corpse,ray,catalog)).toEqual({ok:false,reason:'targetDefeated'});
  expect(dispatch(mage,{...ray,unitId:1},catalog)).toEqual({ok:false,reason:'notActiveUnit'});
  const fighter=until(initial,1,catalog);
  expect(dispatch(fighter,{...ray,unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  expect(dispatch({...fighter,units:fighter.units.map(u=>u.id===3?{...u,hp:0}:u)},ray,catalog)).toEqual({ok:false,reason:'unitDefeated'});
  expect(mage).toEqual(saved);
  const moved=use(mage,move,catalog);
  expect(unit(use(moved.state,ray,catalog).state,3)).toMatchObject({hasActed:true,hasMoved:true,scorchingRayUsed:true});
  const cast=use(mage,ray,catalog);
  expect(unit(cast.state,3)).toMatchObject({hasActed:true,hasMoved:false,scorchingRayUsed:true});
  expect(dispatch(cast.state,ray,catalog)).toEqual({ok:false,reason:'alreadyActed'});
  const afterMove=use(cast.state,move,catalog);
  const next=until(use(afterMove.state,{type:'endTurn',unitId:3},catalog).state,3,catalog);
  expect(unit(next,3)).toMatchObject({hasActed:false,hasMoved:false,scorchingRayUsed:true});
  expect(dispatch(next,ray,catalog)).toEqual({ok:false,reason:'useExhausted'});
  expect(previewAbility(next,missile,catalog)).toMatchObject({ok:true,missileCount:2});
  expect(unit(begin(catalog).mage,3)).not.toHaveProperty('scorchingRayUsed');
});

it.each([[1,'miss'],[7,'miss'],[12,'hit'],[20,'critical']] as const)('uses one ordinary d20 at %s and exact damage/Mark effects', (face,result)=>{
  const catalog=selected({marked:true},baseAt(16)), {initial}=begin(catalog);
  const marked=use(until(initial,2,catalog),mark,catalog);
  const mage=until(marked.state,3,catalog), input={...mage,rng:seededFace(face)};
  const preview=previewAbility(input,ray,catalog);
  expect(preview).toMatchObject({ok:true,roll:{markBonus:2,bonus:catalog.heroes.mage.stats.accuracy+HEIGHT_ATTACK_MODIFIER+2,armorClass:17}});
  const attack=rollDie(input.rng,20);
  let rng=attack.rng, expected=0;
  if (result!=='miss') for(let i=0;i<4;i++) {
    const die=rollDie(rng,6);expected+=die.value;rng=die.rng;
  }
  if (result==='critical') expected*=2;
  const accepted=use(input,ray,catalog);
  expect(accepted.state.rng).toEqual(rng);
  expect(accepted.state.commandCount).toBe(input.commandCount+1);
  expect(accepted.events.map(event=>event.type)).toEqual(['abilityUsed','attackRolled','markConsumed',...(expected?['damaged']:[])]);
  expect(accepted.events[1]).toMatchObject({result,natural:face,armorClass:17});
  expect(accepted.events[2]).toEqual({type:'markConsumed',unitId:4,sourceId:2});
  expect(accepted.events.filter(e=>e.type==='damaged')).toEqual(expected?[{type:'damaged',unitId:4,damage:expected,hp:60-expected}]:[]);
  const {signature,feedback}=abilityPresentation(accepted.events,catalog);
  expect(signature).toEqual({kind:'scorching_ray',actorId:3,targetId:4,missed:result==='miss',guarded:false});
  const presentation={kind:'signature',signatureKind:signature!.kind,hasFeedback:feedback.length>0} as const;
  for(const pace of ['normal','fast'] as const){
    const timing=combatPresentationTiming(presentation,pace,false);
    expect(timing.durationMs-timing.resultHoldMs!).toBe(pace==='normal'?560:280);
    expect(timing.resultHoldMs).toBe(pace==='normal'?900:450);
    expect(combatPresentationTiming(presentation,pace,true).durationMs).toBe(pace==='normal'?1600:800);
  }
  const label={hit:'Hit',critical:'Critical',miss:'Miss'}[result];
  expect(feedback).toEqual([{unitId:4,kind:'result',text:`Scorching Ray · ${label}${expected?` · −${expected}`:''}`}]);
  expect(unit(accepted.state,4)).not.toHaveProperty('markedBy');
  expect(unit(accepted.state,3).scorchingRayUsed).toBe(true);
});

it('keeps a named stationary Scorching Ray result in the reduced-motion hold',()=>{
  const catalog=selected(), {mage}=begin(catalog);
  const {events}=use({...mage,rng:seededFace(1)},ray,catalog);
  const {signature,feedback}=abilityPresentation(events,catalog);
  const timing=combatPresentationTiming({kind:signature?'signature':'feedback',signatureKind:signature?.kind,hasFeedback:feedback.length>0},'normal',true);
  expect(timing).toMatchObject({kind:'signature',reducedMotion:true,durationMs:1600});
  expect(feedback).toEqual([{unitId:4,kind:'result',text:'Scorching Ray · Miss'}]);
});

it('cancels a visible Ray result during the post-impact hold and ignores late completion', async () => {
  const catalog = selected();
  const before = { ...begin(catalog).mage, rng: seededFace(1) };
  const { state: after, events } = use(before, ray, catalog);
  const present = vi.fn(), stop = vi.fn();
  const label = {
    scene: {}, destroy: vi.fn(), setResolution() { return this; }, setOrigin() { return this; },
    setDepth() { return this; }, setVisible: vi.fn().mockReturnThis(),
  };
  const graphics = { scene: {}, destroy: vi.fn(), clear: vi.fn(), setDepth() { return this; } };
  type TweenConfig = {
    targets: { progress: number }; duration: number; completeDelay: number;
    onUpdate(): void; onComplete(): void;
  };
  const add = vi.fn((_config: TweenConfig) => ({ stop }));
  const renderer: BoardRenderer = Object.assign(Object.create(BoardRenderer.prototype), {
    catalog, present, reducedMotion: { matches: false }, view: { scale: 1 },
    scene: { add: { text: () => label, graphics: () => graphics }, tweens: { add } },
    root: { scene: {}, add: vi.fn(), sort: vi.fn() },
    byCell: new Map(catalog.maps[mapId].cells.map(cell => [`${cell.x},${cell.y}`, cell])),
    images: new Map(before.units.map(u => [u.id, { displayHeight: 64 }])),
    effectLabels: [], layoutFeedback: vi.fn(), publish: vi.fn(),
    feedbackBounds: () => [], criticalImpactReport: () => [],
  });

  const playback = renderer.animate(before, after, events);
  const completed = vi.fn();
  const done = playback.done.then(completed);
  const [tween] = add.mock.calls[0];
  expect(tween).toMatchObject({ duration: 560, completeDelay: 900 });
  // Phaser delivers the last update before waiting out completeDelay.
  vi.stubGlobal('document', { querySelector: () => ({ dataset: { battleReport: '{}' } }) });
  try {
    tween.targets.progress = 1;
    tween.onUpdate();
  } finally {
    vi.unstubAllGlobals();
  }
  await Promise.resolve();
  expect(completed).not.toHaveBeenCalled();
  expect(label.setVisible).toHaveBeenLastCalledWith(true);
  expect(label.destroy).not.toHaveBeenCalled();
  expect(present).toHaveBeenCalledTimes(1);

  playback.cancel();
  await done;
  expect(stop).toHaveBeenCalled();
  expect(label.destroy).toHaveBeenCalled();
  expect(graphics.destroy).toHaveBeenCalled();
  expect(present).toHaveBeenLastCalledWith(after, [], null);
  playback.cancel();
  tween.onComplete();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(label.destroy).toHaveBeenCalledTimes(1);
  expect(graphics.destroy).toHaveBeenCalledTimes(1);
  expect(present).toHaveBeenCalledTimes(2);
});

it('rejects damage RNG exhaustion atomically, but a legal miss needs only the d20',()=>{
  const catalog=selected(), {mage}=begin(catalog);
  const cursor=RULE_BOUNDS.cursor.max-1, counter=(cursor%UINT32_RANGE+RNG_WARMUP_DRAWS+1)%UINT32_RANGE;
  const lastRoll=(face:number)=>({...mage,rng:{cursor,words:[(face-1-counter)>>>0,0,1,counter] as const}});
  const hit=lastRoll(20), before=structuredClone(hit);
  expect(dispatch(hit,ray,catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(hit).toEqual(before);
  const miss=use(lastRoll(1),ray,catalog);
  expect(miss.state.rng.cursor).toBe(RULE_BOUNDS.cursor.max);
  expect(unit(miss.state,3).scorchingRayUsed).toBe(true);
  expect(unit(miss.state,4).hp).toBe(60);
});

it('ends combat after one defeated target and never accepts a spent marker in an ordinary or fabricated initial battle',()=>{
  const catalog=selected(), {initial,mage}=begin(catalog);
  const only={...mage,rng:seededFace(20),units:mage.units.map(u=>u.side==='enemy'?{...u,hp:u.id===4?1:0}:u)};
  const result=use(only,ray,catalog);
  expect(result.state.outcome).toBe('playerWin');
  expect(result.events.filter(event=>event.type==='defeated')).toEqual([{type:'defeated',unitId:4}]);
  expect(result.events.at(-1)).toEqual({type:'battleEnded',outcome:'playerWin'});
  const forge=(state:BattleState,id:number)=>({...state,units:state.units.map(u=>u.id===id?{...u,scorchingRayUsed:true}:u)});
  expect(readBattleState(forge(initial,3),catalog).ok).toBe(false);
  expect(readBattleState(forge({...mage,commandCount:1},2),catalog).ok).toBe(false);
  const legacy=baseAt(), existing=begin(legacy).mage;
  expect(readBattleState(forge({...existing,commandCount:1},3),legacy).ok).toBe(false);
  expect(dispatch(existing,ray,legacy)).toEqual({ok:false,reason:'unknownAbility'});
});

it('keeps Magic Missile unchanged at L4 and keeps its existing L5 third missile',()=>{
  const catalog=selected(), ordinary=projectClassFeatBattle(grant,selectedSource({rayPick:false}),baseAt());assert(ordinary);
  const before=begin(catalog).mage, old=begin(ordinary.catalog).mage;
  const accepted=use(before,missile,catalog), expected=use(old,missile,ordinary.catalog);
  expect(accepted.events).toEqual(expected.events);
  expect(accepted.state.units).toEqual(expected.state.units);
  expect(accepted.state.rng).toEqual(expected.state.rng);
  const level5=selected({level5:true});
  expect(previewAbility(begin(level5).mage,missile,level5)).toMatchObject({ok:true,missileCount:3});
});

it('shows the applied Weakened modifier in both Ray forecast and ordinary AC attack result',()=>{
  const base=baseAt(), map=base.maps[mapId];
  const withShaman={...base,maps:{...base.maps,[mapId]:{...map,
    spawns:map.spawns.map(spawn=>spawn.id===5 && spawn.side==='enemies' ? {...spawn,unitId:'goblin_shaman' as const} : spawn),
  }}};
  const catalog=selected(undefined,withShaman);
  const {initial,mage}=begin(catalog);
  const plain=previewAbility(mage,ray,catalog);
  assert(plain.ok && 'kind' in plain && plain.kind==='scorchingRay');
  const shaman=until(initial,5,catalog);
  const hex={type:'useAbility',unitId:5,abilityId:'ability:weakening_hex',target:{unitId:3}} as const;
  const cursed=use({...shaman,rng:seededFace(1)},hex,catalog).state;
  const ready=until(cursed,3,catalog), weakened=previewAbility(ready,ray,catalog);
  assert(weakened.ok && 'kind' in weakened && weakened.kind==='scorchingRay');
  expect(weakened.roll).toMatchObject({bonus:plain.roll.bonus-2,armorClass:plain.roll.armorClass});
  expect(weakened.roll.bonusBreakdown?.modifiers).toContainEqual({kind:'weakened',amount:-2});
  expect(previewText(weakened)).toContain('Weakened −2');
  const result=use({...ready,rng:seededFace(20)},ray,catalog);
  expect(result.events.find(event=>event.type==='attackRolled')).toMatchObject({
    bonus:weakened.roll.bonus,armorClass:weakened.roll.armorClass,bonusBreakdown:weakened.roll.bonusBreakdown,
  });
});
