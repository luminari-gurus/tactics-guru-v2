import { showWorkshop } from '../ui/dungeonWorkshop';
import { showShop } from '../ui/dungeonShop';
import { floorMusic, mountMusic } from '../ui/music';
import { audioEnabled } from '../ui/audioPreferences';
import { AccountError, createPlayerAccount, type PlayerAccount } from '../accounts/playerAccount';
import { rankedFinishMessage } from '../persistence/rankedFinishOutbox';
import { watchRankedFinishes } from '../ui/rankedFinishes';
import { RankedDungeonCapture } from '../persistence/rankedDungeonCapture';
import { RNG_VERSION, RULES_VERSION } from '../domain/constants';
import { dungeonIdentity } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { hashJson } from '../domain/contentIdentity';
import type { RankedDungeonAdmission } from '../domain/rankedDungeonAdmission';
import { testingProgress } from '../ui/testingProgress';
import { consumeEntryIntent, dungeonTutorialHref, routeHref } from './routes';
import { appEntry } from './entry';
import { menuReturnLink, confirmMenuDeparture } from '../ui/menuReturn';
import { DungeonMap, dungeonBiomeLabel, dungeonEncounterLabel } from '../ui/dungeonMap';
import '../ui/theme/theme.css';
import '../style.css';
import { mountTelemetryPreferences } from '../telemetry/preferences';
import { reportDungeonFailure } from '../telemetry/dungeon';
import { TUTORIAL_PREFIX } from './dungeonTutorial';
import { DungeonSession, EncounterStartError } from './DungeonSession';
import { DelayedDungeonStep } from './DelayedDungeonStep';
import { createDungeonEngineLoad } from './dungeonEngineLoad';
import { RunHistory } from './RunHistory';
import { dungeonRunRecord } from '../domain/runRecords';
import { rememberOpponent } from './bestiary';
import { activeDungeonSlot, currentFloor, freshDungeon, freshLocalDungeon, FloorCache, newDungeonSeed, type DungeonState, type ExplorationCommand } from '../domain/dungeon';
import type { DungeonAutoCollectIntent } from '../domain/dungeonAutoCollect';
import { newDungeonEntryAction, workshopReminder, type MenuDungeonReview } from './newDungeonEntry';
import { createDungeonStorage, removingDungeonSaveWouldReopenRun, resumableDungeonSave, resumableDungeonSlot, serializeBrowserDungeonWrite } from '../persistence/dungeonStorage';
import { dungeonElement as el, renderDungeon } from '../ui/dungeon';
import { BattleDialogs, type DialogChoice } from '../ui/dialogs';
import { showMaterials } from '../ui/dungeonMaterials';
import { accountStorageForEntry, createLocalAccountStorage } from '../persistence/accountStorage';
import { downloadSerializedBattleLog } from '../ui/battleLog';
import type { RunBattleHost } from '../phaser/BattleScene';
import { mountBattleLayout } from '../ui/battleLayout';
import { diagnosticsSnapshot } from '../diagnostics/browser';
import { observeActivePlaytime } from './ActivePlaytime';
import { deliverDungeonGear } from '../persistence/dungeonEndReceipt';
import type { KeptGear } from '../domain/keptGear';
import { readAutoCollectLootPreference } from '../ui/autoCollectLootPreference';
import { rankedDungeonFeatPicker } from './rankedDungeonFeatPicker';
import { readDungeonStartingLayout } from '../ui/dungeonStartingLayoutPreference';
import { dismissClassGuidanceTip, watchClassGuidancePreferences } from '../ui/classGuidancePreferences';
import type { ClassGuidanceRun } from '../ui/classGuidance';
function newSeed(previous?: number) {
 return newDungeonSeed(()=>crypto.getRandomValues(new Uint32Array(1))[0],previous);
}
const tutorial = !!appEntry.tutorial;
const ordinary = appEntry.persistent && !tutorial;
const account = ordinary ? createPlayerAccount(true) : undefined;
await account?.ready();
const ranked = account ? new RankedDungeonCapture(account) : undefined;
const session = tutorial ? DungeonSession.tutorial(crypto.randomUUID(), serializeBrowserDungeonWrite)
 : new DungeonSession((ordinary ? freshLocalDungeon : freshDungeon)(crypto.randomUUID(), newSeed()),
   ordinary ? createDungeonStorage() : null, ordinary ? new RunHistory('dungeon') : null, undefined, serializeBrowserDungeonWrite, ranked);
