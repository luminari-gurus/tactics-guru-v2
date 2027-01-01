import { DIMENSION_DOOR, scopedDimensionDoorProfile } from '../domain/dimensionDoor';
import { CONE_OF_COLD, scopedConeOfColdProfile } from '../domain/coneOfCold';
import { playSpringAttack, springAttackFrames } from './springAttackPlayback';
import { showSpringAttackReview } from '../ui/springAttackReview';
import { bestiaryHref, routeHref } from '../app/routes';
import { testingProgress } from '../ui/testingProgress';
import { enemyThreats, type Threat } from '../domain/threat';
import { progressionLabel } from '../domain/progression';
import { standaloneBattleCatalog } from '../content/standaloneCatalog';
import Phaser from 'phaser';
import { battleCatalog } from '../content/catalog';
import type { BattlefieldSource } from '../content/battlefieldTypes';
import type { AbilityId, CellPosition, ContentCatalog, MapId } from '../content/types';
import { BattleSession, type Presentation } from '../app/BattleSession';
import { previewMove, previewMovement } from '../domain/grid';
import { measurements, setBattleAudioDiagnostics } from '../diagnostics/browser';
import type { BattleState } from '../domain/types';
import type { Point, BoardRegion } from '../geometry/iso';
import { BattleHud, spikeGrowthNotice, unitFeedback } from '../ui/hud';
import { BattleDialogs } from '../ui/dialogs';
import { createBattleLogContent, downloadBattleLog, downloadSerializedBattleLog, serializeBattleLog } from '../ui/battleLog';
import { battleCutscenes, loadCutscene, playCutscene } from '../ui/cutscene';
import { menuReturnLink } from '../ui/menuReturn';
import { track } from '../telemetry/telemetry';
import { hoverPreview } from '../ui/targetPreview';
import { previewDraught } from '../domain/turns';
import { BattleSelection, selectableSpecials } from '../ui/battleSelection';
import { activeSolidFogCast, SOLID_FOG, solidFogSlotsRemaining, scopedSolidFogProfile } from '../domain/solidFog';
import { activeIceStormCells, ICE_STORM, scopedIceStormProfile } from '../domain/iceStorm';
import { FIREBALL, scopedFireballProfile } from '../domain/fireball';
import { BATTLE_KEYS, friendlyFire, spikeCrossingWarning, terrainHazardWarning, turnSpent, waitPrompt } from '../ui/battleActions';
import { readAutoEndTurnPreference } from '../ui/autoEndTurnPreference';
import { BattleRadial, clientPointFromCanvas } from '../ui/battleRadial';
import { resolveCombatControlsSkin, watchCombatControls, type CombatSkin } from '../ui/combatControls';
import { lightHaptic, type RadialSliceId } from '../ui/radialGesture';
import { BoardRenderer, type BoardStyle } from './BoardRenderer';
import { battleLegend } from './skySignals';
import { bindBoardInput } from './BoardInput';
import { contentLoadPlan, loadContentAssets } from './contentLoading';
import { battleMusic } from './battleMusic';
import { audioEnabled, setAudioEnabled } from '../ui/audioPreferences';
import { BattleAudio } from './BattleAudio';
import type { ClassGuidanceRun } from '../ui/classGuidance';

