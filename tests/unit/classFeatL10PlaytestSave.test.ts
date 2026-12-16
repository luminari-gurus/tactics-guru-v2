import { readFileSync } from 'node:fs';
import { assert, expect, it } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import { dungeonContent,dungeonIdentity } from '../../src/content/dungeon';
import type { ContentCatalog } from '../../src/content/types';
import { CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID } from '../../src/domain/classFeatL10PlaytestProjection';
import { itemCatalogIdentity } from '../../src/domain/rewards';
import { OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, encounterBattleCatalog, optionalVaultDungeonRulesIdentity, selectDungeonEncounter } from '../../src/domain/dungeonEncounters';
import { classFeatCandidates } from '../../src/content/classFeatCandidates';
import { CLASS_FEAT_L10_PLAYTEST_SAVE_PINS as pins, decodeClassFeatL10PlaytestSave as read,
  encodeClassFeatL10PlaytestSave as write } from '../../src/domain/classFeatL10PlaytestSave';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger, type ClassFeatPick } from '../../src/domain/classFeatProgression';
import { classFeatL10PlaytestOffers } from '../../src/domain/classFeatL10PlaytestPolicy';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { canonical,hashCanonical,hashJson } from '../../src/domain/contentIdentity';
import { acceptDungeonBattle,freshLocalDungeon,startDungeonBattle } from '../../src/domain/dungeon';
import { decodeDungeon,DUNGEON_SAVE_MAX_BYTES } from '../../src/domain/dungeonSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { atEncounter, checkedDungeon } from '../helpers/dungeonFixtures';

const runId='l10-save-test';
const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId} as const;
const fresh=()=>({pins,...freshLocalDungeonFeatSnapshot(runId,17)});
const encode=(value:unknown)=>{const text=write(value);assert(text);return text;};
const sign=(body:Record<string,unknown>)=>{
  const text=canonical(body);
  return '{"digest":'+JSON.stringify(hashCanonical(text))+','+text.slice(1);
};
const replace=(text:string,fields:Record<string,unknown>)=>{
  const {digest:_,...body}=JSON.parse(text);
  return sign({...body,...fields});
};
function syntheticBoundary(win:boolean) {
  const sample=fresh();
  const origin=atEncounter({...sample.world,party:freshLocalDungeon(runId,17).party});
  const entry=checkedDungeon(startDungeonBattle(origin));
  const battle=entry.activeBattle!;
  const defeated=win?'enemy':'player';
  const {party,...world}=checkedDungeon(acceptDungeonBattle(entry,{...battle,outcome:win?'playerWin':'playerLoss',
    units:battle.units.map(u=>u.side===defeated ? {...u,hp:0}:u)}));
  const rows=party.map(({heroId,xp,hp})=>({heroId,xp,hp}));
  const context={...scope,revision:world.revision,party:rows.map(({heroId,xp})=>({heroId,xp}))};
  const component=encodeClassFeatSave(rows.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp})),context);assert(component.ok);
  return {...sample,party:rows,world,featText:component.text};
}
const boundary=(win:boolean)=>syntheticBoundary(win);

it('round-trips ready without an admission flag and pins the exact cohort, rules and catalog',()=>{
  const sample=fresh(), text=encode(sample);
  expect(read(text)).toEqual(sample);
  expect(encode(read(text))).toBe(text);
  expect(Object.isFrozen(pins)).toBe(true);
  expect(Object.isFrozen(pins.policy)).toBe(true);
  expect(JSON.parse(text)).toMatchObject({format:2,payload:{pins}});
  expect(decodeDungeon(text).ok).toBe(false);
  expect(decodeLocalDungeonFeatSnapshot(text,scope)).toBeNull();
});

