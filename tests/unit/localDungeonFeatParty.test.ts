import { runEnemyTurn } from '../../src/domain/ai';
import { manhattanDistance } from '../../src/domain/targeting';
import { mountTestPartyView } from '../../src/app/localDungeonFeatPartyView';
import { CONE_OF_COLD, CONE_OF_COLD_CANDIDATE, scopedConeOfColdProfile } from '../../src/domain/coneOfCold';
import { DIMENSION_DOOR, DIMENSION_DOOR_CANDIDATE, scopedDimensionDoorProfile } from '../../src/domain/dimensionDoor';
import { readFileSync } from 'node:fs';
import { ICE_STORM, ICE_STORM_CANDIDATE, activeIceStormCells, scopedIceStormProfile } from '../../src/domain/iceStorm';
import { SOLID_FOG, SOLID_FOG_CANDIDATE, activeSolidFogCells, scopedSolidFogProfile, solidFogSlotsRemaining } from '../../src/domain/solidFog';
import { FIREBALL, FIREBALL_CANDIDATE, scopedFireballProfile } from '../../src/domain/fireball';
import { HASTE, HASTE_CANDIDATE, scopedHasteProfile } from '../../src/domain/haste';
import { groundSpellCenters } from '../../src/ui/battleActions';
import { BARKSKIN, BARKSKIN_CANDIDATE, scopedBarkskinProfile } from '../../src/domain/barkskin';
import { SPIKE_GROWTH, SPIKE_GROWTH_CANDIDATE, scopedSpikeGrowthProfile } from '../../src/domain/spikeGrowth';
import { combatStats } from '../../src/domain/effects';
import { BattleSession } from '../../src/app/BattleSession';
import { BattleSelection } from '../../src/ui/battleSelection';
import { afterEach, assert, expect, it, onTestFinished, vi } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { createMageL8CarryTestWitness, mountLocalDungeonFeatTestParty, openLocalDungeonFeatL10EarnTestEncounter } from '../../src/persistence/localDungeonFeatEncounter';
import { CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS, nextClassFeatOffer } from '../../src/domain/classFeatProgression';
import { admitClassFeatCombatOption, inspectEarnedMageL10TestParty, projectClassFeatBattle, projectDetachedMageL8Witness } from '../../src/domain/classFeatBattle';
import { commitClassFeatChoice } from '../../src/domain/classFeatChoice';
import { FALSE_LIFE, FALSE_LIFE_CANDIDATE, scopedFalseLifeBonus } from '../../src/domain/falseLife';
import { battleLineOfSightBlocked } from '../../src/domain/battleTerrain';
import { previewMove, previewMovement } from '../../src/domain/grid';
import { SCORCHING_RAY, SCORCHING_RAY_CANDIDATE, scopedScorchingRayProfile } from '../../src/domain/scorchingRay';
import { ENTANGLE, ENTANGLE_CANDIDATE, scopedEntangleProfile } from '../../src/domain/entangle';
import { MANYSHOT, MANYSHOT_CANDIDATE, scopedManyshotProfile } from '../../src/domain/manyshot';
import { POINT_BLANK_SHOT } from '../../src/domain/pointBlankShot';
import { rollDie } from '../../src/domain/rng';
import { dispatch, replayCommandSequence } from '../../src/domain/turns';
import type { AbilityId, BattleEvent, Command } from '../../src/domain/types';
import { previewAbility, previewAttack } from '../../src/domain/combat';
import { CLEAVE_CANDIDATE, ownsCleaveCatalog } from '../../src/domain/cleave';
import { DRIVING_BASH, DRIVING_BASH_CANDIDATE, scopedDrivingBashProfile } from '../../src/domain/drivingBash';
import { decodeClassFeatSave, encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { clearedDungeonSlots, dungeonBattle, dungeonSeed, floorDescriptor, floorMap, initializeDungeonBattle, settleWonDungeonEncounter, stepDungeon } from '../../src/domain/dungeon';
import { hashCanonical, hashJson } from '../../src/domain/contentIdentity';
import { freshSafeExploration } from '../../src/domain/dungeonSpawn';
import { settleDraughts } from '../../src/domain/items';
import { encounterBattleCatalog, OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, VAULT_DUNGEON_SLOT } from '../../src/domain/dungeonEncounters';
import { MAGE_SHIELD, MAGE_SHIELD_CANDIDATE, scopedMageShieldProfile } from '../../src/domain/mageShield';
import { scopedTotalDefenseProfile, TOTAL_DEFENSE } from '../../src/domain/totalDefense';
import { progressHero } from '../../src/domain/progression';
import { decodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot, encodeLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { createDungeonStorage, createIsolatedDungeonProvisioningStorage, DUNGEON_KEYS } from '../../src/persistence/dungeonStorage';
import { localDungeonFeatContext, localDungeonFeatTestChoiceAuthority, localDungeonFeatTestRevisions, provisionLocalDungeonFeatTestRun, type LocalFeatTestGrant } from '../../src/persistence/localDungeonFeatAuthority';
import { isLocalDungeonFeatTestDepth, openLocalDungeonFeatTestEncounter } from '../../src/persistence/localDungeonFeatEncounter';
import { TRIPPING_STRIKE, TRIPPING_STRIKE_CANDIDATE, scopedTrippingStrikeProfile } from '../../src/domain/trippingStrike';
import { WEAPON_SPECIALIZATION, ownsWeaponSpecializationCatalog } from '../../src/domain/weaponSpecialization';
import { iceStormImpactCells } from '../../src/phaser/iceStormImpact';
import { BattleDialogs } from '../../src/ui/dialogs';
import { approachLocalFeatEncounter, descendLocalFeatJourney, playLocalFeatEncounter } from '../helpers/localDungeonFeatJourney';
import { syntheticPartyDom } from '../helpers/syntheticPartyDom';
import { playerDecision } from '../helpers/playerPolicy';

const scope = { mode:'local-dungeon', policy:CLASS_FEAT_PROGRESSION_VERSION, runId:'dev-party-test' } as const;
const seed=34;
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});

