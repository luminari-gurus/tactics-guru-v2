import { readFileSync } from 'node:fs';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { createLocalDungeonFeatFighterL10ChoiceWitness, mountLocalDungeonFeatTestParty } from '../../src/persistence/localDungeonFeatEncounter';
import { dungeonContent } from '../../src/content/dungeon';
import { runEnemyTurn } from '../../src/domain/ai';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { BattleEvent, Command } from '../../src/domain/types';
import { admitClassFeatCombatOption, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { CLASS_FEAT_PROGRESSION_VERSION, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { decodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { hashCanonical } from '../../src/domain/contentIdentity';
import { IMPROVED_CRITICAL, ownsImprovedCriticalCatalog } from '../../src/domain/improvedCritical';
import { SPRING_ATTACK_CANDIDATE, ownsSpringAttackCatalog } from '../../src/domain/springAttackScope';
import { TRIPPING_STRIKE_CANDIDATE, scopedTrippingStrikeProfile } from '../../src/domain/trippingStrike';
import { WEAPON_SPECIALIZATION, ownsWeaponSpecializationCatalog } from '../../src/domain/weaponSpecialization';
import { createIsolatedDungeonProvisioningStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { localDungeonFeatContext, localDungeonFeatTestChoiceAuthority, localDungeonFeatTestRevisions,
  provisionLocalDungeonFeatTestRun, type LocalFeatTestGrant } from '../../src/persistence/localDungeonFeatAuthority';
import { openLocalDungeonFeatL10EarnTestEncounter, openLocalDungeonFeatTestEncounter } from '../../src/persistence/localDungeonFeatEncounter';
import { BattleDialogs } from '../../src/ui/dialogs';
import { approachLocalFeatEncounter, descendLocalFeatJourney } from '../helpers/localDungeonFeatJourney';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';

type BattleReceipt = {
  path:number[];
  commands:unknown;
  seed:number;
  kind:string;
  digest:string;
  choices?:Parameters<typeof commitClassFeatChoice>[1][];
};

const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'dev-party-test'} as const;
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});

it.each([[IMPROVED_CRITICAL.id,'Improved Critical','Spring Attack'],[SPRING_ATTACK_CANDIDATE,'Spring Attack','Improved Critical']] as const)(
  'earns Fighter L10 %s from XP zero and replays its first real victory after selecting and reloading',async(l10Id,label,otherLabel)=>{
  const receipt=JSON.parse(readFileSync('tests/fixtures/encounters/fighter-l10-seed110.json','utf8')) as {
    seed:number;weaponSpecializationDigest:string;battles:BattleReceipt[];
  };
  const grant:LocalFeatTestGrant=(expected,seed)=>expected.runId===scope.runId && seed===receipt.seed;
  const target=createIsolatedDungeonProvisioningStorage();
  const bytes=()=>[...target.inspectBytes()];
  const digest=()=>hashCanonical(target.inspectBytes().get(DUNGEON_KEYS.primary)!);
  const dom=syntheticPartyDom();
  vi.stubGlobal('document',dom.document);
  vi.stubGlobal('Element',dom.ElementNode);
  vi.stubGlobal('CSS',{escape:(id:string)=>id});
  vi.stubGlobal('navigator',{locks:{request:async(name:string,_:unknown,fn:(lock:object)=>unknown)=>await fn({name})}});
  const make=(tag:string)=>dom.document.createElement(tag) as unknown as HTMLElement;
  const root=make('main');dom.body.append(root as unknown as ReturnType<typeof dom.document.createElement>);
  const dialogs=new BattleDialogs(()=>{},()=>{});
  const dialog=dialogs.element as unknown as InstanceType<typeof dom.ElementNode>;
  const button=(id:string)=>dom.document.querySelector('#'+id);
  const view={root,dialogs,tools:make('div'),map:{root:make('section'),controlsRoot:make('div') as HTMLDivElement,
    render:vi.fn(),fitPendingViewport:vi.fn()}};
  let allowed=true;
  const mount=()=>mountLocalDungeonFeatTestParty(view,target.storage,scope,grant);
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,receipt.seed,grant)).toBe('committed');
  const writer=localDungeonFeatTestRevisions(target.storage,scope);
  const authority=localDungeonFeatTestChoiceAuthority(target.storage,scope,{localOnly:()=>true,
    option:(context,hero,id,text)=>admitClassFeatCombatOption(context,context,dungeonContent.catalog,hero,id,text)});
  assert(writer&&authority);
  const read=()=>{const checkpoint=writer.read();assert(checkpoint);return checkpoint;};
  const start=read();
  expect(start.revision).toBe(0);
  expect(start.state.party.map(hero=>hero.xp)).toEqual([0,0,0]);
  expect(receipt.battles).toHaveLength(30);

  async function replay(battles:readonly BattleReceipt[], extended:boolean) {
    const open=extended?openLocalDungeonFeatL10EarnTestEncounter:openLocalDungeonFeatTestEncounter;
    for(const row of battles){
      const before=read();
      const battle=open(target.storage,scope,before.checkpoint,row.path,grant);assert(battle);
      expect([battle.initial.seed,battle.kind]).toEqual([row.seed,row.kind]);
      if(extended){
        expect(ownsWeaponSpecializationCatalog(battle.catalog)).toBe(true);
        expect(scopedTrippingStrikeProfile(battle.catalog)).toBeNull();
      }
      expect(await battle.finish(row.commands)).toBe('committed');
      for(const choice of row.choices??[])expect((await commitClassFeatChoice(authority!,choice)).ok).toBe(true);
      expect(digest()).toBe(row.digest);
    }
  }
  await replay(receipt.battles.slice(0,23),false);

  const l8=read();
  expect(l8.state.world.depth).toBe(6);
  expect(l8.state.party[0]).toMatchObject({heroId:'fighter',xp:1400,hp:60});
  let host=mount();assert(host);
  button('dungeon-feat-party')!.click();
  button('feat-entry-fighter')!.click();
  const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  expect(options.map(option=>option.value)).toEqual(expect.arrayContaining([WEAPON_SPECIALIZATION.id,TRIPPING_STRIKE_CANDIDATE]));
  const option=options.find(node=>node.value===WEAPON_SPECIALIZATION.id);assert(option);
  option.checked=true;option.dispatchEvent(new Event('change'));
  button('feat-picker-confirm')!.click();
  await vi.waitFor(()=>expect(dialog.textContent).toContain('Learned Weapon Specialization.'),{interval:10});
  const picked=read();
  expect([picked.revision,picked.state.party,digest()]).toEqual([l8.revision+1,l8.state.party,receipt.weaponSpecializationDigest]);
  host.dispose();host=mount();assert(host);
  expect(read().checkpoint).toBe(picked.checkpoint);
  expect(digest()).toBe(receipt.weaponSpecializationDigest);
  button('dungeon-hero-fighter')!.click();
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).toContain('Weapon Specialization');
  host.dispose();

  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,picked.checkpoint,receipt.battles[23].path,grant)).toBeNull();
  await replay(receipt.battles.slice(23),true);
  const earned=read();
  expect(earned.state.world.depth).toBe(8);
  expect(earned.state.party[0]).toMatchObject({heroId:'fighter',xp:1820,hp:72});
  const ledgers=decodeClassFeatSave(earned.state.featText,localDungeonFeatContext(scope,earned.state));
  assert(ledgers.ok);
  expect(ledgers.ledgers[0].picks.at(-1)).toEqual({earnedTier:8,candidateId:WEAPON_SPECIALIZATION.id});
  const pending=nextClassFeatOffer(ledgers.ledgers[0]);assert(pending);
  expect(pending.earnedTier).toBe(10);
  expect(pending.options.filter(candidate=>candidate.tier===10).map(candidate=>candidate.id)).toEqual([
    IMPROVED_CRITICAL.id, SPRING_ATTACK_CANDIDATE,
  ]);

  const nextFloor=descendLocalFeatJourney(earned.state);
  expect(nextFloor.snapshot.world.depth).toBe(9);
  const contact=approachLocalFeatEncounter(nextFloor.snapshot);
  const path=[...nextFloor.path,...contact.path], saved=bytes();
  expect(mount()).toBeNull();
  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,earned.checkpoint,path,grant)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(target.storage,scope,earned.checkpoint,path,grant)).toBeNull();
  expect(bytes()).toEqual(saved);
  const mountL10=(checkpoint=earned.checkpoint,storage=target.storage)=>createLocalDungeonFeatFighterL10ChoiceWitness(storage,scope,checkpoint,
    (expected,seed)=>allowed && grant(expected,seed));
  expect(mountL10(l8.checkpoint)).toBeNull();
  expect(mountL10(earned.checkpoint,createIsolatedDungeonProvisioningStorage().storage)).toBeNull();
  vi.stubEnv('DEV',false);
  expect(mountL10()).toBeNull();
  vi.stubEnv('DEV',true);
  expect(createLocalDungeonFeatFighterL10ChoiceWitness(target.storage,{...scope,runId:'wrong-run'},earned.checkpoint,grant)).toBeNull();
  const witness=mountL10(), otherWitness=mountL10();assert(witness&&otherWitness);
  allowed=false;expect(witness(view)).toBeNull();allowed=true;
  expect(bytes()).toEqual(saved);

  // The detached callable is owned by persistence, not by the Party wrapper.
  const openPostPick=witness.openNextEncounter;
  expect(openPostPick(path)).toBeNull();
  expect(bytes()).toEqual(saved);
  let special=witness(view);assert(special);
  expect(special).not.toHaveProperty('beginEncounter');
  expect(otherWitness(view)).toBeNull();
  expect(mount()).toBeNull();
  const picker=()=>{
    button('dungeon-feat-party')!.click();
    expect(button('feat-entry-ranger')).toBeNull();
    expect(button('feat-entry-mage')).toBeNull();
    button('feat-entry-fighter')!.click();
    return dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  };
  const l10Options=picker();
  expect(l10Options.map(option=>option.value)).toEqual([IMPROVED_CRITICAL.id, SPRING_ATTACK_CANDIDATE]);
  const l10Option=l10Options.find(option=>option.value===l10Id);assert(l10Option);
  l10Option.checked=true;l10Option.dispatchEvent(new Event('change'));
  button('feat-picker-confirm')!.click();
  await vi.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`),{interval:10});
  const selected=read();expect(selected.revision).toBe(earned.revision+1);
  expect(selected.state.party).toEqual(earned.state.party);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(saved.find(([key])=>key===DUNGEON_KEYS.primary)?.[1]);
  const context=localDungeonFeatContext(scope,selected.state);
  const reloaded=decodeClassFeatSave(selected.state.featText,context);assert(reloaded.ok);
  expect(reloaded.ledgers[0].picks.at(-1)).toEqual({earnedTier:10,candidateId:l10Id});
  expect(reloaded.ledgers[0].picks.filter(pick=>pick.earnedTier===10)).toHaveLength(1);
  expect(reloaded.ledgers.slice(1)).toEqual(ledgers.ledgers.slice(1));
  const chosen=bytes();
  expect(openPostPick(path)).toBeNull();
  special.dispose();
  expect(openPostPick(path)).toBeNull();
  expect(bytes()).toEqual(chosen);
  expect(mount()).toBeNull();
  expect(mountL10(selected.checkpoint)).toBeNull();
  expect(otherWitness(view)).toBeNull();
  allowed=false;expect(witness(view)).toBeNull();allowed=true;
  expect(openPostPick(path)).toBeNull();
  expect(bytes()).toEqual(chosen);
  special=witness(view);assert(special);
  expect(special.refresh()).toBe(true);
  button('dungeon-hero-fighter')!.click();
  const sheet=dialog.querySelector('.dungeon-sheet')?.textContent;
  expect(sheet).toContain('Level 10 feat: '+label);
  expect(sheet).not.toContain(otherLabel);
  expect(button('dungeon-feat-party')).toBeNull();
  expect(read().checkpoint).toBe(selected.checkpoint);
  expect(projectClassFeatBattle({...scope,revision:context.revision,checkpoint:selected.checkpoint},
    {context,phase:'ready',hasActiveBattle:false,featText:selected.state.featText,party:selected.state.party,checkpoint:selected.checkpoint},
    dungeonContent.catalog)).toBeNull();
  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,selected.checkpoint,path,grant)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(target.storage,scope,selected.checkpoint,path,grant)).toBeNull();
  expect(bytes()).toEqual(chosen);
  expect(openPostPick(path)).toBeNull();
  expect(bytes()).toEqual(chosen);
  special.dispose();dialogs.dispose();

  const postPick=JSON.parse(readFileSync('tests/fixtures/encounters/fighter-l10-seed110-floor9.json','utf8')) as
    Record<string,{seed:number;kind:string;path:number[];commands:Command[];digest:string;checkpoint:string}>;
  const fight=postPick[l10Id];
  expect(fight.path).toEqual(path);
  expect(otherWitness.openNextEncounter(path)).toBeNull();
  allowed=false;expect(witness.openNextEncounter(path)).toBeNull();allowed=true;
  expect(witness.openNextEncounter(path.slice(0,-1))).toBeNull();
  const battle=openPostPick(path);assert(battle);
  expect([battle.initial.seed,battle.kind]).toEqual([fight.seed,fight.kind]);
  expect(ownsImprovedCriticalCatalog(battle.catalog)).toBe(l10Id===IMPROVED_CRITICAL.id);
  expect(ownsSpringAttackCatalog(battle.catalog)).toBe(l10Id===SPRING_ATTACK_CANDIDATE);
  expect(ownsWeaponSpecializationCatalog(battle.catalog)).toBe(true);
  let state=battle.initial;
  const full:Command[]=[], events:BattleEvent[]=[];
  const settleEnemyTurns=()=>{
    while(state.outcome==='ongoing'){
      const actor=state.units.find(unit=>unit.id===state.initiative[state.activeIndex])!;
      if(actor.side==='player')break;
      const turn=runEnemyTurn(state,actor.id,battle.catalog);assert(turn.ok);
      full.push(...turn.commands);events.push(...turn.events);state=turn.state;
    }
  };
  settleEnemyTurns();
  let springUses=0;
  for(const command of fight.commands){
    const result=dispatch(state,command,battle.catalog);assert(result.ok);
    if(command.type==='springAttack'){
      springUses++;
      expect(result.events.filter(event=>event.type==='moved').map(event=>event.path.at(-1))).toEqual([command.approach,command.retreat]);
      expect(result.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
      expect(result.state.units.find(unit=>unit.id===command.unitId)?.cell).toEqual(command.retreat);
    }
    full.push(command);events.push(...result.events);state=result.state;settleEnemyTurns();
  }
  expect(springUses).toBe(l10Id===SPRING_ATTACK_CANDIDATE?1:0);
  if(l10Id===IMPROVED_CRITICAL.id)expect(events).toEqual(expect.arrayContaining([expect.objectContaining({
    type:'attackRolled',unitId:1,natural:19,result:'critical',
  })]));
  expect(state.outcome).toBe('playerWin');
  expect(replayCommandSequence(battle.initial,full,battle.catalog)).toMatchObject({ok:true,state,events});
  expect(await battle.finish([])).toBe('invalidVictory');
  allowed=false;expect(await battle.finish(fight.commands)).toBe('notAdmitted');allowed=true;
  expect(bytes()).toEqual(chosen);
  expect(await battle.finish(fight.commands)).toBe('committed');
  expect(await battle.finish(fight.commands)).toBe('stale');
  expect(witness.openNextEncounter(path)).toBeNull();
  const finished=read();
  expect([finished.state.world.depth,finished.checkpoint,digest()]).toEqual([9,fight.checkpoint,fight.digest]);
  expect(finished.state.party[0].xp).toBe(1875);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(chosen.find(([key])=>key===DUNGEON_KEYS.primary)?.[1]);
},20_000);
