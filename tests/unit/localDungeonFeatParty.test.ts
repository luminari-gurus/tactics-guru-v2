import { afterEach, assert, expect, it, vi } from 'vitest';
import { mountLocalDungeonFeatTestParty } from '../../src/app/localDungeonFeatParty';
import { CLASS_FEAT_PROGRESSION_VERSION } from '../../src/domain/classFeatProgression';
import { CLEAVE_CANDIDATE } from '../../src/domain/cleave';
import { DRIVING_BASH_CANDIDATE } from '../../src/domain/drivingBash';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { createDungeonStorage, createIsolatedDungeonProvisioningStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { localDungeonFeatContext, localDungeonFeatTestRevisions, provisionLocalDungeonFeatTestRun } from '../../src/persistence/localDungeonFeatAuthority';
import { BattleDialogs } from '../../src/ui/dialogs';
import { approachLocalFeatEncounter, playLocalFeatEncounter } from '../helpers/localDungeonFeatJourney';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';

const scope = { mode:'local-dungeon', policy:CLASS_FEAT_PROGRESSION_VERSION, runId:'dev-party-test' } as const;
const seed=34;
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});

function setup() {
  const dom = syntheticPartyDom(), make = (tag:string) => dom.document.createElement(tag);
  vi.stubGlobal('document',dom.document);
  vi.stubGlobal('Element',dom.ElementNode);
  vi.stubGlobal('CSS',{escape:(id:string)=>id});
  let pause: Promise<void> | undefined;
  let waiting = false;
  vi.stubGlobal('navigator',{locks:{
    async request(name:string,options:unknown,invoke:(lock:object)=>unknown) {
      expect(options).toEqual({ifAvailable:true});
      if (name===DUNGEON_KEYS.primary && pause) { waiting=true;await pause;waiting=false; }
      return await invoke({name});
    },
  }});
  const root=make('main');
  dom.body.append(root);
  const dialogs=new BattleDialogs(()=>{},()=>{});
  const map={
    root:make('section') as unknown as HTMLElement,
    controlsRoot:make('div') as unknown as HTMLDivElement,
    render:vi.fn(),fitPendingViewport:vi.fn(),
  };
  return { ...dom, root, dialogs, button:(id:string)=>dom.document.querySelector('#'+id), primaryWaiting:()=>waiting,
    hold:()=>{let resolve!:()=>void;pause=new Promise<void>(done=>{resolve=done;});
      return ()=>{pause=undefined;resolve();};},
    view:{root:root as unknown as HTMLElement, dialogs, map, tools:make('div') as unknown as HTMLElement},
  };
}

async function fresh() {
  const target=createIsolatedDungeonProvisioningStorage();
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,seed,()=>true)).toBe('committed');
  const read=()=>{
    const text=target.inspectBytes().get(DUNGEON_KEYS.primary);assert(text);
    const saved=decodeLocalDungeonFeatSnapshot(text,scope);assert(saved);
    const ledgers=decodeClassFeatSave(saved.snapshot.featText,localDungeonFeatContext(scope,saved.snapshot));assert(ledgers.ok);
    return {text,...saved,ledgers:ledgers.ledgers};
  };
  return { target,read };
}