function setup() {
  // A Vitest timeout rejects the test but its pending poll can still resolve.
  // Never resume that journey against another test's document and lock stubs.
  let finished = false;
  onTestFinished(() => { finished = true; });
  async function waitFor(check: () => void) {
    await vi.waitFor(() => { if (!finished) check(); }, { interval: 10 });
    if (finished) throw new Error('Party journey ended during a pending check');
  }
  const dom = syntheticPartyDom(), make = (tag:string) => dom.document.createElement(tag);
  vi.stubGlobal('document',dom.document);
  vi.stubGlobal('Element',dom.ElementNode);
  vi.stubGlobal('CSS',{escape:(id:string)=>id});
  let pause: Promise<void> | undefined;
  let waiting = false;
  const lockRequests: string[] = [];
  vi.stubGlobal('navigator',{locks:{
    async request(name:string,options:unknown,invoke:(lock:object)=>unknown) {
      expect(options).toEqual({ifAvailable:true});
      lockRequests.push(name);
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
  return { ...dom, root, dialogs, waitFor, lockRequests, button:(id:string)=>dom.document.querySelector('#'+id), primaryWaiting:()=>waiting,
    hold:()=>{let resolve!:()=>void;pause=new Promise<void>(done=>{resolve=done;});
      return ()=>{pause=undefined;resolve();};},
    view:{root:root as unknown as HTMLElement, dialogs, map, tools:make('div') as unknown as HTMLElement},
  };
}

async function fresh(runSeed=seed) {
  const target=createIsolatedDungeonProvisioningStorage();
  expect(await provisionLocalDungeonFeatTestRun(target.storage,scope,runSeed,()=>true)).toBe('committed');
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
    if(kind==='elite') expect(root.textContent).not.toContain('Feat picks available');
  }
  expect(root.textContent.match(/Feat picks available/g)).toHaveLength(1);
  expect(host.refresh()).toBe(true);
  expect(root.textContent).not.toContain('Feat picks available');
  host.dispose();
  host=mount(); assert(host);
  expect(root.textContent).not.toContain('Feat picks available');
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
  await ui.waitFor(()=>expect(dialog.textContent).toContain('Learned Second Wind.'));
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
  await ui.waitFor(()=>expect(dialog.textContent).toContain('Learned Shield.'));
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
  await ui.waitFor(()=>expect(ui.primaryWaiting()).toBe(true));
  granted=false;
  revokeUnderLock();
  await ui.waitFor(()=>expect(dialog.textContent).toContain('No feat pick is currently available.'));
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
    await ui.waitFor(()=>expect(ui.primaryWaiting()).toBe(true));
    old.dispose();
    const replacement=mount(); assert(replacement);
    try {
      release();
      expect(await settling).toBe('failed');
      expect(read().text).toBe(before.text);
      expect(ui.root.textContent).toContain('Party');
      expect(ui.root.textContent).not.toContain('Feat picks available');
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
  const unpicked=host.beginEncounter(approachLocalFeatEncounter(fixture.snapshot).path); assert(unpicked);
  expect(ownsCleaveCatalog(unpicked.catalog)).toBe(false);
  expect(scopedDrivingBashProfile(unpicked.catalog)).toBeNull();
  unpicked.discard();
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
  await ui.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`));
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

it.each([[WEAPON_SPECIALIZATION.id,'Weapon Specialization'],[TRIPPING_STRIKE_CANDIDATE,'Tripping Strike']] as const)(
  'saves, remounts and exercises only %s through the issued Fighter L8 Party and scoped projection',async(candidateId,label)=>{
  const ui=setup(),{target,read}=await fresh(),{button,dialogs}=ui;
  const writer=localDungeonFeatTestRevisions(target.storage,scope); assert(writer);
  const before=writer.read(); assert(before);
  // Canonical staged checkpoint in the isolated fixture, not earned L8.
  const xp=CLASS_FEAT_XP_THRESHOLDS[7], freshState=read();
  const party=freshState.snapshot.party.map(hero=>hero.heroId==='fighter'?{...hero,xp}:hero);
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const prior=[
    {earnedTier:2,candidateId:'class-feat:fighter:second-wind'},
    {earnedTier:4,candidateId:'class-feat:fighter:power-attack'},
    {earnedTier:6,candidateId:CLEAVE_CANDIDATE},
  ] as const;
  const feats=encodeClassFeatSave(freshState.ledgers.map(ledger=>ledger.heroId==='fighter'?{...ledger,xp,picks:prior}:ledger),context); assert(feats.ok);
  const staged=encodeLocalDungeonFeatSnapshot({...freshState.snapshot,party,featText:feats.text,
    world:{...freshState.snapshot.world,revision:1}},scope); assert(staged);
  expect(await writer.commit(before.checkpoint,()=>staged,()=>true)).toBe('committed');
  const stagedSnapshot=writer.read(); assert(stagedSnapshot);
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,(request,runSeed)=>request.runId===scope.runId&&runSeed===seed);
  const host=mount(); assert(host);
  const path=approachLocalFeatEncounter(freshState.snapshot).path;
  expect(host.beginEncounter(path)).toBeNull();
  button('dungeon-hero-fighter')!.click();
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  const sheet=dialog.querySelector('.dungeon-sheet'); assert(sheet);
  expect(sheet.textContent).toContain('Level 8 · XP 1320/1560');
  expect(sheet.textContent).toContain('Passive feats: Cleave');
  const launch=sheet.querySelectorAll('button').find(node=>node.textContent==='Choose Fighter feat'); assert(launch);
  launch.click();
  expect(dialog.textContent).toContain('Weapon Specialization · Tier 8 · Passive');
  expect(dialog.textContent).toContain('Tripping Strike · Tier 8 · Active');
  expect(dialog.textContent).toContain('Debuff-immune enemies cannot be tripped.');
  const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  expect(options.map(input=>input.value)).toEqual([WEAPON_SPECIALIZATION.id,TRIPPING_STRIKE_CANDIDATE,
    'class-feat:fighter:taunt','class-feat:fighter:total-defense',DRIVING_BASH_CANDIDATE]);
  const select=options.find(input=>input.value===candidateId); assert(select);
  select.checked=true;select.dispatchEvent(new Event('change'));
  const release=ui.hold();
  button('feat-picker-confirm')!.click();
  try {
    await ui.waitFor(()=>expect(ui.primaryWaiting()).toBe(true));
    expect(read().text).toBe(staged);
  } finally { release(); }
  await ui.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`));
  const chosen=read();
  expect(chosen.snapshot.world.revision).toBe(2);
  expect(chosen.snapshot.party).toEqual(party);
  expect(chosen.ledgers[0].picks).toEqual([...prior,{earnedTier:8,candidateId}]);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(staged);
  button('feat-picker-defer')!.click();
  expect(ui.active()).toBe(button('dungeon-hero-fighter'));
  host.dispose();

  const remount=mount(); assert(remount);
  expect(button('dungeon-feat-party')).toBeNull();
  expect(read().text).toBe(chosen.text);
  expect(remount.beginEncounter(path)).toBeNull(); // The L8 checkpoint is inspect/choose-only.
  button('dungeon-hero-fighter')!.click();
  const text=dialog.querySelector('.dungeon-sheet')?.textContent, weapon=candidateId===WEAPON_SPECIALIZATION.id;
  expect(text).toContain('Passive feats: Cleave: After you defeat');
  expect(text).toContain(weapon?'Weapon Specialization:':'tripping strike');
  expect(text).not.toContain(weapon?'tripping strike':'Weapon Specialization');
  if (weapon) {
    expect(text).toContain('Add +2 damage to Fighter sword hits before critical and physical modifiers.');
    expect(text).toContain('Basic Attack, Guarded Strike and learned Power Attack, including qualifying Cleave follow-ups if learned.');
    expect(text).toContain('Does not change accuracy or apply to spells or control actions.');
  } else {
    expect(text).not.toContain('Fighter sword hits');
  }
  expect(text).toContain('guarded strike');
  expect(text).toContain('second wind');
  expect(text).toContain('power attack');
  remount.dispose();

  const loaded=writer.read(); assert(loaded);
  const makeSource=(snapshot:typeof loaded)=>({checkpoint:snapshot.checkpoint,context:localDungeonFeatContext(scope,snapshot.state),
    phase:snapshot.state.world.phase,hasActiveBattle:false,featText:snapshot.state.featText,party:snapshot.state.party});
  const authored=dungeonContent.catalog, mapId='map:forest_ruins', map=authored.maps[mapId];
  const base={...authored,maps:{...authored.maps,[mapId]:{...map,cells:map.cells.map(cell=>({...cell,terrainId:'grass' as const,elevation:0})),
    spawns:[
      {id:1,side:'heroes',unitId:'fighter',x:3,y:3},{id:2,side:'heroes',unitId:'ranger',x:2,y:2},
      {id:3,side:'heroes',unitId:'mage',x:2,y:5},{id:4,side:'enemies',unitId:'goblin_grunt',x:4,y:3},
    ] as const,
  }},enemies:{...authored.enemies,goblin_grunt:{...authored.enemies.goblin_grunt,stats:{...authored.enemies.goblin_grunt.stats,maxHp:50}}}};
  const loadout={ownership:loaded.state.world.ownership,items:dungeonContent.items};
  const from=makeSource(loaded), admission={...scope,revision:loaded.revision,checkpoint:loaded.checkpoint};
  expect(projectClassFeatBattle({...admission,checkpoint:stagedSnapshot.checkpoint},from,base,loadout)).toBeNull();
  const view=projectClassFeatBattle(admission,from,base,loadout);
  const old=projectClassFeatBattle({...scope,revision:1,checkpoint:stagedSnapshot.checkpoint},makeSource(stagedSnapshot),base,loadout);
  assert(view && old);
  const {catalog}=view;
  expect(ownsWeaponSpecializationCatalog(catalog)).toBe(weapon);
  expect(scopedTrippingStrikeProfile(catalog)).toBe(weapon?null:TRIPPING_STRIKE);
  expect(catalog.abilities['ability:weapon_specialization']).toBeUndefined();
  expect(Object.isFrozen(catalog.heroes.fighter.stats)).toBe(true);
  const strike={type:'useAbility',unitId:1,abilityId:'ability:guarded_strike',target:{unitId:4}} as const;
  const trip={...strike,abilityId:TRIPPING_STRIKE.id};
  const winSeed=Array.from({length:150},(_,i)=>i+1).find(s=>{
    const initial=initializeDungeonBattle(mapId,s,catalog,view.party,loadout.ownership,true); assert(initial);
    const first=rollDie(initial.rng,20), second=rollDie(first.rng,20);
    return first.value===20 && second.value<15;
  }); assert(winSeed);
  const prepare=(projected:typeof view)=>{
    const initial=initializeDungeonBattle(mapId,winSeed,projected.catalog,projected.party,loadout.ownership,true); assert(initial);
    const commands:Command[]=[];
    let state=initial;
    while(state.initiative[state.activeIndex]!==1) {
      const command={type:'endTurn',unitId:state.initiative[state.activeIndex]} as const;
      const next=dispatch(state,command,projected.catalog);assert(next.ok);
      state=next.state; commands.push(command);
    }
    return {initial,commands,state};
  };
  const {initial,commands,state}=prepare(view), ordinary=prepare(old);
  const rolled=previewAttack(state,strike,catalog), baseline=previewAttack(ordinary.state,strike,old.catalog); assert(rolled.ok&&baseline.ok);
  expect(rolled.damage).toBe(baseline.damage+(weapon?2:0));
  expect(rolled.criticalDamage).toBe(baseline.criticalDamage+(weapon?4:0));
  const used=weapon?strike:trip, result=dispatch(state,used,catalog); assert(result.ok);
  if(weapon) {
    expect(dispatch(state,trip,catalog)).toEqual({ok:false,reason:'unknownAbility'});
    expect(result.events).toContainEqual(expect.objectContaining({type:'damaged',unitId:4,damage:rolled.criticalDamage}));
    expect(result.state.rng).toEqual(rollDie(state.rng,20).rng);
  } else {
    expect(result.events).toContainEqual(expect.objectContaining({type:'tripContested',targetId:4,won:true}));
    expect(result.state.units.find(u=>u.id===4)?.prone?.sourceId).toBe(1);
    expect(result.state.units.map(u=>u.hp)).toEqual(state.units.map(u=>u.hp));
  }
  expect(replayCommandSequence(initial,[...commands,used],catalog)).toMatchObject({ok:true,state:result.state});
});

it('earns L3 in an actual vault-inclusive first floor, remounts and uses only saved skills in the next win',async()=>{
  const runSeed=32, ui=setup(), {target,read}=await fresh(runSeed), {button,dialogs}=ui;
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,(requested,seed)=>
    requested.runId===scope.runId && seed===runSeed);
  let host=mount(); assert(host);
  expect(read().heroes.map(hero=>hero.xp)).toEqual([0,0,0]);
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;

  for (const [kind,xp] of [['vault',70],['normal',100],['boss',190]] as const) {
    const before=read(), {path,entry}=approachLocalFeatEncounter(before.snapshot);
    const encounter=host.beginEncounter(path); assert(encounter);
    expect(encounter.kind).toBe(kind);
    expect(encounter.initial.seed).toBe(dungeonSeed(runSeed,1,'battle',entry.encounterEntry!.slot));
    expect(button('dungeon-feat-party')).toBeNull();
    const victory=playLocalFeatEncounter(encounter);
    expect(victory.state.outcome).toBe('playerWin');
    expect(read().text).toBe(before.text);
    expect(await encounter.finish(victory.commands)).toBe('committed');
    expect(await encounter.finish(victory.commands)).toBe('stale');
    const saved=read();
    expect(saved.heroes.map(hero=>hero.xp)).toEqual([xp,xp,xp]);
    expect(saved.snapshot.world).toMatchObject({depth:1,phase:'ready',activeBattle:null,battlefield:null});
    expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(before.text);
    if (kind==='vault') {
      expect(clearedDungeonSlots(saved.snapshot.world.floors[0])).toEqual([VAULT_DUNGEON_SLOT]);
      button('dungeon-feat-party')!.click();
      button('feat-entry-mage')!.click();
      const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
      const shield=options.find(input=>input.value==='class-feat:mage:shield'); assert(shield);
      shield.checked=true; shield.dispatchEvent(new Event('change'));
      button('feat-picker-confirm')!.click();
      await ui.waitFor(()=>expect(dialog.textContent).toContain('Learned Shield.'));
      button('feat-picker-defer')!.click();
    }
  }
  const earned=read();
  expect(earned.heroes.map(hero=>[hero.level,hero.maxHp,hero.hp])).toEqual([[3,30,30],[3,22,22],[3,19,19]]);
  expect(earned.ledgers.map(ledger=>ledger.picks)).toEqual([[],[],[{earnedTier:2,candidateId:'class-feat:mage:shield'}]]);
  host.dispose();
  host=mount(); assert(host);
  expect(read().text).toBe(earned.text);
  expect(ui.root.textContent).toContain('2 pending feat picks');
  button('dungeon-hero-fighter')!.click();
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).toContain('Level 3 · XP 190/360 · Learned: basic attack, guarded strike');
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).not.toContain('taunt');
  button('dungeon-sheet-close')!.click();
  button('dungeon-hero-ranger')!.click();
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).toContain('Learned: basic attack, high shot');
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).not.toContain('pinning shot');
  button('dungeon-sheet-close')!.click();
  button('dungeon-hero-mage')!.click();
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).toContain('Learned: basic attack, magic missile, shield');
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).not.toContain('frost snare');
  button('dungeon-sheet-close')!.click();

  // The last encounter also crosses the existing adjacent, cleared boss
  // loot cell; the whole approach remains inside the private adjudication.
  const ground=earned.snapshot.world.floors[0].loot?.at(-1); assert(ground?.remaining===1);
  const {world,party}=earned.snapshot;
  const stepped=stepDungeon({...world,party:party.map(hero=>progressHero(hero.heroId,hero.xp,hero.hp,dungeonContent.catalog))},
    {id:world.id,depth:world.depth,revision:world.revision,destination:ground.cell});
  assert(stepped.ok && stepped.state.phase==='ready');
  expect(stepped.state.floors[0].loot?.at(-1)?.remaining).toBe(0);
  const next=approachLocalFeatEncounter({...earned.snapshot,world:{...earned.snapshot.world,
    revision:stepped.state.revision,floors:stepped.state.floors,ownership:stepped.state.ownership,stats:stepped.state.stats}});
  const elite=host.beginEncounter([ground.cell,...next.path]); assert(elite);
  expect(elite.kind).toBe('elite');
  expect(scopedMageShieldProfile(elite.catalog)).toBe(MAGE_SHIELD);
  expect(elite.catalog.abilities[MAGE_SHIELD.id]).toMatchObject({requiredLevel:2});
  expect(elite.catalog.abilities['ability:magic_missile']).toMatchObject({casterLevel:3});
  for(const id of ['ability:second_wind','ability:taunt','ability:pinning_shot','ability:frost_snare'] as const)
    expect(elite.catalog.abilities[id]).toBeUndefined();
  let used=false;
  const victory=playLocalFeatEncounter(elite,(state,catalog,finishTargets)=>{
    const unitId=state.initiative[state.activeIndex];
    const shield={type:'useAbility',unitId,abilityId:MAGE_SHIELD.id,target:{unitId}} as const;
    if (!used && previewAbility(state,shield,catalog).ok) {used=true;return shield;}
    return playerDecision(state,catalog,finishTargets);
  });
  expect(used).toBe(true);
  expect(victory.state.outcome).toBe('playerWin');
  expect(read().text).toBe(earned.text);
  expect(await elite.finish(victory.commands)).toBe('committed');
  const final=read();
  expect(final.snapshot.world.ownership).toEqual(stepped.state.ownership);
  expect(final.snapshot.world.floors[0].loot?.find(({id})=>id===ground.id)?.remaining).toBe(0);
  expect(final.snapshot.world.floors[0].completed).toBe(4);
  expect(final.snapshot.world.revision).toBe(earned.snapshot.world.revision+1);
  expect(final.ledgers.map(ledger=>ledger.picks)).toEqual(earned.ledgers.map(ledger=>ledger.picks));
  expect(final.heroes.some(hero=>hero.level===3&&hero.xp===245)).toBe(true);
  for (const hero of final.heroes) {
    const survivor=!!victory.state.units.find(unit=>unit.defId===hero.heroId)?.hp;
    expect(hero).toMatchObject({level:3,xp:survivor?245:190});
  }
  // Ordinary Dungeon travels; the bridge does not persist travel alone.
  const stairs=descendLocalFeatJourney(final.snapshot);
  expect(stairs.snapshot.world.depth).toBe(2);
  expect(host.beginEncounter(stairs.path)).toBeNull();
  expect(read().text).toBe(final.text);
  host.dispose();
});

