import { HERO_IDS } from '../../src/content/constants';
import { projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { battleCatalog } from '../../src/content/catalog';
import type { ContentCatalog, HeroId } from '../../src/content/types';
import { validateContent } from '../../src/content/validate';
import { BattleSession } from '../../src/app/BattleSession';
export function abilityCatalog(requiredLevel?:number):ContentCatalog {
  const abilities={...battleCatalog.abilities};
  for(const hero of ['fighter','ranger','mage'] as const){
    const source=Object.values(abilities).find(a=>a.id!=='ability:basic_attack' && a.owners.includes(hero) && (a.kind==='attack'||a.kind==='guardedAttack'||a.kind==='magicMissile'))!;
    const id=`ability:zz_${hero}` as const;
    abilities[id]={...source,id,rangeMin:1,rangeMax:5,...(source.kind==='magicMissile'?{casterLevel:3}:{}),...(requiredLevel===undefined?{}:{requiredLevel})};
  }
  const catalog={...battleCatalog,abilities};
  const valid=validateContent(catalog);if(!valid.ok)throw Error(JSON.stringify(valid));
  return catalog;
}
export function abilitySession(hero:HeroId,catalog=abilityCatalog()) {
  const initial=new BattleSession(catalog,'map:forest_ruins',2).state;
  const actor=initial.units.find(u=>u.defId===hero)!;
  const others=initial.units.filter(u=>u.id!==actor.id);
  const enemies=others.filter(u=>u.side==='enemy'),allies=others.filter(u=>u.side==='player');
  const positions=new Map([[actor.id,{x:0,y:0}],...enemies.map((u,i)=>[u.id,{x:i+1,y:0}] as const),...allies.map((u,i)=>[u.id,{x:i+enemies.length+1,y:0}] as const)]);
  return new BattleSession(catalog,{...initial,activeIndex:initial.initiative.indexOf(actor.id),units:initial.units.map(u=>({...u,cell:positions.get(u.id)!}))},2);
}

// Selected local feats, not mock abilities inserted into the base catalog.
export function personalActionSession(hero: 'mage' | 'fighter') {
  const scope = {policy: CLASS_FEAT_PROGRESSION_VERSION, mode: 'local-dungeon', runId: 'personal-actions', revision: 1} as const;
  const party = HERO_IDS.map(heroId => ({heroId, xp: 360, hp: 10}));
  const context = {...scope, party: party.map(({heroId, xp}) => ({heroId, xp}))};
  const save = encodeClassFeatSave(party.map(({heroId, xp}) => ({
    ...freshClassFeatLedger(heroId), xp, picks: heroId === 'fighter' ? [
      {earnedTier: 2, candidateId: 'class-feat:fighter:second-wind'},
      {earnedTier: 4, candidateId: 'class-feat:fighter:total-defense'},
    ] : heroId === 'mage' ? [{earnedTier: 2, candidateId: 'class-feat:mage:shield'}] : [],
  })), context);
  if (!save.ok) throw Error('Invalid personal action checkpoint');
  const checkpoint = 'selected-personal-actions';
  const view = projectClassFeatBattle({...scope, checkpoint}, {
    checkpoint, context, phase: 'ready', hasActiveBattle: false, featText: save.text, party,
  }, battleCatalog);
  if (!view) throw Error('Expected issued personal actions');
  return abilitySession(hero, view.catalog);
}