it('mounts the real Party and chooser at the earned checkpoint, defers, reopens, saves and returns focus',async()=>{
  const ui=setup(), {target,read}=await fresh();
  const {button,root,dialogs}=ui;
  let granted=true;
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,()=>granted);
  let host=mount();assert(host);
  expect(mount()).toBeNull();
  expect(root.textContent).toContain('Party');
  expect(button('dungeon-feat-party')).toBeNull();
  expect(button('dungeon-restart')).toBeNull();
  expect(button('dungeon-link-run')).toBeNull();

  for (const kind of ['elite','normal']) {
    const before=read(), path=approachLocalFeatEncounter(before.snapshot).path;
    const activity=host.beginEncounter(path); assert(activity);
    expect(activity.kind).toBe(kind);
    expect(button('dungeon-feat-party')).toBeNull();
    expect(host.beginEncounter(path)).toBeNull();
    const victory=playLocalFeatEncounter(activity);
    expect(victory.state.outcome).toBe('playerWin');
    const settling=activity.finish(victory.commands);
    expect(button('dungeon-feat-party')).toBeNull();
    expect(root.textContent).toContain('Saving the local Dungeon checkpoint');
    expect(await settling).toBe('committed');
  }
  const earned=read();
  expect(earned.heroes.map(hero=>hero.xp)).toEqual([85,85,85]);
  expect(root.textContent).toContain('3 pending feat picks');
  const preview=host.beginEncounter(approachLocalFeatEncounter(earned.snapshot).path);assert(preview);
  expect(button('dungeon-feat-party')).toBeNull();
  preview.discard();
  expect(read().text).toBe(earned.text);
  button('dungeon-feat-party')!.click();
  expect(button('feat-entry-fighter')?.textContent).toContain('Fighter');
  expect(button('feat-entry-ranger')?.textContent).toContain('Ranger');
  expect(button('feat-entry-mage')?.textContent).toContain('Mage');
  button('feat-entry-fighter')!.click();
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  const options=()=>dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  expect(options().map(input=>input.value)).toEqual(['class-feat:fighter:second-wind','class-feat:fighter:taunt']);
  expect(dialog.textContent).toContain('Once per battle; cannot revive.');
  options()[0].checked=true;options()[0].dispatchEvent(new Event('change'));
  expect(button('feat-picker-confirm')!.textContent).toBe('Confirm Second Wind');
  expect(read().text).toBe(earned.text); // Preview and defer never spend a pick.
  button('feat-picker-defer')!.click();
  expect(ui.active()).toBe(button('dungeon-feat-party'));
  host.dispose();

  host=mount();assert(host); // The same granted handle reloads the persisted checkpoint, not the draft selection.
  button('dungeon-hero-fighter')!.click();
  const sheet=dialog.querySelector('.dungeon-sheet'); assert(sheet);
  expect(sheet.textContent).toContain('Level 2');
  expect(sheet.textContent).not.toContain('second wind');
  const launch=sheet.querySelectorAll('button').find(node=>node.textContent==='Choose Fighter feat');assert(launch);
  launch.click();
  expect(options().every(input=>!input.checked)).toBe(true);
  options()[0].checked=true;options()[0].dispatchEvent(new Event('change'));
  const release=ui.hold();
  button('feat-picker-confirm')!.click();
  expect(dialog.textContent).toContain('Saving your choice');
  expect(button('feat-picker-defer')?.disabled).toBe(true);
  expect(button('dungeon-feat-party')).toBeNull();
  expect(read().text).toBe(earned.text);
  release();
  await vi.waitFor(()=>expect(dialog.textContent).toContain('Learned Second Wind.'),{interval:10});
  const chosen=read();
  expect(chosen.snapshot.world.revision).toBe(3);
  expect(chosen.snapshot.party).toEqual(earned.snapshot.party);
  expect(chosen.ledgers.map(ledger=>ledger.picks.map(pick=>pick.candidateId))).toEqual([['class-feat:fighter:second-wind'],[],[]]);
  expect(root.textContent).toContain('2 pending feat picks');
  button('feat-picker-defer')!.click();
  expect(ui.active()).toBe(button('dungeon-hero-fighter'));

  button('dungeon-hero-fighter')!.click();
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).toContain('second wind');
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).not.toContain('taunt');
  button('dungeon-sheet-close')!.click();
  button('dungeon-hero-mage')!.click();
  const mageSheet=dialog.querySelector('.dungeon-sheet');assert(mageSheet);
  expect(mageSheet.textContent).toContain('magic missile');
  const mageLaunch=mageSheet.querySelectorAll('button').find(node=>node.textContent==='Choose Mage feat');assert(mageLaunch);
  mageLaunch.click();
  expect(options().map(input=>input.value)).toEqual(['class-feat:mage:frost-snare','class-feat:mage:shield']);
  expect(dialog.textContent).toContain('start of your second subsequent turn');
  options()[1].checked=true;options()[1].dispatchEvent(new Event('change'));
  expect(read().text).toBe(chosen.text);
  button('feat-picker-confirm')!.click();
  await vi.waitFor(()=>expect(dialog.textContent).toContain('Learned Shield.'),{interval:10});
  const mageChosen=read();
  expect(mageChosen.snapshot.world.revision).toBe(4);
  expect(mageChosen.ledgers[2].picks).toEqual([{earnedTier:2,candidateId:'class-feat:mage:shield'}]);
  button('feat-picker-defer')!.click();
  expect(ui.active()).toBe(button('dungeon-hero-mage'));
  button('dungeon-hero-mage')!.click();
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).toContain('magic missile, shield');
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).not.toContain('frost snare');
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).not.toContain('Choose Mage feat');
  button('dungeon-sheet-close')!.click();

  button('dungeon-feat-party')!.click();
  button('feat-entry-ranger')!.click();
  expect(options().map(input=>input.value)).toEqual(['class-feat:ranger:mark-target','class-feat:ranger:pinning-shot']);
  options()[1].checked=true;options()[1].dispatchEvent(new Event('change'));
  const revokeUnderLock=ui.hold();
  button('feat-picker-confirm')!.click();
  expect(dialog.textContent).toContain('Saving your choice');
  // Let the authority queue on the held primary, then withdraw the host grant.
  await vi.waitFor(()=>expect(ui.primaryWaiting()).toBe(true),{interval:10});
  granted=false;
  revokeUnderLock();
  await vi.waitFor(()=>expect(dialog.textContent).toContain('No feat pick is currently available.'),{interval:10});
  expect(read().text).toBe(mageChosen.text);
  expect(host.refresh()).toBe(false);
  expect(button('dungeon-feat-party')).toBeNull();
  host.dispose();
});