// Ten legal encounters and one retried crossing can exceed the default
// timeout while the rest of the verification suite runs in parallel.
it('atomically earns L4 then L5 on real floors and retains only the saved Fighter choices',async()=>{
  const runSeed=110, ui=setup(), {target,read}=await fresh(runSeed), {button,dialogs}=ui;
  let allow=true;
  const grant:LocalFeatTestGrant=(request,seed)=>allow&&request.runId===scope.runId&&
    request.policy===scope.policy&&request.mode===scope.mode&&seed===runSeed;
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,grant);
  let host=mount(); assert(host);
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  const chooseFighter=async(candidate:string,label:string)=>{
    button('dungeon-feat-party')!.click();
    button('feat-entry-fighter')!.click();
    const option=dialog.querySelector('.feat-picker')!.querySelectorAll('input').find(input=>input.value===candidate);
    assert(option);
    option.checked=true; option.dispatchEvent(new Event('change'));
    button('feat-picker-confirm')!.click();
    await ui.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`));
    button('feat-picker-defer')!.click();
  };
  const previewNext=(kind:string)=>{
    const before=read(), path=approachLocalFeatEncounter(before.snapshot).path;
    const encounter=host!.beginEncounter(path); assert(encounter);
    expect(encounter.kind).toBe(kind);
    return encounter;
  };
  const win=async(encounter:ReturnType<typeof previewNext>, decide?:Parameters<typeof playLocalFeatEncounter>[1])=>{
    const victory=playLocalFeatEncounter(encounter,decide);
    expect(victory.state.outcome).toBe('playerWin');
    expect(await encounter.finish(victory.commands)).toBe('committed');
  };

  expect(read().heroes.map(({xp})=>xp)).toEqual([0,0,0]);
  for (const kind of ['vault','elite','boss','normal']) {
    await win(previewNext(kind));
    if (kind==='vault') await chooseFighter('class-feat:fighter:second-wind','Second Wind');
  }
  const before=read(), checkpoint=localDungeonFeatTestRevisions(target.storage,scope)?.read()?.checkpoint;
  assert(checkpoint);
  expect(before.heroes.map(({xp})=>xp)).toEqual([245,245,0]);
  const stairs=descendLocalFeatJourney(before.snapshot), entry=approachLocalFeatEncounter(stairs.snapshot);
  const cross=[...stairs.path,...entry.path], savedBytes=target.inspectBytes();
  const priorLockCount=ui.lockRequests.length;
  expect(entry.entry.depth).toBe(2);
  for (const rejected of [stairs.path, [Number.NaN], [...cross, cross.at(-1)!]]) {
    expect(host.beginEncounter(rejected)).toBeNull();
  }
  expect(ui.lockRequests).toHaveLength(priorLockCount);
  expect(target.inspectBytes()).toEqual(savedBytes);
  const abandoned=host.beginEncounter(cross); assert(abandoned);
  abandoned.discard();
  expect(await abandoned.finish([])).toBe('stale');
  expect(ui.root.textContent).not.toContain('Feat picks available');
  const failed=host.beginEncounter(cross); assert(failed);
  expect(await failed.finish([])).toBe('invalidVictory');
  expect(ui.root.textContent).not.toContain('Feat picks available');
  expect(target.inspectBytes()).toEqual(savedBytes);

  const racing=openLocalDungeonFeatTestEncounter(target.storage,scope,checkpoint,cross,grant); assert(racing);
  const staged=host.beginEncounter(cross); assert(staged);
  expect(staged.kind).toBe('normal');
  expect(staged.initial.seed).toBe(dungeonSeed(runSeed,2,'battle',entry.entry.encounterEntry!.slot));
  expect(staged.catalog.abilities['ability:second_wind']).toBeDefined();
  expect(staged.catalog.abilities[TOTAL_DEFENSE.id]).toBeUndefined();
  const victory=playLocalFeatEncounter(staged);
  expect(victory.state.outcome).toBe('playerWin');
  // Independent oracle: start and settle via the unchanged ordinary wrappers,
  // not via the new detached approach or its resting save preparation.
  const ordinary=dungeonBattle(entry.entry); assert(ordinary);
  const context=localDungeonFeatContext(scope,before.snapshot);
  const base={...encounterBattleCatalog(ordinary.selection),maps:ordinary.catalog.maps,enemies:ordinary.catalog.enemies};
  const projected=projectClassFeatBattle({...context,checkpoint},
    {context,checkpoint,phase:before.snapshot.world.phase,hasActiveBattle:false,featText:before.snapshot.featText,party:before.snapshot.party},
    base,{ownership:entry.entry.ownership,items:dungeonContent.items});
  assert(projected);
  const initial=initializeDungeonBattle(ordinary.state.mapId,ordinary.state.seed,projected.catalog,projected.party,entry.entry.ownership,true);
  assert(initial);
  expect(initial).toEqual(staged.initial);
  expect(playLocalFeatEncounter({initial,catalog:projected.catalog})).toEqual(victory);
  const ownership=settleDraughts(entry.entry.ownership,victory.state.draughts); assert(ownership);
  const oracle=settleWonDungeonEncounter(entry.entry,victory.state,entry.entry.party,ownership);
  assert(oracle.ok);
  const {party:_,...settledWorld}=oracle.state;
  const proposedWorld={...settledWorld,revision:before.snapshot.world.revision+1};
  const release=ui.hold(), settling=staged.finish(victory.commands);
  try {
    await ui.waitFor(()=>expect(ui.primaryWaiting()).toBe(true));
    allow=false;
  } finally { release(); }
  expect(await settling).toBe('failed');
  expect(ui.root.textContent).not.toContain('Feat picks available');
  expect(target.inspectBytes()).toEqual(savedBytes);

  allow=true; expect(host.refresh()).toBe(true);
  const crossing=host.beginEncounter(cross); assert(crossing);
  expect(read().snapshot.world.depth).toBe(1);
  expect(await crossing.finish(victory.commands)).toBe('committed');
  expect(await racing.finish(victory.commands)).toBe('stale');
  const second=read();
  const pair=[DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary];
  expect(ui.lockRequests.slice(priorLockCount)).toEqual([...pair,...pair]); // Revoked attempt, then accepted write.
  expect(second.snapshot.world).toEqual(proposedWorld);
  expect(second.text).toBe(encodeLocalDungeonFeatSnapshot({...second.snapshot,world:proposedWorld},scope));
  // Pinned on the pre-switch main (1cd0d459): initial, command/result, primary, backup.
  expect([hashJson(staged.initial),hashJson(victory),hashCanonical(second.text),
    hashCanonical(target.inspectBytes().get(DUNGEON_KEYS.backup)!)]).toEqual([
    'sha256:82416cea6173272f41ba868e6696934759f453a90640873730f28b81ee03a41f',
    'sha256:3c4d0eb0abd73881762b5bfbc0c4ab2f7d6d40bc6fc77746d35aeafdf337a548',
    'sha256:35ed7118d802df402d73fed88c5b54cc42c9a1e4e15f1f0454302af143bd251a',
    'sha256:118d1a12f54699333f28e3ae8002f176fd17ac024287a3c90b6ea7f651f31174',
  ]);
  expect(second.snapshot.world).toMatchObject({depth:2,revision:before.snapshot.world.revision+1,phase:'ready',activeBattle:null,battlefield:null});
  expect(second.snapshot.world.floors.map(({completed})=>completed)).toEqual([4,1]);
  expect(second.heroes.map(({xp})=>xp)).toEqual([275,275,0]);
  expect(ui.root.textContent).not.toContain('Feat picks available');
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(before.text);
  expect(decodeDungeon(second.text).ok).toBe(false);
  await win(previewNext('boss'));
  const earned=read();
  expect(earned.heroes.map(({level,xp})=>[level,xp])).toEqual([[4,365],[4,365],[1,0]]);
  expect(ui.root.textContent.match(/Feat picks available/g)).toHaveLength(1);
  expect(earned.ledgers[0].picks).toEqual([{earnedTier:2,candidateId:'class-feat:fighter:second-wind'}]);
  button('dungeon-feat-party')!.click();
  expect(button('feat-entry-fighter')).not.toBeNull();
  expect(button('feat-entry-ranger')?.textContent).toContain('2 pending feat picks');
  expect(button('feat-entry-mage')).toBeNull();
  button('feat-entry-close')!.click();
  await chooseFighter('class-feat:fighter:total-defense','Total Defense');
  const chosen=read();
  expect(chosen.ledgers[0].picks.at(-1)).toEqual({earnedTier:4,candidateId:'class-feat:fighter:total-defense'});
  host.dispose();
  host=mount(); assert(host);
  button('dungeon-hero-fighter')!.click();
  expect(dialog.querySelector('.dungeon-sheet')?.textContent).toContain(
    'Level 4 · XP 365/600 · Learned: basic attack, guarded strike, second wind, total defense');
  button('dungeon-sheet-close')!.click();

  const vault=previewNext('vault');
  expect(scopedTotalDefenseProfile(vault.catalog)).toBe(TOTAL_DEFENSE);
  expect(Object.isFrozen(vault.catalog.maps[vault.initial.mapId].cells[0])).toBe(true);
  expect(vault.catalog.abilities['ability:power_attack']).toBeUndefined();
  expect(vault.catalog.abilities['ability:taunt']).toBeUndefined();
  let defended=false, attackTurns=0;
  await win(vault,(state,catalog,finishTargets)=>{
    const unitId=state.initiative[state.activeIndex];
    const stance={type:'useAbility',unitId,abilityId:TOTAL_DEFENSE.id,target:{unitId}} as const;
    const plan=playerDecision(state,catalog,finishTargets);
    // Finish the opening exchanges before spending the Fighter's action on defense.
    if (!defended && plan.type==='useAbility' && previewAbility(state,stance,catalog).ok && ++attackTurns===5) {
      defended=true;
      return stance;
    }
    return plan;
  });
  expect(defended).toBe(true);
  await win(previewNext('elite'));
  const final=read();
  expect(final.heroes.map(({level,xp})=>[level,xp])).toEqual([[4,490],[4,490],[1,0]]);
  expect(final.ledgers[0].picks).toEqual(chosen.ledgers[0].picks);
  const third=descendLocalFeatJourney(final.snapshot), thirdBattle=approachLocalFeatEncounter(third.snapshot);
  const thirdCross=[...third.path,...thirdBattle.path], beforeThird=target.inspectBytes();
  expect(thirdBattle.entry.depth).toBe(3);
  expect(host.beginEncounter(third.path)).toBeNull();
  const thirdPreview=host.beginEncounter(thirdCross); assert(thirdPreview);
  expect(thirdPreview.kind).toBe('elite');
  expect(thirdPreview.initial.seed).toBe(dungeonSeed(runSeed,3,'battle',thirdBattle.entry.encounterEntry!.slot));
  expect(target.inspectBytes()).toEqual(beforeThird);
  await win(thirdPreview);
  const thirdRest=read();
  expect(thirdRest.snapshot.world).toMatchObject({depth:3,revision:final.snapshot.world.revision+1,phase:'ready',activeBattle:null,battlefield:null});
  expect(thirdRest.snapshot.world.floors.map(({completed})=>completed)).toEqual([4,4,1]);
  expect(thirdRest.heroes.map(({xp})=>xp)).toEqual([545,545,0]);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(final.text);

  await win(previewNext('boss'));
  const l5=read(), checkpointL5=localDungeonFeatTestRevisions(target.storage,scope)?.read()?.checkpoint;
  assert(checkpointL5);
  expect(l5.heroes.map(({level,xp,hp})=>[level,xp,hp])).toEqual([[5,635,42],[4,545,0],[1,0,0]]);
  expect(l5.snapshot.world).toMatchObject({depth:3,revision:thirdRest.snapshot.world.revision+1,phase:'ready',activeBattle:null,battlefield:null});
  expect(l5.snapshot.world.floors.map(({completed})=>completed)).toEqual([4,4,2]);
  expect(l5.ledgers.map(({picks})=>picks)).toEqual(thirdRest.ledgers.map(({picks})=>picks));
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(thirdRest.text);
  expect(decodeDungeon(l5.text).ok).toBe(false);
  host.dispose();
  host=mount(); assert(host);
  button('dungeon-hero-fighter')!.click();
  const fighterSheet=dialog.querySelector('.dungeon-sheet')?.textContent;
  expect(fighterSheet).toContain('Level 5 · XP 635/840 · Learned: basic attack, guarded strike, second wind, total defense');
  expect(fighterSheet).not.toContain('Choose Fighter feat');
  button('dungeon-sheet-close')!.click();
  const remaining=approachLocalFeatEncounter(l5.snapshot).path, l5Bytes=target.inspectBytes();
  const l5Preview=host.beginEncounter(remaining); assert(l5Preview);
  expect(l5Preview.kind).toBe('normal');
  expect(l5Preview.catalog.heroes.fighter.stats.maxHp).toBe(42);
  expect(l5Preview.initial.units.filter(unit=>unit.side==='player').map(({defId,hp})=>[defId,hp])).toEqual([['fighter',42]]);
  expect(target.inspectBytes()).toEqual(l5Bytes);
  await win(l5Preview,(state,catalog,finishTargets)=>{
    const unitId=state.initiative[state.activeIndex], actor=state.units.find(u=>u.id===unitId)!;
    const heal={type:'useAbility',unitId,abilityId:'ability:second_wind',target:{unitId}} as const;
    return actor.defId==='fighter' && actor.hp<24 && previewAbility(state,heal,catalog).ok ? heal : playerDecision(state,catalog,finishTargets);
  });
  const l5Win=read();
  expect(l5Win.heroes.map(({xp})=>xp)).toEqual([665,545,0]);
  expect(l5Win.snapshot.world.floors.map(({completed})=>completed)).toEqual([4,4,3]);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(l5.text);
  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,checkpointL5,remaining,grant)).toBeNull();
  const fourth=descendLocalFeatJourney(l5Win.snapshot), fourthBattle=approachLocalFeatEncounter(fourth.snapshot);
  expect(isLocalDungeonFeatTestDepth(fourth.snapshot.world)).toBe(true);
  const fourthBytes=target.inspectBytes(), fourthPath=[...fourth.path,...fourthBattle.path];
  expect(host.beginEncounter(fourth.path)).toBeNull();
  const fourthPreview=host.beginEncounter(fourthPath); assert(fourthPreview);
  expect(fourthBattle.entry.depth).toBe(4);
  expect(fourthPreview.initial.seed).toBe(dungeonSeed(runSeed,4,'battle',fourthBattle.entry.encounterEntry!.slot));
  fourthPreview.discard();
  expect(target.inspectBytes()).toEqual(fourthBytes);
  host.dispose();
},15_000);

it('inspects an L5 Mage and previews a safe encounter without publishing it',async()=>{
  const ui=setup(), {target,read}=await fresh(), {button,dialogs}=ui;
  const writer=localDungeonFeatTestRevisions(target.storage,scope); assert(writer);
  const current=writer.read(); assert(current);
  // A canonical staged checkpoint covers the other class's inspection guard;
  // the seeded floor-three journey above is the actual L5 earning witness.
  const fixture=read(), party=fixture.snapshot.party.map(hero=>hero.heroId==='mage'?{...hero,xp:635}:hero);
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const feats=encodeClassFeatSave(fixture.ledgers.map(ledger=>ledger.heroId==='mage'?{...ledger,xp:635,picks:[
    {earnedTier:2,candidateId:'class-feat:mage:shield'},
  ]}:ledger),context); assert(feats.ok);
  const staged=encodeLocalDungeonFeatSnapshot({...fixture.snapshot,party,featText:feats.text,world:{...fixture.snapshot.world,revision:1}},scope);
  assert(staged);
  expect(await writer.commit(current.checkpoint,()=>staged,()=>true)).toBe('committed');
  const host=mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,()=>true); assert(host);
  expect(button('dungeon-feat-party')).not.toBeNull();
  button('dungeon-hero-mage')!.click();
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  const sheet=dialog.querySelector('.dungeon-sheet')?.textContent;
  expect(sheet).toContain('Level 5 · XP 635/840 · Learned: basic attack, magic missile, shield');
  expect(sheet).toContain('Choose Mage feat');
  expect(sheet).not.toContain('scorching ray');
  expect(sheet).not.toContain('false life');
  button('dungeon-sheet-close')!.click();
  const l5=host.beginEncounter(approachLocalFeatEncounter(read().snapshot).path); assert(l5);
  expect(l5.catalog.abilities['ability:magic_missile']).toMatchObject({casterLevel:5});
  expect(scopedMageShieldProfile(l5.catalog)).toBe(MAGE_SHIELD);
  expect(l5.catalog.abilities[FALSE_LIFE.id]).toBeUndefined();
  l5.discard();
  expect(read().text).toBe(staged);
  host.dispose();
});

it('awards L6 from a staged near-threshold L5 checkpoint and preserves actual HP on continuation',async()=>{
  const ui=setup(), {target,read}=await fresh(), {button,dialogs}=ui;
  const writer=localDungeonFeatTestRevisions(target.storage,scope); assert(writer);
  const initial=writer.read(); assert(initial);
  const freshFixture=read(), party=freshFixture.snapshot.party.map(hero=>hero.heroId==='fighter'
    ? {...hero,xp:545,hp:0} : {...hero,xp:785,hp:hero.heroId==='ranger'?32:27});
  // Only the starting checkpoint is staged; the L6 award must come from an
  // accepted player transcript and authoritative encounter settlement.
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const picks={
    fighter:[],
    ranger:[{earnedTier:2,candidateId:'class-feat:ranger:mark-target'}, {earnedTier:4,candidateId:POINT_BLANK_SHOT.id}],
    mage:[{earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE}, {earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE}],
  } as const;
  const ledger=encodeClassFeatSave(freshFixture.ledgers.map((entry,i)=>({...entry,xp:party[i].xp,picks:picks[entry.heroId]})),context);
  assert(ledger.ok);
  const staged=encodeLocalDungeonFeatSnapshot({...freshFixture.snapshot,party,featText:ledger.text,
    world:{...freshFixture.snapshot.world,revision:1}},scope); assert(staged);
  expect(await writer.commit(initial.checkpoint,()=>staged,()=>true)).toBe('committed');
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,()=>true);
  let host=mount(); assert(host);
  const before=read(), encounter=host.beginEncounter(approachLocalFeatEncounter(before.snapshot).path); assert(encounter);
  expect(encounter.kind).toBe('elite');
  expect(scopedFalseLifeBonus(encounter.catalog)).toBe(5);
  expect(encounter.catalog.abilities['ability:magic_missile']).toMatchObject({casterLevel:5});
  expect(encounter.initial.units.filter(unit=>unit.side==='player').map(({defId,hp})=>[defId,hp])).toEqual([['ranger',32],['mage',27]]);
  const victory=playLocalFeatEncounter(encounter);
  expect(victory.state.outcome).toBe('playerWin');
  expect(read().text).toBe(staged);
  expect(await encounter.finish(victory.commands)).toBe('committed');
  expect(await encounter.finish(victory.commands)).toBe('stale');
  const l6=read(), ready=writer.read(); assert(ready);
  expect(l6.heroes.map(({level,xp,hp})=>[level,xp,hp])).toEqual([[4,545,0],[6,840,37],[6,840,31]]);
  expect(l6.snapshot.world).toMatchObject({phase:'ready',activeBattle:null,battlefield:null,revision:2});
  expect(l6.ledgers.map(ledger=>ledger.picks)).toEqual(before.ledgers.map(ledger=>ledger.picks));
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(staged);
  expect(decodeDungeon(l6.text).ok).toBe(false);
  host.dispose();
  host=mount(); assert(host);
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  button('dungeon-feat-party')!.click();
  expect(button('feat-entry-mage')).not.toBeNull();
  button('feat-entry-ranger')!.click();
  const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  expect(options.map(option=>option.value)).toEqual([MANYSHOT_CANDIDATE,ENTANGLE_CANDIDATE,
    'class-feat:ranger:pinning-shot','class-feat:ranger:rapid-shot']);
  button('feat-picker-defer')!.click();
  button('dungeon-hero-mage')!.click();
  const mage=dialog.querySelector('.dungeon-sheet')?.textContent;
  expect(mage).toContain('Level 6 · XP 840/1080');
  expect(mage).toContain('Choose Mage feat');
  button('dungeon-sheet-close')!.click();
  const continuedPath=approachLocalFeatEncounter({...l6.snapshot,party}).path, untouched=target.inspectBytes();
  const continued=host.beginEncounter(continuedPath); assert(continued);
  expect(continued.initial.units.filter(unit=>unit.side==='player').map(({defId,hp})=>[defId,hp])).toEqual([['ranger',37],['mage',31]]);
  expect(scopedFalseLifeBonus(continued.catalog)).toBe(6);
  expect(continued.catalog.abilities['ability:magic_missile']).toMatchObject({casterLevel:6});
  continued.discard();
  expect(writer.read()?.checkpoint).toBe(ready.checkpoint);
  expect(target.inspectBytes()).toEqual(untouched);
  host.dispose();
});

it.each([
  [SCORCHING_RAY_CANDIDATE,'Scorching Ray',SCORCHING_RAY.id,'class-feat:mage:frost-snare','ability:frost_snare'],
  [FALSE_LIFE_CANDIDATE,'False Life',FALSE_LIFE.id,MAGE_SHIELD_CANDIDATE,MAGE_SHIELD.id],
] as const)('persists a real Party choice, remounts and executes only %s plus the selected L2 predecessor',async(candidateId,label,abilityId,prior,priorAbility)=>{
  const ui=setup(), {target,read}=await fresh(), {button,dialogs}=ui;
  const writer=localDungeonFeatTestRevisions(target.storage,scope);assert(writer);
  const freshState=writer.read();assert(freshState);
  // Canonical staged resting L4; neither this fixture nor the next encounter
  // claims to earn Mage L4 from a fresh run.
  const original=read(), party=original.snapshot.party.map(hero=>hero.heroId==='mage'?{...hero,xp:360,hp:23}:hero);
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const feats=encodeClassFeatSave(original.ledgers.map(ledger=>ledger.heroId==='mage'?{...ledger,xp:360,picks:[
    {earnedTier:2,candidateId:prior},
  ]}:ledger),context);assert(feats.ok);
  const staged=encodeLocalDungeonFeatSnapshot({...original.snapshot,party,featText:feats.text,world:{...original.snapshot.world,revision:1}},scope);
  assert(staged);
  expect(await writer.commit(freshState.checkpoint,()=>staged,()=>true)).toBe('committed');
  const admitted:LocalFeatTestGrant=(request,runSeed)=>request.runId===scope.runId && runSeed===seed;
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,admitted);
  const host=mount();assert(host);
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  const ray=abilityId===SCORCHING_RAY.id, alternateId=ray?FALSE_LIFE_CANDIDATE:SCORCHING_RAY_CANDIDATE;
  const alternateAbility=ray?FALSE_LIFE.id:SCORCHING_RAY.id;
  const fighting=approachLocalFeatEncounter(read().snapshot).path;
  const pending=host.beginEncounter(fighting);assert(pending);
  expect(pending.catalog.abilities[SCORCHING_RAY.id]).toBeUndefined();
  expect(pending.catalog.abilities[FALSE_LIFE.id]).toBeUndefined();
  pending.discard();
  button('dungeon-feat-party')!.click();
  button('feat-entry-mage')!.click();
  expect(dialog.textContent).toContain('Scorching Ray · Tier 4 · Active');
  expect(dialog.textContent).toContain('False Life · Tier 4 · Active');
  expect(dialog.textContent).toContain('A miss spends the cast.');
  expect(dialog.textContent).toContain('Temporary HP cannot be healed.');
  const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  expect(options.map(input=>input.value)).toEqual([SCORCHING_RAY_CANDIDATE,FALSE_LIFE_CANDIDATE,
    ray?MAGE_SHIELD_CANDIDATE:'class-feat:mage:frost-snare']);
  const pick=options.find(input=>input.value===candidateId);assert(pick);
  pick.checked=true;pick.dispatchEvent(new Event('change'));
  const release=ui.hold();
  button('feat-picker-confirm')!.click();
  try {
    await ui.waitFor(()=>expect(ui.primaryWaiting()).toBe(true));
    expect(read().text).toBe(staged);
  } finally { release(); }
  await ui.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`));
  const saved=read();
  expect(saved.snapshot.world.revision).toBe(2);
  expect(saved.snapshot.party).toEqual(party);
  expect(saved.ledgers[2].picks).toEqual([{earnedTier:2,candidateId:prior},{earnedTier:4,candidateId}]);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(staged);
  button('feat-picker-defer')!.click();
  host.dispose();

  const remount=mount();assert(remount);
  expect(read().text).toBe(saved.text);
  expect(button('dungeon-feat-party')).toBeNull();
  button('dungeon-hero-mage')!.click();
  const sheet=dialog.querySelector('.dungeon-sheet')?.textContent;
  expect(sheet).toContain(label.toLowerCase());
  expect(sheet).toContain(priorAbility.substring('ability:'.length).replaceAll('_',' '));
  expect(sheet).not.toContain(ray?'false life':'scorching ray');
  button('dungeon-sheet-close')!.click();
  const authority=localDungeonFeatTestChoiceAuthority(target.storage,scope,{localOnly:()=>true,option:(ctx,hero,id,text)=>
    admitClassFeatCombatOption({...scope,revision:ctx.revision},ctx,dungeonContent.catalog,hero,id,text)});assert(authority);
  const retry={...scope,revision:2,heroId:'mage',earnedTier:4,candidateId:alternateId};
  const chooseAgain=({mode,runId,revision,heroId,earnedTier,candidateId}:typeof retry)=>
    commitClassFeatChoice(authority,{mode,runId,revision,heroId,earnedTier,candidateId});
  expect(await chooseAgain({...retry,revision:1})).toEqual({ok:false,reason:'stale'});
  expect(await chooseAgain(retry)).toEqual({ok:false,reason:'noPendingPick'});
  expect(read().text).toBe(saved.text);

  const encounter=remount.beginEncounter(fighting);assert(encounter);
  const {catalog}=encounter;
  expect(catalog.abilities[alternateAbility]).toBeUndefined();
  expect(catalog.abilities[priorAbility]).toBeDefined();
  expect(catalog.abilities['ability:magic_missile']).toMatchObject({casterLevel:4});
  expect(scopedScorchingRayProfile(catalog)).toBe(ray?SCORCHING_RAY:null);
  expect(scopedFalseLifeBonus(catalog)).toBe(ray?undefined:4);
  expect(scopedMageShieldProfile(catalog)).toBe(ray?null:MAGE_SHIELD);
  expect(Object.isFrozen(catalog.maps[encounter.initial.mapId].cells[0])).toBe(true);
  let cast=false, lower=false, checkedAlternate=false;
  const accepted:BattleEvent[]=[];
  const victory=playLocalFeatEncounter(encounter,(state,scoped,finishTargets)=>{
    const unitId=state.initiative[state.activeIndex], unit=state.units.find(u=>u.id===unitId)!;
    if (unit.defId!=='mage'||unit.hasActed) return playerDecision(state,scoped,finishTargets);
    if (!checkedAlternate) {
      const denied={type:'useAbility',unitId,abilityId:alternateAbility,target:{unitId}} as const;
      expect(dispatch(state,denied,scoped)).toEqual({ok:false,reason:'unknownAbility'});
      checkedAlternate=true;
    }
    const intent=(targetId:number,id:AbilityId=abilityId)=>({type:'useAbility',unitId,abilityId:id,target:{unitId:targetId}} as const);
    if (!ray && !cast) {cast=true; return intent(unitId);}
    if (!ray && !lower) {
      const shield=intent(unitId,MAGE_SHIELD.id);
      if (previewAbility(state,shield,scoped).ok) {lower=true;return shield;}
    }
    if (ray && !cast) {
      const targets=state.units.filter(u=>u.side==='enemy'&&u.hp>0).map(u=>intent(u.id));
      const ready=targets.find(candidate=>previewAbility(state,candidate,scoped).ok);
      if (ready) {cast=true;return ready;}
      const moves=previewMovement(state,unitId,scoped);
      if (moves.ok) for (const cell of moves.cells.filter(c=>c.cost>0)) {
        const move={type:'move',unitId,to:cell.cell} as const;
        const moved=dispatch(state,move,scoped);
        if (moved.ok && targets.some(candidate=>previewAbility(moved.state,candidate,scoped).ok)) return move;
      }
    }
    return playerDecision(state,scoped,finishTargets);
  },events=>accepted.push(...events));
  expect(cast && checkedAlternate).toBe(true);
  if (!ray) expect(lower).toBe(true);
  expect(victory.state.outcome).toBe('playerWin');
  expect(accepted).toContainEqual(expect.objectContaining({type:'abilityUsed',abilityId}));
  if (!ray) {
    expect(accepted).toContainEqual(expect.objectContaining({type:'temporaryHpGained'}));
    expect(accepted).toContainEqual(expect.objectContaining({type:'abilityUsed',abilityId:MAGE_SHIELD.id}));
  }
  expect(read().text).toBe(saved.text);
  expect(await encounter.finish(victory.commands)).toBe('committed');
  expect(read().ledgers[2].picks).toEqual(saved.ledgers[2].picks);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(saved.text);
  remount.dispose();
});