it.each([['reward',true],['defeat',false]] as const)('retains a real shared-validator %s boundary and round-trips it exactly',(phase,win)=>{
  const sample=boundary(win), text=encode(sample);
  expect(sample.world.phase).toBe(phase);
  expect(read(text)).toEqual(sample);
  expect(encode(read(text))).toBe(text);
  if (win) {
    expect(sample.world.offer).not.toBeNull();
    expect(write({...sample,world:{...sample.world,offer:null}})).toBeNull();
  } else {
    expect(sample.party.every(hero=>hero.hp===0)).toBe(true);
    expect(write({...sample,party:sample.party.map((hero,i)=>i===0?{...hero,hp:1}:hero)})).toBeNull();
  }
});

it('keeps a deferred level-ten pick after level twelve without accepting an out-of-cohort choice',()=>{
  const sample=fresh(), xp=2280, rows=sample.party.map(hero=>({...hero,xp}));
  const context={...scope,revision:7,party:rows.map(({heroId,xp})=>({heroId,xp}))};
  const picks=(heroId:typeof HERO_IDS[number],tiers:readonly ClassFeatPick['earnedTier'][])=>
    tiers.map(earnedTier=>({earnedTier,candidateId:classFeatCandidates.find(c=>c.heroId===heroId && c.tier===earnedTier)!.id}));
  const ledgers=rows.map(({heroId})=>({...freshClassFeatLedger(heroId),xp,picks:picks(heroId,[2,4,6,8])}));
  const text=encodeClassFeatSave(ledgers,context);assert(text.ok);
  const snapshot={...sample,party:rows,world:{...sample.world,revision:7},featText:text.text};
  const reloaded=read(encode(snapshot));assert(reloaded);
  const choices=decodeClassFeatSave(reloaded.featText,context);assert(choices.ok);
  expect(choices.ledgers.map(ledger=>classFeatL10PlaytestOffers(pins.policy,ledger)?.offer?.earnedTier)).toEqual([10,10,10]);
  const higher=encodeClassFeatSave(ledgers.map(l=>({...l,picks:picks(l.heroId,[2,4,6,8,10,12])})),context);assert(higher.ok);
  expect(write({...snapshot,featText:higher.text})).toBeNull();
  expect(write({...snapshot,world:{...snapshot.world,revision:8}})).toBeNull();
});

it('refuses active, malformed or unsupported tags including re-signed inputs',()=>{
  const sample=fresh(), text=encode(sample);
  const entry=checkedDungeon(startDungeonBattle(atEncounter({...sample.world,party:freshLocalDungeon(runId,17).party})));
  const {party:_,...world}=entry;
  expect(write({...sample,world})).toBeNull();
  expect(read(replace(text,{payload:{...sample,world}}))).toBeNull();
  for (const patch of [{cohort:'unapproved'},{rules:'old'},{catalog:'old'},{policy:{...pins.policy,offerThrough:12}},
    {policy:{...pins.policy,mode:'short-run'}},{policy:{...pins.policy,mode:'ranked'}}]) {
    const bad={...sample,pins:{...pins,...patch}};
    expect(write(bad)).toBeNull();
    expect(read(replace(text,{payload:bad}))).toBeNull();
  }
  const wrong=[replace(text,{format:1}),replace(text,{format:99}),replace(text,{kind:'future-playtest'}),
    replace(text,{payload:{...sample,world:{...sample.world,mode:'short-run'}}}),
    ' '+text,text.replace('"revision":0','"revision":0,"revision":0'),
    text.replace('"format":2','"format":1,"format":2'),text.replace('opt-in-local-l10-v1','opt-in-local-l10-v2'),
    'é'.repeat(DUNGEON_SAVE_MAX_BYTES/2+1)];
  for (const value of wrong) expect(read(value)).toBeNull();
});

