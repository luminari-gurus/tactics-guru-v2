import { assert, expect, it } from 'vitest';
import type { ContentCatalog, MapRecord } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility } from '../../src/domain/combat';
import { D20_SIDES, RNG_WARMUP_DRAWS, RULE_BOUNDS, UINT32_RANGE } from '../../src/domain/constants';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { MANYSHOT, MANYSHOT_CANDIDATE, scopedManyshotProfile } from '../../src/domain/manyshot';
import { POINT_BLANK_SHOT } from '../../src/domain/pointBlankShot';
import { RAPID_SHOT, RAPID_SHOT_CANDIDATE } from '../../src/domain/rapidShot';
import { rollDie, seedRng } from '../../src/domain/rng';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleState, Command } from '../../src/domain/types';
import { abilityPresentation } from '../../src/phaser/abilityPresentation';
import { previewText } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'manyshot-mechanics'} as const;
const grant={...scope,revision:6,checkpoint:'reviewed-manyshot-fixture'};
const mapId='map:forest_ruins', authored=runContext.catalog, map=authored.maps[mapId];
const shot={type:'useAbility',unitId:2,abilityId:MANYSHOT.id,target:{unitId:4}} as const;
const high={...shot,abilityId:'ability:high_shot'} as const;
const mark={...shot,abilityId:'ability:mark_target'} as const;
const move={type:'move',unitId:2,to:{x:3,y:2}} as const;
const unit=(state:BattleState,id:number)=>state.units.find(row=>row.id===id)!;