it.each([[MANYSHOT_CANDIDATE,'Manyshot',MANYSHOT.id],[ENTANGLE_CANDIDATE,'Entangle',ENTANGLE.id]] as const)(
  'qualifies both Ranger L6 cards, then saves, remounts and executes only %s', async(candidateId,label,abilityId)=>{
  const ui=setup(),{target,read}=await fresh(),{button,dialogs}=ui;
  const writer=localDungeonFeatTestRevisions(target.storage,scope);assert(writer);
  const before=writer.read(); assert(before);
  // Staged fixture to qualify the pair independently of the earned journey.
  const fixture=read(), party=fixture.snapshot.party.map(hero=>hero.heroId==='ranger'?{...hero,xp:840}:hero);
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const feats=encodeClassFeatSave(fixture.ledgers.map(ledger=>ledger.heroId==='ranger'?{...ledger,xp:840,picks:[
    {earnedTier:2,candidateId:'class-feat:ranger:mark-target'},{earnedTier:4,candidateId:POINT_BLANK_SHOT.id},
  ]}:ledger),context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fixture.snapshot,party,featText:feats.text,world:{...fixture.snapshot.world,revision:1}},scope);
  assert(text);
  expect(await writer.commit(before.checkpoint,()=>text,()=>true)).toBe('committed');
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,()=>true);
  const host=mount();assert(host);
  const unpicked=host.beginEncounter(approachLocalFeatEncounter(fixture.snapshot).path); assert(unpicked);
  expect(scopedManyshotProfile(unpicked.catalog)).toBeNull();
  expect(scopedEntangleProfile(unpicked.catalog)).toBeNull();
  unpicked.discard();
  button('dungeon-hero-ranger')!.click();
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  const sheet=dialog.querySelector('.dungeon-sheet');assert(sheet);
  expect(sheet.textContent).toContain('Level 6 · XP 840/1080');
  expect(sheet.textContent).toContain('Passive feats: Point Blank Shot: Gain +1 accuracy');
  expect(sheet.textContent).not.toContain('manyshot');
  expect(sheet.textContent).not.toContain('entangle');
  const launch=sheet.querySelectorAll('button').find(node=>node.textContent==='Choose Ranger feat');assert(launch);
  launch.click();
  expect(dialog.textContent).toContain('Manyshot · Tier 6 · Active');
  expect(dialog.textContent).toContain('Entangle · Tier 6 · Active');
  expect(dialog.textContent).toContain('Requires vegetation. Dry battlefields, including generated deserts without grass, may offer no legal cast.');
  expect(dialog.textContent).toContain('Can affect allies and the caster.');
  expect(dialog.textContent).toContain('Earlier eligible choices');
  const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  expect(options.map(input=>input.value)).toEqual([MANYSHOT_CANDIDATE,ENTANGLE_CANDIDATE,
    'class-feat:ranger:pinning-shot','class-feat:ranger:rapid-shot']);
  const select=options.find(input=>input.value===candidateId); assert(select);
  select.checked=true;select.dispatchEvent(new Event('change'));
  expect(read().text).toBe(text);
  const release=ui.hold();
  button('feat-picker-confirm')!.click();
  try {
    await ui.waitFor(()=>expect(ui.primaryWaiting()).toBe(true));
    expect(read().text).toBe(text);
    expect(dialog.textContent).toContain('Saving your choice');
  } finally { release(); }
  await ui.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`));
  const selected=read();
  expect(selected.snapshot.world.revision).toBe(2);
  expect(selected.snapshot.party).toEqual(party);
  expect(selected.ledgers[1].picks.at(-1)).toEqual({earnedTier:6,candidateId});
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(text);
  button('feat-picker-defer')!.click();
  expect(ui.active()).toBe(button('dungeon-hero-ranger'));
  host.dispose();

  const remount=mount();assert(remount);
  expect(button('dungeon-feat-party')).toBeNull();
  button('dungeon-hero-ranger')!.click();
  const learned=dialog.querySelector('.dungeon-sheet')?.textContent;
  expect(learned).toContain(label.toLowerCase());
  expect(learned).toContain('Passive feats: Point Blank Shot: Gain +1 accuracy');
  expect(learned).not.toContain(candidateId===MANYSHOT_CANDIDATE?'entangle':'manyshot');
  remount.dispose();

  const reloaded=writer.read();assert(reloaded);
  const reloadContext=localDungeonFeatContext(scope,reloaded.state), {world}=reloaded.state;
  const source={checkpoint:reloaded.checkpoint,context:reloadContext,phase:world.phase,hasActiveBattle:false,
    featText:reloaded.state.featText,party:reloaded.state.party};
  const authored=dungeonContent.catalog, mapId='map:forest_ruins', map=authored.maps[mapId];
  const base={...authored,maps:{...authored.maps,[mapId]:{...map,cells:map.cells.map(cell=>({...cell,terrainId:'grass' as const,elevation:0})),
    spawns:[
      {id:1,side:'heroes',unitId:'fighter',x:1,y:6},{id:2,side:'heroes',unitId:'ranger',x:2,y:2},
      {id:3,side:'heroes',unitId:'mage',x:2,y:5},{id:4,side:'enemies',unitId:'goblin_grunt',x:4,y:2},
      {id:5,side:'enemies',unitId:'goblin_archer',x:4,y:4},
    ] as const,
  }}};
  const admitted={...scope,revision:reloadContext.revision,checkpoint:source.checkpoint};
  expect(projectClassFeatBattle({...admitted,revision:1},source,base)).toBeNull();
  const view=projectClassFeatBattle(admitted,source,base,{ownership:world.ownership,items:dungeonContent.items});assert(view);
  const many=candidateId===MANYSHOT_CANDIDATE, {catalog}=view;
  expect(scopedManyshotProfile(catalog)).toBe(many?MANYSHOT:null);
  expect(scopedEntangleProfile(catalog)).toBe(many?null:ENTANGLE);
  expect(catalog.abilities[many?ENTANGLE.id:MANYSHOT.id]).toBeUndefined();
  expect(view.party[1].learned).toContain('ability:high_shot');
  const shot={type:'useAbility',unitId:2,abilityId:MANYSHOT.id,target:{unitId:4}} as const;
  const roots={type:'useAbility',unitId:2,abilityId:ENTANGLE.id,target:{cell:{x:3,y:2}}} as const;
  let accepted=false;
  for(let seed=1;seed<150;seed++) {
    const initial=initializeDungeonBattle(mapId,seed,catalog,view.party,world.ownership,true);assert(initial);
    if(many && rollDie(initial.rng,20).value<16)continue;
    const commands:Command[]=[];
    let start=initial;
    while(start.initiative[start.activeIndex]!==2) {
      const wait={type:'endTurn',unitId:start.initiative[start.activeIndex]} as const;
      const moved=dispatch(start,wait,catalog);assert(moved.ok);
      commands.push(wait);start=moved.state;
    }
    expect(dispatch(start,many?roots:shot,catalog)).toEqual({ok:false,reason:'unknownAbility'});
    const intent=many?shot:roots;
    expect(previewAbility(start,intent,catalog).ok).toBe(true);
    const result=dispatch(start,intent,catalog);assert(result.ok);
    expect(result.events).toContainEqual({type:'abilityUsed',unitId:2,abilityId,target:intent.target});
    if (many) {
      expect(result.events.filter(event=>event.type==='attackRolled')).toHaveLength(1);
      expect(result.events.filter(event=>event.type==='damaged')).toHaveLength(2);
    } else expect(result.events.flatMap(event=>event.type==='entangled'?[event.unitId]:[])).toEqual([2,4]);
    expect(replayCommandSequence(initial,[...commands,intent],catalog)).toMatchObject({ok:true,state:result.state});
    accepted=true;break;
  }
  expect(accepted).toBe(true);
});

it.each([
  ['fighter', CLEAVE_CANDIDATE],
  ['fighter', DRIVING_BASH_CANDIDATE],
  ['ranger', MANYSHOT_CANDIDATE],
  ['ranger', ENTANGLE_CANDIDATE],
] as const)('opens only the issued %s L6 profile for %s after a carried L4 pick',async(heroId,candidateId)=>{
  setup();
  const {target,read}=await fresh(), fixture=read();
  const writer=localDungeonFeatTestRevisions(target.storage,scope); assert(writer);
  const origin=writer.read(); assert(origin);
  const prior=heroId==='fighter'
    ? ['class-feat:fighter:second-wind','class-feat:fighter:taunt'] as const
    : ['class-feat:ranger:mark-target','class-feat:ranger:pinning-shot'] as const;
  const party=fixture.snapshot.party.map(hero=>hero.heroId===heroId?{...hero,xp:840}:hero);
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const feats=encodeClassFeatSave(fixture.ledgers.map(ledger=>ledger.heroId===heroId?{...ledger,xp:840,picks:[
    {earnedTier:2,candidateId:prior[0]}, {earnedTier:4,candidateId:prior[1]}, {earnedTier:6,candidateId},
  ]}:ledger),context); assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fixture.snapshot,party,featText:feats.text,world:{...fixture.snapshot.world,revision:1}},scope);
  assert(text);
  expect(await writer.commit(origin.checkpoint,()=>text,()=>true)).toBe('committed');
  const current=writer.read(); assert(current);
  const before=target.inspectBytes();
  const path=approachLocalFeatEncounter(fixture.snapshot).path;
  const encounter=openLocalDungeonFeatTestEncounter(target.storage,scope,current.checkpoint,path,()=>true);
  assert(encounter);
  const {catalog}=encounter;
  expect(Object.isFrozen(catalog.maps[encounter.initial.mapId].cells[0])).toBe(true);
  expect(ownsCleaveCatalog(catalog)).toBe(candidateId===CLEAVE_CANDIDATE);
  expect(scopedDrivingBashProfile(catalog)).toBe(candidateId===DRIVING_BASH_CANDIDATE?DRIVING_BASH:null);
  expect(scopedManyshotProfile(catalog)).toBe(candidateId===MANYSHOT_CANDIDATE?MANYSHOT:null);
  expect(scopedEntangleProfile(catalog)).toBe(candidateId===ENTANGLE_CANDIDATE?ENTANGLE:null);
  expect(catalog.abilities[TOTAL_DEFENSE.id]).toBeUndefined();
  expect(catalog.abilities['ability:rapid_shot']).toBeUndefined();
  expect(target.inspectBytes()).toEqual(before);
});

it.each([4,5,6])('checks staged floor %s crossings against the L8 witness bounds',async(depth)=>{
  const runSeed=73, ui=setup(), {target,read}=await fresh(runSeed);
  const fixture=read(), writer=localDungeonFeatTestRevisions(target.storage,scope); assert(writer);
  const origin=writer.read(); assert(origin);
  const policy=OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY;
  const floors=Array.from({length:depth},(_,index)=>{
    const descriptor=floorDescriptor(runSeed,index+1,undefined,policy), map=floorMap(descriptor);
    const position=descriptor.upstairs, cleared=descriptor.encounters.map((_,slot)=>slot);
    return {descriptor,position,completed:cleared.length,
      exploration:{...freshSafeExploration(descriptor.seed,position,map,cleared.length),cleared}};
  });
  const l7Stage=depth!==4, fighterAlive=depth===5, xp=l7Stage?1290:1010, rangerHp=l7Stage?42:37, mageHp=l7Stage?35:31;
  const party=fixture.snapshot.party.map(hero=>({...hero,xp:hero.heroId==='fighter'&&!fighterAlive?0:xp,
    hp:hero.heroId==='fighter'?(fighterAlive?54:0):hero.heroId==='ranger'?rangerHp:mageHp}));
  const picks={
    fighter:fighterAlive?[
      {earnedTier:2,candidateId:'class-feat:fighter:second-wind'},
      {earnedTier:4,candidateId:'class-feat:fighter:total-defense'},
      {earnedTier:6,candidateId:CLEAVE_CANDIDATE},
    ] as const:[], ranger:[{earnedTier:2,candidateId:'class-feat:ranger:mark-target'},{earnedTier:4,candidateId:POINT_BLANK_SHOT.id},
      {earnedTier:6,candidateId:MANYSHOT_CANDIDATE}],
    mage:[{earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE}],
  } as const;
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const feats=encodeClassFeatSave(fixture.ledgers.map((ledger,i)=>({...ledger,xp:party[i].xp,picks:picks[ledger.heroId]})),context);
  assert(feats.ok);
  const world={...fixture.snapshot.world,depth,floors,revision:1};
  const text=encodeLocalDungeonFeatSnapshot({world,party,featText:feats.text},scope); assert(text);
  expect(await writer.commit(origin.checkpoint,()=>text,()=>true)).toBe('committed');
  // Only find spatial intents with the existing route helper. The opened
  // encounter receives the true higher-HP rows from the tagged store above.
  const stairs=descendLocalFeatJourney({...fixture.snapshot,world});
  const route=[...stairs.path,...approachLocalFeatEncounter(stairs.snapshot).path];
  expect(route.length).toBeLessThanOrEqual(128);
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,()=>true);
  let host=mount(); assert(host);
  const saved=target.inspectBytes(), requests=ui.lockRequests.length;
  expect(host.beginEncounter(stairs.path)).toBeNull();
  const encounter=host.beginEncounter(route);
  if(depth===6){
    expect(stairs.snapshot.world.depth).toBe(7);
    expect(encounter).toBeNull();
    expect(ui.lockRequests).toHaveLength(requests);
    expect(target.inspectBytes()).toEqual(saved);
    host.dispose();
    return;
  }
  assert(encounter);
  expect(stairs.snapshot.world.depth).toBe(depth+1);
  expect(encounter.kind).toBe(l7Stage?'normal':'vault');
  expect(encounter.initial.units.filter(u=>u.side==='player').map(({defId,hp})=>[defId,hp])).toEqual([
    ...(fighterAlive?[['fighter',54]]:[]),['ranger',rangerHp],['mage',mageHp],
  ]);
  expect(ownsCleaveCatalog(encounter.catalog)).toBe(fighterAlive);
  expect(scopedManyshotProfile(encounter.catalog)).toBe(MANYSHOT);
  expect(scopedFalseLifeBonus(encounter.catalog)).toBe(l7Stage?7:6);
  for(const heroId of ['ranger','mage'] as const){
    const {maxHp,...physical}=encounter.catalog.heroes[heroId].stats;
    const {maxHp:_,...baseline}=dungeonContent.catalog.heroes[heroId].stats;
    expect(maxHp).toBe(heroId==='ranger'?rangerHp:mageHp);
    expect(physical).toEqual(baseline);
  }
  const result=playLocalFeatEncounter(encounter,(state,catalog,finishTargets)=>{
    const unitId=state.initiative[state.activeIndex];
    const buffer={type:'useAbility',unitId,abilityId:FALSE_LIFE.id,target:{unitId}} as const;
    return fighterAlive&&previewAbility(state,buffer,catalog).ok?buffer:playerDecision(state,catalog,finishTargets);
  });
  expect(result.state.outcome).toBe('playerWin');
  expect(target.inspectBytes()).toEqual(saved);
  expect(await encounter.finish(result.commands)).toBe('committed');
  expect(await encounter.finish(result.commands)).toBe('stale');
  expect(ui.lockRequests.slice(requests)).toEqual([DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]);
  const earned=read();
  const level=l7Stage?8:7, awarded=l7Stage?1320:1080, nextRangerHp=rangerHp+5, nextMageHp=mageHp+4;
  expect(earned.snapshot.world).toMatchObject({depth:depth+1,revision:2,phase:'ready',activeBattle:null,battlefield:null});
  expect(earned.snapshot.world.floors[depth].loot?.at(-1)).toMatchObject({slot:l7Stage?0:VAULT_DUNGEON_SLOT,rewardIndex:0,remaining:1});
  expect(earned.heroes.map(({xp,hp,level})=>[xp,hp,level])).toEqual([
    fighterAlive?[1320,60,8]:[0,0,1],[awarded,nextRangerHp,level],[awarded,nextMageHp,level],
  ]);
  expect(earned.ledgers.map(({picks})=>picks)).toEqual(fixture.ledgers.map(({heroId})=>picks[heroId]));
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(text);
  expect(decodeDungeon(earned.text).ok).toBe(false);
  host.dispose(); host=mount(); assert(host);
  ui.button('dungeon-hero-mage')!.click();
  expect(ui.dialogs.element.querySelector('.dungeon-sheet')?.textContent).toContain(`Level ${level} · XP ${awarded}/${l7Stage?1560:1320}`);
  expect(ui.dialogs.element.querySelector('.dungeon-sheet')?.textContent).toContain('Choose Mage feat');
  ui.button('dungeon-sheet-close')!.click();
  if(fighterAlive) {
    ui.button('dungeon-feat-party')!.click();
    expect(ui.button('feat-entry-mage')).not.toBeNull();
    expect(ui.button('feat-entry-ranger')).not.toBeNull();
    ui.button('feat-entry-fighter')!.click();
    const dialog=ui.dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
    const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
    expect(options.map(input=>input.value)).toEqual([
      WEAPON_SPECIALIZATION.id,TRIPPING_STRIKE_CANDIDATE,
      'class-feat:fighter:taunt','class-feat:fighter:power-attack',DRIVING_BASH_CANDIDATE,
    ]);
    const pick=options[0];
    pick.checked=true; pick.dispatchEvent(new Event('change'));
    ui.button('feat-picker-confirm')!.click();
    await ui.waitFor(()=>expect(dialog.textContent).toContain('Learned Weapon Specialization.'));
    ui.button('feat-picker-defer')!.click();
    const chosen=read();
    expect(chosen.ledgers[0].picks.at(-1)).toEqual({earnedTier:8,candidateId:WEAPON_SPECIALIZATION.id});
    expect(chosen.snapshot.world.revision).toBe(3);
    expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(earned.text);
    host.dispose(); host=mount(); assert(host);
    ui.button('dungeon-hero-fighter')!.click();
    expect(ui.dialogs.element.querySelector('.dungeon-sheet')?.textContent).toContain('Passive feats: Cleave: After you defeat');
    expect(ui.dialogs.element.querySelector('.dungeon-sheet')?.textContent).toContain('Weapon Specialization:');
    ui.button('dungeon-sheet-close')!.click();

    // Part of the existing real floor-six victory witness: the Ranger also
    // crossed 1320 XP in that battle. Learn one of the two new Ranger cards.
    ui.button('dungeon-feat-party')!.click();
    expect(ui.button('feat-entry-fighter')).toBeNull();
    expect(ui.button('feat-entry-mage')).not.toBeNull();
    ui.button('feat-entry-ranger')!.click();
    const rangerOptions=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
    expect(rangerOptions.map(input=>input.value)).toEqual([
      BARKSKIN_CANDIDATE,SPIKE_GROWTH_CANDIDATE,'class-feat:ranger:pinning-shot','class-feat:ranger:rapid-shot',ENTANGLE_CANDIDATE,
    ]);
    const spike=rangerOptions[1];
    spike.checked=true;spike.dispatchEvent(new Event('change'));
    ui.button('feat-picker-confirm')!.click();
    await ui.waitFor(()=>expect(dialog.textContent).toContain('Learned Spike Growth.'));
    ui.button('feat-picker-defer')!.click();
    expect(read().ledgers[1].picks.at(-1)).toEqual({earnedTier:8,candidateId:SPIKE_GROWTH_CANDIDATE});
    expect(read().snapshot.world.revision).toBe(4);
    expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(chosen.text);
  }
  expect(ui.button('dungeon-feat-party')).not.toBeNull(); // Mage can still spend the deferred L6 pick.
  const after=target.inspectBytes();
  const next=approachLocalFeatEncounter({...earned.snapshot,party:fixture.snapshot.party}).path;
  const continuation=host.beginEncounter(next);
  if(l7Stage) {
    expect(continuation).toBeNull();
  } else {
    assert(continuation);
    expect(continuation.initial.units.filter(u=>u.side==='player').map(({defId,hp})=>[defId,hp]))
      .toEqual([['ranger',nextRangerHp],['mage',nextMageHp]]);
    continuation.discard();
  }
  expect(target.inspectBytes()).toEqual(after);
  host.dispose();
});

it.each([[BARKSKIN_CANDIDATE,'Barkskin'],[SPIKE_GROWTH_CANDIDATE,'Spike Growth']] as const)(
  'saves, remounts and executes the exact Ranger L8 pick %s in tagged grass combat', async(candidateId,label)=>{
  const ui=setup(),{target,read}=await fresh(),{button,dialogs}=ui;
  const writer=localDungeonFeatTestRevisions(target.storage,scope);assert(writer);
  const before=writer.read();assert(before);
  // Staged checkpoint to exercise the alternate pick independently from the
  // separate honestly earned crossing above. No official encounter is opened.
  const fixture=read(), xp=CLASS_FEAT_XP_THRESHOLDS[7], party=fixture.snapshot.party.map(h=>h.heroId==='ranger'?{...h,xp}:h);
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const picks=[{earnedTier:2,candidateId:'class-feat:ranger:mark-target'},{earnedTier:4,candidateId:POINT_BLANK_SHOT.id},
    {earnedTier:6,candidateId:MANYSHOT_CANDIDATE}] as const;
  const feats=encodeClassFeatSave(fixture.ledgers.map(ledger=>ledger.heroId==='ranger'?{...ledger,xp,picks}:ledger),context);assert(feats.ok);
  const staged=encodeLocalDungeonFeatSnapshot({...fixture.snapshot,party,featText:feats.text,world:{...fixture.snapshot.world,revision:1}},scope);assert(staged);
  expect(await writer.commit(before.checkpoint,()=>staged,()=>true)).toBe('committed');

  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,(expected,actual)=>expected.runId===scope.runId && actual===seed);
  const host=mount();assert(host);
  button('dungeon-hero-ranger')!.click();
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  const sheet=dialog.querySelector('.dungeon-sheet');assert(sheet);
  expect(sheet.textContent).toContain('Level 8 · XP 1320/1560');
  expect(sheet.textContent).toContain('Passive feats: Point Blank Shot: Gain +1 accuracy');
  expect(sheet.textContent).not.toMatch(/barkskin|spike growth/i);
  const launch=sheet.querySelectorAll('button').find(node=>node.textContent==='Choose Ranger feat');assert(launch);
  launch.click();
  expect(dialog.textContent).toContain('Barkskin · Tier 8 · Active');
  expect(dialog.textContent).toContain('Spike Growth · Tier 8 · Active');
  expect(dialog.textContent).toContain('Allies, enemies and the caster can all be hurt.');
  expect(dialog.textContent).toContain('Dry battlefields may offer no legal cast.');
  const options=dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  expect(options.map(input=>input.value)).toEqual([BARKSKIN_CANDIDATE,SPIKE_GROWTH_CANDIDATE,
    'class-feat:ranger:pinning-shot','class-feat:ranger:rapid-shot',ENTANGLE_CANDIDATE]);
  const select=options.find(input=>input.value===candidateId);assert(select);
  select.checked=true;select.dispatchEvent(new Event('change'));
  expect(read().text).toBe(staged);
  const requests=ui.lockRequests.length, release=ui.hold();
  button('feat-picker-confirm')!.click();
  try {
    await ui.waitFor(()=>expect(ui.primaryWaiting()).toBe(true));
    expect(read().text).toBe(staged);
  } finally {release();}
  await ui.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`));
  expect(ui.lockRequests.slice(requests)).toEqual([DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]);
  const chosen=read();
  expect(chosen.snapshot.world.revision).toBe(2);
  expect(chosen.snapshot.party).toEqual(party);
  expect(chosen.ledgers[1].picks).toEqual([...picks,{earnedTier:8,candidateId}]);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(staged);
  button('feat-picker-defer')!.click();
  expect(ui.active()).toBe(button('dungeon-hero-ranger'));
  host.dispose();

  const remount=mount();assert(remount);
  expect(button('dungeon-feat-party')).toBeNull();
  expect(read().text).toBe(chosen.text);
  const unchanged=target.inspectBytes();
  expect(remount.beginEncounter(approachLocalFeatEncounter(fixture.snapshot).path)).toBeNull();
  expect(target.inspectBytes()).toEqual(unchanged);
  const armor=candidateId===BARKSKIN_CANDIDATE;
  button('dungeon-hero-ranger')!.click();
  const reloadedSheet=dialog.querySelector('.dungeon-sheet')?.textContent;
  expect(reloadedSheet).toContain(label.toLowerCase());
  expect(reloadedSheet).toContain('high shot');
  expect(reloadedSheet).toContain('manyshot');
  expect(reloadedSheet).not.toContain(armor?'spike growth':'barkskin');
  remount.dispose();

  const saved=writer.read();assert(saved);
  const source={checkpoint:saved.checkpoint,context:localDungeonFeatContext(scope,saved.state),phase:saved.state.world.phase,
    hasActiveBattle:false,featText:saved.state.featText,party:saved.state.party};
  const admission={...scope,revision:saved.revision,checkpoint:saved.checkpoint};
  const authored=dungeonContent.catalog, mapId='map:forest_ruins', map=authored.maps[mapId];
  const base={...authored,maps:{...authored.maps,[mapId]:{...map,cells:map.cells.map(cell=>({...cell,terrainId:'grass' as const,elevation:0})),
    spawns:[
      {id:1,side:'heroes',unitId:'fighter',x:1,y:5},{id:2,side:'heroes',unitId:'ranger',x:2,y:2},
      {id:3,side:'heroes',unitId:'mage',x:2,y:3},{id:4,side:'enemies',unitId:'goblin_grunt',x:4,y:2},
    ] as const,
  }}};
  const ownership=saved.state.world.ownership, loadout={ownership,items:dungeonContent.items};
  expect(projectClassFeatBattle({...admission,revision:1},source,base,loadout)).toBeNull();
  const view=projectClassFeatBattle(admission,source,base,loadout);assert(view);
  const {catalog}=view;
  expect(scopedBarkskinProfile(catalog)).toBe(armor?BARKSKIN:null);
  expect(scopedSpikeGrowthProfile(catalog)).toBe(armor?null:SPIKE_GROWTH);
  expect(catalog.abilities[armor?SPIKE_GROWTH.id:BARKSKIN.id]).toBeUndefined();
  expect(scopedManyshotProfile(catalog)).toBe(MANYSHOT);
  expect(Object.isFrozen(catalog.maps[mapId].cells[0])).toBe(true);
  const original=initializeDungeonBattle(mapId,19,catalog,view.party,ownership,true);assert(original);
  let battle=original;const commands:Command[]=[];
  const accept=(command:Command)=>{
    const next=dispatch(battle,command,catalog);assert(next.ok);
    commands.push(command);battle=next.state;return next;
  };
  const waitFor=(actor:number)=>{
    while(battle.initiative[battle.activeIndex]!==actor) accept({type:'endTurn',unitId:battle.initiative[battle.activeIndex]});
  };
  waitFor(2);
  const bark={type:'useAbility',unitId:2,abilityId:BARKSKIN.id,target:{unitId:3}} as const;
  const spikes={type:'useAbility',unitId:2,abilityId:SPIKE_GROWTH.id,target:{cell:{x:3,y:2}}} as const;
  expect(dispatch(battle,armor?spikes:bark,catalog)).toEqual({ok:false,reason:'unknownAbility'});
  const session=new BattleSession(catalog,battle,battle.seed,undefined,true), board=new BattleSelection(session);
  const intent=armor?bark:spikes;
  expect(board.commitSpecial(armor?{x:2,y:3}:spikes.target.cell,intent.abilityId)).toMatchObject({ok:true,commit:true});
  expect(session.pending).toEqual(intent);
  if(!armor)expect(board.message).toContain('allies, enemies and the caster');
  const mage=()=>battle.units.find(u=>u.id===3)!;
  const oldAc=combatStats(mage(),catalog).armorClass, oldHp=mage().hp;
  const result=accept(intent);
  const played=session.confirm();assert(played);
  expect(played.events).toEqual(result.events);
  if(armor) {
    expect(combatStats(mage(),catalog).armorClass).toBe(oldAc+2);
    expect(result.events).toContainEqual({type:'barkskinApplied',unitId:3,sourceId:2,naturalArmorBonus:2});
  } else {
    expect(result.events.some(e=>e.type==='spikeGrowthCast')).toBe(true);
    expect(mage().hp).toBe(oldHp);
    waitFor(3);
    const crossed=accept({type:'move',unitId:3,to:{x:3,y:3}});
    expect(crossed.events.some(e=>e.type==='spikeGrowthTriggered')).toBe(true);
    expect(mage().hp).toBeLessThan(oldHp);
  }
  expect(replayCommandSequence(original,commands,catalog)).toMatchObject({ok:true,state:battle});
  expect(target.inspectBytes()).toEqual(unchanged);
});

