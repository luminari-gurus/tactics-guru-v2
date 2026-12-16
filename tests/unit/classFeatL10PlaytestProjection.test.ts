import { assert, expect, it } from 'vitest';
import { classFeatCandidates } from '../../src/content/classFeatCandidates';
import { HERO_IDS } from '../../src/content/constants';
import type { ContentCatalog } from '../../src/content/types';
import { emberWastesFamilyDungeonBattleCatalog, graveyardFamilyDungeonBattleCatalog, hobgoblinDungeonBattleCatalog } from '../../src/content/dungeonEncounters';
import { dungeonContent } from '../../src/content/dungeon';
import { projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_L10_PLAYTEST_POLICY as pin } from '../../src/domain/classFeatL10PlaytestPolicy';
import { projectClassFeatL10PlaytestRoster as project } from '../../src/domain/classFeatL10PlaytestProjection';
import { freshClassFeatLedger, type ClassFeatPick } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave, type ClassFeatSaveContext } from '../../src/domain/classFeatSaveEnvelope';

const base=dungeonContent.catalog;
const tiers=[2,4,6,8,10] as const;
function fixture(choices:(heroId:typeof HERO_IDS[number])=>readonly ClassFeatPick[],xp=1_820) {
  const rows=HERO_IDS.map(heroId=>({heroId,xp,hp:20}));
  const ledgers=rows.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,picks:choices(heroId)}));
  const context={mode:'local-dungeon',policy:ledgers[0].version,runId:'composite-playtest',revision:31,
    party:rows.map(({heroId,xp})=>({heroId,xp}))} as const;
  const saved=encodeClassFeatSave(ledgers,context);assert(saved.ok);
  return {rows,context,text:saved.text,ledgers};
}
const picks=(side:0|1)=>(heroId:typeof HERO_IDS[number])=>
  tiers.map(earnedTier=>({earnedTier,candidateId:classFeatCandidates.filter(candidate=>candidate.heroId===heroId && candidate.tier===earnedTier)[side].id}));
const passiveIds=(hero:NonNullable<ReturnType<typeof project>>[number])=>hero.selected.flatMap(
  choice=>choice.kind==='passive'?[choice.profile.id]:[]);
const actionIds=(hero:NonNullable<ReturnType<typeof project>>[number])=>hero.selected.flatMap(
  choice=>choice.kind==='action'?[choice.profile.id]:[]);

it('projects Fighter Improved Critical, Ranger Far Shot and Mage Cone beside their retained lower choices without issuing a catalog',()=>{
  const {rows,context,text}=fixture(picks(0));
  const authoredBefore=JSON.stringify(base);
  const roster=project(pin,context,text,rows,base);assert(roster);
  const [fighter,ranger,mage]=roster;
  expect(roster.map(({heroId,hp,xp,level})=>[heroId,hp,xp,level])).toEqual(HERO_IDS.map(hero=>[hero,20,1820,10]));
  expect(passiveIds(fighter)).toEqual(['class-feat:fighter:cleave','class-feat:fighter:weapon-specialization','class-feat:fighter:improved-critical']);
  expect(actionIds(fighter)).toEqual(['ability:second_wind','ability:power_attack']);
  expect(fighter.selected.at(-1)).toMatchObject({kind:'passive',profile:{owner:'fighter',threatMin:19}});
  expect(passiveIds(ranger)).toEqual(['class-feat:ranger:point-blank-shot']);
  expect(actionIds(ranger)).toEqual(['ability:mark_target','ability:manyshot','ability:barkskin']);
  expect(ranger.selected.at(-1)).toMatchObject({kind:'starter-replacement',profile:{id:'ability:high_shot',rangeMin:2,rangeMax:6,baseDamage:2}});
  expect(ranger.learned.filter(id=>id==='ability:high_shot')).toHaveLength(1);
  expect(actionIds(mage)).toEqual(['ability:frost_snare','ability:scorching_ray','ability:fireball','ability:ice_storm','ability:cone_of_cold']);
  expect(mage.selected[0]).toMatchObject({kind:'action',profile:{requiredLevel:2}});
  expect(mage.learned).not.toContain('ability:solid_fog');
  expect(mage.learned).not.toContain('ability:dimension_door');
  expect(fighter.selected.some(choice=>choice.kind==='compound')).toBe(false);
  expect(JSON.stringify(base)).toBe(authoredBefore);
  expect(base.abilities['ability:high_shot'].rangeMax).toBe(5);
  expect(Object.isFrozen(roster)).toBe(true);
  expect(Object.isFrozen(mage.selected)).toBe(true);
  expect(Object.isFrozen(mage.learned)).toBe(true);
  expect(Object.hasOwn(roster,'classFeatBattle')).toBe(false);
  expect(project(JSON.parse(JSON.stringify(pin)),context,text,rows,base)).toEqual(roster);
  const admission={...context,checkpoint:'composite'};
  expect(projectClassFeatBattle(admission,{context,checkpoint:'composite',phase:'ready',hasActiveBattle:false,
    party:rows,featText:text},base)).toBeNull();
});

