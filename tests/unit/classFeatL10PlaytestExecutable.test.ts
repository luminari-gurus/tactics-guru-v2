import { assert, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { HERO_PROGRESSION } from '../../src/content/progression';
import { classFeatCandidates } from '../../src/content/classFeatCandidates';
import { dungeonContent } from '../../src/content/dungeon';
import { createBattle, dispatch, replayCommandSequence } from '../../src/domain/turns';
import { canonical, hashCanonical, hashJson } from '../../src/domain/contentIdentity';
import { readBattleState } from '../../src/domain/battle';
import { decodeClassFeatL10PlaytestSave, encodeClassFeatL10PlaytestSave, CLASS_FEAT_L10_PLAYTEST_SAVE_PINS as pins } from '../../src/domain/classFeatL10PlaytestSave';
import { prepareL10PlaytestCatalogProof } from '../../src/domain/classFeatL10PlaytestExecutable';
import { issueL10PlaytestCatalogProof, ownsL10PlaytestCatalog, L10_PLAYTEST_BATTLE_SCOPE } from '../../src/domain/classFeatL10PlaytestScope';
import { encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { scopedFarShotHighShot } from '../../src/domain/farShot';
import { ownsSpringAttackCatalog } from '../../src/domain/springAttackScope';
import { ownsImprovedCriticalCatalog } from '../../src/domain/improvedCritical';
import { scopedCureLightWoundsProfile } from '../../src/domain/cureLightWounds';
import { scopedIceStormProfile } from '../../src/domain/iceStorm';
import { scopedSolidFogProfile } from '../../src/domain/solidFog';
import { scopedConeOfColdProfile } from '../../src/domain/coneOfCold';
import { scopedDimensionDoorProfile } from '../../src/domain/dimensionDoor';
import { runEnemyTurn } from '../../src/domain/ai';
import { previewMovement } from '../../src/domain/grid';
import { manhattanDistance } from '../../src/domain/targeting';
import { pointBlankShotBonus } from '../../src/domain/pointBlankShot';
import type { BattleEvent, BattleState, Command, ReplayCommand } from '../../src/domain/types';
import { decodeClassFeatL10PlaytestActive, encodeClassFeatL10PlaytestActive } from '../../src/domain/classFeatL10PlaytestActive';
import { createDungeonStorage, createIsolatedDungeonProvisioningStorage, DUNGEON_KEYS, DUNGEON_BACKUP_CHECKPOINT_KEY,
  DUNGEON_RECENT_BACKUP_KEY } from '../../src/persistence/dungeonStorage';
import { dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { readIsolatedClassFeatL10Primary } from '../../src/persistence/classFeatL10PlaytestReadProof';
import { createIsolatedClassFeatL10CasProof } from '../../src/persistence/classFeatL10PlaytestCasProof';
import { previewAbility } from '../../src/domain/combat';

function fixture(side:0|1,empty=false,fullHp=false) {
  const fresh=freshLocalDungeonFeatSnapshot('l10-composite-proof',73);
  const {world}=fresh, party=fresh.party.map((hero,index)=>({...hero,xp:1820,hp:fullHp?[72,57,47][index]:19}));
  const context={mode:pins.policy.mode,policy:pins.policy.progression,runId:world.id,revision:world.revision,
    party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,
    picks:empty?[]:([2,4,6,8,10] as const).map(earnedTier=>({earnedTier,
      candidateId:classFeatCandidates.filter(c=>c.heroId===heroId && c.tier===earnedTier)[side].id}))}));
  const component=encodeClassFeatSave(ledgers,context);assert(component.ok);
  const text=encodeClassFeatL10PlaytestSave({pins,world,party,featText:component.text});assert(text);
  return {kind:'isolated-l10-battle-proof',text,slot:0,descriptor:{runId:world.id,revision:world.revision,
    rules:pins.rules,catalog:pins.catalog,cohort:pins.cohort,checkpoint:hashCanonical(text),slot:0}};
}

it.each([0,1] as const)('executes a sealed catalog for all three selected classes, side %s',async side=>{
  const result=await issueL10PlaytestCatalogProof(fixture(side));assert(result);
  const {catalog,initial,roster}=result;
  expect(ownsL10PlaytestCatalog(catalog)).toBe(true);
  expect(catalog.classFeatBattle.version).toBe(L10_PLAYTEST_BATTLE_SCOPE);
  expect(initial.units.filter(unit=>unit.side==='player').map(unit=>unit.hp)).toEqual([19,19,19]);
  expect(readBattleState(initial,catalog).ok).toBe(true);
  expect(Object.isFrozen(catalog)).toBe(true);
  expect(Object.isFrozen(catalog.maps[initial.mapId].cells)).toBe(true);
  expect(ownsImprovedCriticalCatalog(catalog)).toBe(side===0);
  expect(ownsSpringAttackCatalog(catalog)).toBe(side===1);
  expect(Boolean(scopedFarShotHighShot(catalog))).toBe(side===0);
  expect(Boolean(scopedCureLightWoundsProfile(catalog))).toBe(side===1);
  expect(Boolean(scopedIceStormProfile(catalog))).toBe(side===0);
  expect(Boolean(scopedSolidFogProfile(catalog))).toBe(side===1);
  expect(Boolean(scopedConeOfColdProfile(catalog))).toBe(side===0);
  expect(Boolean(scopedDimensionDoorProfile(catalog))).toBe(side===1);
  expect(Object.hasOwn(catalog.abilities,side===0?'ability:solid_fog':'ability:ice_storm')).toBe(false);
  expect(Object.hasOwn(catalog.abilities,side===0?'ability:dimension_door':'ability:cone_of_cold')).toBe(false);
  expect(catalog.abilities['ability:high_shot'].rangeMax).toBe(side===0?6:5);
  expect(roster[1].learned.filter(id=>id==='ability:high_shot')).toHaveLength(1);
  const ranger=initial.units.find(unit=>unit.defId==='ranger')!;
  expect(pointBlankShotBonus(catalog,ranger,'ability:high_shot',catalog.abilities['ability:high_shot'],2)).toBe(side===0?1:0);
  expect(Object.hasOwn(catalog.abilities,'ability:spring_attack')).toBe(false);

  let state=initial;
  while (state.units.find(unit=>unit.id===state.initiative[state.activeIndex])?.defId!=='mage') {
    const next=dispatch(state,{type:'endTurn',unitId:state.initiative[state.activeIndex]},catalog);assert(next.ok);
    state=next.state;
  }
  const mage=state.units.find(unit=>unit.defId==='mage')!;
  const abilityId=side===0?'ability:cone_of_cold':'ability:dimension_door';
  const map=catalog.maps[state.mapId];
  const command=map.cells.map(({x,y})=>({type:'useAbility',unitId:mage.id,abilityId,target:{cell:{x,y}}} as const))
    .find(command=>previewAbility(state,command,catalog).ok);
  assert(command);
  const accepted=dispatch(state,command,catalog);assert(accepted.ok);
  expect(accepted.events.some(event=>event.type===(side===0?'coneOfColdBurst':'dimensionDoorLanded'))).toBe(true);
  expect(readBattleState(initial,{...catalog})).toEqual({ok:false,reason:'invalidState'});
  expect(readBattleState(initial,dungeonContent.catalog)).toEqual({ok:false,reason:'invalidState'});
  expect(dungeonContent.catalog.abilities['ability:high_shot'].rangeMax).toBe(5);
});

it('fails closed on descriptor or slot mismatch, and copied starter-only catalogs also lack authority',async()=>{
  const request=fixture(0,true);
  for(const descriptor of [{...request.descriptor,runId:'different'},{...request.descriptor,revision:99},
    {...request.descriptor,cohort:'other'},{...request.descriptor,rules:'old'},{...request.descriptor,catalog:'old'},{...request.descriptor,checkpoint:'old'}])
    expect(await issueL10PlaytestCatalogProof({...request,descriptor})).toBeNull();
  expect(await issueL10PlaytestCatalogProof({...request,slot:99})).toBeNull();
  expect(await issueL10PlaytestCatalogProof({...request,text:fixture(1).text})).toBeNull();
  expect(await issueL10PlaytestCatalogProof({...request,text:request.text+' '})).toBeNull();
  expect(await issueL10PlaytestCatalogProof({...request,kind:'ordinary'})).toBeNull();

  const unissued=prepareL10PlaytestCatalogProof(request);assert(unissued);
  expect(unissued.finish()).toBeNull();
  expect(ownsL10PlaytestCatalog(unissued.catalog)).toBe(false);
  const result=await issueL10PlaytestCatalogProof(request);assert(result);
  expect(result.roster.every(hero=>hero.selected.length===0)).toBe(true);
  expect(readBattleState(result.initial,{...result.catalog})).toEqual({ok:false,reason:'invalidState'});
  expect(createBattle(result.initial.mapId,result.initial.seed,{...result.catalog})).toEqual({ok:false,reason:'invalidState'});
});

it.each([true,false])('binds starter-only=%s catalogs to the selected encounter through construction and reads',async empty=>{
  const result=await issueL10PlaytestCatalogProof(fixture(0,empty));assert(result);
  const {catalog,initial}=result;
  const alternateMap=Object.values(catalog.maps).find(map=>map.id!==initial.mapId);assert(alternateMap);
  const alternateSeed=(initial.seed+1)>>>0;
  const bad={ok:false,reason:'invalidState'};
  expect(createBattle(initial.mapId,initial.seed,catalog).ok).toBe(true);
  expect(readBattleState(initial,catalog).ok).toBe(true);
  expect(createBattle(initial.mapId,alternateSeed,catalog)).toEqual(bad);
  expect(createBattle(alternateMap.id,initial.seed,catalog)).toEqual(bad);
  expect(readBattleState({...initial,seed:alternateSeed},catalog)).toEqual(bad);
  expect(readBattleState({...initial,mapId:alternateMap.id},catalog)).toEqual(bad);
});


it('executes the compound Fighter choice through the same distinct catalog',async()=>{
  const proof=await issueL10PlaytestCatalogProof(fixture(1));assert(proof);
  const {catalog}=proof;
  let state=proof.initial, landed:BattleState|undefined;
  for (let i=0;i<30 && state.outcome==='ongoing' && !landed;i++) {
    const actor=state.units.find(unit=>unit.id===state.initiative[state.activeIndex])!;
    if (actor.side==='enemy') {
      const next=runEnemyTurn(state,actor.id,catalog);assert(next.ok);
      state=next.state;
      continue;
    }
    if (actor.defId==='fighter') {
      const reach=previewMovement(state,actor.id,catalog);assert(reach.ok);
      for (const {cell,cost} of reach.cells) {
        if (!cost) continue;
        const enemy=state.units.find(unit=>unit.side==='enemy' && unit.hp>0 && manhattanDistance(cell,unit.cell)===1);
        if (!enemy) continue;
        const next=dispatch(state,{type:'springAttack',unitId:actor.id,approach:cell,targetId:enemy.id,retreat:actor.cell},catalog);
        if (!next.ok) continue;
        expect(next.events.filter(event=>event.type==='moved')).toHaveLength(2);
        expect(next.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
        expect(next.state.commandCount).toBe(state.commandCount+1);
        expect(next.state.units.find(unit=>unit.id===actor.id)).toMatchObject({springAttackUsed:true,cell:actor.cell});
        landed=next.state;
        break;
      }
    }
    if (!landed) {
      const ended=dispatch(state,{type:'endTurn',unitId:actor.id},catalog);assert(ended.ok);
      state=ended.state;
    }
  }
  expect(landed).toBeDefined();
});


it.each([0,1] as const)('reconstructs exact active snapshots and events after an issued spell, side %s',async side=>{
  const request=fixture(side);
  const proof=await issueL10PlaytestCatalogProof(request);assert(proof);
  const {catalog,initial}=proof;
  const encounter={slot:request.slot,mapId:initial.mapId,seed:initial.seed};
  const expected={...request.descriptor,...encounter};
  let state=initial;
  const commands:ReplayCommand[]=[], events:BattleEvent[]=[];
  const accept=(command:ReplayCommand)=>{
    const next=dispatch(state,command,catalog);assert(next.ok);
    state=next.state;commands.push(command);events.push(...next.events);
  };
  for(let i=0;i<initial.units.length;i++) {
    const actor=state.units.find(unit=>unit.id===state.initiative[state.activeIndex])!;
    if(actor.defId==='mage') break;
    if(actor.side==='player') accept({type:'endTurn',unitId:actor.id});
    else {
      const turn=runEnemyTurn(state,actor.id,catalog);assert(turn.ok);
      state=turn.state;commands.push(...turn.commands);events.push(...turn.events);
    }
  }
  const mage=state.units.find(unit=>unit.defId==='mage')!;
  const abilityId=side===0?'ability:cone_of_cold':'ability:dimension_door';
  const command=catalog.maps[state.mapId].cells.map(({x,y})=>({type:'useAbility',unitId:mage.id,abilityId,target:{cell:{x,y}}} as const))
    .find(command=>previewAbility(state,command,catalog).ok);assert(command);
  const beforeSpell=state.rng.cursor;
  accept(command);
  expect(events.some(event=>event.type===(side===0?'coneOfColdBurst':'dimensionDoorLanded'))).toBe(true);
  expect(side===0?state.rng.cursor>beforeSpell:state.rng.cursor===beforeSpell).toBe(true);
  const payload={origin:request.text,encounter,commands,active:state};
  const encoded=await encodeClassFeatL10PlaytestActive(payload,expected);assert(encoded);
  const loaded=await decodeClassFeatL10PlaytestActive(encoded,expected);assert(loaded);
  expect(loaded.state).toEqual(state);
  expect(loaded.events).toEqual(events);
  expect(loaded.commands).toEqual(commands);
  if(side===0) {
    const locks:string[]=[];
    vi.stubGlobal('navigator',{locks:{request:async(name:string,_options:unknown,run:(lock:object)=>unknown)=>{
      locks.push(name);
      return run({});
    }}});
    try {
      const owner=createIsolatedDungeonProvisioningStorage(new Map([[DUNGEON_KEYS.primary,encoded]]));
      const before=owner.inspectBytes();
      const restored=await readIsolatedClassFeatL10Primary(owner.storage,{phase:'active',primaryDigest:hashCanonical(encoded),boundary:expected});
      assert(restored?.phase==='active');
      expect(restored.battle.state).toEqual(state);
      expect(restored.battle.events).toEqual(events);
      expect(locks).toEqual([DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary,DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]);
      expect(owner.inspectBytes()).toEqual(before);
    } finally {vi.unstubAllGlobals();}
  }
  expect(await encodeClassFeatL10PlaytestActive({...payload,active:loaded.state},expected)).toBe(encoded);
  expect(await decodeClassFeatL10PlaytestActive(encoded,undefined)).toBeNull();
  expect(decodeClassFeatL10PlaytestSave(encoded)).toBeNull();
  expect(await decodeClassFeatL10PlaytestActive(request.text,expected)).toBeNull();

  if(side===0){
    const resign=(payload:unknown,format=3)=>{
      const body=canonical({kind:'tactics-guru:local-dungeon-class-feats',format,payload});
      return '{"digest":'+JSON.stringify(hashCanonical(body))+','+body.slice(1);
    };
    for(const denied of [{...expected,runId:'different'},{...expected,revision:expected.revision+1},
      {...expected,rules:'different'},{...expected,catalog:'different'},{...expected,cohort:'different'},
      {...expected,checkpoint:'different'},{...expected,slot:1},{...expected,mapId:'map:different'},{...expected,seed:expected.seed+1}])
      expect(await decodeClassFeatL10PlaytestActive(encoded,denied)).toBeNull();
    for (const wrong of [{...encounter,seed:encounter.seed+1},{...encounter,mapId:'map:different'}])
      expect(await decodeClassFeatL10PlaytestActive(resign({...payload,encounter:wrong}),{...expected,...wrong})).toBeNull();
    expect(await decodeClassFeatL10PlaytestActive(encoded+' ',expected)).toBeNull();
    expect(await decodeClassFeatL10PlaytestActive(resign(payload,4),expected)).toBeNull();
    expect(await decodeClassFeatL10PlaytestActive(resign({...payload,commands:commands.slice(0,-1)}),expected)).toBeNull();
    expect(await decodeClassFeatL10PlaytestActive(resign({...payload,active:{...state,rng:initial.rng}}),expected)).toBeNull();
    expect(await decodeClassFeatL10PlaytestActive(resign({...payload,active:{...state,outcome:'playerWin'}}),expected)).toBeNull();
    const other=fixture(1);
    expect(await decodeClassFeatL10PlaytestActive(resign({...payload,origin:other.text}),expected)).toBeNull();
    expect(await decodeClassFeatL10PlaytestActive(resign({...payload,origin:other.text}),
      {...expected,checkpoint:other.descriptor.checkpoint})).toBeNull();

    // A valid terminal history is still not an active save and must not dispatch settlement.
    for(let i=0;i<200 && state.outcome==='ongoing';i++) {
      const actor=state.units.find(unit=>unit.id===state.initiative[state.activeIndex])!;
      if(actor.side==='player') accept({type:'endTurn',unitId:actor.id});
      else {
        const turn=runEnemyTurn(state,actor.id,catalog);assert(turn.ok);
        state=turn.state;commands.push(...turn.commands);
      }
    }
    expect(state.outcome).toBe('playerLoss');
    expect(await encodeClassFeatL10PlaytestActive({...payload,active:state},expected)).toBeNull();
  }
});


it('observes only the exact independently pinned owned primary, not backups, sidecars or legacy fallback',async()=>{
  const {text,descriptor}=fixture(0,true);
  const {runId,revision,cohort,rules,catalog}=descriptor;
  const expected={phase:'noncombat',primaryDigest:hashCanonical(text),boundary:{runId,revision,cohort,rules,catalog}};
  const held:string[]=[];
  let unavailableAt=0;
  let beforeObservation:(()=>void)|undefined;
  vi.stubGlobal('navigator',{locks:{request:async(name:string,_options:unknown,run:(lock:object|null)=>unknown)=>{
    held.push(name); beforeObservation?.(); return run(held.length===unavailableAt?null:{});
  }}});
  try {
    const owned=createIsolatedDungeonProvisioningStorage(new Map([[DUNGEON_KEYS.primary,text]]));
    const before=owned.inspectBytes();
    const loaded=await readIsolatedClassFeatL10Primary(owned.storage,expected);
    assert(loaded?.phase==='noncombat');
    expect(loaded.save.world.id).toBe(runId);
    expect(owned.inspectBytes()).toEqual(before);
    expect(await readIsolatedClassFeatL10Primary({...owned.storage},expected)).toBeNull();
    const getItem=vi.fn((_key:string)=>text);
    const access={getItem,setItem:vi.fn(),removeItem:vi.fn()};
    const provider=vi.fn(()=>access);
    const live=createDungeonStorage(provider);
    expect(await readIsolatedClassFeatL10Primary(live,expected)).toBeNull();
    expect(provider).not.toHaveBeenCalled();
    expect(getItem).not.toHaveBeenCalled();
    expect(await readIsolatedClassFeatL10Primary(owned.storage,{...expected,primaryDigest:hashCanonical(text+' ')})).toBeNull();
    expect(await readIsolatedClassFeatL10Primary(owned.storage,{...expected,boundary:{...expected.boundary,revision:revision+1}})).toBeNull();
    for (const key of [DUNGEON_KEYS.backup,DUNGEON_BACKUP_CHECKPOINT_KEY,DUNGEON_RECENT_BACKUP_KEY,dungeonEndKey(runId)]) {
      const denied=createIsolatedDungeonProvisioningStorage(new Map([[DUNGEON_KEYS.primary,text],[key,text]]));
      expect(await readIsolatedClassFeatL10Primary(denied.storage,expected)).toBeNull();
      expect(denied.inspectBytes()).toEqual(new Map([[DUNGEON_KEYS.primary,text],[key,text]]));
    }
    for (const key of [DUNGEON_KEYS.backup,DUNGEON_BACKUP_CHECKPOINT_KEY,DUNGEON_RECENT_BACKUP_KEY]) {
      const sidecar=createIsolatedDungeonProvisioningStorage(new Map([[key,text]]));
      expect(await readIsolatedClassFeatL10Primary(sidecar.storage,expected)).toBeNull();
    }
    const pendingPrimary=DUNGEON_KEYS.primary+':pending-playtime', pendingBackup=DUNGEON_KEYS.backup+':pending-playtime';
    const receipt=hashJson([runId,text,null,null])+'\n42';
    for(const key of [pendingPrimary,pendingBackup]) {
      const bytes=new Map([[DUNGEON_KEYS.primary,text],[key,receipt]]);
      const pending=createIsolatedDungeonProvisioningStorage(bytes);
      expect(await readIsolatedClassFeatL10Primary(pending.storage,expected)).toBeNull();
      expect(pending.inspectBytes()).toEqual(bytes);
    }
    const late=createIsolatedDungeonProvisioningStorage(before);
    const finalPrimaryObservation=held.length+4;
    beforeObservation=()=>{
      if (held.length===finalPrimaryObservation) expect(late.storage.clockCheckpoint(runId,text,undefined,42)).toBe(42);
    };
    expect(await readIsolatedClassFeatL10Primary(late.storage,expected)).toBeNull();
    expect(late.inspectBytes()).toEqual(new Map([...before,[pendingPrimary,receipt]]));
    beforeObservation=undefined;
    const dev=encodeLocalDungeonFeatSnapshot(freshLocalDungeonFeatSnapshot(runId,73),
      {runId,mode:pins.policy.mode,policy:pins.policy.progression});assert(dev);
    const legacy=readFileSync('tests/fixtures/saves/issue-726/legacy-capped-active-dungeon.json','utf8');
    for (const rejected of [text+' ',dev,legacy]) {
      const bytes=new Map([[DUNGEON_KEYS.primary,rejected]]);
      const other=createIsolatedDungeonProvisioningStorage(bytes);
      expect(await readIsolatedClassFeatL10Primary(other.storage,{...expected,primaryDigest:hashCanonical(rejected)})).toBeNull();
      expect(other.inspectBytes()).toEqual(bytes);
    }
    unavailableAt=held.length+4; // Final read cannot reacquire the primary lock.
    expect(await readIsolatedClassFeatL10Primary(owned.storage,expected)).toBeNull();
    expect(owned.inspectBytes()).toEqual(before);
  } finally {vi.unstubAllGlobals();}
});


it('models one locked revision per legal command and one modeled victory grant',async()=>{
  const request=fixture(0,false,true), owner=await createIsolatedClassFeatL10CasProof(request.text,request.descriptor);assert(owner);
  const other=await createIsolatedClassFeatL10CasProof(request.text,request.descriptor);assert(other);
  const proof=await issueL10PlaytestCatalogProof(request);assert(proof);
  const {catalog,initial}=proof;
  const names:string[]=[];
  let deny:string|undefined;
  vi.stubGlobal('navigator',{locks:{request:async(name:string,_options:unknown,run:(lock:object|null)=>unknown)=>{
    names.push(name);return run(name===deny?null:{});
  }}});
  const read=()=>JSON.parse(owner.read().bytes) as {revision:number;originRevision:number;state:BattleState;commands:Command[];
    reward:null|{xp:number[];loot:{id:string;quantity:number}}};
  const wait=(state:BattleState)=>({kind:'command',command:{type:'endTurn',unitId:state.initiative[state.activeIndex]}});
  try {
    const first=owner.read();
    expect(read().originRevision).toBe(request.descriptor.revision);
    expect(first.revision).toBe(request.descriptor.revision+1);
    expect(await owner.commit(other.read(),wait(initial))).toBe('stale');
    expect(await owner.commit({...first},wait(initial))).toBe('stale');
    expect(await owner.commit(first,{kind:'settle-victory'})).toBe('invalid');
    expect(await owner.commit(first,{kind:'command',command:{type:'endTurn',unitId:999}})).toBe('invalid');
    for(const key of [DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]) {
      deny=key;
      expect(await owner.commit(first,wait(initial))).toBe('unavailable');
      expect(owner.read()).toBe(first);
    }
    deny=undefined;
    expect(await Promise.all([owner.commit(first,wait(initial)),owner.commit(first,wait(initial))])).toEqual(['committed','stale']);
    expect(owner.read().revision).toBe(first.revision+1);
    expect(await owner.commit(first,wait(initial))).toBe('stale'); // An old checkpoint cannot roll back the slot.
    expect(names).toContain(DUNGEON_KEYS.primary+':writer');
    expect(names).toContain(DUNGEON_KEYS.primary);

    for(let i=0;i<180;i++){
      const {state}=read();
      if(state.outcome!=='ongoing') break;
      const actor=state.units.find(u=>u.id===state.initiative[state.activeIndex])!;
      let action:Command|undefined;
      if(actor.side==='enemy'){
        const turn=runEnemyTurn(state,actor.id,catalog);assert(turn.ok);
        for(const command of turn.commands)
          expect(await owner.commit(owner.read(),{kind:'command',command})).toBe('committed');
        continue;
      }
      const enemies=state.units.filter(u=>u.side==='enemy' && u.hp>0).sort((a,b)=>a.hp-b.hp);
      const abilityId=actor.defId==='fighter'?'ability:basic_attack':actor.defId==='ranger'?'ability:high_shot':'ability:magic_missile';
      for(const target of enemies){
        const attack={type:'useAbility',unitId:actor.id,abilityId,target:{unitId:target.id}} as const;
        if(previewAbility(state,attack,catalog).ok){action=attack;break;}
      }
      if(!action){
        const reach=previewMovement(state,actor.id,catalog);
        if(reach.ok){
          const near=(p:{x:number;y:number})=>Math.min(...enemies.map(e=>manhattanDistance(p,e.cell)));
          const step=[...reach.cells].filter(c=>c.cost>0 && near(c.cell)<near(actor.cell)).sort((a,b)=>near(a.cell)-near(b.cell))[0];
          if(step) action={type:'move',unitId:actor.id,to:step.cell};
        }
      }
      expect(await owner.commit(owner.read(),action?{kind:'command',command:action}:wait(state))).toBe('committed');
    }
    const victory=owner.read(), terminal=read();
    expect(terminal.state.outcome).toBe('playerWin');
    expect(victory.revision).toBe(first.revision+terminal.commands.length);
    expect(replayCommandSequence(initial,terminal.commands,catalog)).toMatchObject({ok:true,state:terminal.state});
    deny=DUNGEON_KEYS.primary;
    expect(await owner.commit(victory,{kind:'settle-victory'})).toBe('unavailable');
    expect(owner.read()).toBe(victory);
    expect(read().reward).toBeNull();
    deny=undefined;
    expect(await Promise.all([owner.commit(victory,{kind:'settle-victory'}),owner.commit(victory,{kind:'settle-victory'})]))
      .toEqual(['committed','stale']);
    const settled=owner.read(), reward=read().reward;assert(reward);
    expect(reward.loot).toMatchObject({id:request.descriptor.runId+':floor:1:reward:0:loot',quantity:1});
    const origin=decodeClassFeatL10PlaytestSave(request.text);assert(origin);
    const xp=HERO_PROGRESSION.awards[origin.world.floors[0].descriptor.encounters[request.slot].selection.kind];
    expect(reward.xp).toEqual(origin.party.map(hero=>terminal.state.units.some(unit=>
      unit.side==='player' && unit.defId===hero.heroId && unit.hp>0)?1820+xp:1820));
    expect(reward.xp.some(total=>total>1820)).toBe(true);
    expect(settled.revision).toBe(victory.revision+1);
    expect(await owner.commit(settled,{kind:'settle-victory'})).toBe('invalid');
    expect(owner.read()).toBe(settled);
  } finally {vi.unstubAllGlobals();}
});