it.each([[FIREBALL_CANDIDATE,'Fireball',FIREBALL.id],[HASTE_CANDIDATE,'Haste',HASTE.id]] as const)(
  'persists one Mage L6 Party choice and executes only %s in real tagged combat',async(candidateId,label,abilityId)=>{
  const ui=setup(),{target,read}=await fresh(),{button,dialogs}=ui;
  const writer=localDungeonFeatTestRevisions(target.storage,scope);assert(writer);
  const before=writer.read();assert(before);
  // Staged L6 checkpoint. The encounter is genuine; earning L6 from XP zero
  // is verified separately rather than duplicating a full journey per choice.
  const fixture=read(),party=fixture.snapshot.party.map(row=>row.heroId==='mage'?{...row,xp:840,hp:31}:row);
  const prior=[{earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE}] as const;
  const context={...scope,revision:1,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const feats=encodeClassFeatSave(fixture.ledgers.map(row=>row.heroId==='mage'?{...row,xp:840,picks:prior}:row),context);assert(feats.ok);
  const text=encodeLocalDungeonFeatSnapshot({...fixture.snapshot,party,featText:feats.text,world:{...fixture.snapshot.world,revision:1}},scope);assert(text);
  expect(await writer.commit(before.checkpoint,()=>text,()=>true)).toBe('committed');
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,(expected,actual)=>expected.runId===scope.runId && actual===seed);
  const host=mount();assert(host);
  const path=approachLocalFeatEncounter(fixture.snapshot).path, untouched=target.inspectBytes();
  const pending=host.beginEncounter(path);assert(pending);
  expect(pending.catalog.abilities[FIREBALL.id]).toBeUndefined();
  expect(pending.catalog.abilities[HASTE.id]).toBeUndefined();
  pending.discard();
  const fire=abilityId===FIREBALL.id,otherId=fire?HASTE_CANDIDATE:FIREBALL_CANDIDATE;
  const otherAbility=fire?HASTE.id:FIREBALL.id;
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  const open=()=>{button('dungeon-feat-party')!.click();button('feat-entry-mage')!.click();return dialog.querySelector('.feat-picker')!.querySelectorAll('input');};
  let options=open();
  expect(options.map(p=>p.value)).toEqual([FIREBALL_CANDIDATE,HASTE_CANDIDATE,'class-feat:mage:frost-snare',SCORCHING_RAY_CANDIDATE]);
  expect(dialog.textContent).toContain('Can harm allies and the caster.');
  expect(dialog.textContent).toContain('give up unused movement for a second basic attack');
  function select() {const pick=options.find(p=>p.value===candidateId);assert(pick);pick.checked=true;pick.dispatchEvent(new Event('change'));}
  select();
  expect(target.inspectBytes()).toEqual(untouched);
  button('feat-picker-defer')!.click();
  expect(target.inspectBytes()).toEqual(untouched);
  options=open();select();
  const requests=ui.lockRequests.length,release=ui.hold();
  button('feat-picker-confirm')!.click();
  try {
    await ui.waitFor(()=>expect(ui.primaryWaiting()).toBe(true));
    expect(target.inspectBytes()).toEqual(untouched);
  } finally {release();}
  await ui.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${label}.`));
  expect(ui.lockRequests.slice(requests)).toEqual([DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]);
  const chosen=read();
  expect(chosen.snapshot.world.revision).toBe(2);
  expect(chosen.snapshot.party).toEqual(party);
  expect(chosen.ledgers[2].picks).toEqual([...prior,{earnedTier:6,candidateId}]);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(text);
  expect(encodeLocalDungeonFeatSnapshot(chosen.snapshot,scope)).toBe(chosen.text);
  expect(decodeDungeon(chosen.text).ok).toBe(false);
  button('feat-picker-defer')!.click();
  host.dispose();

  const remount=mount();assert(remount);
  expect(read().text).toBe(chosen.text);
  expect(button('dungeon-feat-party')).toBeNull();
  button('dungeon-hero-mage')!.click();
  const sheet=dialog.querySelector('.dungeon-sheet')?.textContent;
  for(const action of ['magic missile','shield','false life',label.toLowerCase()]) expect(sheet).toContain(action);
  expect(sheet).not.toContain(fire?'haste':'fireball');
  button('dungeon-sheet-close')!.click();
  const auth=localDungeonFeatTestChoiceAuthority(target.storage,scope,{localOnly:()=>true,
    option:(context,hero,id,text)=>admitClassFeatCombatOption({...scope,revision:context.revision},context,dungeonContent.catalog,hero,id,text)});assert(auth);
  const alternate={mode:scope.mode,runId:scope.runId,heroId:'mage',earnedTier:6,candidateId:otherId} as const;
  expect(await commitClassFeatChoice(auth,{...alternate,revision:1})).toEqual({ok:false,reason:'stale'});
  expect(await commitClassFeatChoice(auth,{...alternate,revision:2})).toEqual({ok:false,reason:'noPendingPick'});
  expect(read().text).toBe(chosen.text);

  const encounter=remount.beginEncounter(path);assert(encounter);
  const {catalog}=encounter;
  expect(scopedFireballProfile(catalog)).toBe(fire?FIREBALL:null);
  expect(scopedHasteProfile(catalog)).toBe(fire?null:HASTE);
  expect(scopedMageShieldProfile(catalog)).toBe(MAGE_SHIELD);
  expect(scopedFalseLifeBonus(catalog)).toBe(6);
  expect(catalog.abilities[otherAbility]).toBeUndefined();
  expect(Object.isFrozen(catalog.maps[encounter.initial.mapId].cells[0])).toBe(true);
  const accepted:BattleEvent[]=[];
  let cast=false,activeHasteProven=false;
  const victory=playLocalFeatEncounter(encounter,(state,catalog,finishTargets)=>{
    const unitId=state.initiative[state.activeIndex],actor=state.units.find(u=>u.id===unitId)!;
    if(actor.haste && !fire) activeHasteProven=true;
    if(actor.defId==='mage' && !actor.hasActed && !cast) {
      const session=new BattleSession(catalog,state,state.seed,undefined,true), board=new BattleSelection(session);
      const centers=fire ? groundSpellCenters(session,FIREBALL.id) ?? [] : [actor.cell];
      const target=centers.find(cell=>{
        if(!fire)return true;
        const preview=previewAbility(state,{type:'useAbility',unitId,abilityId,target:{cell}},catalog);
        return preview.ok && 'kind' in preview && preview.kind==='fireball' && preview.targets.length>0 && preview.targets.every(u=>u.side==='enemy');
      });
      if(target) {
        expect(board.commitSpecial(target,abilityId)).toMatchObject({ok:true,commit:true});
        expect(dispatch(state,{type:'useAbility',unitId,abilityId:otherAbility,target:{cell:target}},catalog)).toEqual({ok:false,reason:'unknownAbility'});
        const intent=session.pending;assert(intent);
        const played=session.confirm();assert(played);
        expect(played.events).toContainEqual(expect.objectContaining({type:'abilityUsed',abilityId}));
        cast=true;return intent;
      }
    }
    return playerDecision(state,catalog,finishTargets);
  },events=>accepted.push(...events));
  expect(cast).toBe(true);
  if(fire) expect(accepted).toContainEqual(expect.objectContaining({type:'fireballBurst'}));
  else expect(activeHasteProven).toBe(true);
  expect(victory.state.outcome).toBe('playerWin');
  expect(read().text).toBe(chosen.text);
  expect(await encounter.finish(victory.commands)).toBe('committed');
  expect(await encounter.finish(victory.commands)).toBe('stale');
  expect(read().ledgers[2].picks).toEqual(chosen.ledgers[2].picks);
  expect(target.inspectBytes().get(DUNGEON_KEYS.backup)).toBe(chosen.text);
  remount.dispose();
});

it.each([
  [ICE_STORM_CANDIDATE,'Ice Storm',CONE_OF_COLD_CANDIDATE,'Cone of Cold',CONE_OF_COLD.id,DIMENSION_DOOR.id,'Dimension Door'],
  [SOLID_FOG_CANDIDATE,'Solid Fog',DIMENSION_DOOR_CANDIDATE,'Dimension Door',DIMENSION_DOOR.id,CONE_OF_COLD.id,'Cone of Cold'],
] as const)(
  'earns Mage L8 from XP zero, carries %s through natural battle rewards then confirms/reloads an L10 pick', async (
  candidateId,label,l10Candidate,l10Label,l10Ability,siblingAbility,siblingLabel)=>{
  const receipt=JSON.parse(readFileSync('tests/fixtures/encounters/mage-l8-seed73.json','utf8')) as {
    seed:number; choices:{candidateId:string;revision:number}[];
    battles:{path:number[];commands:unknown;seed:number;kind:string;revision:number;digest:string}[];
  };
  const ui=setup(),{target,read}=await fresh(receipt.seed),{button,dialogs}=ui;
  const grant:LocalFeatTestGrant=(request,actual)=>request.runId===scope.runId && actual===receipt.seed;
  const mount=()=>mountLocalDungeonFeatTestParty(ui.view,target.storage,scope,grant);
  let host=mount();assert(host);
  const dialog=dialogs.element as unknown as InstanceType<typeof ui.ElementNode>;
  function open(hero:string){
    button('dungeon-feat-party')!.click();
    button('feat-entry-'+hero)!.click();
    return dialog.querySelector('.feat-picker')!.querySelectorAll('input');
  }
  async function choose(hero:string,id:string,name:string){
    const option=open(hero).find(node=>node.value===id);assert(option);
    option.checked=true;option.dispatchEvent(new Event('change'));
    button('feat-picker-confirm')!.click();
    await ui.waitFor(()=>expect(dialog.textContent).toContain(`Learned ${name}.`));
    button('feat-picker-defer')!.click();
  }
  const names:Record<string,string>={shield:'Shield','false-life':'False Life','mark-target':'Mark Target',
    'point-blank-shot':'Point Blank Shot',manyshot:'Manyshot'};
  expect(read().heroes.map(hero=>hero.xp)).toEqual([0,0,0]);
  expect(receipt.battles).toHaveLength(23);
  for(const battle of receipt.battles){
    const encounter=host.beginEncounter(battle.path);assert(encounter);
    expect([encounter.initial.seed,encounter.kind]).toEqual([battle.seed,battle.kind]);
    expect(await encounter.finish(battle.commands)).toBe('committed');
    expect(read().snapshot.world.revision).toBe(battle.revision);
    expect(hashCanonical(read().text)).toBe(battle.digest);
    for(const pick of receipt.choices)if(pick.revision===read().snapshot.world.revision){
      const [,hero,key]=pick.candidateId.split(':');
      await choose(hero,pick.candidateId,names[key]);
    }
  }
  expect(read().snapshot.world.depth).toBe(6);
  expect(read().heroes.map(hero=>[hero.xp,hero.hp])).toEqual([[0,0],[1400,47],[1400,39]]);
  // The prior natural transcript intentionally saved the Mage's L6 slot for
  // later. At the same earned checkpoint, spend L6 first using the real UI.
  await choose('mage',HASTE_CANDIDATE,'Haste');
  const earned=read(), writer=localDungeonFeatTestRevisions(target.storage,scope);assert(writer);
  const earnedCheckpoint=writer.read()?.checkpoint;assert(earnedCheckpoint);
  host.dispose();
  let allowed=true;
  const authorized:LocalFeatTestGrant=(request,seed)=>allowed && grant(request,seed);
  const witness=createMageL8CarryTestWitness(target.storage,scope,earnedCheckpoint,authorized);
  const otherOwner=createMageL8CarryTestWitness(target.storage,scope,earnedCheckpoint,authorized);
  assert(witness&&otherOwner);
  const unchanged=target.inspectBytes();
  expect(createMageL8CarryTestWitness(target.storage,{...scope,runId:'wrong'},earnedCheckpoint,authorized)).toBeNull();
  for (const mode of ['short-run','ranked'])
    expect(createMageL8CarryTestWitness(target.storage,{...scope,mode} as unknown as typeof scope,earnedCheckpoint,authorized)).toBeNull();
  expect(createMageL8CarryTestWitness(createIsolatedDungeonProvisioningStorage().storage,scope,earnedCheckpoint,authorized)).toBeNull();
  vi.stubEnv('DEV',false);
  expect(createMageL8CarryTestWitness(target.storage,scope,earnedCheckpoint,authorized)).toBeNull();
  vi.stubEnv('DEV',true);
  expect(witness.openNext(earnedCheckpoint,receipt.battles.at(-1)!.path)).toBeNull();
  expect(witness.mountLevel10(ui.view,earnedCheckpoint)).toBeNull();
  expect(target.inspectBytes()).toEqual(unchanged);
  let mageHost=witness.mount(ui.view);assert(mageHost);
  expect(otherOwner.mount(ui.view)).toBeNull();
  const options=open('mage');
  expect(options.map(option=>option.value)).toEqual([
    ICE_STORM_CANDIDATE,SOLID_FOG_CANDIDATE,'class-feat:mage:frost-snare',SCORCHING_RAY_CANDIDATE,FIREBALL_CANDIDATE,
  ]);
  expect(dialog.textContent).toContain('Can harm allies and the caster');
  expect(dialog.textContent).toContain('Affects both sides and deals no damage');
  button('feat-picker-defer')!.click();
  expect(read().text).toBe(earned.text);
  const locksBefore=ui.lockRequests.length;
  await choose('mage',candidateId,label);
  expect(ui.lockRequests.slice(locksBefore)).toEqual([DUNGEON_KEYS.primary+':writer',DUNGEON_KEYS.primary]);
  const picked=read(), mage=picked.ledgers.find(hero=>hero.heroId==='mage');assert(mage);
  expect(mage.picks).toEqual([
    {earnedTier:2,candidateId:MAGE_SHIELD_CANDIDATE},{earnedTier:4,candidateId:FALSE_LIFE_CANDIDATE},
    {earnedTier:6,candidateId:HASTE_CANDIDATE},{earnedTier:8,candidateId},
  ]);
  expect(picked.snapshot.world.revision).toBe(earned.snapshot.world.revision+1);
  mageHost.dispose();
  const selectedKey=writer.read()?.checkpoint;assert(selectedKey);
  expect(createMageL8CarryTestWitness(target.storage,scope,selectedKey,authorized)).toBeNull();
  expect(otherOwner.mount(ui.view)).toBeNull();
  expect(witness.openNext(selectedKey,receipt.battles.at(-1)!.path)).toBeNull();
  mageHost=witness.mount(ui.view);assert(mageHost);
  expect(read().text).toBe(picked.text);
  button('dungeon-hero-mage')!.click();
  const sheet=dialog.querySelector('.dungeon-sheet')?.textContent;assert(sheet);
  expect(sheet).toContain(label.toLowerCase());
  expect(sheet).not.toContain(label==='Ice Storm'?'solid fog':'ice storm');
  // Use the exact authoritative decode after the actual remount, never the
  // staged synthetic grant. Only the detached terrain is a fixture.
  const saved=localDungeonFeatTestRevisions(target.storage,scope)?.read();assert(saved);
  const {checkpoint,state:resting}=saved, context=localDungeonFeatContext(scope,resting);
  const source={context,checkpoint,phase:resting.world.phase,hasActiveBattle:resting.world.activeBattle!==null,featText:resting.featText,party:resting.party} as const;
  const admission={...scope,revision:context.revision,checkpoint};
  expect(resting.party.find(hero=>hero.heroId==='mage')?.xp).toBeGreaterThanOrEqual(CLASS_FEAT_XP_THRESHOLDS[7]);
  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,checkpoint,receipt.battles.at(-1)!.path,grant)).toBeNull();
  mageHost.dispose();

  const authored=dungeonContent.catalog, mapId='map:forest_ruins';
  const base={...authored,maps:{...authored.maps,[mapId]:{...authored.maps[mapId],cells:authored.maps[mapId].cells.map(cell=>
    ({...cell,terrainId:cell.x===3 && cell.y===2?'forest' as const:'grass' as const,elevation:0})),
    spawns:[
      {id:1,side:'heroes',unitId:'fighter',x:1,y:5},{id:2,side:'heroes',unitId:'ranger',x:3,y:4},
      {id:3,side:'heroes',unitId:'mage',x:2,y:3},{id:4,side:'enemies',unitId:'goblin_grunt',x:4,y:3},
      {id:5,side:'enemies',unitId:'goblin_archer',x:7,y:3},
    ] as const,
  }}};
  const loadout={ownership:resting.world.ownership,items:dungeonContent.items};
  const unopened=target.inspectBytes();
  expect(projectClassFeatBattle(admission,source,base,loadout)).toBeNull();
  expect(projectDetachedMageL8Witness({...admission,revision:context.revision-1},source,base,loadout)).toBeNull();
  expect(projectDetachedMageL8Witness({...admission,checkpoint:'wrong'},source,base,loadout)).toBeNull();
  expect(projectDetachedMageL8Witness(admission,{...source,hasActiveBattle:true},base,loadout)).toBeNull();
  const unpickedContext=localDungeonFeatContext(scope,earned.snapshot);
  expect(projectDetachedMageL8Witness({...admission,revision:unpickedContext.revision,checkpoint:earnedCheckpoint},
    {...source,context:unpickedContext,checkpoint:earnedCheckpoint,featText:earned.snapshot.featText,party:earned.snapshot.party},base,loadout)).toBeNull();
  expect(projectDetachedMageL8Witness({...admission,mode:'short-run'},{...source,context:{...context,mode:'short-run'}},base,loadout)).toBeNull();
  const view=projectDetachedMageL8Witness(admission,source,base,loadout);assert(view);
  const {catalog}=view, ice=candidateId===ICE_STORM_CANDIDATE;
  const spell=ice?ICE_STORM:SOLID_FOG, other=ice?SOLID_FOG:ICE_STORM;
  expect(scopedIceStormProfile(catalog)).toBe(ice?ICE_STORM:null);
  expect(scopedSolidFogProfile(catalog)).toBe(ice?null:SOLID_FOG);
  expect(catalog.abilities[other.id]).toBeUndefined();
  expect(scopedHasteProfile(catalog)).toBe(HASTE);
  expect(Object.isFrozen(catalog.maps[mapId].cells[0])).toBe(true);
  const initial=initializeDungeonBattle(mapId,19,catalog,view.party,loadout.ownership,true);assert(initial);
  expect(initial.units.filter(unit=>unit.side==='player').map(unit=>[unit.defId,unit.hp]))
    .toEqual([['fighter',0],['ranger',47],['mage',39]]);
  let battle=initial;
  const commands:Command[]=[], events:BattleEvent[]=[];
  function accept(command:Command) {
    const result=dispatch(battle,command,catalog);assert(result.ok);
    commands.push(command);events.push(...result.events);battle=result.state;
    return result;
  }
  const wait=()=>accept({type:'endTurn',unitId:battle.initiative[battle.activeIndex]});
  for(let i=0;i<battle.units.length && battle.initiative[battle.activeIndex]!==3;i++)wait();
  expect(battle.initiative[battle.activeIndex]).toBe(3);
  const beforeCast=battle, center={x:3,y:3};
  const wrong={type:'useAbility',unitId:3,abilityId:other.id,target:{cell:center}} as const;
  expect(dispatch(battle,wrong,catalog)).toEqual({ok:false,reason:'unknownAbility'});
  const session=new BattleSession(catalog,battle,battle.seed,undefined,true), board=new BattleSelection(session);
  expect(board.commitSpecial(center,spell.id)).toMatchObject({ok:true,commit:true});
  const footprint=[{x:2,y:3},center,{x:4,y:3},{x:3,y:4}];
  expect(board.overlays().map(tile=>tile.cell)).toEqual(footprint);
  expect(board.message).toContain(ice?'Friendly fire':'both sides');
  const cast=session.pending;assert(cast);
  const played=session.confirm(), castResult=accept(cast);
  assert(played);
  expect(played.events).toEqual(castResult.events);
  expect(battle.units.find(unit=>unit.id===3)).toMatchObject({hasActed:true,hasMoved:false});
  const affected=(current:typeof battle)=>ice?activeIceStormCells(current,catalog):activeSolidFogCells(current,catalog);
  expect(affected(battle)).toEqual(footprint);
  expect(previewMove(battle,{type:'move',unitId:3,to:center},catalog)).toMatchObject({ok:true,cost:2});
  if (ice) {
    expect(iceStormImpactCells(castResult.events)).toEqual(footprint);
    expect(castResult.events.filter(event=>event.type==='damaged').map(event=>event.unitId)).toEqual([2,3,4]);
  } else {
    const cloud=battle.units.find(unit=>unit.id===3)?.solidFog;assert(cloud);
    expect(solidFogSlotsRemaining(battle,cloud)).toBe(2);
    expect(castResult.events).toContainEqual({type:'solidFogCast',unitId:3,cells:footprint});
    expect(battle.units.map(unit=>unit.hp)).toEqual(beforeCast.units.map(unit=>unit.hp));
    expect(battle.rng).toEqual(beforeCast.rng);
    const from={x:2,y:3}, to={x:7,y:3};
    expect(battleLineOfSightBlocked(catalog,beforeCast,from,to)).toBe(false);
    expect(battleLineOfSightBlocked(catalog,battle,from,to)).toBe(true);
    expect(battleLineOfSightBlocked(catalog,battle,to,from)).toBe(true);
    expect(battleLineOfSightBlocked(catalog,battle,from,center)).toBe(false);
  }
  const expireEvent=ice?'iceStormExpired':'solidFogExpired';
  const expiresRound=beforeCast.round+(ice?1:2);
  for(let i=0;i<battle.units.length*2 && affected(battle).length;i++)wait();
  expect(affected(battle)).toEqual([]);
  expect(battle.round).toBe(expiresRound);
  expect(battle.initiative[battle.activeIndex]).toBe(3);
  expect(events.filter(event=>event.type===expireEvent)).toEqual([{type:expireEvent,unitId:3,cells:footprint}]);
  expect(dispatch(battle,cast,catalog)).toEqual({ok:false,reason:'useExhausted'});
  expect(replayCommandSequence(initial,commands,catalog)).toMatchObject({ok:true,state:battle,events});
  expect(target.inspectBytes()).toEqual(unopened);
  expect(read().text).toBe(picked.text);

  const natural=[
    ['elite',654802355,7], ['normal',804506558,7], ['boss',1767829335,7],
    ['normal',3725186671,8], ['vault',2542770248,8], ['elite',3517218053,8], ['boss',2140101868,8],
  ] as const;
  let priorKey=checkpoint;
  for (const [index,[kind,seed,depth]] of natural.entries()) {
    const prior=writer.read();assert(prior);
    const floor=prior.state.world.floors.at(-1)!;
    const descend=index===0 || floor.completed===3 && prior.state.world.depth===7
      ? descendLocalFeatJourney(prior.state):{path:[],snapshot:prior.state};
    const {path,entry}=approachLocalFeatEncounter(descend.snapshot);
    const route=[...descend.path,...path], before=target.inspectBytes();
    expect(openLocalDungeonFeatTestEncounter(target.storage,scope,prior.checkpoint,route,authorized)).toBeNull();
    expect(openLocalDungeonFeatL10EarnTestEncounter(target.storage,scope,prior.checkpoint,route,authorized)).toBeNull();
    expect(otherOwner.openNext(prior.checkpoint,route)).toBeNull();
    expect(witness.openNext(index===0?'wrong':priorKey,route)).toBeNull();
    allowed=false;expect(witness.openNext(prior.checkpoint,route)).toBeNull();allowed=true;
    expect(target.inspectBytes()).toEqual(before);
    const encounter=witness.openNext(prior.checkpoint,route);assert(encounter);
    expect(descend.snapshot.world.depth).toBe(depth);
    expect(encounter.initial.seed).toBe(entry.activeBattle?.seed);
    expect([encounter.kind,encounter.initial.seed]).toEqual([kind,seed]);
    expect(scopedIceStormProfile(encounter.catalog)).toBe(ice?ICE_STORM:null);
    expect(scopedSolidFogProfile(encounter.catalog)).toBe(ice?null:SOLID_FOG);
    expect(encounter.catalog.abilities[other.id]).toBeUndefined();
    expect(scopedHasteProfile(encounter.catalog)).toBe(HASTE);
    expect(await encounter.finish([])).toBe('invalidVictory');
    expect(target.inspectBytes()).toEqual(before);
    let usedBuffer=false;
    const played=playLocalFeatEncounter(encounter,(state,catalog,finish)=>{
      const unit=state.units.find(unit=>unit.id===state.initiative[state.activeIndex])!;
      if(index>0 && !usedBuffer && unit.defId==='mage' && unit.hp<25) {
        const command={type:'useAbility',abilityId:FALSE_LIFE.id,unitId:unit.id,target:{unitId:unit.id}} as const;
        if(previewAbility(state,command,catalog).ok){usedBuffer=true;return command;}
      }
      return playerDecision(state,catalog,finish);
    });
    expect(played.state.outcome).toBe('playerWin');
    allowed=false;expect(await encounter.finish(played.commands)).toBe('notAdmitted');allowed=true;
    expect(await encounter.finish(played.commands)).toBe('committed');
    expect(await encounter.finish(played.commands)).not.toBe('committed');
    priorKey=prior.checkpoint;
    expect(read().ledgers[2].picks).toEqual(mage.picks);
  }
  const final=writer.read();assert(final);
  expect(final.state.world.depth).toBe(8);
  expect(final.state.party[2]).toMatchObject({heroId:'mage',xp:1820,hp:47});
  expect(nextClassFeatOffer(read().ledgers[2])?.earnedTier).toBe(10);
  expect(read().ledgers[2].picks).toHaveLength(4);
  const floorNine=descendLocalFeatJourney(final.state), after=target.inspectBytes();
  expect(witness.openNext(final.checkpoint,[...floorNine.path,...approachLocalFeatEncounter(floorNine.snapshot).path])).toBeNull();
  expect(mount()).toBeNull();
  expect(target.inspectBytes()).toEqual(after);
  expect(final.checkpoint).toBe(ice
    ?'sha256:05f779632db2f847f912594f7ce8235adebe9cc89eaf7497c6889707bc590ca7'
    :'sha256:50c46c468aabdb46321d1caaa623f361c446f25c337d374e00949ba12c3d7f5f');

  const finalKey=final.checkpoint, finalMage=read().ledgers[2];
  const mountLevel10=()=>witness.mountLevel10(ui.view,finalKey);
  expect(otherOwner.mountLevel10(ui.view,finalKey)).toBeNull();
  expect(mountTestPartyView(ui.view,target.storage,scope,authorized,undefined,undefined,undefined,false,{checkpoint:finalKey})).toBeNull();
  expect(witness.mountLevel10(ui.view,priorKey)).toBeNull();
  expect(createMageL8CarryTestWitness({...target.storage},scope,finalKey,authorized)).toBeNull();
  allowed=false;expect(mountLevel10()).toBeNull();allowed=true;
  vi.stubEnv('DEV',false);expect(mountLevel10()).toBeNull();vi.stubEnv('DEV',true);
  expect(target.inspectBytes()).toEqual(after);
  let level10=mountLevel10();assert(level10);
  allowed=false;
  expect(level10.refresh()).toBe(false);
  expect(target.inspectBytes()).toEqual(after);
  allowed=true;expect(level10.refresh()).toBe(true);
  expect(mountLevel10()).toBeNull();
  expect(open('mage').map(option=>option.value)).toEqual([CONE_OF_COLD_CANDIDATE,DIMENSION_DOOR_CANDIDATE]);
  button('feat-picker-defer')!.click();
  expect(target.inspectBytes()).toEqual(after);
  await choose('mage',l10Candidate,l10Label);
  const chosen=writer.read();assert(chosen);
  expect(chosen.revision).toBe(final.revision+1);
  expect(chosen.state.party).toEqual(final.state.party);
  expect(read().ledgers[2].picks).toEqual([...finalMage.picks,{earnedTier:10,candidateId:l10Candidate}]);
  expect(nextClassFeatOffer(read().ledgers[2])).toBeNull();
  level10.dispose();
  const selectedBytes=target.inspectBytes();
  expect(mountLevel10()).toBeNull();
  expect(mount()).toBeNull();
  const routes=[...floorNine.path,...approachLocalFeatEncounter(floorNine.snapshot).path];
  expect(openLocalDungeonFeatTestEncounter(target.storage,scope,chosen.checkpoint,routes,authorized)).toBeNull();
  expect(openLocalDungeonFeatL10EarnTestEncounter(target.storage,scope,chosen.checkpoint,routes,authorized)).toBeNull();
  expect(witness.openNext(chosen.checkpoint,routes)).toBeNull();
  expect(witness.openAfterLevel10(chosen.checkpoint,routes)).toBeNull();
  level10=witness.mountLevel10(ui.view,chosen.checkpoint);assert(level10);
  expect(witness.openAfterLevel10(chosen.checkpoint,routes)).toBeNull();
  const chosenContext=localDungeonFeatContext(scope,chosen.state);
  const chosenSource={checkpoint:chosen.checkpoint,context:chosenContext,phase:chosen.state.world.phase,hasActiveBattle:false,
    featText:chosen.state.featText,party:chosen.state.party};
  const chosenAdmission={...scope,checkpoint:chosen.checkpoint,revision:chosen.revision};
  const projected=inspectEarnedMageL10TestParty(chosenAdmission,chosenSource,base);assert(projected);
  expect(projected.mageL10Pick).toBe(l10Candidate);
  expect(projected.party[2].learned).toContain(l10Ability);
  expect(projected.party[2].learned).not.toContain(siblingAbility);
  expect(projected.party[2].learned).toContain(spell.id);
  expect(projectClassFeatBattle(chosenAdmission,chosenSource,base)).toBeNull();
  expect(inspectEarnedMageL10TestParty({...chosenAdmission,checkpoint:finalKey},chosenSource,base)).toBeNull();
  expect(inspectEarnedMageL10TestParty(chosenAdmission,chosenSource,{...catalog})).toBeNull();
  button('dungeon-hero-mage')!.click();
  const l10Sheet=dialog.querySelector('.dungeon-sheet')?.textContent;
  expect(l10Sheet).toContain('Level 10 feat: '+l10Label);
  expect(l10Sheet).not.toContain(siblingLabel);
  expect(button('dungeon-feat-party')).toBeNull();
  level10.dispose();
  expect(target.inspectBytes()).toEqual(selectedBytes);

  expect(otherOwner.openAfterLevel10(chosen.checkpoint,routes)).toBeNull();
  expect(witness.openAfterLevel10(finalKey,routes)).toBeNull();
  expect(witness.openAfterLevel10(chosen.checkpoint,routes.slice(0,-1))).toBeNull();
  allowed=false;expect(witness.openAfterLevel10(chosen.checkpoint,routes)).toBeNull();allowed=true;
  vi.stubEnv('DEV',false);expect(witness.openAfterLevel10(chosen.checkpoint,routes)).toBeNull();vi.stubEnv('DEV',true);
  expect(target.inspectBytes()).toEqual(selectedBytes);
  const laterBattle=witness.openAfterLevel10(chosen.checkpoint,routes);assert(laterBattle);
  expect([laterBattle.initial.seed,laterBattle.kind]).toEqual([2945804414,'elite']);
  const probe=witness.openAfterLevel10(chosen.checkpoint,routes);assert(probe);
  const cone=l10Ability===CONE_OF_COLD.id;
  expect(Boolean(scopedConeOfColdProfile(laterBattle.catalog))).toBe(cone);
  expect(Boolean(scopedDimensionDoorProfile(laterBattle.catalog))).toBe(!cone);
  expect(laterBattle.catalog.abilities[siblingAbility]).toBeUndefined();
  expect(laterBattle.catalog.abilities[spell.id]).toBe(spell);

  const transcript=JSON.parse(readFileSync('tests/fixtures/encounters/mage-l10-seed73-floor9.json','utf8')) as
    Record<'coneOfCold'|'dimensionDoor',{commands:Command[];checkpoint:string}>;
  const receipt9=cone?transcript.coneOfCold:transcript.dimensionDoor;
  let currentBattle=laterBattle.initial, casts=0, exhausted=false;
  const full:Command[]=[], battleEvents:BattleEvent[]=[];
  const active=()=>currentBattle.units.find(unit=>unit.id===currentBattle.initiative[currentBattle.activeIndex])!;
  const settleAI=()=>{
    while(currentBattle.outcome==='ongoing' && active().side==='enemy') {
      const next=runEnemyTurn(currentBattle,active().id,laterBattle.catalog);assert(next.ok);
      full.push(...next.commands);battleEvents.push(...next.events);currentBattle=next.state;
    }
  };
  settleAI();
  expect(active()).toMatchObject({id:3,cell:{x:5,y:10}});
  if (cone) {
    // This is the untouched southern map edge, not an injected blocker.
    const edge={type:'useAbility',unitId:3,abilityId:CONE_OF_COLD.id,target:{cell:{x:5,y:11}}} as const;
    expect(previewAbility(currentBattle,edge,laterBattle.catalog)).toMatchObject({ok:true,direction:'south',cells:[{x:5,y:11}]});
  }
  for(const command of receipt9.commands) {
    const before=currentBattle;
    const result=dispatch(before,command,laterBattle.catalog);assert(result.ok);
    if (command.type==='useAbility' && command.abilityId===l10Ability) {
      casts++;
      const wrong={...command,abilityId:siblingAbility};
      expect(previewAbility(before,wrong,laterBattle.catalog).ok).toBe(false);
      const preview=previewAbility(before,command,laterBattle.catalog);
      if (cone) {
        expect(preview).toMatchObject({ok:true,kind:'coneOfCold',direction:'north',dc:13,
          targets:[{unitId:4,side:'enemy'},{unitId:5,side:'enemy'}]});
        assert(preview.ok && 'kind' in preview && preview.kind==='coneOfCold');
        expect(preview.cells).toHaveLength(9);
        const burst=result.events.find(event=>event.type==='coneOfColdBurst');assert(burst);
        expect(burst.cells).toEqual(preview.cells);
        expect(burst.dice).toHaveLength(6);
        expect(burst.damage).toBe(burst.dice.reduce((sum,die)=>sum+die,0));
        expect(result.events.filter(event=>event.type==='saveRolled').map(event=>event.unitId)).toEqual([4,5]);
        expect(result.state.units.find(unit=>unit.id===3)).toMatchObject({hp:47,hasActed:true,hasMoved:true});
      } else {
        const from={x:5,y:8},to={x:5,y:5};
        const intermediate=laterBattle.catalog.maps[before.mapId].cells.find(tile=>tile.x===5 && tile.y===6);assert(intermediate);
        expect(intermediate.terrainId).toBe('lava');
        expect(laterBattle.catalog.terrains.lava).toMatchObject({walkable:false,blocksLineOfSight:false});
        expect(manhattanDistance(from,to)).toBe(3);
        expect(preview).toMatchObject({ok:true,kind:'dimensionDoor',from,to,endTurn:true});
        expect(result.events.map(event=>event.type)).toEqual(['abilityUsed','dimensionDoorLanded','turnEnded','turnStarted']);
        expect(result.events).toContainEqual({type:'dimensionDoorLanded',unitId:3,from,to});
        expect(result.state.units.find(unit=>unit.id===3)).toMatchObject({cell:to,hasActed:true,hasMoved:true});
        expect(result.state.units.map(unit=>unit.hp)).toEqual(before.units.map(unit=>unit.hp));
        expect(result.state.rng).toEqual(before.rng);
        expect(result.state.initiative[result.state.activeIndex]).not.toBe(3);
        expect(dispatch(result.state,{type:'move',unitId:3,to:{x:6,y:5}},laterBattle.catalog)).toEqual({ok:false,reason:'notActiveUnit'});
        expect(dispatch(result.state,{type:'useAbility',unitId:3,abilityId:'ability:basic_attack',target:{unitId:4}},
          laterBattle.catalog)).toEqual({ok:false,reason:'notActiveUnit'});
      }
    } else if (!cone && casts===1 && !exhausted && active().id===3 && !active().hasActed) {
      const again={type:'useAbility',unitId:3,abilityId:DIMENSION_DOOR.id,target:{cell:{x:5,y:4}}} as const;
      expect(previewAbility(before,again,laterBattle.catalog)).toEqual({ok:false,reason:'useExhausted'});
      exhausted=true;
    }
    full.push(command);battleEvents.push(...result.events);currentBattle=result.state;
    settleAI();
  }
  expect(casts).toBe(1);
  expect(exhausted).toBe(!cone);
  expect(currentBattle.outcome).toBe('playerWin');
  expect(replayCommandSequence(laterBattle.initial,full,laterBattle.catalog)).toEqual({ok:true,state:currentBattle,events:battleEvents});
  expect(await laterBattle.finish([])).toBe('invalidVictory');
  allowed=false;expect(await laterBattle.finish(receipt9.commands)).toBe('notAdmitted');allowed=true;
  expect(target.inspectBytes()).toEqual(selectedBytes);
  expect(await laterBattle.finish(receipt9.commands)).toBe('committed');
  const settled=writer.read();assert(settled);
  expect(settled.state.world.depth).toBe(9);
  expect(clearedDungeonSlots(settled.state.world.floors[8])).toEqual([1]);
  expect(settled.state.party[2]).toMatchObject({heroId:'mage',xp:1875,hp:cone?47:40});
  expect(read().ledgers[2].picks).toEqual([...finalMage.picks,{earnedTier:10,candidateId:l10Candidate}]);
  const settledBytes=target.inspectBytes();
  expect(await laterBattle.finish(receipt9.commands)).toBe('stale');
  expect(await probe.finish(receipt9.commands)).toBe('stale');
  expect(witness.openAfterLevel10(chosen.checkpoint,routes)).toBeNull();
  expect(target.inspectBytes()).toEqual(settledBytes);
  expect(settled.checkpoint).toBe(receipt9.checkpoint);
},30_000);
