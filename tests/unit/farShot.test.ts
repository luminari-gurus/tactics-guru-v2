import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { attackAbilities } from '../../src/content/abilities';
import { classFeatCandidates } from '../../src/content/classFeatCandidates';
import { HERO_IDS } from '../../src/content/constants';
import type { AbilityId, ContentCatalog, MapRecord } from '../../src/content/types';
import { contentVersion, readBattleState } from '../../src/domain/battle';
import { admitClassFeatCombatOption, projectClassFeatBattle, projectSyntheticFarShotBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { previewAbility, previewAttack } from '../../src/domain/combat';
import { REPLAY_FORMAT_VERSION } from '../../src/domain/constants';
import { FAR_SHOT_CANDIDATE, FAR_SHOT_HIGH_SHOT, scopedFarShotHighShot } from '../../src/domain/farShot';
import { MANYSHOT } from '../../src/domain/manyshot';
import { POINT_BLANK_SHOT } from '../../src/domain/pointBlankShot';
import { RAPID_SHOT, RAPID_SHOT_CANDIDATE } from '../../src/domain/rapidShot';
import { rollDie } from '../../src/domain/rng';
import { createBattle, dispatch, replayBattle } from '../../src/domain/turns';
import type { BattleEvent, BattleState, Command } from '../../src/domain/types';
import { actionCommand, farShotNote, ownedAbilities } from '../../src/ui/battleActions';
import { BattleSelection } from '../../src/ui/battleSelection';
import { hoverPreview } from '../../src/ui/targetPreview';
import { runContext } from '../helpers/runItemFixtures';

const scope={policy:CLASS_FEAT_PROGRESSION_VERSION,mode:'local-dungeon',runId:'far-shot-witness',revision:10} as const;
const mapId='map:forest_ruins';
const spawns:MapRecord['spawns']=[
  {id:1,side:'heroes',unitId:'fighter',x:1,y:3},
  {id:2,side:'heroes',unitId:'ranger',x:1,y:2},
  {id:3,side:'heroes',unitId:'mage',x:1,y:4},
  ...[2,6,7,8,3].map((x,index)=>({id:index+4,side:'enemies' as const,unitId:'goblin_grunt' as const,x,y:2})),
];
const content=runContext.catalog,map=content.maps[mapId];
const base=(wall=false):ContentCatalog=>({...content,maps:{...content.maps,[mapId]:{...map,spawns,
  cells:map.cells.map(tile=>({...tile,elevation:0,terrainId:wall&&tile.x===4&&tile.y===2?'forest':'grass'}))}}});
const shot=attackAbilities['ability:high_shot'];
const attack=(targetId:number,abilityId:AbilityId=shot.id)=>({type:'useAbility',abilityId,unitId:2,target:{unitId:targetId}} as const);
const active=(state:BattleState)=>state.initiative[state.activeIndex];

function checkpoint(learned:boolean,pointBlank=false,pin=false) {
  const party=HERO_IDS.map(heroId=>({heroId,xp:heroId==='ranger'?1800:0,hp:8}));
  const context={...scope,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const save=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:heroId==='ranger'?[
    {earnedTier:2,candidateId:pin?'class-feat:ranger:pinning-shot':'class-feat:ranger:mark-target'},
    {earnedTier:4,candidateId:pointBlank?POINT_BLANK_SHOT.id:RAPID_SHOT_CANDIDATE},
    {earnedTier:6,candidateId:'class-feat:ranger:manyshot'},{earnedTier:8,candidateId:'class-feat:ranger:barkskin'},
    ...(learned?[{earnedTier:10 as const,candidateId:FAR_SHOT_CANDIDATE}]:[]),
  ]:[]})),context);
  assert(save.ok);
  const admission={...scope,checkpoint:'far-shot-selected-synthetic'};
  return {admission,source:{context,checkpoint:admission.checkpoint,phase:'ready',hasActiveBattle:false,featText:save.text,party} as const};
}
function prepared(catalog:ContentCatalog) {
  const created=createBattle(mapId,19,catalog);assert(created.ok);
  const initial=created.state,commands:Command[]=[],events:BattleEvent[]=[];
  let ready=initial;
  for(let count=0;active(ready)!==2&&count<ready.units.length;count++){
    const command={type:'endTurn',unitId:active(ready)} as const;
    const next=dispatch(ready,command,catalog);assert(next.ok);
    commands.push(command);events.push(...next.events);ready=next.state;
  }
  expect(active(ready)).toBe(2);
  return {initial,ready,commands,events};
}
function witness(pointBlank=false,wall=false,pin=false) {
  const authored=base(wall), {admission,source}=checkpoint(true,pointBlank,pin), pending=checkpoint(false,pointBlank,pin);
  const scoped=projectSyntheticFarShotBattle(admission,source,authored);
  const ordinary=projectClassFeatBattle(pending.admission,pending.source,authored);
  assert(scoped&&ordinary);
  return {scoped:scoped.catalog,ordinary:ordinary.catalog};
}

