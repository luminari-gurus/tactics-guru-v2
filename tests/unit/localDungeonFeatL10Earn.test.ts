import { runEnemyTurn } from '../../src/domain/ai';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import { manhattanDistance } from '../../src/domain/targeting';
import { previewAttack } from '../../src/domain/combat';
import type { BattleEvent, Command } from '../../src/domain/types';
import { FAR_SHOT_CANDIDATE, scopedFarShotHighShot } from '../../src/domain/farShot';
import { CURE_LIGHT_WOUNDS, CURE_LIGHT_WOUNDS_CANDIDATE, scopedCureLightWoundsProfile } from '../../src/domain/cureLightWounds';
import { BARKSKIN, BARKSKIN_CANDIDATE } from '../../src/domain/barkskin';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';
import { BattleDialogs } from '../../src/ui/dialogs';
import { FALSE_LIFE } from '../../src/domain/falseLife';
import { previewAbility } from '../../src/domain/combat';
import { playerDecision } from '../helpers/playerPolicy';
import { readFileSync } from 'node:fs';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { admitClassFeatCombatOption, inspectEarnedRangerL10TestParty, projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot, freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { hashCanonical } from '../../src/domain/contentIdentity';
import type { HeroId } from '../../src/content/types';
import { createIsolatedDungeonProvisioningStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { localDungeonFeatContext, localDungeonFeatTestChoiceAuthority, localDungeonFeatTestRevisions, provisionLocalDungeonFeatTestRun, type LocalFeatStorage }
  from '../../src/persistence/localDungeonFeatAuthority';
import type { LocalFeatTestGrant } from '../../src/persistence/localDungeonFeatAuthority';
import { createLocalDungeonFeatRangerL10ChoiceWitness, mountLocalDungeonFeatTestParty, openLocalDungeonFeatL10EarnTestEncounter, openLocalDungeonFeatTestEncounter } from '../../src/persistence/localDungeonFeatEncounter';
import { approachLocalFeatEncounter, descendLocalFeatJourney, playLocalFeatEncounter } from '../helpers/localDungeonFeatJourney';

afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
const scope={mode:'local-dungeon',policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'dev-party-test'} as const;

type PartyElement = ReturnType<typeof syntheticPartyDom>['body'];
type InspectBytes = () => ReadonlyMap<string,string>;

function rethrowBarkskinFailure(error:unknown,dialog:PartyElement,expectedRevision:number,inspectBytes:InspectBytes):never {
  try {
    if (error instanceof Error) {
      const status=dialog.querySelector('.feat-picker')?.children.find(node=>node.getAttribute('role')==='status')?.textContent ?? null;
      const state=decodeLocalDungeonFeatSnapshot(inspectBytes().get(DUNGEON_KEYS.primary),scope)?.snapshot;
      const decoded=state && decodeClassFeatSave(state.featText,localDungeonFeatContext(scope,state));
      const rangerBarkskin=decoded?.ok ? decoded.ledgers[1].picks.some(p=>p.earnedTier===8 && p.candidateId===BARKSKIN_CANDIDATE) : null;
      const note='\nBarkskin fixture '+JSON.stringify({status,expectedRevision,currentRevision:state?.world.revision ?? null,rangerBarkskin});
      // Vitest's JSON reporter prefers an already captured stack over the message.
      const stack=error.stack;
      error.message+=note;
      if (stack) error.stack=stack+note;
    }
  } catch { /* Diagnostics must never replace the assertion. */ }
  throw error;
}

async function earnRangerL10(chooseBarkskin?:(storage:LocalFeatStorage,grant:LocalFeatTestGrant,
  expectedRevision:number,inspect:InspectBytes)=>Promise<void>) {
  vi.stubGlobal('navigator',{locks:{request:async(name:string,_:unknown,fn:(lock:object)=>unknown)=>await fn({name})}});
  const receipt=JSON.parse(readFileSync('tests/fixtures/encounters/mage-l8-seed73.json','utf8')) as {
    seed:number;choices:{candidateId:string;revision:number}[];
    battles:{path:number[];commands:unknown;seed:number;kind:string;revision:number;digest:string}[];
  };
  const grant:LocalFeatTestGrant=(expected,seed)=>expected.runId===scope.runId && seed===receipt.seed;
  const {storage,inspectBytes}=createIsolatedDungeonProvisioningStorage();
  expect(await provisionLocalDungeonFeatTestRun(storage,scope,receipt.seed,grant)).toBe('committed');
  const writer=localDungeonFeatTestRevisions(storage,scope), authority=localDungeonFeatTestChoiceAuthority(storage,scope,{
    localOnly:()=>true,option:(context,hero,id,text)=>admitClassFeatCombatOption(context,context,dungeonContent.catalog,hero,id,text),
  });
  assert(writer && authority);
  let prior=writer.read();assert(prior);
  expect(prior.state.party.map(hero=>hero.xp)).toEqual([0,0,0]);
  expect(receipt.battles).toHaveLength(23);
  for (const row of receipt.battles) {
    const encounter=openLocalDungeonFeatTestEncounter(storage,scope,prior.checkpoint,row.path,grant);assert(encounter);
    expect([encounter.initial.seed,encounter.kind]).toEqual([row.seed,row.kind]);
    expect(await encounter.finish(row.commands)).toBe('committed');
    expect(hashCanonical(inspectBytes().get(DUNGEON_KEYS.primary)!)).toBe(row.digest);
    // Each read decodes both slots. Refresh after every write, including
    // consecutive choices earned in the same battle.
    prior=writer.read();assert(prior);
    expect(prior.revision).toBe(row.revision);
    for (const {candidateId,revision} of receipt.choices) {
      if (revision!==prior.revision) continue;
      const heroId=candidateId.split(':')[1] as HeroId;
      const earnedTier=({shield:2,'false-life':4,'mark-target':2,'point-blank-shot':4,manyshot:6} as Record<string,2|4|6>)[candidateId.split(':')[2]];
      expect((await commitClassFeatChoice(authority,{mode:scope.mode,runId:scope.runId,heroId,revision,candidateId,earnedTier})).ok).toBe(true);
      prior=writer.read();assert(prior);
      expect(prior.revision).toBe(revision+1);
    }
  }
  expect(prior.state.world.depth).toBe(6);
  expect(prior.state.party.map(hero=>hero.xp)).toEqual([0,1400,1400]);
  const atL8=prior;
  if (chooseBarkskin) await chooseBarkskin(storage,grant,atL8.revision+1,inspectBytes);
  const resting=writer.read();assert(resting);
  expect(resting.revision).toBe(atL8.revision+(chooseBarkskin?1:0));
  const descending=descendLocalFeatJourney(resting.state);
  const {path,entry}=approachLocalFeatEncounter(descending.snapshot);
  const route=[...descending.path,...path], bytes=[...inspectBytes()];
  expect(openLocalDungeonFeatTestEncounter(storage,scope,resting.checkpoint,route,grant)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(storage,scope,'stale',route,grant)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(storage,scope,resting.checkpoint,route,()=>false)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(createIsolatedDungeonProvisioningStorage().storage,scope,resting.checkpoint,route,grant)).toBeNull();
  vi.stubEnv('DEV',false);
  expect(openLocalDungeonFeatL10EarnTestEncounter(storage,scope,resting.checkpoint,route,grant)).toBeNull();
  vi.stubEnv('DEV',true);
  const next=openLocalDungeonFeatL10EarnTestEncounter(storage,scope,resting.checkpoint,route,grant);assert(next);
  expect(entry.depth).toBe(7);
  expect(next.initial.seed).toBe(entry.activeBattle?.seed);
  expect([...inspectBytes()]).toEqual(bytes);
  expect(await next.finish([])).toBe('invalidVictory');
  expect([...inspectBytes()]).toEqual(bytes);
  const won=playLocalFeatEncounter(next);
  expect(won.state.outcome).toBe('playerWin');
  expect(await next.finish(won.commands)).toBe('committed');
  expect(writer.read()?.state.world.depth).toBe(7);
  const nextBattles=[['normal',804506558,7],['boss',1767829335,7],['normal',3725186671,8],
    ['vault',2542770248,8],['elite',3517218053,8],['boss',2140101868,8]] as const;
  for (const [kind,seed,depth] of nextBattles) {
    const read=writer.read();assert(read);
    const floor=read.state.world.floors.at(-1)!;
    const descending=floor.completed===3 && read.state.world.depth===7 ? descendLocalFeatJourney(read.state) :
      {path:[],snapshot:read.state};
    const route=[...descending.path,...approachLocalFeatEncounter(descending.snapshot).path];
    const battle=openLocalDungeonFeatL10EarnTestEncounter(storage,scope,read.checkpoint,route,grant);assert(battle);
    expect([battle.kind,battle.initial.seed,descending.snapshot.world.depth]).toEqual([kind,seed,depth]);
    let used=false;
    const played=playLocalFeatEncounter(battle,(state,catalog,finish)=>{
      const unit=state.units.find(u=>u.id===state.initiative[state.activeIndex])!;
      if(!used && unit.defId==='mage' && unit.hp<25) {
        const command={type:'useAbility',abilityId:FALSE_LIFE.id,unitId:unit.id,target:{unitId:unit.id}} as const;
        if(previewAbility(state,command,catalog).ok){used=true;return command;}
      }
      return playerDecision(state,catalog,finish);
    });
    expect(played.state.outcome).toBe('playerWin');
    expect(await battle.finish(played.commands)).toBe('committed');
  }
  const final=writer.read();assert(final);
  expect(final.state.world.depth).toBe(8);
  expect(final.state.party.map(hero=>[hero.xp,hero.hp])).toEqual([[0,0],[1820,57],[1820,47]]);
  const afterL10=descendLocalFeatJourney(final.state);
  expect(afterL10.snapshot.world.depth).toBe(9);
  const contact=approachLocalFeatEncounter(afterL10.snapshot);
  const postPickRoute=[...afterL10.path,...contact.path], finalBytes=[...inspectBytes()];
  expect(openLocalDungeonFeatTestEncounter(storage,scope,final.checkpoint,postPickRoute,grant)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(storage,scope,final.checkpoint,postPickRoute,grant)).toBeNull();
  expect([...inspectBytes()]).toEqual(finalBytes);
  return {storage,inspectBytes,writer,grant,final,atL8,postPickRoute};
}

it('replays the real XP-zero receipt to the ordinary cap and continues natural encounters only in the separate DEV witness',async()=>{
  await earnRangerL10();
},20_000);

it.each([[FAR_SHOT_CANDIDATE,'Far Shot','Cure Light Wounds'],[CURE_LIGHT_WOUNDS_CANDIDATE,'Cure Light Wounds','Far Shot']] as const)(
  'earns %s on a separate seed73 run then reloads and settles its first scoped floor-nine encounter',async(id,label,otherLabel)=>{
    const dom=syntheticPartyDom();
    vi.stubGlobal('document',dom.document);
    vi.stubGlobal('Element',dom.ElementNode);
    vi.stubGlobal('CSS',{escape:(id:string)=>id});
    const make=(tag:string)=>dom.document.createElement(tag) as unknown as HTMLElement;
    const root=make('main');dom.body.append(root as unknown as ReturnType<typeof dom.document.createElement>);
    const dialogs=new BattleDialogs(()=>{},()=>{});
    const dialog=dialogs.element as unknown as PartyElement;
    const button=(id:string)=>dom.document.querySelector('#'+id);
    const view={root,dialogs,tools:make('div'),map:{root:make('section'),controlsRoot:make('div') as HTMLDivElement,
      render:vi.fn(),fitPendingViewport:vi.fn()}};
    const select=(candidate:string,cards:readonly string[])=>{
      button('dungeon-feat-party')!.click();
      expect(button('feat-entry-fighter')).toBeNull();
      button('feat-entry-ranger')!.click();
      const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
      expect(options.map(option=>option.value)).toEqual(cards);
      const option=options.find(row=>row.value===candidate);assert(option);
      option.checked=true;option.dispatchEvent(new Event('change'));
    };
    const {storage,inspectBytes,writer,grant,final,atL8,postPickRoute}=await earnRangerL10(async(storage,grant,expectedRevision,inspect)=>{
      const host=mountLocalDungeonFeatTestParty(view,storage,scope,grant);assert(host);
      select(BARKSKIN_CANDIDATE,[BARKSKIN_CANDIDATE,'class-feat:ranger:spike-growth','class-feat:ranger:pinning-shot','class-feat:ranger:rapid-shot','class-feat:ranger:entangle']);
      button('feat-picker-confirm')!.click();
      try {
        await vi.waitFor(()=>expect(dialog.textContent).toContain('Learned Barkskin.'),{interval:10});
      } catch (error) {
        rethrowBarkskinFailure(error,dialog,expectedRevision,inspect);
      }
      host.dispose();
    });
    const bytes=()=>[...inspectBytes()];
    const before=bytes();
    const context=localDungeonFeatContext(scope,final.state);
    const original=decodeClassFeatSave(final.state.featText,context);assert(original.ok);
    expect(original.ledgers[1].picks.at(-1)).toEqual({earnedTier:8,candidateId:BARKSKIN_CANDIDATE});
    let allowed=true;
    const create=(checkpoint=final.checkpoint,owner:Parameters<typeof createLocalDungeonFeatRangerL10ChoiceWitness>[1]=scope)=>createLocalDungeonFeatRangerL10ChoiceWitness(storage,owner,checkpoint,
      (expected,seed)=>allowed && grant(expected,seed));
    expect(create(atL8.checkpoint)).toBeNull();
    expect(createLocalDungeonFeatRangerL10ChoiceWitness(createIsolatedDungeonProvisioningStorage().storage,scope,final.checkpoint,grant)).toBeNull();
    const nonLocalScope={...scope,mode:'ranked'} as unknown as typeof scope;
    expect(create(final.checkpoint,nonLocalScope)).toBeNull();
    expect(create(final.checkpoint,{...scope,runId:'wrong-run'})).toBeNull();
    vi.stubEnv('DEV',false);expect(create()).toBeNull();vi.stubEnv('DEV',true);
    expect(mountLocalDungeonFeatTestParty(view,storage,scope,grant)).toBeNull();
    const witness=create(), competing=create();assert(witness&&competing);
    expect(witness.openNextEncounter(postPickRoute)).toBeNull();
    allowed=false;expect(witness(view)).toBeNull();allowed=true;
    expect(bytes()).toEqual(before);

    let host=witness(view);assert(host);
    expect(host).not.toHaveProperty('beginEncounter');
    expect(competing(view)).toBeNull();
    select(id,[FAR_SHOT_CANDIDATE,CURE_LIGHT_WOUNDS_CANDIDATE]);
    expect(button('feat-entry-mage')).toBeNull();
    allowed=false;
    button('feat-picker-confirm')!.click();
    await vi.waitFor(()=>expect(dialog.textContent).toContain('No feat pick is currently available.'),{interval:10});
    expect(bytes()).toEqual(before);
    host.dispose();allowed=true;
    host=witness(view);assert(host);
    select(id,[FAR_SHOT_CANDIDATE,CURE_LIGHT_WOUNDS_CANDIDATE]);
    button('feat-picker-confirm')!.click();
    await vi.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`),{interval:10});
    const chosen=writer.read();assert(chosen);
    expect(chosen.revision).toBe(final.revision+1);
    expect(chosen.state.party).toEqual(final.state.party);
    const decoded=decodeClassFeatSave(chosen.state.featText,localDungeonFeatContext(scope,chosen.state));assert(decoded.ok);
    expect(decoded.ledgers.map((ledger,index)=>index===1?{...ledger,picks:ledger.picks.slice(0,-1)}:ledger)).toEqual(original.ledgers);
    expect(decoded.ledgers[1].picks.at(-1)).toEqual({earnedTier:10,candidateId:id});
    const after=bytes();
    host.dispose();
    expect(witness.openNextEncounter(postPickRoute)).toBeNull();
    expect(create(chosen.checkpoint)).toBeNull();
    expect(competing(view)).toBeNull();
    host=witness(view);assert(host);
    button('dungeon-hero-ranger')!.click();
    const sheet=dialog.querySelector('.dungeon-sheet')?.textContent;
    expect(sheet).toContain(`Level 10 feat: ${label}`);
    expect(sheet).not.toContain(otherLabel);
    expect(button('dungeon-feat-party')).toBeNull();
    const reloaded=writer.read();assert(reloaded);
    expect(reloaded.checkpoint).toBe(chosen.checkpoint);
    const admission={...scope,revision:reloaded.revision,checkpoint:reloaded.checkpoint};
    const source={context:localDungeonFeatContext(scope,reloaded.state),phase:reloaded.state.world.phase,
      checkpoint:reloaded.checkpoint,hasActiveBattle:false,party:reloaded.state.party,featText:reloaded.state.featText};
    expect(projectClassFeatBattle(admission,source,dungeonContent.catalog)).toBeNull();
    expect(inspectEarnedRangerL10TestParty({...admission,mode:'short-run'},{...source,context:{...source.context,mode:'short-run'}},dungeonContent.catalog)).toBeNull();
    const projected=inspectEarnedRangerL10TestParty(admission,source,dungeonContent.catalog);assert(projected);
    expect(projected.rangerL10Pick).toBe(id);
    expect(projected.party[1].learned).toContain(BARKSKIN.id);
    expect(projected.party[1].learned.includes(CURE_LIGHT_WOUNDS.id)).toBe(id===CURE_LIGHT_WOUNDS_CANDIDATE);
    expect(openLocalDungeonFeatTestEncounter(storage,scope,reloaded.checkpoint,postPickRoute,grant)).toBeNull();
    expect(openLocalDungeonFeatL10EarnTestEncounter(storage,scope,reloaded.checkpoint,postPickRoute,grant)).toBeNull();
    expect(witness.openNextEncounter(postPickRoute)).toBeNull();
    host.dispose();
    expect(competing.openNextEncounter(postPickRoute)).toBeNull();
    allowed=false;expect(witness.openNextEncounter(postPickRoute)).toBeNull();allowed=true;
    expect(witness.openNextEncounter(postPickRoute.slice(0,-1))).toBeNull();
    expect(bytes()).toEqual(after);
    const battle=witness.openNextEncounter(postPickRoute);assert(battle);
    expect([battle.initial.seed,battle.kind]).toEqual([2945804414,'elite']);
    const far=id===FAR_SHOT_CANDIDATE;
    expect(Boolean(scopedFarShotHighShot(battle.catalog))).toBe(far);
    expect(Boolean(scopedCureLightWoundsProfile(battle.catalog))).toBe(!far);
    const {catalog}=battle;
    const receipt=JSON.parse(readFileSync('tests/fixtures/encounters/ranger-l10-seed73-floor9.json','utf8')) as
      Record<'farShot'|'cureLightWounds',{checkpoint:string;commands:Command[]}>;
    const {commands:player,checkpoint:expectedCheckpoint}=far?receipt.farShot:receipt.cureLightWounds;
    let state=battle.initial;
    const full:Command[]=[], events:BattleEvent[]=[];
    const settleEnemyTurns=()=>{
      while(state.outcome==='ongoing'){
        const actor=state.units.find(unit=>unit.id===state.initiative[state.activeIndex])!;
        if(actor.side==='player')return;
        const turn=runEnemyTurn(state,actor.id,catalog);assert(turn.ok);
        full.push(...turn.commands);events.push(...turn.events);state=turn.state;
      }
    };
    const accepted=(command:Command)=>{
      const result=dispatch(state,command,catalog);assert(result.ok);
      full.push(command);events.push(...result.events);state=result.state;
      settleEnemyTurns();
      return result.events;
    };
    settleEnemyTurns();
    const sixTileShot=receipt.farShot.commands[4];
    const assertSixTileGeometry=()=>{
      expect(manhattanDistance(state.units.find(unit=>unit.id===2)!.cell,state.units.find(unit=>unit.id===5)!.cell)).toBe(6);
    };
    if(!far){
      // Repeat exactly the Far Shot lead-in on the separately earned Cure
      // roster. High Shot is ordinary on this branch, on the same geometry.
      for(const command of receipt.farShot.commands.slice(0,4))accepted(command);
      assertSixTileGeometry();
      expect(previewAttack(state,sixTileShot,catalog)).toEqual({ok:false,reason:'outOfRange'});
      expect(dispatch(state,sixTileShot,catalog)).toEqual({ok:false,reason:'outOfRange'});
      state=battle.initial;full.length=0;events.length=0;settleEnemyTurns();
    }
    let observed=0;
    for(const [index,command] of player.entries()){
      if(far && index===4){
        assertSixTileGeometry();
        expect(previewAttack(state,command,catalog).ok).toBe(true);
        expect(accepted(command)).toContainEqual(expect.objectContaining({type:'attackRolled',unitId:2,targetId:5,natural:14,result:'hit'}));
        observed++;
      }else if(command.type==='useAbility' && command.abilityId===CURE_LIGHT_WOUNDS.id){
        const target=state.units.find(unit=>unit.id===3)!;
        expect([target.hp,catalog.heroes.mage.stats.maxHp]).toEqual([42,47]);
        expect(accepted(command)).toContainEqual({type:'healed',unitId:3,healing:5,hp:47});
        observed++;
      }else accepted(command);
    }
    expect(observed).toBe(1);
    expect(state.outcome).toBe('playerWin');
    expect(replayCommandSequence(battle.initial,full,catalog)).toEqual({ok:true,state,events});
    expect(await battle.finish([])).toBe('invalidVictory');
    expect(bytes()).toEqual(after);
    allowed=false;expect(await battle.finish(player)).toBe('notAdmitted');allowed=true;
    expect(bytes()).toEqual(after);
    expect(await battle.finish(player)).toBe('committed');
    const settled=writer.read();assert(settled);
    expect(settled.state.world.depth).toBe(9);
    expect(settled.state.party[1].xp).toBe(1875);
    expect(settled.checkpoint).toBe(expectedCheckpoint);
    expect(settled.state.featText).not.toBe(chosen.state.featText); // XP and outer revision advanced.
    const retained=decodeClassFeatSave(settled.state.featText,localDungeonFeatContext(scope,settled.state));assert(retained.ok);
    expect(retained.ledgers[1].picks.at(-1)).toEqual({earnedTier:10,candidateId:id});
    expect(await battle.finish(player)).toBe('stale');
    expect(witness.openNextEncounter(postPickRoute)).toBeNull();
},20_000);

it.each([false,true])('reports a failed Barkskin wait without changing the fixture (saved=%s)',saved=>{
  const {body,document}=syntheticPartyDom();
  const picker=document.createElement('section'), status=document.createElement('p');
  picker.className='feat-picker';
  status.setAttribute('role','status');
  status.textContent='Saving your choice…';
  picker.append(status);body.append(picker);
  const fresh=freshLocalDungeonFeatSnapshot(scope.runId,73), revision=saved?2:1;
  const party=fresh.party.map(hero=>hero.heroId==='ranger'?{...hero,xp:1400}:hero);
  const picks=['mark-target','point-blank-shot','manyshot',...(saved?['barkskin']:[])].map((id,i)=>
    ({earnedTier:2*(i+1),candidateId:'class-feat:ranger:'+id}));
  const snapshot={...fresh,party,world:{...fresh.world,revision}};
  const feats=encodeClassFeatSave(party.map(({heroId,xp})=>({...freshClassFeatLedger(heroId),xp,
    picks:heroId==='ranger'?picks:[]})),localDungeonFeatContext(scope,snapshot));
  assert(feats.ok);
  const primary=encodeLocalDungeonFeatSnapshot({...snapshot,featText:feats.text},scope);assert(primary);
  const {inspectBytes}=createIsolatedDungeonProvisioningStorage(new Map([[DUNGEON_KEYS.primary,primary]]));
  const error=new Error('original failure'), stack=error.stack;
  let caught:unknown;
  try { rethrowBarkskinFailure(error,body,2,inspectBytes); }
  catch (failure) { caught=failure; }
  expect(caught).toBe(error);
  const note='\nBarkskin fixture '+JSON.stringify({status:status.textContent,expectedRevision:2,currentRevision:revision,rangerBarkskin:saved});
  expect(error.message).toBe('original failure'+note);
  expect(error.stack).toBe(stack+note);
  const after=inspectBytes();
  expect(after.size===1 && after.get(DUNGEON_KEYS.primary)===primary).toBe(true);
});