const storage = session.storage;
const signedIn = () => account?.canConnect === true || account?.sessionUnavailable === true;
const localMaterials = createLocalAccountStorage();
const materialAccount = () => accountStorageForEntry(appEntry, { signedIn: signedIn() }, {
 local: () => localMaterials, profile: () => account?.profileInventory() ?? null,
});
if (ordinary) session.setMaterialAccount(materialAccount);
const restartLabel = tutorial ? 'Restart tutorial' : 'Start new dungeon';
const cache = new FloorCache();
let guidanceScope: { id: string; run: ClassGuidanceRun; persistent: boolean } | null = null;
const stopGuidanceWatch = watchClassGuidancePreferences(reset => { if (reset) guidanceScope?.run.dismissed.clear(); });
function guidanceForRun(id: string): ClassGuidanceRun {
 if(guidanceScope?.id!==id)guidanceScope={id,persistent:session.savesProgress,run:{
  get runId(){return session.savesProgress?`dungeon:${id}`:undefined;},dismissed:new Set(),
 }};
 const scope=guidanceScope,persistent=session.savesProgress;
 // Explicitly saving an unsaved attempt also retains tips dismissed earlier
 // in that same attempt. Rendering a saved run with no new choices is read-only.
 if(persistent&&!scope.persistent&&scope.run.dismissed.size) {
  dismissClassGuidanceTip(`dungeon:${id}`,[...scope.run.dismissed]);
 }
 scope.persistent=persistent;
 return scope.run;
}
const screen=el('main');screen.id='dungeon-screen';screen.className='terrain fog-ground';screen.dataset.boot='loading';document.body.append(screen);
const shell=document.querySelector<HTMLElement>('#battle-shell')!,panel=document.querySelector<HTMLElement>('#fit-panel')!,container=document.querySelector<HTMLElement>('#game')!,status=document.querySelector<HTMLElement>('#fit-status')!,controls=document.querySelector<HTMLElement>('#battle-controls')!,restart=document.querySelector<HTMLButtonElement>('#fit-restart')!,persistence=document.querySelector<HTMLElement>('#battle-persistence')!;
let live=true,playing=false,startup=true,reviewing=false,loading=false,loadError=false,loadGeneration=0,host:RunBattleHost|null=null;
let replacing=false, submittingStep=false;
let defeatScreen: HTMLElement | null = null;
let defeatRankedStatus: HTMLElement | undefined;
const pendingDefeatKey = (tutorial ? TUTORIAL_PREFIX : '') + 'tactics-guru:pending-dungeon-defeat';
const dungeonEngine=createDungeonEngineLoad(()=>Promise.all([import('../phaser/start'),import('../phaser/BattleScene')]));
let engine: ReturnType<typeof import('../phaser/start').createGame> | null = null;
let deferredStart: (()=>void) | null = null;
let pendingVictory: DungeonAutoCollectIntent | null = null;
const automaticStep = new DelayedDungeonStep();
const automaticStepEvents = new AbortController();
function cancelAutomaticStep() { pendingVictory = null; automaticStep.cancel(); }
function activeExploration() {
 return live&&!session.tutorialComplete&&!playing&&!loading&&!reviewing&&!startup&&!loadError&&!replacing&&!submittingStep&&!dialogs.open&&
  !document.hidden&&!screen.hidden&&screen.isConnected&&session.phase==='ready';
}
const sound={enabled:audioEnabled('sfx')};
const dialogs=new BattleDialogs(()=>{
 // Battle outcome cutscenes own this dialog until host.ended. Their skip or
 // close must not cancel the newly earned loot before exploration is shown.
 if(!playing||reviewing)cancelAutomaticStep();
 playtime?.pause();host?.modalTransition();queueMicrotask(()=>{syncMusic();playtime?.sync();deferredStart?.();});
},()=>requestNew(),()=>screen.querySelector<HTMLElement>('h1')?.focus());
const featPicker = ranked ? rankedDungeonFeatPicker(session, dialogs) : undefined;
const playtime=storage?observeActivePlaytime(active=>session.setPlaytimeActive(active),()=>live&&!session.tutorialComplete&&!reviewing&&!startup&&!loading&&!loadError&&!replacing&&!dialogs.open&&(playing?container.dataset.ready==='true'&&host?.session.state.outcome==='ongoing':session.phase==='ready'),async()=>await pauseForReview() && confirmMenuDeparture(()=>!startup&&session.hasUnsavedProgress,recovery)):null;
async function pauseForReview() {
 cancelAutomaticStep();
 reviewing=true;playtime?.pause();
 let cancel:()=>void=()=>{};
 const canceled=new Promise<false>(resolve=>{cancel=()=>resolve(false);});
 const cancelReview=()=>{cancel();if(startup)goToMenu();};
 dialogs.showChoices('Saving journey','Saving your journey before continuing.',[{id:'dungeon-cancel-flush',label:'Cancel',run:cancelReview}],cancelReview);
 reviewing=false;
 return live && await Promise.race([session.flushPlaytime().then(()=>true),canceled]) && live;
}
function returnLink(){
 const link=menuReturnLink(()=>!startup&&session.hasUnsavedProgress,recovery,storage?()=>pauseForReview():undefined);
 link.addEventListener('click',event=>{
  if(session.phase!=='defeat'||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  // The defeat screen owns departure once the last action has been accepted.
  event.preventDefault();event.stopImmediatePropagation();
 },{capture:true});
 return link;
}
panel.setAttribute('aria-label','Dungeon battle controls');
mountBattleLayout();window.fitDiagnostics=diagnosticsSnapshot;
async function submitMapStep(command: ExplorationCommand) {
 if(!activeExploration())return;
 submittingStep=true;
 try {
  if(await session.step(command)&&session.phase==='battle')void start();
 }finally{
  submittingStep=false;
 }
}
const mapView=new DungeonMap((command,invoker,warning)=>{
 cancelAutomaticStep();
 if(!activeExploration())return;
 if(!warning){void submitMapStep(command);return;}
 const cancel=()=>{};
 dialogs.showChoices(warning.title,warning.message,[
  {id:'dungeon-confirm-encounter',label:'Confirm',run:()=>void submitMapStep(command)},
  {id:'dungeon-cancel-encounter',label:'Cancel',run:cancel},
 ],cancel,{focusTitle:true,returnFocus:()=>invoker});
},()=>!activeExploration());
function button(label:string,run:(button: HTMLButtonElement)=>void,harm=false){const n=el('button',label);n.type='button';if(harm)n.className='tile-harm';n.onclick=()=>run(n);return n;}
let publishedBattleRecord: unknown;
function evidence(state:DungeonState=session.snapshot){
 container.dataset.dungeonSnapshot=JSON.stringify(state);
 if(publishedBattleRecord!==session.completedBattle){
  container.dataset.dungeonBattleRecord=JSON.stringify(session.completedBattle);
  publishedBattleRecord=session.completedBattle;
 }
}
function stop(){cancelAutomaticStep();clearBattleLogExport();defeatScreen=null;defeatRankedStatus=undefined;loadGeneration++;deferredStart=null;loading=false;loadError=false;playing=false;host=null;engine?.scene.stop('battle');engine?.pause();controls.hidden=true;container.style.visibility='hidden';playtime?.sync();session.syncTelemetryPhase();}
const goToMenu = () => location.replace(routeHref('menu', import.meta.env.BASE_URL));
let endingRun: AbortController | null = null;
function requestEndRun(invoker: HTMLButtonElement){
 if(!live||startup||replacing||loading||endingRun||dialogs.open||session.phase==='defeat'||
  (playing ? host?.session.state.outcome!=='ongoing' : submittingStep))return;
 const cancel=()=>{};
 const returnFocus=()=>invoker.isConnected?invoker:screen.querySelector<HTMLButtonElement>('#dungeon-end-run');
 const showUncertain=()=>dialogs.showChoices('End Run status uncertain',
  'The save could not confirm whether this dungeon ended. Check again or return to the main menu.',[
   {id:'dungeon-end-check',label:'Check again',keepOpen:true,run:()=>void confirm(true)},
   {id:'dungeon-end-menu',label:'Return to main menu',run:goToMenu},
  ],null,{focusTitle:true,returnFocus});
 const confirm=async(checkOnly=false)=>{
  if(endingRun)return;
  const request=new AbortController();
  endingRun=request;
  const dismiss=()=>{
   request.abort();
   endingRun=null;
   if(checkOnly)showUncertain();
  };
  dialogs.showChoices(checkOnly?'Checking End Run':'Ending dungeon',
   checkOnly?'Checking whether this dungeon ended…':'Waiting for save access. You can cancel before the dungeon ends.',[
    {id:'dungeon-end-dismiss',label:'Cancel',run:dismiss},
   ],dismiss,{focusTitle:true,returnFocus});
  try {
   if(!checkOnly)await session.flushPlaytime();
   if(!live||endingRun!==request)return;
   const result=await session.endRun({signal:request.signal,checkOnly});
   if(!live||endingRun!==request)return;
   if(result==='ended'){
    clearPendingDefeat();stop();goToMenu();return;
   }
   if(result==='uncertain'){showUncertain();return;}
   dialogs.showChoices('Could not end dungeon',session.status,[
    {id:'dungeon-end-close',label:'Close',run:cancel},
    {id:'dungeon-end-retry',label:'Retry',keepOpen:true,run:()=>void confirm()},
   ],cancel,{focusTitle:true,returnFocus});
  }finally{if(endingRun===request)endingRun=null;}
 };
 dialogs.showChoices('End Run?', tutorial ? 'End this tutorial and discard its practice save? Your regular dungeon stays safe.' : 'Permanently end this dungeon? It will no longer be resumable. Ranked attempts are abandoned without a leaderboard score.',[
  {id:'dungeon-cancel-end',label:'Cancel',run:cancel},
  {id:'dungeon-confirm-end',label:'End Run',harm:true,keepOpen:true,run:()=>void confirm()},
 ],cancel,{focusTitle:true,returnFocus});
}

const explorationTools = el('div');
const lastBattleExport = el('button','Export last battle log');
lastBattleExport.type='button';
lastBattleExport.hidden=true;
explorationTools.append(lastBattleExport);
function clearBattleLogExport(){
 lastBattleExport.onclick=null;
 lastBattleExport.hidden=true;
}
const retryRetirements = () => { void ranked?.flushRetirements(); };
if (ranked) {
 retryRetirements();
 window.addEventListener('online', retryRetirements, { signal: automaticStepEvents.signal });
 window.addEventListener('focus', retryRetirements, { signal: automaticStepEvents.signal });
}
function refreshDefeatRankedStatus() {
 if (!defeatRankedStatus || !ranked) return;
 const entry = ranked.finishStatuses().find(({ runId }) => runId === session.spatialBoundary.id);
 const text = entry ? rankedFinishMessage(entry.finish) : ranked.isActive
  ? 'Ranked finish could not be saved. Open Save recovery to retry.' : '';
 defeatRankedStatus.hidden = !text;
 if (defeatRankedStatus.textContent !== text) defeatRankedStatus.textContent = text;
}
const retryRankedFinishes = ranked && watchRankedFinishes(ranked, refreshDefeatRankedStatus, automaticStepEvents.signal);
let stash: readonly KeptGear[] = [], stashReadFor = '';
/** Bring in gear from dungeons that have ended, then list what the stash holds. */
async function loadStash() {
 const store = materialAccount(), before = stash;
 // A carried local game must not borrow profile gear or post device receipts.
 if (store?.source === 'profile' || session.hasRankedShop) {
  stash = [];
  const restored = await session.refreshRankedStash();
  if (live && (restored || before.length)) render();
  return;
 }
 try { if (store) await deliverDungeonGear(localStorage, store); } catch { /* It waits for the next dungeon. */ }
 const loaded = await store?.load();
 if (materialAccount() !== store) return;
 stash = loaded?.ok ? loaded.inventory.gear ?? [] : [];
 if (live && (stash.length || before.length)) render();
}
async function retryIssuedGear() {
 if (live && session.hasRankedShop && await session.refreshRankedStash() && live) render();
}
if (ranked) {
 window.addEventListener('online', retryIssuedGear, { signal: automaticStepEvents.signal });
 window.addEventListener('focus', retryIssuedGear, { signal: automaticStepEvents.signal });
}
function openWorkshop() {
 if (!dialogs.open && !submittingStep) void showWorkshop(dialogs, session);
}
function openShop(launcher: HTMLButtonElement) {
 if (dialogs.open || submittingStep) return;
 void showShop(dialogs, launcher, async () => {
  // Opening a modal pauses playtime and queues its clock checkpoint.
  // Bind the visit only after that write has established the new primary.
  await session.flushPlaytime();
  return session.materialShop();
 });
}
function openMaterials(launcher: HTMLButtonElement) {
 if (dialogs.open || submittingStep) return;
 void showMaterials(dialogs, launcher, materialAccount());
}
const unwatchAccount = account?.onSessionChanged(() => {
 stashReadFor = '';
 stash = [];
 if (dialogs.element.querySelector('#dungeon-materials-view, #dungeon-shop-view')) dialogs.dismiss();
 ranked?.accountChanged();
 retryRetirements();
 void retryRankedFinishes?.();
 if (live && (!startup || replacing)) render();
});
if (unwatchAccount) automaticStepEvents.signal.addEventListener('abort', unwatchAccount, { once: true });
const sandboxNotice = storage ? null : testingProgress('dungeon');
if (sandboxNotice) explorationTools.append(sandboxNotice);
if(ordinary){
 const lesson=returnLink();
 lesson.textContent='Dungeon tutorial';
 lesson.href=dungeonTutorialHref(import.meta.env.BASE_URL);
 explorationTools.append(lesson);
}

const music = mountMusic(explorationTools, automaticStepEvents.signal, 'dungeon');
function syncMusic(state = session.snapshot) {
 const exploring = live && !session.tutorialComplete && !playing && !loading && !loadError && !replacing && !startup && !defeatScreen && session.phase === 'ready';
 music.select(exploring ? `music/${floorMusic(state.seed, state.depth)}` : null, dialogs.open);
}
explorationTools.append(returnLink());
mountTelemetryPreferences(explorationTools);
function render(){
 if(!live)return;const state=session.snapshot;guidanceForRun(state.id);
 if(ordinary&&stashReadFor!==state.id){stashReadFor=state.id;void loadStash();}
 evidence(state);syncMusic(state);
 if(playing){persistence.querySelector('span')!.textContent=session.status;playtime?.sync();return;}
 if(!shell.hidden)shell.hidden=true;
 if(!panel.hidden)panel.hidden=true;
 if(screen.hidden)screen.hidden=false;
 if(defeatScreen){
  if(defeatScreen.parentElement!==screen)screen.replaceChildren(defeatScreen);
  playtime?.sync();
  return;
 }
 if(replacing){
  const title=el('h1','Starting new dungeon');title.tabIndex=-1;
  const message=el('p','Preparing your next journey.');message.setAttribute('role','status');
  screen.replaceChildren(title,message);
 }else if(loading){
  const title=el('h1','Loading encounter');title.tabIndex=-1;
  const message=el('p','Preparing the battle.');message.setAttribute('role','status');
  screen.replaceChildren(title,message,button(restartLabel,requestNew));
  if(storage)screen.append(button('Save recovery',recovery));
 }else if(startup){
  // Recovery and replacement confirmation can open before a run is selected.
  screen.replaceChildren();
 }else if(session.tutorialComplete){
  if(!screen.querySelector('#tutorial-complete')){
   const title=el('h1','Tutorial complete');title.id='tutorial-complete';title.tabIndex=-1;
   screen.replaceChildren(title,el('p','You beat the Guardian and took the stairs. In a regular dungeon, markers roam and you clear all three encounters yourself.'),
    el('p','Choose New Game from the main menu for a fresh run. Your regular save and Hall of Records are unchanged.'),
    button(restartLabel,requestNew));
   title.focus();
  }
 }else {
  renderDungeon(screen,state,session,dialogs,{
   start,tutorial,recover:storage?recovery:undefined,restart:requestNew,end:storage?requestEndRun:undefined,
   workshop:ordinary&&(state.profileStash ? session.hasRankedShop : !signedIn())?openWorkshop:undefined,
   materials:ordinary?openMaterials:undefined,shop:ordinary&&(!signedIn()||session.hasRankedShop)?openShop:undefined,
   stash:state.profileStash ? session.rankedStash ?? [] : stash,
  },cache,mapView,explorationTools,session.hasRankedFeats ? featPicker : undefined);
  if(loadError){
   const error=el('p',storage?'Could not load the encounter. Reload the page to try again, or open Save recovery.':'Could not load the encounter. Reload the page to try again, or start a new dungeon.');
   error.id='dungeon-load-error';error.tabIndex=-1;error.setAttribute('role','alert');
   screen.prepend(error);
  }
 }
 if(explorationTools.parentElement!==screen)screen.append(explorationTools);
 if(loading||loadError){
  explorationTools.before(el('p',storage&&!session.hasUnsavedProgress?'The encounter is saved on this device.':'Reloading will discard unsaved progress.'),button('Reload page',()=>location.reload()));
 }
 playtime?.sync();
}
function resumeDungeon(review: ReturnType<DungeonSession['inspect']>, slot?: 'primary'|'backup') {
 if(!session.continue(review,slot))return false;
 clearPendingDefeat();
 startup=false;stop();
 if(session.phase==='battle')void start();else { render(); if(ranked?.isActive)dungeonEngine.warm(); }
 return true;
}
function playUnsavedDungeon(){
 startup=false;session.playUnsaved(readDungeonStartingLayout());render();screen.querySelector<HTMLElement>('h1')?.focus();
}
async function requestNew(){
 cancelAutomaticStep();
 if(dialogs.open||!live||replacing)return;
 if(!storage){
  session.restart(crypto.randomUUID(),newSeed(session.snapshot.seed));
  stop();render();screen.querySelector<HTMLElement>('h1')?.focus();return;
 }
 if(!await pauseForReview())return;
 confirmNew(session.inspect());
}
type DungeonReview = ReturnType<DungeonSession['inspect']>;
type RankedStart = { mode: 'ranked' | 'recover'; revision: number; owner?: string };
type StartRequest = 'new' | 'local' | RankedStart;
function rankedStart(client: PlayerAccount, mode: RankedStart['mode']): RankedStart {
 return { mode, revision: client.sessionRevision, owner: client.rankedOwner };
}
function confirmNew(review: DungeonReview, request: StartRequest = 'new') {
 if(tutorial){
  dialogs.showChoices('Restart tutorial?', 'Only the practice save will be replaced. Your regular dungeon stays safe.',[
   {id:'dungeon-confirm-new',label:restartLabel,harm:true,run:()=>void replace(review),keepOpen:true},
   {id:'dungeon-cancel-new',label:'Cancel',run:cancelNew},
  ],cancelNew);
  return;
 }
 const recovering = typeof request !== 'string' && request.mode === 'recover';
 const local = request === 'local';
 const message = newDungeonEntryAction(review, null) === 'unsaved'
  ? 'Replace the unreadable dungeon save on this device? Export saved progress first if needed.'
  : 'End this unfinished journey and replace this device’s dungeon save with a full party and empty inventory? Replacing an unfinished ranked attempt on your account closes it without a score.';
 dialogs.showChoices(recovering ? 'Recover ranked start?' : 'Start new dungeon?',
  [recovering ? 'Recover the ranked attempt already issued to this browser. This replaces this device’s dungeon save.'
   : message + (local ? ' The new dungeon will count only in Local records.' : ''), workshopReminder(review)].filter(Boolean).join(' '), [
   { id: recovering ? 'dungeon-confirm-ranked' : 'dungeon-confirm-new',
    label: recovering ? 'Recover issued attempt' : local ? 'Start local dungeon' : 'Start new dungeon',
    harm: true, run: () => void replace(review, request), keepOpen: true },
   { id: 'dungeon-cancel-new', label: 'Cancel', run: cancelNew },
  ], cancelNew);
}
async function prepareRankedRecovery() {
 if (!account || (!account.canConnect && !account.sessionUnavailable)) { goToMenu(); return; }
 const request = rankedStart(account, 'recover');
 const review = session.inspect();
 dialogs.showChoices('Recovering ranked session', 'Checking your leaderboard session.', []);
 try {
  await account.recoverAccess();
  if (!live) return;
  const owner = account.rankedOwner;
  if (!owner || !account.pendingRankedStart(owner)) throw new AccountError('rankedStartNotFound');
  // Every pre-confirmation retry returns here. Never invoke replace directly.
  confirmNew(session.inspect(), rankedStart(account, 'recover'));
 } catch (error) {
  if (live) startFailure(review, request, error, false);
 }
}
function cancelNew() {
 if (startup) goToMenu();
 else { render(); screen.querySelector<HTMLElement>('h1')?.focus(); }
}
function retryStart(review: DungeonReview, request: StartRequest) {
 const current = session.inspect();
 const reviewed = (['primary', 'backup'] as const).every(slot => {
  const previous = review[slot], latest = current[slot];
  return previous.text === latest.text && previous.status === latest.status &&
   (previous.status !== 'valid' || latest.status !== 'valid' || previous.checkpoint === latest.checkpoint);
 });
 if (typeof request !== 'string' && account && request.revision !== account.sessionRevision) {
  confirmNew(current, rankedStart(account, request.mode));
 } else if (reviewed) void replace(current, request);
 else confirmNew(current, request);
}
function startFailure(review: DungeonReview, request: RankedStart, error: unknown, confirmed = true) {
 const messages: Record<string, string> = {
  accountDeleted: 'Your leaderboard profile has been deleted.',
  sessionEnded: 'Your leaderboard session ended. Sign in again through the Hall of Records to start a ranked dungeon.',
  sessionStorageUnavailable: 'Leaderboard account storage is temporarily unavailable. Retry or explicitly choose a local dungeon.',
  rankedStartNotFound: 'No issued ranked attempt was found for this request.',
  admissionsClosed: 'The leaderboard is closed to new ranked attempts for this account.',
  publicLeaderboardClosed: 'The leaderboard is temporarily closed.',
  rankedAdmissionUnavailable: 'This game version could not use the issued ranked attempt. Refresh the game and retry.',
  noOpenRuleset: 'The leaderboard is closed to new ranked attempts.',
  storageUnavailable: 'This browser could not save the ranked dungeon.',
  attemptExpired: 'The previous ranked attempt’s finish window expired. Retry to request a new one.',
  rankedAttemptClosed: 'The previous request belongs to a closed attempt. Retry to request a new one.',
 };
 const code = error instanceof AccountError ? error.code : '';
 const message = el('div');
 message.append(el('p', messages[code] ?? 'The leaderboard could not start your ranked dungeon. Check your connection and retry.'),
  el('p', 'A local dungeon counts only in Local records.'));
 const choices = [
  { id: 'dungeon-retry-ranked', label: 'Retry ranked start', run: () => confirmed ? retryStart(review, request) : prepareRankedRecovery(), keepOpen: true },
  { id: 'dungeon-start-local', label: 'Start local dungeon', run: () => confirmed ? retryStart(review, 'local') : confirmNew(session.inspect(), 'local'), keepOpen: true },
  { id: 'dungeon-cancel-ranked-failure', label: 'Cancel', run: cancelNew },
 ];
 if (account && code === 'aliasRequired') {
  chooseRankedAlias(account, review, request, choices.slice(1));
  return;
 }
 dialogs.showChoices('Ranked dungeon unavailable', message, choices, cancelNew);
}
function chooseRankedAlias(client: PlayerAccount, review: DungeonReview, request: RankedStart, choices: DialogChoice[]) {
 const form = el('form');
 const label = document.createElement('label');
 label.textContent = 'Public alias ';
 const alias = document.createElement('input');
 alias.name = 'alias'; alias.required = true; alias.maxLength = 64; alias.autocomplete = 'off';
 label.append(alias);
 const submit = el('button', 'Save alias and start');
 submit.type = 'submit';
 const status = el('p');
 status.setAttribute('role', 'status');
 form.append(el('p', 'Choose a public alias to appear in Global records. A local dungeon counts only in Local records.'),
  label, submit, status);
 const active = () => live && dialogs.open && form.isConnected;
 form.onsubmit = async event => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = alias.disabled = true;
  status.textContent = 'Saving public alias…';
  try {
   await client.saveAlias(alias.value.trim(), request.revision);
   if (active()) retryStart(review, request);
  } catch (error) {
   if (active()) {
    const code = error instanceof AccountError ? error.code : '';
    if (code === 'sessionEnded' || code === 'accountDeleted') {
     startFailure(review, request, error);
     return;
    }
    status.textContent = ({
     aliasTaken: 'That public alias is already in use.',
     invalidAlias: 'Use 3–24 letters, numbers, spaces, hyphens or underscores. Start and end with a letter or number.',
     reservedAlias: 'That public alias is reserved.',
    } as Record<string, string>)[code] ?? 'Could not save your public alias. Try again.';
    submit.disabled = alias.disabled = false;
    alias.focus();
   }
  }
 };
 dialogs.showChoices('Choose a public alias', form, choices, cancelNew);
 alias.focus();
}
async function admitDungeon(client: PlayerAccount, owner: string, recovery: boolean, pending?: string) {
 const storageKey = client.rankedStartStorageKey(owner);
 const startKey = pending ?? crypto.randomUUID();
 if (!pending) {
  try { sessionStorage.setItem(storageKey, startKey); }
  catch { throw new AccountError('storageUnavailable'); }
 }
 let admission: RankedDungeonAdmission;
 try {
  admission = await client.startRankedDungeon(owner, startKey, recovery ? 'recover' : 'start');
 } catch (error) {
  if (error instanceof AccountError && ['rankedAttemptClosed', 'attemptExpired'].includes(error.code)) {
   sessionStorage.removeItem(storageKey);
  }
  throw error;
 }
 if (admission.ruleset.rulesVersion !== RULES_VERSION || admission.ruleset.rngVersion !== RNG_VERSION ||
   admission.ruleset.contentVersion !== hashJson({ dungeonIdentity, progression: HERO_PROGRESSION }))
  throw new AccountError('rankedAdmissionUnavailable');
 return { admission, storageKey };
}
async function replace(review: DungeonReview, request: StartRequest = 'new') {
 cancelAutomaticStep();
 if (!live || replacing) return;
 replacing = true; render();
 let rankedRequest = typeof request === 'string' ? undefined : request;
 if (request === 'new' && account && (account.canConnect || account.sessionUnavailable)) rankedRequest = rankedStart(account, 'ranked');
 if (rankedRequest) dungeonEngine.warm();
 dialogs.showChoices('Preparing new dungeon', rankedRequest?.mode === 'recover' ? 'Looking for your issued ranked attempt.'
  : 'Preparing your next journey.', []);
 try {
  let pendingStartStorageKey: string | undefined;
  let admission: RankedDungeonAdmission | undefined;
  if (rankedRequest) {
   if (!account || account.sessionRevision !== rankedRequest.revision) throw new AccountError('sessionEnded');
   if (account.expiresAt === undefined || account.expiresAt <= Date.now()) {
    await account.recoverAccess();
    if (!live) return;
    if (rankedRequest.owner && rankedRequest.owner !== account.rankedOwner) throw new AccountError('sessionEnded');
    rankedRequest = rankedStart(account, rankedRequest.mode);
   }
   const profile = rankedRequest.owner ? undefined : await account.profile();
   // Verifying a previously unknown owner updates the session revision.
   if (profile) rankedRequest = rankedStart(account, rankedRequest.mode);
   const { owner, revision, mode } = rankedRequest;
   const currentSession = () => account.rankedOwner === owner && account.sessionRevision === revision
    && account.expiresAt !== undefined && account.expiresAt > Date.now();
   if (!owner || !currentSession()) throw new AccountError('sessionEnded');
   if (!live) return;
   const pending = account.pendingRankedStart(owner);
   const recover = mode === 'recover';
   if (recover && !pending) throw new AccountError('rankedStartNotFound');
   if (!recover) {
    const currentProfile = profile ?? await account.profile();
    if (!live) return;
    if (!currentSession() || currentProfile.id !== owner) throw new AccountError('sessionEnded');
    if (!currentProfile.alias) throw new AccountError('aliasRequired');
   }
   const issued = await admitDungeon(account, owner, recover, pending);
   if (!currentSession()) throw new AccountError('sessionEnded');
   admission = issued.admission;
   pendingStartStorageKey = issued.storageKey;
  }
  if (!live) return;
  const selected = review.primary.status === 'valid' ? review.primary.state : undefined;
  const installed = admission && selected?.id === admission.runId;
  // An installed admission is a retried ranked start, so it counts as dungeon_started.
  const accepted = installed ? session.continue(review, 'primary', true)
   : await session.replace(review, admission?.runId ?? crypto.randomUUID(), admission?.seed ?? newSeed(session.snapshot.seed),
     admission, admission ? undefined : readDungeonStartingLayout());
  replacing = false;
  if (!live) return;
  if (!accepted) {
   if (rankedRequest) startFailure(review, rankedRequest, new AccountError('storageUnavailable'));
   else { render(); recovery(); }
   return;
  }
  if (pendingStartStorageKey) {
   try { sessionStorage.removeItem(pendingStartStorageKey); } catch { /* Next retry recognizes the installed run ID. */ }
  }
  clearPendingDefeat();
  startup = false; stop(); dialogs.close(); render();
  if (session.phase === 'battle') void start();
  else { screen.querySelector<HTMLElement>('h1')?.focus(); if(ranked?.isActive)dungeonEngine.warm(); }
  if (session.hasUnsavedProgress) recovery();
 } catch (error) {
  replacing = false;
  if (live && rankedRequest) startFailure(review, rankedRequest, error);
  else if (live) recovery();
 } finally { replacing = false; }
}
async function recovery(){
 cancelAutomaticStep();
 // Opening recovery should not scroll the exploration page behind the modal.
 const scrollTop=screen.scrollTop;
 if(!live||!storage||!await pauseForReview())return;const review=session.inspect(),choices:DialogChoice[]=[];
 const close=()=>{if(startup){goToMenu();return;}if(!playing)render();screen.querySelector<HTMLElement>('h1')?.focus();};
 for(const [i,value] of session.exports(review).entries())choices.push({id:`dungeon-export-${i}`,label:`Export ${value.label}`,keepOpen:startup,run:()=>{const url=URL.createObjectURL(new Blob([value.text],{type:'application/json'}));const a=el('a');a.href=url;a.download=`tactics-guru-dungeon-${i}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);if(!startup)close();}});
 for(const slot of ['primary','backup'] as const){
  if(resumableDungeonSave(review,slot))choices.push({id:`dungeon-continue-${slot}`,label:`Continue ${slot} dungeon`,run:()=>{if(!resumeDungeon(review,slot))recovery();}});
  if(review[slot].text!==null&&!removingDungeonSaveWouldReopenRun(review,slot))choices.push({id:`dungeon-remove-${slot}`,label:`Remove ${slot} save`,harm:true,run:()=>dialogs.showChoices('Remove reviewed save?','Export first if needed. Only the reviewed dungeon slot will be removed.',[
   {id:'dungeon-remove-confirm',label:'Remove reviewed save',harm:true,keepOpen:true,run:async()=>{await session.remove(slot,review);recovery();}},
   {id:'dungeon-remove-cancel',label:'Cancel',run:recovery},
  ])});
 }
 if(startup)choices.push({id:'dungeon-play-unsaved',label:'Play unsaved dungeon',run:playUnsavedDungeon});
 else choices.push({id:'dungeon-retry-save',label:'Retry saving current progress',run:()=>{
  const retry=async(replaceConfirmed=false)=>{await session.retry(review,replaceConfirmed);close();};
  if(!session.retryWouldReplaceSave(review))return retry();
  dialogs.showChoices('Replace the saved dungeon?',
   'This tab’s progress will become the primary save. Cancel to continue the saved dungeon or export either version.',[
    {id:'dungeon-retry-replace',label:'Replace saved progress',harm:true,run:()=>retry(true)},
    {id:'dungeon-retry-cancel',label:'Cancel',run:recovery},
   ],recovery,{focusTitle:true});
 }});
 choices.push({id:'dungeon-close-recovery',label:'Close',run:close});
 if (!startup && session.phase !== 'defeat' && session.ownsRanked(session.snapshot))
  choices.unshift({ id: 'dungeon-abandon-ranked', label: 'Abandon ranked attempt', harm: true, keepOpen: true, run: () => {
   dialogs.showChoices('Abandon ranked attempt?', 'This attempt closes without a leaderboard score. You can keep playing the dungeon locally.', [
    { id: 'dungeon-confirm-abandon-ranked', label: 'Abandon and play locally', harm: true, run: async () => {
     if (await session.abandonRanked()) close(); else void recovery();
    } },
    { id: 'dungeon-cancel-abandon-ranked', label: 'Keep ranked attempt', run: recovery },
   ], recovery);
  } });
 const removalHint=removingDungeonSaveWouldReopenRun(review,'primary')||removingDungeonSaveWouldReopenRun(review,'backup')
  ? ' Remove the earlier checkpoint before removing the defeated save.' : '';
 dialogs.showChoices('Dungeon save recovery',`primary: ${review.primary.status}. backup: ${review.backup.status}. ${session.status}${removalHint}`,choices,close,{
  focusTitle:true,
  returnFocus: playing ? undefined : () => screen.querySelector<HTMLElement>('h1'),
 });
 screen.scrollTop=scrollTop;
}
function presentationBlocked(){return document.hidden||dialogs.open||replacing;}
function whenVisible(generation:number,run:()=>void){
 if(!live||generation!==loadGeneration)return;
 if(presentationBlocked()){deferredStart=()=>whenVisible(generation,run);return;}
 deferredStart=null;
 try {run();}catch {failedLoad(generation);}
}
function failedLoad(generation:number,error?:unknown){
 if(!live||generation!==loadGeneration)return;
 // An encounter that could not be built was already reported as encounter_start.
 if(!(error instanceof EncounterStartError))reportDungeonFailure('scene_load',session.phase);
 stop();loadError=true;render();screen.querySelector<HTMLElement>('#dungeon-load-error')?.focus();
}
function rememberDefeat(battleLog: string) {
 if(!session.savesProgress)return;
 if(session.phase!=='defeat')return;
 const {id,revision}=session.spatialBoundary;
 try {
  sessionStorage.setItem(pendingDefeatKey,JSON.stringify({id,revision,battleLog,pending:session.pendingDefeat()}));
 }
 catch { /* The result remains available in the current document. */ }
}
function restoreDefeat(review: ReturnType<DungeonSession['inspect']>) {
 try {
  const text=sessionStorage.getItem(pendingDefeatKey);
  if(!text)return false;
  const result=JSON.parse(text);
  if(typeof result?.id!=='string'||!Number.isSafeInteger(result.revision)||typeof result.battleLog!=='string')return false;
  if(!session.restoreDefeat(review,result.id,result.revision,result.pending))return false;
  startup=false;
  showDefeat(()=>downloadSerializedBattleLog(result.battleLog));
  return true;
 } catch { return false; }
}
function clearPendingDefeat() {
 try { sessionStorage.removeItem(pendingDefeatKey); } catch { /* Storage is optional. */ }
}
function showDefeat(exportBattleLog: () => void){
 stop();
 const generation=loadGeneration;
 const title=el('h1','Dungeon defeat');title.tabIndex=-1;
 const actions=el('div');
 actions.append(button('Export combat log',exportBattleLog),button('Continue',()=>void finishDefeat(generation)));
 if(storage)actions.append(button('Save recovery',recovery));
 defeatScreen=el('section');
 defeatScreen.append(title,el('p','Export this battle’s log before returning to the main menu.'));
 if (ranked) {
  defeatRankedStatus = el('p');
  defeatRankedStatus.setAttribute('role', 'status');
  defeatScreen.append(defeatRankedStatus);
  void retryRankedFinishes?.();
 }
 defeatScreen.append(actions);
 render();title.focus();
}
let finishingDefeat=false;
async function finishDefeat(generation:number){
 if(finishingDefeat||!defeatScreen||!live||generation!==loadGeneration)return;
 finishingDefeat=true;
 try {
  await session.flushPlaytime();
  if(!live||generation!==loadGeneration||session.phase!=='defeat')return;
  if(presentationBlocked()){
   // Recovery can be opened while the terminal write is waiting for its lock.
   // Recheck pending writes and run identity after the dialog closes.
   whenVisible(generation,()=>void finishDefeat(generation));
   return;
  }
  session.reconcileSavedDefeat();
  if(!confirmMenuDeparture(()=>session.savesProgress&&session.hasUnsavedProgress,recovery))return;
  const record=tutorial ? null : dungeonRunRecord(session.snapshot,Date.now());
  if(record) try {
   sessionStorage.setItem('tactics-guru:defeat-summary',JSON.stringify({record, retryHistory:!!storage&&session.hasUnsavedProgress}));
  } catch { /* The menu remains accessible without temporary storage. */ }
  clearPendingDefeat();
  location.assign(routeHref('menu',import.meta.env.BASE_URL));
 }finally{finishingDefeat=false;}
}

async function start(){
 if(!live||playing||loading||replacing)return;
 cancelAutomaticStep();
 // Lock before committing the encounter or awaiting code, so repeated input cannot enter twice.
 const generation=++loadGeneration;loading=true;loadError=false;
 playtime?.sync();
 container.dataset.ready='false';delete container.dataset.phase;
 status.textContent='Loading encounter';status.removeAttribute('role');
 render();
 try {
  const battle=await session.startEncounter();if(!battle){loading=false;render();return;}
  render();
  const [runtime,{BattleScene}]=await dungeonEngine.start();
  if(!live||generation!==loadGeneration)return;
  whenVisible(generation,()=>{
   const currentEngine=engine??(engine=runtime.createGame([],true));
   runtime.whenGameReady(currentEngine,()=>whenVisible(generation,()=>{
   // A pagehide can arrive while the engine's default textures are still loading.
   if(!live||generation!==loadGeneration)return;
   try {
    currentEngine.resume();
    clearBattleLogExport();
    loading=false;playing=true;screen.hidden=true;shell.hidden=false;panel.hidden=false;controls.hidden=false;container.style.visibility='visible';
    const state=session.snapshot,title=`${tutorial?'Tutorial':'Dungeon'} · Floor ${state.depth} · ${dungeonBiomeLabel(state)} · ${dungeonEncounterLabel(state,state.floors[state.depth-1].exploration.active ?? state.floors[state.depth-1].completed)}`;
    document.querySelector<HTMLElement>('#battle-heading h1')!.textContent=title;
    document.querySelector<HTMLElement>('#board-caption')!.textContent='Tap to select · Drag to pan · Wheel/pinch to zoom · Arrows and Enter to select';
    restart.textContent=restartLabel;persistence.hidden=false;persistence.replaceChildren(...(storage?[button('Save recovery',recovery),button('End Run',requestEndRun,true)]:[]),el('span',session.status), returnLink());
    host={catalog:battle.catalog,session:battle,dialogs,sound,showOutcomeCutscenes:true,rememberDefeat,guidance:guidanceForRun(state.id),modalTransition:()=>{},ended:exportBattleLog=>{
     if(!live||!playing||generation!==loadGeneration)return;
     // This callback follows encounter-return presentation (including #397's
     // cutscene completion). Capture once before stop invalidates old work.
     if(session.phase==='defeat') {
      showDefeat(exportBattleLog);
      return;
     }
     const intent=pendingVictory;
     stop();
     lastBattleExport.onclick=exportBattleLog;
     lastBattleExport.hidden=false;
     render();screen.querySelector<HTMLElement>('h1')?.focus();
     const returnedGeneration=loadGeneration;
     if(intent&&activeExploration())automaticStep.schedule(isCurrent=>
      session.autoCollect(intent,()=>isCurrent()&&returnedGeneration===loadGeneration&&activeExploration()));
    },restart:requestNew};
    currentEngine.scene.remove('battle');currentEngine.scene.add('battle',new BattleScene(value=>{
     if(!live||generation!==loadGeneration)return;
     if(ordinary && value==='ready')rememberOpponent(currentFloor(state).descriptor.encounters[activeDungeonSlot(state)].selection);
     status.textContent=value==='ready'?'Battle ready':value==='loading'?'Loading':'Error';container.dataset.ready=String(value==='ready');restart.disabled=value!=='ready';
     playtime?.sync();
    },message=>{
     if(!live||generation!==loadGeneration)return;
     reportDungeonFailure('scene_load',session.phase);
     status.textContent=`Error: ${message}. Reload to retry.`;status.setAttribute('role','alert');restart.disabled=false;
     container.dataset.ready='false';playtime?.sync();
    },host),true);
    evidence();
   }catch { failedLoad(generation); }
   }));
  });
 }catch(error){ failedLoad(generation,error); }
}
// Loading or rendering a persisted reward never creates an intent. The session
// emits this only for a newly accepted victory; freeze its preference now.
session.onVictory=intent=>{
 cancelAutomaticStep();
 if(live&&playing&&!document.hidden&&!dialogs.open&&!reviewing&&!replacing&&readAutoCollectLootPreference())pendingVictory=intent;
};
session.onChange=()=>{if(!startup||replacing)render();if(defeatRankedStatus)void retryRankedFinishes?.();};restart.addEventListener('click',()=>{restart.focus();requestNew();});
// Exploration input cancels the pending step, including while it waits for
// the save lock. Exporting the completed log is read-only.
document.addEventListener('pointerdown',event=>{if(!playing&&event.target!==lastBattleExport)cancelAutomaticStep();},{capture:true,signal:automaticStepEvents.signal});
document.addEventListener('keydown',event=>{if(!playing&&!event.repeat&&event.target!==lastBattleExport)cancelAutomaticStep();},{capture:true,signal:automaticStepEvents.signal});
document.addEventListener('click',event=>{
 // Accessibility activation can emit click without pointerdown or keydown.
 if((!playing&&event.target!==lastBattleExport)||event.target instanceof Element&&event.target.closest('a[href]'))cancelAutomaticStep();
},{capture:true,signal:automaticStepEvents.signal});
document.addEventListener('keydown',e=>{if(e.repeat&&(e.key==='Enter'||e.key===' ')){e.preventDefault();e.stopImmediatePropagation();}},true);
window.addEventListener('pagehide',()=>{cancelAutomaticStep();automaticStep.dispose();automaticStepEvents.abort();playtime?.dispose();live=false;stopGuidanceWatch();session.dispose();mapView.dispose();stop();engine?.destroy(true);dialogs.dispose();},{once:true});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelAutomaticStep();else deferredStart?.();});
shell.hidden=true;panel.hidden=true;

if(!storage){
 startup=false;render();
}else{
 const entryIntent=consumeEntryIntent();
 const review=session.inspect();
 void session.history?.reconcileDungeonDefeat(review);
 session.history?.reconcileDungeonEnds();
 if (tutorial) {
  // Never consume a regular menu approval or start account recovery on this route.
  if(!restoreDefeat(review)&&!resumeDungeon(review)){
   if(resumableDungeonSlot(review)||newDungeonEntryAction(review,null)==='unsaved')void recovery();
   else void replace(review);
  }
 } else if (entryIntent === 'ranked-recovery') {
  void prepareRankedRecovery();
 } else if(entryIntent==='new'){
  let approved: MenuDungeonReview | null=null;
  try {
   const text=sessionStorage.getItem('tactics-guru:menu-new-dungeon-review');
   sessionStorage.removeItem('tactics-guru:menu-new-dungeon-review');
   if(text)approved=JSON.parse(text);
  } catch { /* Inspect the current saves when the menu handoff is unavailable. */ }
  const action=newDungeonEntryAction(review,approved);
  if(action==='unsaved'&&!signedIn())playUnsavedDungeon();
  else if(action==='replace')void replace(review);
  else void requestNew();
 }else if(entryIntent==='recovery')void recovery();
 else if(!restoreDefeat(review)&&!resumeDungeon(review)){
  if(entryIntent==='continue'&&resumableDungeonSlot(review))void recovery();
  else goToMenu();
 }
}
// Exploration and recovery are DOM routes; the battle runtime is not a startup prerequisite.
screen.dataset.boot='ready';