export interface RunBattleHost {
  catalog: ContentCatalog; session: BattleSession; dialogs: BattleDialogs;
  guidance?: ClassGuidanceRun;
  sound: { enabled: boolean }; modalTransition: () => void;
  showOutcomeCutscenes?: boolean;
  rememberDefeat?: (battleLog: string) => void;
  ended: (exportBattleLog: () => void) => void; restart: () => void;
}
export const FIRST_BATTLE_MAP_ID = 'map:forest_ruins';
/** Keep keyboard focus inside the battle dock without scrolling down to Restart. */
function focusBattlePanel(): void {
  const scroll = document.querySelector<HTMLElement>('#battle-scroll');
  scroll?.focus({ preventScroll: true });
  if (document.activeElement !== scroll) document.querySelector<HTMLElement>('#fit-restart')?.focus({ preventScroll: true });
}
/** Alternate standalone (non-persistent) testing battle on another map, e.g. /qbert. */
export interface BattleVariant {
  readonly catalog: unknown;
  readonly mapId: MapId;
  readonly battlefield?: BattlefieldSource;
  readonly practice?: { readonly id: string; readonly initial: BattleState };
  readonly style?: BoardStyle & { readonly background?: string };
}
export class BattleScene extends Phaser.Scene {
  private restartAction: (()=>void) | null = null;
  private soundEnabled = false;
  private testingSeed = 1;
  constructor(private readonly status: (state: 'loading'|'ready'|'error') => void, private readonly error: (message:string)=>void, private readonly host?: RunBattleHost, private readonly variant?: BattleVariant) {super('battle'); this.soundEnabled=host?.sound.enabled??audioEnabled('sfx');}
  requestRestart(){this.restartAction?.();}
  create():void {
    this.status('loading');measurements.begin(performance.now());
    let catalog:ContentCatalog;
    // Hosts supply trusted progression/equipment projections of validated raw content.
    if(this.variant?.style?.background)this.cameras.main.setBackgroundColor(this.variant.style.background);
    try{catalog=this.host?.catalog??contentLoadPlan(this.variant?.catalog??battleCatalog);}catch(e){this.error(e instanceof Error?e.message:'Invalid battle content');return;}
    if(!this.host)catalog=standaloneBattleCatalog(catalog);
    loadContentAssets(this,catalog,()=>{try{this.prepareBattle(catalog);}catch(e){this.error(e instanceof Error?e.message:'Could not render battle');}},this.error);
  }
  private prepareBattle(catalog:ContentCatalog):void {
    if(this.host) {
      const host=this.host;
      this.restartAction=()=>{if(!host.dialogs.open)host.restart();};
      this.events.once(Phaser.Scenes.Events.SHUTDOWN,()=>{this.restartAction=null;host.modalTransition=()=>{};});
      this.begin(catalog,host.session,host.dialogs,fn=>{host.modalTransition=fn;});
      return;
    }
    let modalTransition=()=>{};
    const dialogs=new BattleDialogs(()=>modalTransition(),()=>this.requestRestart(),focusBattlePanel);
    const outcomeKey=crypto.randomUUID();
    const practice=this.variant?.practice;
    const session=practice ? new BattleSession(catalog,practice.initial,practice.initial.seed,undefined,true)
      : new BattleSession(catalog,this.variant?.mapId??FIRST_BATTLE_MAP_ID,this.testingSeed,()=>{
        if(session.state.outcome!=='ongoing')track('battle_outcome',{route:'battle',phase:'ended',outcome:session.state.outcome==='playerWin'?'victory':'defeat'},outcomeKey);
      });
    if(!practice)track('battle_started',{route:'battle',phase:session.phase});
    const tools=document.querySelector<HTMLElement>('#battle-persistence')!;
    const notice=testingProgress('battle');
    const menu=menuReturnLink();
    if(practice) {
      notice.textContent='Practice only. No rewards or scores. Reload starts over.';
      menu.textContent='Back to Bestiary';
      menu.href=bestiaryHref(practice.id,import.meta.env.BASE_URL);
    }
    tools.hidden=false;tools.replaceChildren(notice,menu);
    this.restartAction=()=>{
      if(dialogs.open)return;
      const restart = () => {
        if(!practice)this.testingSeed=(this.testingSeed+1)>>>0;
        this.status('loading');this.scene.restart();
      };
      if (this.variant || location.pathname.replace(/\/+$/, '') !== routeHref('menu',import.meta.env.BASE_URL).replace(/\/+$/, '') ||
        new URLSearchParams(location.search).get('game') !== 'battle' || session.phase === 'ended') {
        restart();
        return;
      }
      dialogs.showChoices('Start a new battle?', 'End this battle and start a fresh attempt.', [
        { id: 'battle-confirm-restart', label: 'Start new battle', harm: true, run: restart },
        { id: 'battle-cancel-restart', label: 'Cancel', run: () => {} },
      ], () => {});
    };
    this.events.once(Phaser.Scenes.Events.SHUTDOWN,()=>{this.restartAction=null;dialogs.dispose();tools.replaceChildren();});
    this.begin(catalog,session,dialogs,fn=>{modalTransition=fn;},()=>location.assign(menu.href));
  }
  private begin(catalog:ContentCatalog,session:BattleSession,dialogs:BattleDialogs,setModalTransition:(fn:()=>void)=>void,returnToMenu?:()=>void):void {
    const selection=new BattleSelection(session);
    const enteredOngoing = session.state.outcome === 'ongoing';
    const outcomePresentation = new AbortController();
    // undefined: not requested · null: downloading · false: unavailable · Blob: ready to play.
    let outcomeClip: Blob | false | null | undefined;
    let defeatLog: string | undefined;
    let live=true,ready=false,outcomeShown=false,initialFit=true,skin:CombatSkin=resolveCombatControlsSkin();
    let keepRadialDuringDialog=false;
    let movingPresentation=false,planInFlight=false,planInterrupted=false,springPlaybackActive=false;
    let presentationStart:Presentation['before']|null=null;
    let threatState: typeof session.state | null=null, threatIds: readonly number[]=[], threats: readonly Threat[] | null=null;
    let hovered:CellPosition|null=null;
    let region:BoardRegion={x:0,y:0,width:0,height:0};
    let animation:{done:Promise<void>;cancel:()=>void}|null=null;
    const game=document.querySelector<HTMLElement>('#game')!;
    const caption=document.querySelector<HTMLElement>('#battle-board-caption')!;
    let captionHeightBeforeHold:string|null=null;
    const restoreCaptionHeight=()=>{
      if(captionHeightBeforeHold===null)return;
      caption.style.height=captionHeightBeforeHold;
      captionHeightBeforeHold=null;
    };
    const canvas=this.game.canvas;canvas.tabIndex=0;canvas.setAttribute('aria-label','Battle board. Arrow keys navigate, Enter selects, Escape cancels.');
    let cursor:CellPosition=session.active.cell;
    const radialMode=()=>skin==='radial' && session.phase==='player' && !dialogs.open;
    const clientFrom= (point:Point)=>clientPointFromCanvas(canvas,point,{width:this.scale.width,height:this.scale.height});
    const cellOrigin=(cell:CellPosition, fallback?:Point)=>{
      const screen=board.screenPoint(cell);
      return screen ? clientFrom(screen) : fallback ?? {x:innerWidth/2,y:innerHeight/2};
    };
    const clearRadial=()=>{selection.clear();selection.selectedCell=null;};
    const clear=(preserveQueued=false)=>{board.resetPicking();selection.clear(preserveQueued);if(skin==='radial')selection.selectedCell=null;hovered=null;radial.hide();};
    const refresh=()=>{
      if(!live)return;
      if(ready && session.phase==='player')selection.applyTurnDefault();
      const action=selection.selectedAction, selected=selection.selectedCell, message=selection.message;
      const reach=session.phase==='player' && (!action || action==='move')?previewMovement(session.state,session.active.id,catalog):null;
      const reviewMove=selection.planning && selection.planMove ? selection.planMove : session.pending?.type==='move' ? session.pending : null;
      const preview=reviewMove?previewMove(session.state,reviewMove,catalog):null;
      board.setIdle(ready && session.phase==='player' && !dialogs.open && !document.hidden);
      const hover=!dialogs.open?hoverPreview(session,hovered ?? (session.pending?.type==='move'?session.pending.to:null)):null;
      if(selection.showDanger && session.phase==='player' && threatState!==session.state){
        const result=enemyThreats(session.state,catalog);threatIds=result.ok?result.targets:[];threats=result.ok?result.threats:null;threatState=session.state;
      }
      const danger=selection.showDanger && session.phase==='player'?session.state.units.filter(u=>threatIds.includes(u.id)).map(u=>u.cell):[];
      board.present(session.state,reach?.ok?reach.cells.map(c=>c.cell):[],selected,preview?.ok?preview.path:[],selection.overlays(),hover,danger);
      hud.render(action,selected,message,selection.showDanger && session.phase==='player',threats,selection.planning && !radial.open,selection.planning?selection.planMove:null,presentationStart);
      // Picking changes independently of the cached controls. Compose a fresh
      // caption so hover cannot accumulate hints or retain a cleared hint.
      const shownState=presentationStart??session.state;
      const spikes=spikeGrowthNotice(shownState,catalog);
      const fog=activeSolidFogCast(shownState,catalog);
      const fogSlots=fog ? solidFogSlotsRemaining(shownState,fog) : 0;
      const targeting = session.phase==='player' && !!action && action!=='move' && (!session.active.hasActed || action==='haste-strike');
      const legend = battleLegend(targeting) + terrainKey;
      const captionText=board.pickingHint+(spikes?`${spikes} · `:'')+legend
        +(selection.showDanger && session.phase==='player'?' · Triangle · threatened hero':'')
        +(activeIceStormCells(presentationStart??session.state,catalog).length?' · Ice crosses: entering costs double movement':'')
        +(fogSlots?` · Fog bands: double entry cost and sight blocked beyond adjacent tiles. Expires in ${fogSlots} caster initiative ${fogSlots===1?'slot':'slots'}`:'');
      if(caption.textContent!==captionText)caption.textContent=captionText;
      game.dataset.phase=session.phase;
      game.dataset.session=JSON.stringify({state:session.state,replay:session.replay,continuation:session.continuation,events:session.events,pending:session.pending,phase:session.phase});
      if(session.phase!=='player' || (dialogs.open && !keepRadialDuringDialog))radial.hide();
      if(radial.mode!=='hold')restoreCaptionHeight();
      const outcome = session.state.outcome;
      // Retire the track as soon as the outcome commits, before any result media.
      hud.music.select(ready && outcome === 'ongoing' && theme ? `themes/${theme}` : null, dialogs.open);
      const cutscene = outcome !== 'ongoing' && enteredOngoing && this.host?.showOutcomeCutscenes === true;
      // Download from the resolving command, usually during the final animation, and hold the
      // result until the clip is ready or has failed so the dialog never opens empty.
      if (cutscene && outcomeClip === undefined) {
        outcomeClip = null;
        void loadCutscene(battleCutscenes[outcome], outcomePresentation.signal).then(media => {
          outcomeClip = media ?? false;
          refresh();
        });
      }
      if (ready && !dialogs.open && session.phase === 'ended' && !outcomeShown && outcome !== 'ongoing'
        && (!cutscene || outcomeClip !== null)) {
        outcomeShown = true;
        const clip = battleCutscenes[outcome];
        const host = this.host;
        if (host) {
          const battleLog = defeatLog ?? serializeBattleLog(hud.logSnapshot(), __BUILD_INFO__, session.state.versions);
          const showResult = () => queueMicrotask(() => {
            if (live) host.ended(() => downloadSerializedBattleLog(battleLog));
          });
          if (cutscene && outcomeClip) playCutscene(dialogs, clip, outcomeClip, outcomePresentation.signal, showResult);
          else showResult();
        } else {
          dialogs.showChoices(clip.title, 'Battle complete. Restart for a fresh battle.', [
            { id: 'dialog-restart', label: 'Restart battle', run: () => this.requestRestart() },
            ...(returnToMenu ? [{ id: 'save-main-menu', label: this.variant?.practice ? 'Back to Bestiary' : 'Main menu', run: returnToMenu }] : []),
          ], () => {});
        }
      }
    };
    const openRadial=(cell:CellPosition, mode:'hold'|'tap', origin:Point)=>{
      session.clearPrepared();
      selection.selectedCell=cell;cursor=cell;
      const followUp=selection.planning && selection.planMove;
      if(!followUp){selection.selectedAction=null;selection.message='Choose an action and target';}
      const aimed=followUp ? 'attack' : selection.defaultSlice(cell);
      if(!followUp && aimed!=='inspect' && aimed!=='plan')selection.aimSlice(cell,aimed);
      radial.show(cell,{mode,origin});
    };
    const select=(cell:CellPosition|null)=>{
      if(!live || !ready || dialogs.open || session.phase!=='player')return;
      const inputMs=performance.now();
      const changed=selection.selectedCell?.x!==cell?.x || selection.selectedCell?.y!==cell?.y;
      if(cell)cursor=cell;
      if(skin==='radial' && cell){
        if(selection.followUp){
          session.clearPrepared();
          selection.selectedCell=cell;
          selection.selectedAction=selection.followUp;
          selection.applyCell(cell);
          refresh();
          if(selection.canConfirm())confirm();
          if(changed)measurements.interaction('selection',inputMs);
          return;
        }
        if(selection.planning && !selection.planMove){
          if(selection.choosePlanDestination(cell)){openRadial(cell,'tap',cellOrigin(cell));refresh();if(changed)measurements.interaction('selection',inputMs);return;}
          refresh();return;
        }
        openRadial(cell,'tap',cellOrigin(cell));
        refresh();
        if(changed)measurements.interaction('selection',inputMs);
        return;
      }
      selection.selectCell(cell);
      if(!cell)hovered=null;
      refresh();
      if(changed)measurements.interaction('selection',inputMs);
    };
    const terrainKey = catalog.maps[session.state.mapId].cells.some(cell => catalog.terrains[cell.terrainId].hazard)
      ? ' · Jagged edge · damaging terrain' : '';
    const source = session.battlefield ?? this.variant?.battlefield;
    const theme = battleMusic(session.state.mapId, source);
    const board=new BoardRenderer(this,catalog,session.state.mapId,select,this.host?undefined:this.variant?.style,source);
    const radial=new BattleRadial(selection,{
      preview:refresh,
      commit:(cell,slice,abilityId)=>commitSlice(cell,slice,abilityId),
      inspect:unitId=>{
        clearRadial();
        inspect(unitId);
      },
      plan:()=>{if(session.phase==='player' && !dialogs.open){selection.startPlan();refresh();}},
      cancel:()=>{clearRadial();refresh();},
    });
    const commitSlice=(cell:CellPosition,slice:RadialSliceId,abilityId?:AbilityId)=>{
      if(slice==='special' && abilityId){
        const result=selection.commitSpecial(cell,abilityId);
        refresh();
        if(result.commit)confirm();
        return;
      }
      const result=selection.aimSlice(cell,slice);
      refresh();
      if(result.commit)confirm();
    };
    const hover=(point:Point|null)=>{
      const cell=point && session.phase==='player' && !dialogs.open?board.cellAt(point):null;
      if(hovered?.x===cell?.x && hovered?.y===cell?.y)return;
      hovered=cell;refresh();
    };
    const removeInput=bindBoardInput(canvas,{
      select:(point:Point)=>{if(session.phase==='player')board.select(point);},
      cancel:()=>cancel(),
      resetPicking:()=>board.resetPicking(),
      hover,
      pan:(dx:number,dy:number)=>{const now=performance.now();if(board.pan(dx,dy))measurements.interaction('pan',now);},
      zoom:(factor:number,anchor:Point)=>{const now=performance.now();if(board.zoom(factor,anchor))measurements.interaction('zoom',now);},
      hold:(point:Point)=>{
        // Plan destination and follow-up picking use the same selection path on release.
        if(springPlaybackActive || !radialMode() || selection.planning)return false;
        const cell=board.cellAt(point);if(!cell)return false;
        // Aiming changes the legend; keep that text scrollable in its current
        // space so its own reflow cannot cancel the gesture through fit().
        captionHeightBeforeHold=caption.style.height;
        caption.style.height=getComputedStyle(caption).height;
        lightHaptic();
        openRadial(cell,'hold',clientFrom(point));
        refresh();
        return true;
      },
      aim:(point:Point)=>{if(radial.open)radial.aimAt(clientFrom(point));},
      release:(point:Point)=>{if(radial.open)radial.releaseAt(clientFrom(point));refresh();},
      dismiss:()=>{if(radial.open){radial.hide();clearRadial();refresh();}},
    },()=>({width:this.scale.width,height:this.scale.height}),point=>ready && !initialFit && !dialogs.open
      && point.x>=region.x && point.x<region.x+region.width && point.y>=region.y && point.y<region.y+region.height,
    {reducedMotion:()=>matchMedia('(prefers-reduced-motion: reduce)').matches});
    const present=async(step:Presentation|null,followPlan=false,springAttack=false)=>{
      if(!step){refresh();return;}
      presentationStart=step.events.some(event=>event.type==='dimensionDoorLanded') ? step.after : step.before;
      if(followPlan){planInFlight=true;planInterrupted=false;}
      clear(followPlan);selection.selectedCell=null;removeInput.reset();hud.append(step.before, step.events);audio.present(step.token,step.events);
      const frames=springAttack && !matchMedia('(prefers-reduced-motion: reduce)').matches ? springAttackFrames(step) : [];
      springPlaybackActive=frames.length>0;
      // Capture the accepted result before the final animation and the asynchronous save.
      if (step.after.outcome === 'playerLoss' && this.host?.rememberDefeat) {
        defeatLog = serializeBattleLog(hud.logSnapshot(), __BUILD_INFO__, step.after.versions);
        this.host.rememberDefeat(defeatLog);
      }
      refresh();
      // Keep a single presentation token/input lock across the three view frames.
      // For reduced motion or skipped frames, refresh shows the accepted final snapshot.
      animation=frames.length ? playSpringAttack(frames,frame=>{
        presentationStart=frame.before;
        return board.animate(frame.before,frame.after,frame.events);
      },()=>live && !document.hidden) : springAttack ? {done:Promise.resolve(),cancel:()=>{}} :
        board.animate(step.before,step.after,step.events);
      const moving=step.events.some(event=>event.type==='moved' || event.type==='pushed');movingPresentation=moving;
      if(moving)measurements.workload('move',performance.now());
      // Suspension may finish presentation early, but never resolve the command again.
      await animation.done;if(!live)return;animation=null;springPlaybackActive=false;
      if(moving)measurements.workload('move',performance.now(),0);movingPresentation=false;
      presentationStart=null;
      session.finishPresentation(step.token);cursor=session.active.cell;
      if(followPlan){
        planInFlight=false;
        if(planInterrupted || document.hidden || dialogs.open){session.cancel();selection.message='Planned ability cancelled after interruption';}
        else {const next=session.confirmPlannedAbility();if(next){await present(next);return;}}
      }
      refresh();
      if(initialFit && session.phase==='player'){initialFit=false;fit();board.resetView();measurements.controlsUsable(performance.now());}
      pump();
    };
    const pump=()=>{
      if(!live || !ready || document.hidden || dialogs.open)return;
      if(session.phase==='enemy')void present(session.nextEnemy());
      // Submit the same command as Wait / End turn, so saves and replays cannot tell them apart.
      else if(readAutoEndTurnPreference() && turnSpent(session) && session.prepare({type:'endTurn',unitId:session.active.id}).ok)
        void present(session.confirm());
    };
    setModalTransition(()=>{removeInput.reset();if(radial.open && !keepRadialDuringDialog){clearRadial();radial.hide();}queueMicrotask(()=>{if(live){refresh();pump();}});});
    const confirm=()=>{
      if(session.phase!=='player' || (!session.pending && !session.pendingPlan) || dialogs.open)return;
      const focused=document.activeElement===hud.root.querySelector('#battle-review');
      const reviewed=session.state,intent=session.pending,plan=session.pendingPlan;
      const accept=()=>{
        if(!live || document.hidden || dialogs.open || session.phase!=='player' || session.state!==reviewed || session.pending!==intent || session.pendingPlan!==plan)return;
        const compound=Boolean(plan);
        void present(compound?session.confirmPlan():session.confirm(),compound);
        if(focused)focusBattlePanel();
      };
      const command=plan?.ability??intent;
      if(command?.type==='useAbility' && command.hasteStrike){
        const roll=session.preview(command);
        if(!roll.ok || !('bonus' in roll))return;
        const target=reviewed.units.find(unit=>unit.id===roll.targetId)!;
        const name=unitFeedback(session,target).name;
        const cancelTrade=()=>{
          if(skin==='radial'){clearRadial();refresh();return;}
          selection.selectCell(null);refresh();
        };
        dialogs.showChoices('Give up movement for a Haste strike?',
          `One basic attack against ${name} #${target.id}. If you confirm, this unit cannot move this turn, even if the strike misses.
${selection.message}`,[
            {id:'battle-haste-cancel',label:'Keep movement',run:cancelTrade},
            {id:'battle-haste-confirm',label:'Give up movement and strike',run:accept},
          ],cancelTrade,{returnFocus:()=>skin==='rail'?hud.target:canvas});
        return;
      }
      const crossing=command?spikeCrossingWarning(session,command):'';
      const hazard=command?terrainHazardWarning(session,command):'';
      const warning=[crossing,hazard].filter(Boolean).join(' ');
      // Radial gestures otherwise commit immediately. Ground actions with a footprint
      // or turn-ending effect require review even on empty ground.
      const door=command?.type==='useAbility' && command.abilityId===DIMENSION_DOOR.id && scopedDimensionDoorProfile(catalog);
      const area=command?.type==='useAbility' && (
        door ? 'Dimension Door' :
        command.abilityId===CONE_OF_COLD.id && scopedConeOfColdProfile(catalog) ? 'Cone of Cold' :
        command.abilityId===FIREBALL.id && scopedFireballProfile(catalog) ? 'Fireball' :
        command.abilityId===ICE_STORM.id && scopedIceStormProfile(catalog) ? 'Ice Storm' :
        command.abilityId===SOLID_FOG.id && scopedSolidFogProfile(catalog) ? 'Solid Fog' : null);
      const friendly=command && friendlyFire(session,command);
      if(warning || friendly || area){
        const railTarget=skin==='rail'?hud.target:null;
        const cancelFriendlyAction=()=>{
          if(!railTarget){cancel();return;}
          selection.selectCell(null);
          refresh();
        };
        dialogs.showChoices(crossing && !hazard ? 'Cross Spike Growth?' : warning ? 'Cross hazardous terrain?' : friendly ? 'Friendly fire?' : `Cast ${area}?`,warning || selection.message,[
          {id:'battle-friendly-cancel',label:'Cancel',run:cancelFriendlyAction},
          {id:'battle-friendly-confirm',label:warning?'Confirm hazardous move':area?`Cast ${area}`:'Confirm friendly action',run:accept},
        ],cancelFriendlyAction,railTarget?{returnFocus:()=>railTarget}:door?{returnFocus:()=>canvas}:{});
      }else accept();
    };
    const cancel=()=>{if(dialogs.open || session.phase!=='player')return;clear();refresh();hud.focusAction();};
    const applySkin=()=>{skin=resolveCombatControlsSkin();hud.applySkin(skin);if(skin!=='radial')radial.hide();refresh();};
    // Keep an aimed desktop Radial action available after a read-only HUD dialog.
    const releaseRadial=()=>{keepRadialDuringDialog=false;};
    const readOnlyTool=(invoker:HTMLElement)=>{
      keepRadialDuringDialog=hud.desktopLayout && radial.mode==='tap';
      invoker.focus({preventScroll:true});
      return {returnFocus:()=>invoker.closest('#battle-overflow:not([open])')
        ? hud.root.querySelector<HTMLElement>('#battle-overflow > summary') : invoker};
    };
    const inspect=(id?:number, invoker?:HTMLElement)=>{
      const inspectedId=id ?? presentationStart?.initiative[presentationStart.activeIndex] ?? session.active.id;
      const unit=session.state.units.find(u=>u.id===inspectedId);if(!unit)return;
      const {def,name,armorClass,accuracy,status,support}=unitFeedback(session,unit);
      dialogs.showChoices(`Inspection only — ${name} #${unit.id}`,
        `HP ${unit.hp}/${def.stats.maxHp} · ${status}${session.progression.find(h => h.heroId === unit.defId) ? ` · ${progressionLabel(session.progression.find(h => h.heroId === unit.defId)!)}` : ''}\nAC ${armorClass} · Accuracy ${accuracy>=0?'+':''}${accuracy} · Power ${def.stats.power}\nMovement allowance ${def.stats.move} · Jump ${def.stats.jump} · Dexterity ${def.stats.dexterity} · Will ${def.stats.will}${support?`\n${support}`:''}\nInspection never changes the turn.`,[
          ...session.state.units.map(u=>({id:`inspect-unit-${u.id}`,label:`Inspect ${unitFeedback(session,u).name} #${u.id}`,run:()=>inspect(u.id),keepOpen:true})),
          {id:'inspection-close',label:'Close inspection',run:releaseRadial},
        ],releaseRadial,invoker ? readOnlyTool(invoker) : undefined);
    };
    const hud=new BattleHud(session,{
      action:a=>{board.resetPicking();hovered=null;selection.setAction(a);refresh();},
      plan:()=>{if(session.phase==='player' && !dialogs.open){board.resetPicking();hovered=null;selection.startPlan();refresh();}},
      undo:()=>{if(session.phase==='player' && !dialogs.open)void present(session.undoMove());},
      springAttack:invoker=>{
        if(!live || !ready || dialogs.open || document.hidden || session.phase!=='player')return;
        showSpringAttackReview(session,dialogs,invoker,id=>`${unitFeedback(session,session.state.units.find(unit=>unit.id===id)!).name} #${id}`,
          command=>{if(live && !document.hidden && session.prepare(command).ok)void present(session.confirm(),false,true);});
      },
      draught:()=>{
        if(!live || !ready || dialogs.open || session.phase!=='player')return;
        const reviewed = session.state;
        const command = {type:'drinkDraught',unitId:session.active.id} as const;
        const preview = previewDraught(reviewed, command, catalog);
        if(!preview.ok)return;
        const name = unitFeedback(session, session.active).name;
        dialogs.showChoices('Drink Healing Draught?',
          `${name} will heal ${preview.healing} HP to ${preview.hp} HP. Uses one action and one draught. ${preview.remaining - 1} left after use.`, [
            {id:'battle-draught-cancel',label:'Cancel',run:()=>{}},
            {id:'battle-draught-confirm',label:'Drink',run:()=>{
              if(live && !document.hidden && session.state===reviewed && session.prepare(command).ok)void present(session.confirm());
            }},
          ],()=>{});
      },
      danger:()=>{if(session.phase==='player' && !dialogs.open){selection.toggleDanger();refresh();}},
      target:cell=>{board.resetPicking();hovered=null;select(cell);},confirm,cancel,inspect:invoker=>inspect(undefined,invoker),inspectTarget:inspect,
      log:(snapshot,invoker)=>{
        const versions = session.state.versions;
        dialogs.showChoices('Battle log',createBattleLogContent(snapshot.entries),[
          {id:'log-export',label:'Export combat log',keepOpen:true,run:()=>downloadBattleLog(snapshot,__BUILD_INFO__,versions)},
          {id:'log-close',label:'Hide',run:releaseRadial},
        ],releaseRadial,readOnlyTool(invoker));
      },
      wait:()=>{
        if(!live || !ready || document.hidden || dialogs.open || session.phase!=='player')return;
        const reviewed=session.state;
        const {id}=session.active;
        const accept=()=>{
          releaseRadial();
          if(live && !document.hidden && session.state===reviewed && session.prepare({type:'endTurn',unitId:id}).ok)
            void present(session.confirm());
        };
        const prompt=waitPrompt(session);
        if(prompt===null){accept();return;}
        keepRadialDuringDialog=radial.mode==='tap';
        dialogs.showChoices('End Turn?',prompt, [
          {id:'battle-end-turn-cancel',label:'Cancel',run:releaseRadial},
          {id:'battle-end-turn-confirm',label:'End Turn',run:accept},
        ],releaseRadial);
      },
      sound:()=>{
        this.soundEnabled=!this.soundEnabled;
        if(this.host)this.host.sound.enabled=this.soundEnabled;
        setAudioEnabled('sfx',this.soundEnabled);
        audio.setEnabled(this.soundEnabled);
      },
      retrySound:()=>audio.unlock(),
    },this.host?.guidance);
    const weather = board.landscape?.weather;
    if (weather) hud.root.querySelector('#battle-overflow')!.append(weather.button);
    const audio=new BattleAudio(this,catalog,this.soundEnabled,snapshot=>hud.renderSound(snapshot));
    setBattleAudioDiagnostics(()=>audio.snapshot());
    applySkin();
    const stopSkinWatch=watchCombatControls(applySkin);
    const key=(event:KeyboardEvent)=>{
      if(!live || !ready || dialogs.open || session.phase!=='player')return;
      if(radial.open)return;
      if(['Enter',' '].includes(event.key)){event.preventDefault();board.resetPicking();hovered=null;select(cursor);return;}
      const delta:Record<string,[number,number]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
      if(!delta[event.key])return;event.preventDefault();const [dx,dy]=delta[event.key],map=catalog.maps[session.state.mapId];
      board.resetPicking();cursor={x:Math.max(0,Math.min(map.width-1,cursor.x+dx)),y:Math.max(0,Math.min(map.height-1,cursor.y+dy))};hovered=cursor;
      if(skin==='radial'){refresh();return;}
      select(cursor);
    };
    canvas.addEventListener('keydown',key);
    const shortcut=(event:KeyboardEvent)=>{
      if(!live || !ready || document.hidden || dialogs.open || document.querySelector('dialog[open]') || event.defaultPrevented)return;
      if(hud.handleSecondaryKey(event) || session.phase!=='player')return;
      if(event.key==='Escape'){if(!event.repeat)cancel();event.preventDefault();return;}
      if(event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)return;
      if(event.composedPath().some(target=>target instanceof HTMLElement &&
        (target.isContentEditable || target.matches('input, textarea, select, [role="textbox"]'))))return;
      const key=event.key.toLowerCase();
      if(skin==='rail' || key===BATTLE_KEYS.wait){if(hud.shortcut(key))event.preventDefault();return;}
      if(key===BATTLE_KEYS.confirm){if(radial.confirmShortcut())event.preventDefault();return;}
      const cell=cursor;
      const specials=key===BATTLE_KEYS.ability?selectableSpecials(session,cell,selection.planMove):[];
      const ability=key===BATTLE_KEYS.ability?(specials.find(a=>a.id===selection.lastUsedSpecial())??specials[0])?.id
        :/^[1-9]$/.test(key)?hud.ability.options[Number(key)-1]?.value:undefined;
      const slice=key===BATTLE_KEYS.move?'move':key===BATTLE_KEYS.basic?'attack':ability || key===BATTLE_KEYS.hasteStrike && selection.usesHasteStrikeSlice()?'special':null;
      if(slice && radial.focusShortcut(cell,slice,cellOrigin(cell),ability as AbilityId|undefined)){
        if(ability)hud.ability.value=ability;
        board.resetPicking();hovered=null;refresh();event.preventDefault();
      }
    };
    document.addEventListener('keydown',shortcut);
    const visibility=()=>{if(document.hidden){if(movingPresentation){if(planInFlight)planInterrupted=true;session.cancel();}measurements.frame(performance.now(),false);animation?.cancel();removeInput.reset();if(radial.open){clearRadial();radial.hide();}refresh();}else {refresh();pump();}};
    document.addEventListener('visibilitychange',visibility);
    const drawable=document.querySelector<HTMLElement>('#battle-board-region')!;
    let viewport={width:this.scale.width,height:this.scale.height};
    const fit=()=>{
      if(this.scale.width!==innerWidth || this.scale.height!==innerHeight)return;
      const viewportChanged=viewport.width!==this.scale.width || viewport.height!==this.scale.height;
      viewport={width:this.scale.width,height:this.scale.height};
      if(viewportChanged && radial.open){
        removeInput.reset(true);
        // A held radial is dismissed by reset; a tap-open radial has no captured pointer.
        if(radial.open){clearRadial();radial.hide();refresh();}
      }
      const r=drawable.getBoundingClientRect(),c=canvas.getBoundingClientRect();
      const next={x:(r.left-c.left)*this.scale.width/c.width,y:(r.top-c.top)*this.scale.height/c.height,
        width:r.width*this.scale.width/c.width,height:r.height*this.scale.height/c.height};
      // A caption/layout reflow cancels held gestures, but may keep the same
      // camera and hit candidates. Do not let our overlap hint reset itself.
      const regionChanged=next.x!==region.x||next.y!==region.y||next.width!==region.width||next.height!==region.height;
      if(regionChanged)removeInput.reset(true);
      region=next;
      canvas.style.clipPath=`inset(${r.top-c.top}px ${c.right-r.right}px ${c.bottom-r.bottom}px ${r.left-c.left}px)`;
      board.fit(this.scale.width,this.scale.height,region);
      if(regionChanged && radial.mode==='tap')radial.reposition();
    };
    const observer=new ResizeObserver(fit);
    // Wrapping a terrain warning can shift the board without changing its minimum height.
    observer.observe(caption);
    observer.observe(drawable);
    observer.observe(document.querySelector('#battle-shell')!);
    this.scale.on(Phaser.Scale.Events.RESIZE,fit);
    refresh();fit();
    const onReady=()=>{if(!live)return;measurements.sceneReady(performance.now());ready=true;this.status('ready');refresh();if(session.phase==='player'){initialFit=false;fit();board.resetView();measurements.controlsUsable(performance.now());}pump();};
    this.game.events.once(Phaser.Core.Events.POST_RENDER,onReady);
    const onRender=()=>{
      if(!live || !ready)return;
      const now=performance.now(),visible=document.visibilityState==='visible' && !document.hidden;
      if(movingPresentation)measurements.workload('move',now);
      measurements.frame(now,visible,session.phase==='player');
      measurements.rendered(now,visible);
    };
    this.game.events.on(Phaser.Core.Events.POST_RENDER,onRender);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN,()=>{
      restoreCaptionHeight();
      live=false;
      outcomePresentation.abort();
      ready=false;this.game.events.off(Phaser.Core.Events.POST_RENDER,onRender);audio.destroy();setBattleAudioDiagnostics(null);session.dispose();animation?.cancel();radial.dispose();hud.dispose();removeInput();stopSkinWatch();observer.disconnect();
      canvas.removeEventListener('keydown',key);canvas.removeAttribute('tabindex');canvas.removeAttribute('aria-label');
      document.removeEventListener('keydown',shortcut);canvas.style.clipPath='';
      document.removeEventListener('visibilitychange',visibility);this.scale.off(Phaser.Scale.Events.RESIZE,fit);this.game.events.off(Phaser.Core.Events.POST_RENDER,onReady);
      delete game.dataset.battleReport;delete game.dataset.session;delete game.dataset.phase;
      delete document.body.dataset.combatSkin;document.body.classList.remove('battle-skin-radial','battle-skin-rail');
    });
  }
}