it('never upgrades legacy or isolated witness saves or routes tagged bytes through the legacy reader',()=>{
  const path='tests/fixtures/saves/issue-726/legacy-capped-active-dungeon.json', legacy=readFileSync(path,'utf8');
  const before=decodeDungeon(legacy);
  assert(before.ok);
  expect(read(legacy)).toBeNull();
  expect(write(before.state)).toBeNull();
  expect(decodeDungeon(legacy)).toEqual(before);
  expect(readFileSync(path,'utf8')).toBe(legacy);
  const old=encodeLocalDungeonFeatSnapshot(freshLocalDungeonFeatSnapshot(runId,17),scope);assert(old);
  expect(decodeLocalDungeonFeatSnapshot(old,scope)).not.toBeNull();
  expect(read(old)).toBeNull();
  expect(decodeDungeon(encode(fresh())).ok).toBe(false);
});


it('pins the exact Optional Vault variant catalog, including real regional and authored selections',()=>{
  const policy=OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY;
  const ember=selectDungeonEncounter(73,9,1,policy);
  const regional=encounterBattleCatalog(ember);
  expect(ember).toMatchObject({biome:'ember-wastes',kind:'elite',scalingPolicy:'enemy-party-v2',
    encounter:{source:{kind:'generated',profileVersion:'ember-wastes-v1'}}});
  expect(regional.enemies.scoria_hound.id).toBe('scoria_hound');
  expect(regional.terrains.lava).toMatchObject({walkable:false,blocksLineOfSight:false});
  let emberVariant=false, hobgoblinAuthored=false, winterVariant=false;
  const fingerprint=optionalVaultDungeonRulesIdentity(catalog=>{
    if (catalog.enemies.scoria_hound && catalog.terrains.lava) emberVariant=true;
    if (catalog.abilities['ability:shield_bash'] && catalog.maps['map:hobgoblin_formation']) hobgoblinAuthored=true;
    if (catalog.terrains.snow && catalog.terrains.ice) winterVariant=true;
    return catalog;
  });
  expect([emberVariant,hobgoblinAuthored,winterVariant]).toEqual([true,true,true]);
  expect(fingerprint).toBe(optionalVaultDungeonRulesIdentity());
  expect(pins.catalog).toBe(hashJson({encounters:fingerprint,items:itemCatalogIdentity(dungeonContent.items),
    selectedMechanics:CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID}));
});

it('refuses regional-only stat, ability or terrain-rule drift with unchanged maps and legacy identity',()=>{
  const sample=fresh(), text=encode(sample), legacy=dungeonIdentity;
  const baseline=optionalVaultDungeonRulesIdentity();
  const regionalOnly=(edit:(c:ContentCatalog)=>ContentCatalog)=>(catalog:ContentCatalog)=>{
    if (!catalog.enemies.scoria_hound || !catalog.terrains.lava) return catalog;
    const updated=edit(catalog);
    expect(updated.maps).toBe(catalog.maps);
    return updated;
  };
  const edits:((catalog:ContentCatalog)=>ContentCatalog)[]=[
    c=>({...c,enemies:{...c.enemies,scoria_hound:{...c.enemies.scoria_hound,
      stats:{...c.enemies.scoria_hound.stats,power:c.enemies.scoria_hound.stats.power+1}}}}),
    c=>{
      const basic=c.abilities['ability:basic_attack'];assert(basic.kind==='attack');
      expect(basic.owners).toContain('scoria_hound');
      return {...c,abilities:{...c.abilities,[basic.id]:{...basic,baseDamage:basic.baseDamage+1}}};
    },
    c=>({...c,terrains:{...c.terrains,lava:{...c.terrains.lava,blocksLineOfSight:true}}}),
  ];
  for (const edit of edits) {
    const drift=optionalVaultDungeonRulesIdentity(regionalOnly(edit));
    expect(drift).not.toBe(baseline);
    expect(dungeonIdentity).toBe(legacy);
    const catalog=hashJson({encounters:drift,items:itemCatalogIdentity(dungeonContent.items),
      selectedMechanics:CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID});
    expect(read(replace(text,{payload:{...sample,pins:{...pins,catalog}}}))).toBeNull();
  }
  expect(optionalVaultDungeonRulesIdentity(regionalOnly(c=>({...c,assets:{}})))).toBe(baseline);
  expect(read(text)).toEqual(sample);
});