it('cannot mount from an ordinary provider, copied bytes, wrong scope, inactive grant or a production build',async()=>{
  const ui=setup(),{target,read}=await fresh();
  const getItem=vi.fn(()=>read().text);
  const ordinary=createDungeonStorage(()=>({getItem,setItem:vi.fn(),removeItem:vi.fn()}));
  const copy=createIsolatedDungeonProvisioningStorage(target.inspectBytes());
  const mount=(storage=target.storage,expected:{mode:typeof scope.mode;policy:typeof scope.policy;runId:string}=scope,granted=()=>true)=>
    mountLocalDungeonFeatTestParty(ui.view,storage,expected,granted);
  expect(mount(ordinary)).toBeNull();
  expect(getItem).not.toHaveBeenCalled();
  expect(mount(copy.storage)).toBeNull();
  expect(mount(target.storage,{...scope,runId:'other'})).toBeNull();
  expect(mount(target.storage,scope,()=>false)).toBeNull();
  vi.stubEnv('DEV',false);
  const grant=vi.fn(()=>true);
  expect(mount(target.storage,scope,grant)).toBeNull();
  expect(grant).not.toHaveBeenCalled();
  expect(ui.root.children).toHaveLength(0);
});

it('revokes queued settlement and leaves a replacement Party mounted when the old host closes',async()=>{
  const ui=setup(), {target,read}=await fresh();
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,()=>true);
  const old=mount(); assert(old);
  const before=read(), witness=old.beginEncounter(approachLocalFeatEncounter(before.snapshot).path); assert(witness);
  const victory=playLocalFeatEncounter(witness);
  expect(victory.state.outcome).toBe('playerWin');
  const release=ui.hold(), settling=witness.finish(victory.commands);
  try {
    await vi.waitFor(()=>expect(ui.primaryWaiting()).toBe(true),{interval:10});
    old.dispose();
    const replacement=mount(); assert(replacement);
    try {
      release();
      expect(await settling).toBe('failed');
      expect(read().text).toBe(before.text);
      expect(ui.root.textContent).toContain('Party');
      expect(old.refresh()).toBe(false);
      expect(ui.root.textContent).toContain('Party');
    } finally { replacement.dispose(); }
  } finally { release(); old.dispose(); }
});