function base(raised=true): ContentCatalog {
  const spawns:MapRecord['spawns']=[
    {id:1,side:'heroes',unitId:'fighter',x:1,y:6},{id:2,side:'heroes',unitId:'ranger',x:3,y:3},
    {id:3,side:'heroes',unitId:'mage',x:2,y:6},{id:4,side:'enemies',unitId:'goblin_grunt',x:5,y:3},
    {id:5,side:'enemies',unitId:'goblin_grunt',x:7,y:3},{id:6,side:'enemies',unitId:'goblin_archer',x:3,y:5},
  ];
  return {...authored,maps:{...authored.maps,[mapId]:{...map,spawns,cells:map.cells.map(cell=>({...cell,
    terrainId:cell.x===3&&cell.y===4?'forest' as const:'grass' as const,
    elevation:raised&&cell.x===3&&cell.y===3?1:0,
  }))}},enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,
    stats:{...authored.enemies.goblin_grunt.stats,maxHp:40}}}};
}
function tagged(picked=true, earlier: typeof POINT_BLANK_SHOT.id | typeof RAPID_SHOT_CANDIDATE | 'class-feat:ranger:pinning-shot'=POINT_BLANK_SHOT.id) {
  const fresh=freshLocalDungeonFeatSnapshot(scope.runId,34);
  const party=fresh.party.map(hero=>({...hero,xp:hero.heroId==='ranger'?840:0}));
  const context={...scope,revision:grant.revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='ranger'?[
    {earnedTier:2,candidateId:'class-feat:ranger:mark-target'},
    {earnedTier:4,candidateId:earlier},
    ...(picked?[{earnedTier:6,candidateId:MANYSHOT_CANDIDATE}]:[]),
  ]:[]}));
  const feats=encodeClassFeatSave(ledgers,context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fresh,party,world:{...fresh.world,revision:context.revision},featText:feats.text},scope);
  assert(text);
  const loaded=decodeLocalDungeonFeatSnapshot(text,scope);assert(loaded);
  return {checkpoint:grant.checkpoint,context,phase:loaded.snapshot.world.phase,hasActiveBattle:false,
    featText:loaded.snapshot.featText,party:loaded.snapshot.party} as const;
}
function selected(earlier?: Parameters<typeof tagged>[1], raised?:boolean) {
  const result=projectClassFeatBattle(grant,tagged(true,earlier),base(raised));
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
function seedFace(face:number) {
  for(let seed=1;seed<1_000;seed++) {
    const rng=seedRng(seed);
    if(rollDie(rng,D20_SIDES).value===face)return rng;
  }
  throw Error('Expected d20 face');
}
function begin(catalog:ContentCatalog) {
  const created=createBattle(mapId,19,catalog);assert(created.ok);
  const log:Command[]=[];
  return {initial:created.state, ranger:until(created.state,2,catalog,log), log};
}

it('issues only the exact scoped saved selection and not the unpicked option',()=>{
  const pending=tagged(false), chosen=tagged(), authored=base();
  for (const id of [MANYSHOT_CANDIDATE,'class-feat:ranger:entangle'])
    expect(admitClassFeatCombatOption(grant,pending.context,authored,'ranger',id,pending.featText)).toBe('admitted');
  const unpicked=projectClassFeatBattle(grant,pending,authored); assert(unpicked);
  expect(unpicked.catalog.abilities[MANYSHOT.id]).toBeUndefined();
  expect(dispatch(begin(unpicked.catalog).ranger,shot,unpicked.catalog)).toEqual({ok:false,reason:'unknownAbility'});
  for(const admission of [null,{...grant,checkpoint:'other'},{...grant,revision:5},{...grant,runId:'other'}])
    expect(projectClassFeatBattle(admission,chosen,authored)).toBeNull();
  for(const source of [{...chosen,phase:'reward' as const},{...chosen,hasActiveBattle:true},
    {...chosen,context:{...chosen.context,mode:'short-run' as const}}])
    expect(projectClassFeatBattle(grant,source,authored)).toBeNull();
  const reserved={...authored,abilities:{...authored.abilities,[MANYSHOT.id]:MANYSHOT}};
  expect(projectClassFeatBattle(grant,chosen,reserved)).toBeNull();

  const view=projectClassFeatBattle(grant,chosen,authored);assert(view);
  const {catalog}=view, {initial,ranger,log}=begin(catalog);
  expect(view.party[1].learned).toEqual(['ability:basic_attack','ability:high_shot','ability:manyshot','ability:mark_target']);
  expect(scopedManyshotProfile(catalog)).toBe(MANYSHOT);
  expect(Object.isFrozen(catalog.maps[mapId].cells[0])).toBe(true);
  expect(Object.isFrozen(authored.maps[mapId].cells[0])).toBe(false);
  const copy={...catalog};
  expect(contentVersion(copy)).toBe(contentVersion(catalog));
  expect(readBattleState(initial,copy).ok).toBe(false);
  expect(replayCommandSequence(initial,[...log,shot],copy).ok).toBe(false);

  const accepted=use(ranger,shot,catalog,log);
  const replay=replayCommandSequence(initial,log,catalog);assert(replay.ok);
  expect(replay.state).toEqual(accepted.state);
  expect(replay.events.slice(-accepted.events.length)).toEqual(accepted.events);

  const custom={...authored,abilities:{...authored.abilities,[MANYSHOT.id]:{...authored.abilities[high.abilityId],id:MANYSHOT.id}}};
  expect(projectClassFeatBattle(grant,chosen,custom)).toBeNull();
  const ordinary=use(begin(custom).ranger,shot,custom);
  expect(ordinary.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
  expect(abilityPresentation(ordinary.events, custom).feedback[0]?.text).not.toContain('arrows');
});

it('enforces close bow targeting and permits one ordinary move before or after the standard action',()=>{
  const catalog=selected(RAPID_SHOT_CANDIDATE), {initial,ranger}=begin(catalog);
  const highPreview=previewAbility(ranger,high,catalog), preview=previewAbility(ranger,shot,catalog);
  assert(highPreview.ok && 'damage' in highPreview && preview.ok && 'damage' in preview);
  expect(preview).toMatchObject({bonus:highPreview.bonus-4,damage:highPreview.damage-2,manyshot:{arrows:2}});
  expect(previewText(preview)).toContain('Both arrows hit');
  expect(previewText(preview)).toContain('on first arrow only');
  for (const [target,reason] of [[{unitId:5},'outOfRange'],[{unitId:6},'blockedLos'],[{unitId:1},'sameSide'],
    [{missileTargets:[4,5]},'wrongTargetKind'],[{unitId:7},'missingTarget']] as const)
    expect(dispatch(ranger,{...shot,target},catalog)).toEqual({ok:false,reason});
  expect(dispatch(until(initial,1,catalog),{...shot,unitId:1},catalog)).toEqual({ok:false,reason:'abilityNotOwned'});
  const adjacent=use(ranger,{...move,to:{x:4,y:3}},catalog);
  expect(dispatch(adjacent.state,shot,catalog)).toEqual({ok:false,reason:'outOfRange'});

  const moved=use(ranger,move,catalog);
  const movedShot=use(moved.state,shot,catalog);
  expect(unit(movedShot.state,2)).toMatchObject({hasActed:true,hasMoved:true});
  expect(dispatch(moved.state,{...shot,abilityId:RAPID_SHOT.id},catalog)).toEqual({ok:false,reason:'alreadyMoved'});
  const shotFirst=use(ranger,shot,catalog);
  expect(unit(shotFirst.state,2)).toMatchObject({hasActed:true,hasMoved:false});
  const afterMove=use(shotFirst.state,move,catalog);
  expect(unit(afterMove.state,2)).toMatchObject({hasActed:true,hasMoved:true,cell:move.to});
  expect(dispatch(afterMove.state,shot,catalog)).toEqual({ok:false,reason:'alreadyActed'});
});

it.each([1,12,20])('resolves one shared d20 (%s), separate damage, and a single Mark consumption',face=>{
  const catalog=selected(POINT_BLANK_SHOT.id,false), bare=selected('class-feat:ranger:pinning-shot',false);
  const {ranger}=begin(catalog), ordinary=begin(bare).ranger;
  const close=previewAbility(ranger,shot,catalog), normal=previewAbility(ordinary,shot,bare);
  assert(close.ok&&'damage' in close&&normal.ok&&'damage' in normal);
  expect(close).toMatchObject({bonus:normal.bonus+1,damage:normal.damage+1,criticalDamage:normal.criticalDamage+2});
  const marked=use(ranger,mark,catalog);
  const start=until(use(marked.state,{type:'endTurn',unitId:2},catalog).state,2,catalog);
  const before={...start,rng:seedFace(face)}, copy=structuredClone(before);
  const planned=previewAbility(before,shot,catalog);
  expect(planned).toMatchObject({ok:true,bonus:close.bonus+2,markBonus:2});
  assert(planned.ok && 'bonusBreakdown' in planned);
  expect(previewText(planned)).toContain('Mark +2 (consumed on roll) · Point-Blank Shot +1 · Manyshot −4');
  const accepted=use(before,shot,catalog);
  expect(before).toEqual(copy);
  expect(accepted.state.rng).toEqual(rollDie(before.rng,D20_SIDES).rng);
  expect(accepted.events.filter(event=>event.type==='attackRolled')).toMatchObject([
    {targetId:4,natural:face,bonus:close.bonus+2,manyshot:true,result:face===20?'critical':face===1?'miss':'hit',
      bonusBreakdown:planned.bonusBreakdown},
  ]);
  expect(accepted.events.filter(event=>event.type==='markConsumed')).toEqual([{type:'markConsumed',unitId:4,sourceId:2}]);
  expect(unit(accepted.state,4)).not.toHaveProperty('markedBy');
  const first=face===20?close.criticalDamage:close.damage, damage=face===1?[]:[first,close.damage];
  expect(accepted.events.flatMap(event=>event.type==='damaged'?[event.damage]:[])).toEqual(damage);
  expect(unit(accepted.state,4).hp).toBe(40-damage.reduce((sum,d)=>sum+d,0));
  expect(abilityPresentation(accepted.events, catalog).feedback[0]?.text).toBe(face===1?'Both arrows miss':
    `${face===20?'First arrow critical':'Both arrows hit'} · −${first+close.damage} total`);
});

it('settles both simultaneous packets and one defeat, with atomic one-die exhaustion',()=>{
  const catalog=selected(), {ranger}=begin(catalog);
  const fragile={...ranger,units:ranger.units.map(u=>u.id===4?{...u,hp:1}:u),rng:seedFace(20)};
  const shotDown=use(fragile,shot,catalog);
  expect(shotDown.events.map(event=>event.type)).toEqual(['abilityUsed','attackRolled','damaged','damaged','defeated']);
  expect(shotDown.events.filter(event=>event.type==='damaged')).toMatchObject([{unitId:4,hp:0},{unitId:4,hp:0}]);
  expect(unit(shotDown.state,5)).toEqual(unit(fragile,5));
  const dead={...fragile,units:fragile.units.map(u=>u.id===4?{...u,hp:0}:u)};
  expect(dispatch(dead,shot,catalog)).toEqual({ok:false,reason:'targetDefeated'});

  const preview=previewAbility(ranger,shot,catalog);assert(preview.ok&&'damage' in preview);
  const needsBoth={...ranger,units:ranger.units.map(u=>u.id===4?{...u,hp:preview.damage+1}:u),rng:seedFace(19)};
  expect(use(needsBoth,shot,catalog).events.slice(-3)).toEqual([
    {type:'damaged',unitId:4,damage:preview.damage,hp:1},
    {type:'damaged',unitId:4,damage:preview.damage,hp:0},
    {type:'defeated',unitId:4},
  ]);
  const terminal={...fragile,units:fragile.units.map(u=>u.id===5||u.id===6?{...u,hp:0}:u)};
  expect(use(terminal,shot,catalog).events.slice(-2)).toEqual([
    {type:'defeated',unitId:4},{type:'battleEnded',outcome:'playerWin'},
  ]);
  const cursor=RULE_BOUNDS.cursor.max-1;
  const oneLeft={cursor,words:[0,0,0,(cursor%UINT32_RANGE+RNG_WARMUP_DRAWS+1)%UINT32_RANGE] as const};
  const accepted=use({...ranger,rng:oneLeft},shot,catalog);
  expect(accepted.state.rng.cursor).toBe(RULE_BOUNDS.cursor.max);
  const exhausted={...ranger,rng:accepted.state.rng}, before=structuredClone(exhausted);
  expect(dispatch(exhausted,shot,catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(exhausted).toEqual(before);
});