it('projects the opposite choices and only selected profiles, including Spring Attack as a compound intent',()=>{
  const {context,text,rows}=fixture(picks(1));
  const roster=project(pin,context,text,rows,base);assert(roster);
  const [fighter,ranger,mage]=roster;
  expect(fighter.selected.at(-1)).toEqual({kind:'compound',intent:'springAttack',candidateId:'class-feat:fighter:spring-attack',earnedTier:10});
  expect(actionIds(fighter)).toEqual(['ability:taunt','ability:total_defense','ability:driving_bash','ability:tripping_strike']);
  expect(passiveIds(fighter)).toEqual([]);
  expect(actionIds(ranger)).toEqual(['ability:pinning_shot','ability:rapid_shot','ability:entangle','ability:spike_growth','ability:cure_light_wounds']);
  expect(ranger.selected.some(choice=>choice.kind==='starter-replacement')).toBe(false);
  const entangle=ranger.selected.find(choice=>choice.kind==='action' && choice.profile.kind==='entangle');
  assert(entangle?.kind==='action' && entangle.profile.kind==='entangle');
  expect(Object.isFrozen(entangle.profile.terrain)).toBe(true);
  expect(actionIds(mage)).toEqual(['ability:shield','ability:false_life','ability:haste','ability:solid_fog','ability:dimension_door']);
  expect(mage.learned).not.toContain('ability:cone_of_cold');
  expect(mage.learned).not.toContain('ability:ice_storm');
});

it('preserves a carried lower-tier choice at L10 and leaves a fully deferred level-20 hero on starters',()=>{
  const carried=fixture(hero=>{
    if (hero==='ranger') return [];
    const earned=picks(0)(hero);
    return hero==='mage'?[...earned.slice(0,-1),{earnedTier:10,candidateId:'class-feat:mage:solid-fog'}]:earned;
  },4_200);
  const roster=project(pin,carried.context,carried.text,carried.rows,base);assert(roster);
  expect(roster[1]).toMatchObject({xp:4200,level:20,selected:[],learned:['ability:basic_attack','ability:high_shot']});
  expect(roster[2].selected.at(-1)).toMatchObject({earnedTier:10,candidateId:'class-feat:mage:solid-fog'});
  expect(roster[2].learned).toEqual(expect.arrayContaining(['ability:ice_storm','ability:solid_fog']));
  expect(roster[2].learned).not.toContain('ability:cone_of_cold');
});

it('rejects stale/malformed ledgers, missing starters, unpinned or mismatched contexts and higher picks',()=>{
  const {context,text,rows}=fixture(picks(0));
  expect(project(undefined,context,text,rows,base)).toBeNull();
  expect(project({...pin,offerThrough:12},context,text,rows,base)).toBeNull();
  expect(project(pin,{...context,revision:32},text,rows,base)).toBeNull();
  expect(project(pin,{...context,runId:'other'},text,rows,base)).toBeNull();
  expect(project(pin,context,text+' ',rows,base)).toBeNull();
  expect(project(pin,context,text,rows.slice(1),base)).toBeNull();
  expect(project(pin,context,text,[{...rows[0],hp:999},...rows.slice(1)],base)).toBeNull();
  expect(project(pin,context,text,[{...rows[0],xp:1800},...rows.slice(1)],base)).toBeNull();
  for(const mode of ['ranked','standalone','short-run'])
    expect(project(pin,{...context,mode} as ClassFeatSaveContext,text,rows,base)).toBeNull();
  const short={...context,mode:'short-run'} as const;
  const shortText=encodeClassFeatSave(fixture(picks(0)).ledgers,short);assert(shortText.ok);
  expect(project(pin,short,shortText.text,rows,base)).toBeNull();
  const noHighShot={...base,abilities:Object.fromEntries(Object.entries(base.abilities).filter(([id])=>id!=='ability:high_shot'))};
  expect(project(pin,context,text,rows,noHighShot)).toBeNull();
  const scoped={...base,classFeatBattle:{version:'existing'}};
  expect(project(pin,context,text,rows,scoped)).toBeNull();
  const higher=fixture(hero=>[...picks(0)(hero),{earnedTier:12,candidateId:classFeatCandidates.find(candidate=>
    candidate.heroId===hero && candidate.tier===12)!.id}],2_280);
  expect(project(pin,higher.context,higher.text,higher.rows,base)).toBeNull();
});


it('rejects off-spec mechanics and unauthorized owners for the canonical starters',()=>{
  const {context,text,rows}=fixture(()=>[]);
  const changed=(id:keyof ContentCatalog['abilities'],changes:object):ContentCatalog=>({
    ...base,abilities:{...base.abilities,[id]:{...base.abilities[id],...changes}},
  });
  for (const catalog of [
    changed('ability:magic_missile',{rangeMax:2}),
    changed('ability:magic_missile',{casterLevel:3}),
    changed('ability:magic_missile',{owners:['mage','goblin_shaman']}),
    changed('ability:basic_attack',{rangeMax:2}),
    changed('ability:basic_attack',{baseDamage:9}),
    changed('ability:basic_attack',{owners:[...base.abilities['ability:basic_attack'].owners,'goblin_archer']}),
    changed('ability:guarded_strike',{attackPenalty:1}),
    changed('ability:guarded_strike',{armorClassBonus:1}),
    changed('ability:high_shot',{rangeMin:1}),
    changed('ability:high_shot',{uphillDamage:1}),
  ]) expect(project(pin,context,text,rows,catalog)).toBeNull();
});

it.each([
  ['Hobgoblin',hobgoblinDungeonBattleCatalog,'hobgoblin_warrior'],
  ['Ember Wastes',emberWastesFamilyDungeonBattleCatalog,'scoria_hound'],
  ['Graveyard',graveyardFamilyDungeonBattleCatalog,'bone_pickman'],
] as const)('accepts approved additional Basic Attack NPC owners in %s',(_name,catalog,npc)=>{
  const {context,text,rows}=fixture(picks(0));
  expect(catalog.abilities['ability:basic_attack'].owners).toContain(npc);
  const result=project(pin,context,text,rows,catalog);assert(result);
  expect(result.map(hero=>hero.learned.includes('ability:basic_attack'))).toEqual([true,true,true]);
});
