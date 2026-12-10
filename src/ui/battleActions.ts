import type { Ability, AbilityId, CellPosition } from '../content/types';
import type { BattleSession } from '../app/BattleSession';
import { previewEntangle } from '../domain/combat';
import { ENTANGLE, isEntangleVegetation, scopedEntangleProfile } from '../domain/entangle';
import { manhattanDistance } from '../domain/targeting';
import { previewTacticalPlan } from '../domain/tacticalPlan';
import type { Command } from '../domain/types';

export type Action = 'move' | 'basic' | AbilityId;
export const BATTLE_KEYS = { move: 'm', basic: 'a', ability: 's', wait: 'w', confirm: 'c', cancel: 'Escape' } as const;
export function ownedAbilities(session: BattleSession, owner = session.active.defId) {
  return Object.values(session.catalog.abilities).filter(a=>a.id!=='ability:basic_attack' && a.owners.includes(owner))
    .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
}
export function actionCommand(session: BattleSession, action: Action, cell: CellPosition): Command | null {
  const actor=session.active;
  if(action==='move')return {type:'move',unitId:actor.id,to:cell};
  const abilityId=action==='basic'?'ability:basic_attack':action;
  const ability=session.catalog.abilities[abilityId];
  if(!ability?.owners.includes(actor.defId))return null;
  if(ability.kind==='entangle')return {type:'useAbility',unitId:actor.id,abilityId,target:{cell}};
  const target=session.state.units.find(u=>u.hp>0 && u.cell.x===cell.x && u.cell.y===cell.y);
  return target?{type:'useAbility',unitId:actor.id,abilityId,target:{unitId:target.id}}:null;
}
export function isUiSelfTarget(kind: Ability['kind']|undefined): boolean {
  return kind==='secondWind' || kind==='falseLife';
}
export function actionTargets(session: BattleSession, action: Action) {
  const ability=session.catalog.abilities[action==='basic'?'ability:basic_attack':action as AbilityId];
  return session.state.units.filter(u=>u.hp>0 && (isUiSelfTarget(ability?.kind)?u.id===session.active.id:ability?.kind==='magicMissile' || u.side!==session.active.side));
}
/** Only an issued ground spell takes this path; other action targets stay unit-based. */
export function entangleCenters(session:BattleSession,action:Action,origin=session.active.cell): CellPosition[] | null {
  if (action!==ENTANGLE.id || !scopedEntangleProfile(session.catalog)) return null;
  return session.catalog.maps[session.state.mapId].cells.filter(tile=>{
    const distance=manhattanDistance(origin,tile);
    return distance>=ENTANGLE.rangeMin && distance<=ENTANGLE.rangeMax && isEntangleVegetation(tile.terrainId);
  }).map(({x,y})=>({x,y}));
}

export function previewEntangleArea(session:BattleSession,command:Extract<Command,{type:'useAbility'}>,
  move:Extract<Command,{type:'move'}> | null = null) {
  if (move) {
    const planned=previewTacticalPlan(session.state,move,command,session.catalog);
    return planned.ok && 'kind' in planned.preview && planned.preview.kind==='entangle' ? planned.preview : null;
  }
  const preview=previewEntangle(session.state,command,session.catalog);
  return preview.ok ? preview : null;
}

export function friendlyFire(session: BattleSession, command: Command,
  move: Extract<Command,{type:'move'}> | null = session.pendingPlan?.move ?? null): string {
  if(command.type!=='useAbility')return '';
  const kind=session.catalog.abilities[command.abilityId]?.kind;
  if(isUiSelfTarget(kind))return '';
  if(kind==='entangle')
    return previewEntangleArea(session,command,move)?.targets.some(target=>target.side===session.active.side)
      ? 'Friendly fire: Entangle also affects allies or the caster. ' : '';
  const ids='unitId' in command.target?[command.target.unitId]:'missileTargets' in command.target?command.target.missileTargets:[];
  const allies=session.state.units.filter(u=>ids.includes(u.id) && u.side===session.active.side);
  return allies.length?`Friendly fire: this damages ${allies.map(u=>`${u.defId} #${u.id}`).join(', ')}. `:'';
}