it.each([[CLEAVE_CANDIDATE,'Cleave'],[DRIVING_BASH_CANDIDATE,'Driving Bash']] as const)(
  'shows both L6 cards and persists only %s via the same issued Party chooser',async(candidateId,label)=>{
  const ui=setup(),{target,read}=await fresh(), {button,dialogs}=ui;
  const writer=localDungeonFeatTestRevisions(target.storage,scope);assert(writer);
  const before=writer.read();assert(before);
  // Unit fixture boundary: create a canonical resting L6 checkpoint in this
  // disposable store only. This is not a played multi-floor or encounter proof.
  const fixture=read(), party=fixture.snapshot.party.map(hero=>hero.heroId==='fighter'?{...hero,xp:840}:hero);
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const feats=encodeClassFeatSave(fixture.ledgers.map((ledger,index)=>index===0 ? {...ledger,xp:840,picks:[
    {earnedTier:2,candidateId:'class-feat:fighter:second-wind'},{earnedTier:4,candidateId:'class-feat:fighter:power-attack'},
  ]} : ledger),context);
  assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fixture.snapshot,party,featText:feats.text,world:{...fixture.snapshot.world,revision:1}},scope);
  assert(text);
  expect(await writer.commit(before.checkpoint,()=>text,()=>true)).toBe('committed');
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,()=>true);
  const host=mount();assert(host);
  expect(host.beginEncounter(approachLocalFeatEncounter(fixture.snapshot).path)).toBeNull(); // The L2 encounter cap stays intact.
  button('dungeon-hero-fighter')!.click();
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  const sheet=dialog.querySelector('.dungeon-sheet');assert(sheet);
  expect(sheet.textContent).toContain('Level 6 · XP 840/1080');
  expect(sheet.textContent).not.toContain('Passive feats');
  expect(sheet.textContent).not.toContain('driving bash');
  const launch=sheet.querySelectorAll('button').find(node=>node.textContent==='Choose Fighter feat');assert(launch);
  launch.click();
  expect(dialog.textContent).toContain('Cleave · Tier 6 · Passive');
  expect(dialog.textContent).toContain('Driving Bash · Tier 6 · Active');
  expect(dialog.textContent).toContain('Earlier eligible choices');
  const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  expect(options.map(input=>input.value)).toEqual([CLEAVE_CANDIDATE,DRIVING_BASH_CANDIDATE,
    'class-feat:fighter:taunt','class-feat:fighter:total-defense']);
  const select=options.find(input=>input.value===candidateId);assert(select);
  select.checked=true;select.dispatchEvent(new Event('change'));
  expect(read().text).toBe(text);
  button('feat-picker-confirm')!.click();
  await vi.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`),{interval:10});
  expect(read().snapshot.world.revision).toBe(2);
  expect(read().ledgers[0].picks.at(-1)).toEqual({earnedTier:6,candidateId});
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(text);
  button('feat-picker-defer')!.click();
  expect(ui.active()).toBe(button('dungeon-hero-fighter'));
  host.dispose();

  const reload=mount();assert(reload);
  expect(button('dungeon-feat-party')).toBeNull();
  button('dungeon-hero-fighter')!.click();
  const learned=dialog.querySelector('.dungeon-sheet')?.textContent;
  if (candidateId===CLEAVE_CANDIDATE) {
    expect(learned).toContain('Passive feats: Cleave');
    expect(learned).not.toContain('driving bash');
  } else {
    expect(learned).toContain('Learned: basic attack, driving bash, guarded strike');
    expect(learned).not.toContain('Passive feats');
  }
  reload.dispose();
});