it('only issues an exact selected synthetic Ranger; ordinary and copied catalogs cannot use the wider bow',()=>{
  const {admission,source}=checkpoint(true), pending=checkpoint(false), baseline=base();
  expect(classFeatCandidates.filter(row=>row.heroId==='ranger'&&row.tier===10).map(row=>row.id)).toEqual(
    [FAR_SHOT_CANDIDATE,'class-feat:ranger:cure-light-wounds']);
  expect(projectSyntheticFarShotBattle(pending.admission,pending.source,baseline)).toBeNull();
  expect(projectClassFeatBattle(admission,source,baseline)).toBeNull();
  expect(admitClassFeatCombatOption(pending.admission,pending.source.context,baseline,'ranger',FAR_SHOT_CANDIDATE,pending.source.featText)).not.toBe('admitted');
  expect(projectSyntheticFarShotBattle({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},baseline)).toBeNull();
  expect(projectSyntheticFarShotBattle({...admission,checkpoint:'wrong'},source,baseline)).toBeNull();
  expect(projectSyntheticFarShotBattle(admission,{...source,hasActiveBattle:true},baseline)).toBeNull();
  const {scoped,ordinary}=witness();
  expect(scopedFarShotHighShot(scoped)).toBe(FAR_SHOT_HIGH_SHOT);
  expect(scopedFarShotHighShot({...scoped})).toBeNull();
  const {ready}=prepared(scoped);
  expect(readBattleState(ready,{...scoped})).toEqual({ok:false,reason:'invalidState'});
  const untagged=structuredClone(scoped);
  Reflect.deleteProperty(untagged,'classFeatFarShot');
  expect(readBattleState(ready,untagged)).toEqual({ok:false,reason:'invalidState'});
  expect(scoped.abilities[shot.id]).toEqual({...ordinary.abilities[shot.id],rangeMax:6});
  expect(contentVersion(scoped)).not.toBe(contentVersion(ordinary));
  expect(baseline.abilities[shot.id].rangeMax).toBe(5);
  expect(ordinary.abilities[shot.id].rangeMax).toBe(5);
});

it('validates a fresh battle against the issued High Shot variant without reserving unrelated six-tile attacks',()=>{
  const {scoped}=witness();
  const authored=base();
  const widened=structuredClone(scoped.abilities[shot.id]);
  const isolated={...authored,abilities:{...authored.abilities,[shot.id]:widened}};
  expect(createBattle(mapId,19,isolated)).toEqual({ok:false,reason:'invalidState'});
  expect(createBattle(mapId,19,scoped).ok).toBe(true);

  const otherId='ability:alternate_bow';
  const alternate={...shot,id:otherId,rangeMax:6} as const;
  const unrelated={...authored,abilities:{...authored.abilities,[otherId]:alternate}};
  const {ready}=prepared(unrelated);
  expect(previewAttack(ready,attack(6,shot.id),unrelated)).toEqual({ok:false,reason:'outOfRange'});
  expect(previewAttack(ready,attack(6,otherId),unrelated).ok).toBe(true);
});

