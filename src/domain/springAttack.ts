import type { CellPosition, ContentCatalog } from '../content/types';
import { readBattleState } from './battle';
import { previewAttack } from './combat';
import { movementAllowance, previewMovePosition } from './grid';

export type SpringAttackIntent={
  readonly unitId:number;
  readonly approach:CellPosition;
  readonly targetId:number;
  readonly retreat:CellPosition;
};

/**
 * Pure plan only: the eventual scoped caller must check the chosen feat and
 * supply its actual encounter-use marker. No new accepted command or budget
 * changes occur here.
 */
export function planSpringAttack(state:unknown,intent:SpringAttackIntent,catalog:ContentCatalog,used:boolean) {
  const checked=readBattleState(state,catalog);
  if (!checked.ok) return checked;
  const snapshot=checked.state;
  const {unitId,approach,targetId,retreat}=intent;
  const actor=snapshot.units.find(unit=>unit.id===unitId);
  if (!actor || actor.side!=='player' || actor.defId!=='fighter') return {ok:false,reason:'abilityNotOwned'} as const;
  if (actor.hasActed) return {ok:false,reason:'alreadyActed'} as const;
  if (used) return {ok:false,reason:'useExhausted'} as const;
  const basic=catalog.abilities['ability:basic_attack'];
  if (!basic || basic.id!=='ability:basic_attack' || basic.kind!=='attack' || basic.rangeMin!==1 || basic.rangeMax!==1)
    return {ok:false,reason:'unknownAbility'} as const;

  const inbound=previewMovePosition(snapshot,{type:'move',unitId,to:approach},catalog);
  if (!inbound.ok) return inbound;
  if (inbound.preview.spikeCells) return {ok:false,reason:'springAttackHazard',leg:'approach'} as const;

  // Planning one compound action must not consume a command slot for each
  // projected leg. The strike still sees movement as already committed.
  const approached={...inbound.projectedState,commandCount:snapshot.commandCount};
  const strike=previewAttack(approached,{type:'useAbility',unitId,abilityId:basic.id,target:{unitId:targetId}},catalog);
  if (!strike.ok) return strike;

  // Keep the target and everyone else in place. The player must be able to
  // retreat even on a miss, without relying on a kill to open a destination.
  const retreatOrigin={...approached,units:approached.units.map(unit=>unit.id===unitId?{...unit,hasMoved:false}:unit)};
  const outbound=previewMovePosition(retreatOrigin,{type:'move',unitId,to:retreat},catalog);
  if (!outbound.ok) return outbound;
  if (outbound.preview.spikeCells) return {ok:false,reason:'springAttackHazard',leg:'retreat'} as const;

  const {moveBudget}=movementAllowance(actor,catalog);
  const cost=inbound.preview.cost+outbound.preview.cost;
  if (cost>moveBudget) return {ok:false,reason:'springAttackBudget',cost,moveBudget} as const;
  return {ok:true,approach:inbound.preview,strike,retreat:outbound.preview,cost,moveBudget} as const;
}
