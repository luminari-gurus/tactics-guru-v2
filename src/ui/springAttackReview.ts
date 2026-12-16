import type { BattleSession } from '../app/BattleSession';
import type { CellPosition } from '../content/types';
import { previewAttack } from '../domain/combat';
import { previewMovement, previewMovePosition } from '../domain/grid';
import { planSpringAttack, springAttackLegHazard } from '../domain/springAttack';
import { ownsSpringAttackCatalog } from '../domain/springAttackScope';
import type { Command } from '../domain/types';
import type { BattleDialogs } from './dialogs';

type SpringCommand=Extract<Command,{type:'springAttack'}>;
const coordinates=(cell:CellPosition)=>`(${cell.x}, ${cell.y})`;
const key=(cell:CellPosition)=>`${cell.x},${cell.y}`;

export function springAttackAvailability(session:BattleSession) {
  if (!ownsSpringAttackCatalog(session.catalog) || session.active.side!=='player' || session.active.defId!=='fighter') return null;
  const actor=session.active;
  if (actor.springAttackUsed) return 'Used this encounter';
  if (session.phase!=='player') return 'Wait for your turn';
  if (actor.hasActed || actor.hasMoved) return 'Requires unused action and movement';
  const reach=previewMovement(session.state,actor.id,session.catalog);
  return !reach.ok || !reach.cells.some(cell=>cell.cost>0) ? 'No legal approach' : '';
}

/** Only previews the exact current snapshot; option generation never prepares a command. */
export function springAttackReviewOptions(session:BattleSession,approach?:CellPosition,targetId?:number) {
  if (springAttackAvailability(session)!=='') return null;
  const {catalog,state,active}=session, unitId=active.id, map=catalog.maps[state.mapId];
  const reach=previewMovement(state,unitId,catalog);
  if (!reach.ok) return null;
  const approaches=reach.cells.flatMap(({cell,cost})=>{
    if (!cost) return [];
    const inbound=previewMovePosition(state,{type:'move',unitId,to:cell},catalog);
    return inbound.ok && !springAttackLegHazard(inbound.preview,map,catalog) ? [{cell,cost}] : [];
  });
  const inbound=approach && previewMovePosition(state,{type:'move',unitId,to:approach},catalog);
  if (!approach || !inbound?.ok || springAttackLegHazard(inbound.preview,map,catalog)) return {approaches,targets:[],retreats:[]};
  const approached={...inbound.projectedState,commandCount:state.commandCount};
  const targets=state.units.filter(unit=>unit.side==='enemy' && unit.hp>0 &&
    previewAttack(approached,{type:'useAbility',abilityId:'ability:basic_attack',unitId,target:{unitId:unit.id}},catalog).ok);
  const origin={...approached,units:approached.units.map(unit=>unit.id===unitId?{...unit,hasMoved:false}:unit)};
  const out=targetId!==undefined && targets.some(unit=>unit.id===targetId) ? previewMovement(origin,unitId,catalog) : null;
  const retreats=out && out.ok && targetId!==undefined ? out.cells.flatMap(({cell,cost})=>{
    if (!cost) return [];
    const command={type:'springAttack',unitId,approach,targetId,retreat:cell} as const;
    const plan=planSpringAttack(state,command,catalog,false);
    return plan.ok ? [{cell,command,plan}] : [];
  }) : [];
  return {approaches,targets,retreats};
}

/** Native select controls keep all three steps accessible in either control skin. */
export function showSpringAttackReview(session:BattleSession,dialogs:BattleDialogs,invoker:HTMLElement,
  name:(unitId:number)=>string,confirm:(command:SpringCommand)=>void) {
  const initial=springAttackReviewOptions(session);
  if (!initial) return;
  const content=document.createElement('div'), description=document.createElement('p');
  description.textContent='Move in, make one basic sword attack, then retreat. Uses movement and action even on a miss. Once per encounter.';
  content.append(description);
  function field(id:string,text:string) {
    const label=document.createElement('label'), select=document.createElement('select');
    select.id=id; label.htmlFor=id; label.textContent=text; content.append(label,select);
    return select;
  }
  const approach=field('spring-attack-approach','1. Approach tile');
  const target=field('spring-attack-target','2. Target to strike');
  const retreat=field('spring-attack-retreat','3. Retreat tile');
  const details=document.createElement('p');
  details.setAttribute('aria-live','polite');content.append(details);
  const options=(select:HTMLSelectElement,placeholder:string,rows:readonly {value:string;label:string}[])=>{
    select.replaceChildren(...[{value:'',label:placeholder},...rows].map(row=>{
      const option=document.createElement('option'); option.textContent=row.label; option.value=row.value; return option;
    }));
    select.value=''; select.disabled=rows.length===0;
  };
  options(approach,'Choose approach',initial.approaches.map(p=>({value:key(p.cell),label:`${coordinates(p.cell)} · cost ${p.cost}`})));
  let chosen:ReturnType<typeof springAttackReviewOptions>=initial, command:SpringCommand|null=null;
  function sync(retainTarget:boolean) {
    const entry=initial!.approaches.find(point=>key(point.cell)===approach.value)?.cell;
    const selectedTarget=retainTarget ? Number(target.value) : undefined;
    chosen=springAttackReviewOptions(session,entry,selectedTarget);
    if (!retainTarget) options(target,'Choose target',(chosen?.targets??[]).map(unit=>({value:String(unit.id),label:name(unit.id)})));
    options(retreat,'Choose retreat',(chosen?.retreats??[]).map(row=>({value:key(row.cell),label:`${coordinates(row.cell)} · total cost ${row.plan.cost}`})));
    finish();
  }
  function finish() {
    const row=chosen?.retreats.find(entry=>key(entry.cell)===retreat.value);
    command=row?.command??null;
    const accept=dialogs.element.querySelector<HTMLButtonElement>('#spring-attack-confirm')!;
    accept.disabled=!command;
    const path=(cells:readonly CellPosition[])=>cells.map(coordinates).join(' → ');
    details.textContent=row? `Approach: ${path(row.plan.approach.path)}. Strike: ${name(row.command.targetId)}. Retreat: ${path(row.plan.retreat.path)}. Ends at ${coordinates(row.cell)}. Movement cost ${row.plan.cost} of ${row.plan.moveBudget}.` :
      !approach.value?(initial!.approaches.length?'Choose an approach.':'No safe approach. Use an ordinary action.'):!target.value ? chosen?.targets.length?'Choose a target.':'No legal sword target from that approach.' :
        chosen?.retreats.length?'Choose a retreat.':'No legal retreat. Change the approach, or use a normal attack.';
  }
  const reviewed=session.state;
  dialogs.showChoices('Spring Attack',content,[
    {id:'spring-attack-cancel',label:'Cancel',run:()=>{}},
    {id:'spring-attack-confirm',label:'Confirm Spring Attack',run:()=>{
      if (command && session.state===reviewed && springAttackAvailability(session)==='') confirm(command);
    }},
  ],()=>{}, {returnFocus:()=>invoker,focusCycle:buttons=>[...[approach,target,retreat].filter(select=>!select.disabled),...buttons]});
  approach.addEventListener('change',()=>sync(false));target.addEventListener('change',()=>sync(true));retreat.addEventListener('change',finish);
  sync(false);
  if (!approach.disabled) approach.focus();
}