it('changes only High Shot reach at 1, 5, 6 and 7 tiles and preserves its attack roll and action',()=>{
  const {scoped,ordinary}=witness(), {ready,commands,events,initial}=prepared(scoped), control=prepared(ordinary).ready;
  const expected=[[4,false,false],[5,true,true],[6,true,false],[7,false,false]] as const;
  for(const [id,extended,normal] of expected){
    expect(previewAttack(ready,attack(id),scoped).ok).toBe(extended);
    expect(previewAttack(control,attack(id),ordinary).ok).toBe(normal);
  }
  expect(previewAttack(ready,attack(5),scoped)).toEqual(previewAttack(control,attack(5),ordinary));
  expect(previewAttack(ready,attack(6),scoped)).toMatchObject({ok:true,bonus:scoped.heroes.ranger.stats.accuracy});
  const hit=dispatch(ready,attack(6),scoped);assert(hit.ok);
  expect(hit.state.rng).toEqual(rollDie(ready.rng,20).rng);
  expect(hit.state.units.find(unit=>unit.id===2)).toMatchObject({hasMoved:false,hasActed:true});
  expect(replayBattle({format:REPLAY_FORMAT_VERSION,versions:initial.versions,initial,commands:[...commands,attack(6)]},scoped))
    .toEqual({ok:true,state:hit.state,events:[...events,...hit.events]});
  const session=new BattleSession(scoped,ready,ready.seed,undefined,true), target=ready.units.find(unit=>unit.id===6)!;
  expect(session.preview(actionCommand(session,shot.id,target.cell)!).ok).toBe(true);
  expect(hoverPreview(session,session.active.cell)?.targets).toContainEqual(target.cell);
});

it('does not affect line of sight, control, Manyshot, Rapid Shot, or an already-learned Point Blank Shot',()=>{
  const {scoped:blocked}=witness(false,true);
  expect(previewAttack(prepared(blocked).ready,attack(6),blocked)).toEqual({ok:false,reason:'blockedLos'});
  for(const [pointBlank,pinning] of [[true,false],[false,true]] as const){
    const {scoped,ordinary}=witness(pointBlank,false,pinning);
    const rangedControl=pinning?'ability:pinning_shot':'ability:mark_target';
    const unchanged:AbilityId[]=[MANYSHOT.id,rangedControl,...(pointBlank?[]:[RAPID_SHOT.id])];
    for(const ability of unchanged)
      expect(scoped.abilities[ability]).toEqual(ordinary.abilities[ability]);
    const before=prepared(ordinary).ready, after=prepared(scoped).ready;
    expect(previewAbility(after,attack(6,rangedControl),scoped)).toEqual({ok:false,reason:'outOfRange'});
    expect(previewAttack(after,attack(6,MANYSHOT.id),scoped)).toEqual({ok:false,reason:'outOfRange'});
    if (pointBlank){
      const close=previewAttack(after,attack(8),scoped);assert(close.ok);
      expect(close.bonusBreakdown?.modifiers).toContainEqual({kind:'pointBlankShot',amount:1});
      expect(close).toEqual(previewAttack(before,attack(8),ordinary));
    } else expect(previewAttack(after,attack(6,RAPID_SHOT.id),scoped)).toEqual({ok:false,reason:'outOfRange'});
  }
});

it('explains the extra tile on existing High Shot without adding a separate action',()=>{
  const {scoped,ordinary}=witness();
  const session=(catalog:ContentCatalog)=>new BattleSession(catalog,prepared(catalog).ready,19,undefined,true);
  const extended=session(scoped), baseline=session(ordinary);
  expect(ownedAbilities(extended).map(row=>row.id)).toEqual(ownedAbilities(baseline).map(row=>row.id));
  const review=new BattleSelection(extended);
  expect(review.reviewText(attack(6),'Hit')).toBe('Hit · range 2–6 · Far Shot: High Shot reaches one tile farther');
  expect(review.reviewText(attack(5,MANYSHOT.id),'Hit')).not.toContain('Far Shot');
  expect(new BattleSelection(baseline).reviewText(attack(5),'Hit')).toBe('Hit · range 2–5');
  expect(farShotNote({...scoped},scoped.abilities[shot.id])).toBe('');
});
