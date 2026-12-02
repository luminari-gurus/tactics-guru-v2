import { leaderboardEnabled } from '../accounts/leaderboardFlag';
import { AccountError, createPlayerAccount } from '../accounts/playerAccount';
import { rankedFinishMessage } from '../persistence/rankedFinishOutbox';
import { watchRankedFinishes } from '../ui/rankedFinishes';
import { RankedDungeonCapture } from '../persistence/rankedDungeonCapture';
import { RNG_VERSION, RULES_VERSION } from '../domain/constants';
import { dungeonIdentity } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { hashJson } from '../domain/contentIdentity';
import { rankedDungeonV1 } from '../domain/rankedDungeonVersions';
import { testingProgress } from '../ui/testingProgress';
import { consumeEntryIntent, routeHref } from './routes';
import { appEntry } from './entry';
import { menuReturnLink, confirmMenuDeparture } from '../ui/menuReturn';
import { DungeonMap, dungeonBiomeLabel, dungeonEncounterLabel } from '../ui/dungeonMap';
import '../style.css';
import { mountTelemetryPreferences } from '../telemetry/preferences';
import { DungeonSession } from './DungeonSession';
import { DelayedDungeonStep } from './DelayedDungeonStep';
import { RunHistory } from './RunHistory';
import { dungeonRunRecord } from '../domain/runRecords';
import { freshDungeon, freshLocalDungeon, FloorCache, newDungeonSeed, type DungeonState, type ExplorationCommand } from '../domain/dungeon';
import type { DungeonAutoCollectIntent } from '../domain/dungeonAutoCollect';
import { newDungeonEntryAction, type MenuDungeonReview } from './newDungeonEntry';
import { createDungeonStorage, removingDungeonSaveWouldReopenRun, resumableDungeonSave, resumableDungeonSlot, serializeBrowserDungeonWrite } from '../persistence/dungeonStorage';
import { dungeonElement as el, renderDungeon } from '../ui/dungeon';
import { BattleDialogs, type DialogChoice } from '../ui/dialogs';
import { downloadSerializedBattleLog } from '../ui/battleLog';
import type { RunBattleHost } from '../phaser/BattleScene';
import { mountBattleLayout } from '../ui/battleLayout';
import { diagnosticsSnapshot } from '../diagnostics/browser';
import { observeActivePlaytime } from './ActivePlaytime';
import { readAutoCollectLootPreference } from '../ui/autoCollectLootPreference';
import { dismissClassGuidanceTip, watchClassGuidancePreferences } from '../ui/classGuidancePreferences';
import type { ClassGuidanceRun } from '../ui/classGuidance';
function newSeed(previous?: number) {
 return newDungeonSeed(()=>crypto.getRandomValues(new Uint32Array(1))[0],previous);
}
const storage = appEntry.persistent ? createDungeonStorage() : null;
const account = storage ? createPlayerAccount() : undefined;
const ranked = account ? new RankedDungeonCapture(account) : undefined;
const session = new DungeonSession((storage ? freshLocalDungeon : freshDungeon)(crypto.randomUUID(), newSeed()),
 storage, storage ? new RunHistory('dungeon') : null, undefined, serializeBrowserDungeonWrite, ranked);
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
const screen=el('main');screen.id='dungeon-screen';screen.dataset.boot='loading';document.body.append(screen);
const shell=document.querySelector<HTMLElement>('#battle-shell')!,panel=document.querySelector<HTMLElement>('#fit-panel')!,container=document.querySelector<HTMLElement>('#game')!,status=document.querySelector<HTMLElement>('#fit-status')!,controls=document.querySelector<HTMLElement>('#battle-controls')!,restart=document.querySelector<HTMLButtonElement>('#fit-restart')!,persistence=document.querySelector<HTMLElement>('#battle-persistence')!;
let live=true,playing=false,startup=true,reviewing=false,loading=false,loadError=false,loadGeneration=0,host:RunBattleHost|null=null;
let replacing=false, submittingStep=false;
let rankedChoiceRequest = 0;
let defeatScreen: HTMLElement | null = null;
let defeatRankedStatus: HTMLElement | undefined;
const pendingDefeatKey = 'tactics-guru:pending-dungeon-defeat';
let engine: ReturnType<typeof import('../phaser/start').createGame> | null = null;
let deferredStart: (()=>void) | null = null;
let pendingVictory: DungeonAutoCollectIntent | null = null;
const automaticStep = new DelayedDungeonStep();
const automaticStepEvents = new AbortController();
function cancelAutomaticStep() { pendingVictory = null; automaticStep.cancel(); }
function activeExploration() {
 return live&&!playing&&!loading&&!reviewing&&!startup&&!loadError&&!replacing&&!submittingStep&&!dialogs.open&&
  !document.hidden&&!screen.hidden&&screen.isConnected&&session.phase==='ready';
}
const sound={enabled:false};
const dialogs=new BattleDialogs(()=>{
 // Battle outcome cutscenes own this dialog until host.ended. Their skip or
 // close must not cancel the newly earned loot before exploration is shown.
 if(!playing||reviewing)cancelAutomaticStep();
 playtime?.pause();host?.modalTransition();queueMicrotask(()=>{playtime?.sync();deferredStart?.();});
},()=>requestNew(),()=>screen.querySelector<HTMLElement>('h1')?.focus());
const playtime=storage?observeActivePlaytime(active=>session.setPlaytimeActive(active),()=>live&&!reviewing&&!startup&&!loading&&!loadError&&!replacing&&!dialogs.open&&(playing?container.dataset.ready==='true'&&host?.session.state.outcome==='ongoing':session.phase==='ready'),async()=>await pauseForReview() && confirmMenuDeparture(()=>!startup&&session.hasUnsavedProgress,recovery)):null;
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
const mapView=new DungeonMap((command,invoker,label)=>{
 cancelAutomaticStep();
 if(!activeExploration())return;
 if(!label){void submitMapStep(command);return;}
 const cancel=()=>{};
 dialogs.showChoices('Enter encounter?',label,[
  {id:'dungeon-confirm-encounter',label:'Confirm',run:()=>void submitMapStep(command)},
  {id:'dungeon-cancel-encounter',label:'Cancel',run:cancel},
 ],cancel,{focusTitle:true,returnFocus:()=>invoker});
},()=>!activeExploration());
function button(label:string,run:()=>void){const n=el('button',label);n.type='button';n.onclick=run;return n;}
let publishedBattleRecord: unknown;
function evidence(state:DungeonState=session.snapshot){
 container.dataset.dungeonSnapshot=JSON.stringify(state);
 if(publishedBattleRecord!==session.completedBattle){
  container.dataset.dungeonBattleRecord=JSON.stringify(session.completedBattle);
  publishedBattleRecord=session.completedBattle;
 }
}
function stop(){cancelAutomaticStep();clearBattleLogExport();defeatScreen=null;defeatRankedStatus=undefined;loadGeneration++;deferredStart=null;loading=false;loadError=false;playing=false;host=null;engine?.scene.stop('battle');engine?.pause();controls.hidden=true;container.style.visibility='hidden';playtime?.sync();}
const goToMenu = () => location.replace(routeHref('menu', import.meta.env.BASE_URL));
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
const unwatchAccount = account?.onSessionChanged(() => {
 ranked?.accountChanged();
 retryRetirements();
 void retryRankedFinishes?.();
 refreshRankedChoice();
 if (live && (!startup || replacing)) render();
});
if (unwatchAccount) automaticStepEvents.signal.addEventListener('abort', unwatchAccount, { once: true });
const sandboxNotice = storage ? null : testingProgress('dungeon');
if (sandboxNotice) explorationTools.append(sandboxNotice);
explorationTools.append(returnLink());
mountTelemetryPreferences(explorationTools);
function render(){
 if(!live)return;const state=session.snapshot;guidanceForRun(state.id);evidence(state);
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
  screen.replaceChildren(title,message,button('Start new dungeon',requestNew));
  if(storage)screen.append(button('Save recovery',recovery));
 }else if(startup){
  // Recovery and replacement confirmation can open before a run is selected.
  screen.replaceChildren();
 }else {
  renderDungeon(screen,state,session,dialogs,{start,recover:storage?recovery:undefined,restart:requestNew},cache,mapView,explorationTools);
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
 if(session.phase==='battle')void start();else render();
 return true;
}
function playUnsavedDungeon(){
 startup=false;session.playUnsaved();render();screen.querySelector<HTMLElement>('h1')?.focus();
}
async function requestNew(){
 cancelAutomaticStep();
 if(dialogs.open||!live||replacing)return;
 if(!storage){
  session.restart(crypto.randomUUID(),newSeed(session.snapshot.seed));
  stop();render();screen.querySelector<HTMLElement>('h1')?.focus();return;
 }
 if(!await pauseForReview())return;
 const review=session.inspect();
 const choices: DialogChoice[] = [{id:'dungeon-confirm-new',label:'Start new dungeon',run:()=>replace(review),keepOpen:true}];
 if (account) choices.push({ id: 'dungeon-review-ranked', label: 'Start ranked dungeon', run: () => reviewRanked(review), keepOpen: true });
 choices.push({id:'dungeon-cancel-new',label:'Cancel',run:cancelNew});
 dialogs.showChoices('Start new dungeon?','End this unfinished journey and replace this device’s dungeon save with a full party and empty inventory? Replacing an unfinished ranked attempt on your account closes it without a score. Export saved progress first if needed.',choices,cancelNew);
 refreshRankedChoice();
}
function refreshRankedChoice() {
 const request = ++rankedChoiceRequest;
 const choice = dialogs.element.querySelector<HTMLButtonElement>('#dungeon-review-ranked');
 if (!choice) return;
 choice.hidden = true;
 void leaderboardEnabled(account).then(enabled => {
  if (request === rankedChoiceRequest) choice.hidden = !enabled;
 });
}
function cancelNew() {
 if (startup) goToMenu();
 else { render(); screen.querySelector<HTMLElement>('h1')?.focus(); }
}
type RankedEntry = 'start' | 'recover';
type RankedReview = { mode: RankedEntry; owner?: string };
function reviewRanked(review: ReturnType<DungeonSession['inspect']>, mode: RankedEntry = 'start') {
 const recovering = mode === 'recover';
 const owner = account?.rankedOwner;
 dialogs.showChoices(recovering ? 'Recover ranked start?' : 'Start ranked dungeon?',
  recovering ? 'Recover the ranked attempt already issued to this browser. This replaces this device’s dungeon save.'
   : 'Start a new dungeon with the leaderboard’s seed and rules. This replaces this device’s dungeon save. Replacing or abandoning an unfinished ranked attempt on your account closes it without a score.', [
   { id: 'dungeon-confirm-ranked', label: recovering ? 'Recover issued attempt' : 'Begin ranked dungeon', run: () => replace(review, { mode, owner }), keepOpen: true },
   { id: 'dungeon-cancel-ranked', label: 'Cancel', run: cancelNew },
  ], cancelNew);
}
function rankedStartFailure(review: ReturnType<DungeonSession['inspect']>, rankedReview: RankedReview, error: unknown) {
 const messages: Record<string, string> = {
  aliasRequired: 'Choose a public alias in the Hall of Records before starting ranked play.',
  sessionEnded: 'Sign in through the Hall of Records before starting ranked play.',
  leaderboardUnavailable: 'Ranked play is unavailable for this account.',
  rankedStartNotFound: 'No issued ranked attempt was found for this request.',
  admissionsClosed: 'The leaderboard is closed to new ranked attempts for this account.',
  noOpenRuleset: 'The leaderboard is closed to new ranked attempts.',
  storageUnavailable: 'This browser could not save the ranked dungeon.',
  attemptExpired: 'The previous ranked attempt’s finish window expired. Retry to request a new one.',
  rankedAttemptClosed: 'The previous request belongs to a closed attempt. Retry to request a new one.',
 };
 const code = error instanceof AccountError ? error.code : '';
 const reviewed = (current: typeof review) => current.primary.text === review.primary.text
  && current.backup.text === review.backup.text && current.primary.status === review.primary.status
  && current.backup.status === review.backup.status;
 dialogs.showChoices('Ranked dungeon unavailable',
  messages[code] ?? 'The leaderboard could not start your ranked dungeon. You can retry or start a local dungeon.', [
   { id: 'dungeon-retry-ranked', label: 'Retry ranked start', run: () => {
    const current = session.inspect();
    if (reviewed(current) && account?.rankedOwner === rankedReview.owner) void replace(current, rankedReview);
    else reviewRanked(current, rankedReview.mode);
   }, keepOpen: true },
   { id: 'dungeon-start-local', label: 'Start local dungeon', run: () => {
    const current = session.inspect();
    if (startup && newDungeonEntryAction(current, null) === 'unsaved') { dialogs.close(); playUnsavedDungeon(); }
    else if (!reviewed(current)) {
     dialogs.close();
     void requestNew();
    } else void replace(current);
   }, keepOpen: true },
   { id: 'dungeon-cancel-ranked-failure', label: 'Cancel', run: cancelNew },
  ], cancelNew);
}
async function replace(review: ReturnType<DungeonSession['inspect']>, rankedReview?: RankedReview) {
 const requestRanked = rankedReview?.mode;
 cancelAutomaticStep();
 if (!live || replacing) return;
 replacing = true; render();
 dialogs.showChoices('Preparing new dungeon', requestRanked === 'recover' ? 'Looking for your issued ranked attempt.'
  : requestRanked ? 'Requesting a ranked attempt.' : 'Starting your next journey.', []);
 try {
  let pendingStartStorageKey: string | undefined;
  let admission;
  if (rankedReview) {
   if (!account?.canConnect) throw new AccountError('sessionEnded');
   const profile = await account.profile();
   if (profile.id !== rankedReview.owner) throw new AccountError('sessionEnded');
   const mode = requestRanked === 'start' && await leaderboardEnabled(account) ? 'start' : 'recover';
   if (!live) return;
   const pending = account.pendingRankedStart(profile.id);
   if (mode === 'start' && !profile.alias) throw new AccountError('aliasRequired');
   if (mode === 'recover' && !pending) {
    throw new AccountError(requestRanked === 'recover' ? 'rankedStartNotFound' : 'leaderboardUnavailable');
   }
   const storageKey = account.rankedStartStorageKey(profile.id);
   const startKey = pending ?? crypto.randomUUID();
   if (!pending) {
    try { sessionStorage.setItem(storageKey, startKey); }
    catch { throw new AccountError('storageUnavailable'); }
   }
   pendingStartStorageKey = storageKey;
   try {
    admission = await account.startRankedDungeon(profile.id, startKey, mode);
   } catch (error) {
    if (error instanceof AccountError && ['rankedAttemptClosed', 'attemptExpired'].includes(error.code)) sessionStorage.removeItem(storageKey);
    throw error;
   }
   if (admission.ruleset.rulesVersion !== RULES_VERSION || admission.ruleset.rngVersion !== RNG_VERSION ||
     admission.ruleset.contentVersion !== hashJson({ dungeonIdentity, progression: HERO_PROGRESSION }))
    throw new AccountError('rankedAdmissionUnavailable');
  }
  if (!live) return;
  const selected = review.primary.status === 'valid' ? review.primary.state : undefined;
  const installed = admission && selected?.id === admission.runId;
  const accepted = installed ? session.continue(review, 'primary')
   : await session.replace(review, admission?.runId ?? crypto.randomUUID(), admission?.seed ?? newSeed(session.snapshot.seed), admission);
  replacing = false;
  if (!live) return;
  if (!accepted) {
   if (rankedReview) rankedStartFailure(review, rankedReview, new AccountError('storageUnavailable'));
   else { render(); recovery(); }
   return;
  }
  if (pendingStartStorageKey) {
   try { sessionStorage.removeItem(pendingStartStorageKey); } catch { /* Next retry recognizes the installed run ID. */ }
  }
  clearPendingDefeat();
  startup = false; stop(); dialogs.close(); render();
  if (session.phase === 'battle') void start();
  else screen.querySelector<HTMLElement>('h1')?.focus();
  if (session.hasUnsavedProgress) recovery();
 } catch (error) {
  replacing = false;
  if (live && rankedReview) rankedStartFailure(review, rankedReview, error);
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
  if(review[slot].text!==null&&!removingDungeonSaveWouldReopenRun(review,slot))choices.push({id:`dungeon-remove-${slot}`,label:`Remove ${slot} save`,run:()=>dialogs.showChoices('Remove reviewed save?','Export first if needed. Only the reviewed dungeon slot will be removed.',[
   {id:'dungeon-remove-confirm',label:'Remove reviewed save',keepOpen:true,run:async()=>{await session.remove(slot,review);recovery();}},
   {id:'dungeon-remove-cancel',label:'Cancel',run:recovery},
  ])});
 }
 if(startup)choices.push({id:'dungeon-play-unsaved',label:'Play unsaved dungeon',run:playUnsavedDungeon});
 else choices.push({id:'dungeon-retry-save',label:'Retry saving current progress',run:()=>{
  const retry=async(replaceConfirmed=false)=>{await session.retry(review,replaceConfirmed);close();};
  if(!session.retryWouldReplaceSave(review))return retry();
  dialogs.showChoices('Replace the saved dungeon?',
   'This tab’s progress will become the primary save. Cancel to continue the saved dungeon or export either version.',[
    {id:'dungeon-retry-replace',label:'Replace saved progress',run:()=>retry(true)},
    {id:'dungeon-retry-cancel',label:'Cancel',run:recovery},
   ],recovery,{focusTitle:true});
 }});
 choices.push({id:'dungeon-close-recovery',label:'Close',run:close});
 if (!startup && session.phase !== 'defeat' && session.ownsRanked(session.snapshot))
  choices.unshift({ id: 'dungeon-abandon-ranked', label: 'Abandon ranked attempt', keepOpen: true, run: () => {
   dialogs.showChoices('Abandon ranked attempt?', 'This attempt closes without a leaderboard score. You can keep playing the dungeon locally.', [
    { id: 'dungeon-confirm-abandon-ranked', label: 'Abandon and play locally', run: async () => {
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
function failedLoad(generation:number){
 if(!live||generation!==loadGeneration)return;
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
  const record=dungeonRunRecord(session.snapshot,Date.now());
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
  const [runtime,{BattleScene}]=await Promise.all([import('../phaser/start'),import('../phaser/BattleScene')]);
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
    const state=session.snapshot,title=`Dungeon · Floor ${state.depth} · ${dungeonBiomeLabel(state)} · ${dungeonEncounterLabel(state,state.floors[state.depth-1].exploration.active ?? state.floors[state.depth-1].completed)}`;
    document.querySelector<HTMLElement>('#battle-heading h1')!.textContent=title;
    document.querySelector<HTMLElement>('#board-caption')!.textContent='Tap to select · Drag to pan · Wheel/pinch to zoom · Arrows and Enter to select';
    restart.textContent='Start new dungeon';persistence.hidden=false;persistence.replaceChildren(...(storage?[button('Save recovery',recovery)]:[]),el('span',session.status), returnLink());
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
     status.textContent=value==='ready'?'Battle ready':value==='loading'?'Loading':'Error';container.dataset.ready=String(value==='ready');restart.disabled=value!=='ready';
     playtime?.sync();
    },message=>{
     if(!live||generation!==loadGeneration)return;
     status.textContent=`Error: ${message}. Reload to retry.`;status.setAttribute('role','alert');restart.disabled=false;
     container.dataset.ready='false';playtime?.sync();
    },host),true);
    evidence();
   }catch { failedLoad(generation); }
   }));
  });
 }catch { failedLoad(generation); }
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
 if (entryIntent === 'ranked-recovery') {
  const owner = account?.rankedOwner;
  if (owner && account?.expiresAt && account.expiresAt > Date.now() && account.pendingRankedStart(owner)) {
   reviewRanked(review, 'recover');
  } else goToMenu();
 } else if (entryIntent === 'ranked') {
  void leaderboardEnabled(account).then(enabled => {
   if (!live) return;
   if (enabled) reviewRanked(review);
   else goToMenu();
  });
 }
 else if(entryIntent==='new'){
  let approved: MenuDungeonReview | null=null;
  try {
   const text=sessionStorage.getItem('tactics-guru:menu-new-dungeon-review');
   sessionStorage.removeItem('tactics-guru:menu-new-dungeon-review');
   if(text)approved=JSON.parse(text);
  } catch { /* Inspect the current saves when the menu handoff is unavailable. */ }
  const action=newDungeonEntryAction(review,approved);
  if(action==='confirm')void requestNew();
  else if(action==='unsaved')playUnsavedDungeon();
  else void replace(review);
 }else if(entryIntent==='recovery')void recovery();
 else if(!restoreDefeat(review)&&!resumeDungeon(review)){
  if(entryIntent==='continue'&&resumableDungeonSlot(review))void recovery();
  else goToMenu();
 }
}
// Exploration and recovery are DOM routes; the battle runtime is not a startup prerequisite.
screen.dataset.boot='ready';
