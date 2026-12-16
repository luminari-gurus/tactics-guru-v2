import { closeStrikeWindow, hasteInEffect, removeHasteBonus } from './haste';
import type { ContentCatalog } from '../content/types';
import { absorbDamage, appendDamage, releaseTerminalScopedEffects } from './battleDamage';
import { RULE_BOUNDS } from './constants';
import { clearDefeatedControlEffects, clearDefeatedDefenses, clearDefeatedTaunts, expireBerserkerEffects, guardedEffect, removeDefenses, removeMovementBlock, removeTaunt, removeWeakened } from './effects';
import { removeEntangled } from './entangle';
import { removeProne } from './trippingStrike';
import { endOfTurnHazard } from './terrainHazards';
import type { BattleEvent, BattleState, CommandResult } from './types';
import { activeSolidFogCast, solidFogActive, solidFogCells } from './solidFog';
import { activeIceStormCast, iceStormActive, iceStormCells } from './iceStorm';
import { onMageShieldTurn } from './mageShield';
import { clearSpikeSlow, spikeGrowthActive, spikeGrowthCells } from './spikeGrowth';

/** Internal transition from a checked ongoing board or an atomic lethal move.
 * The caller supplies the accepted command's count; defeat is not another command.
 * End-of-turn terrain hazards burn the outgoing unit before the handoff. */
export function advanceBattleTurn(snapshot:BattleState,outgoingUnitId:number,commandCount:number,catalog:ContentCatalog):CommandResult {
  const outgoing=snapshot.units.find(u=>u.id===outgoingUnitId)!;
  const hazard=endOfTurnHazard(outgoing,catalog.maps[snapshot.mapId],catalog);
  if (!hazard) return transition(snapshot,outgoingUnitId,commandCount,catalog,[]);
  const packet=absorbDamage(outgoing,hazard.damage);
  const burned={...outgoing,...packet.health};
  const events:BattleEvent[]=[{type:'terrainHazardTriggered',unitId:burned.id,cell:hazard.cell,trigger:hazard.trigger,damage:hazard.damage}];
  appendDamage(events,{targetId:burned.id},packet);
  const burnedState={...snapshot,units:snapshot.units.map(u=>u.id===burned.id?burned:u)};
  if (burned.hp>0) return transition(burnedState,outgoingUnitId,commandCount,catalog,events);
  // End-of-turn defeat settles like any other defeat: clear references, decide
  // the outcome, and end the battle or hand off with the burned unit dead.
  let units=burnedState.units.map(u=>u.id===burned.id?clearDefeatedDefenses(burned):u);
  units=clearDefeatedControlEffects(clearDefeatedTaunts(units,events),events);
  const outcome:BattleState['outcome']=!units.some(unit=>unit.side==='player' && unit.hp>0)?'playerLoss':
    !units.some(unit=>unit.side==='enemy' && unit.hp>0)?'playerWin':'ongoing';
  const settled={...burnedState,units:releaseTerminalScopedEffects(units,outcome),outcome,commandCount};
  const defeatEvents:BattleEvent[]=[...events,{type:'defeated',unitId:burned.id}];
  if (outcome!=='ongoing') return {ok:true,state:settled,events:[...defeatEvents,{type:'battleEnded',outcome}]};
  return transition(settled,outgoingUnitId,commandCount,catalog,defeatEvents);
}

function transition(snapshot:BattleState,outgoingUnitId:number,commandCount:number,catalog:ContentCatalog,hazardEvents:readonly BattleEvent[]):CommandResult {
  let index = snapshot.activeIndex, round = snapshot.round;
  do {
    index = (index + 1) % snapshot.initiative.length;
    if (index === 0) {
      if (round === RULE_BOUNDS.round.max) return { ok: false, reason: 'invalidState' };
      round++;
    }
  } while (snapshot.units.find(u => u.id === snapshot.initiative[index])!.hp === 0);
  const after={...snapshot,activeIndex:index,round};
  const fog=activeSolidFogCast(snapshot,catalog);
  const expiredFog=fog && !solidFogActive(after,fog) ? fog : undefined;
  const storm=activeIceStormCast(snapshot,catalog);
  const expiredStorm=storm && !iceStormActive(after,storm) ? storm : undefined;
  const caster=snapshot.units.find(unit=>spikeGrowthActive(snapshot,unit));
  const expired=caster && !spikeGrowthActive(after,caster) ? caster : undefined;
  const next = snapshot.initiative[index];
  const hasteCaster=snapshot.units.find(unit=>unit.hasteCast?.targetId===next);
  const nextUnit=snapshot.units.find(u => u.id === next)!;
  const expires = guardedEffect(nextUnit) !== null;
  const stands = nextUnit.prone!==undefined;
  const outgoing=snapshot.units.find(u=>u.id===outgoingUnitId)!;
  const {tauntedBy,movementBlock,entangled,weakenedBy}=outgoing;
  const slowExpired=outgoing.spikeSlowRound!==undefined && snapshot.round>outgoing.spikeSlowRound;
  return { ok: true, state: { ...snapshot, activeIndex: index, round, commandCount,
    units: snapshot.units.map(u => {
      if (u.id===outgoingUnitId) {
        u=removeEntangled(removeWeakened(removeMovementBlock(removeTaunt(u))));
        u=expireBerserkerEffects(closeStrikeWindow(u),snapshot.round);
        if (slowExpired) u=clearSpikeSlow(u);
      }
      if (u.id !== next) return clearDefeatedDefenses(u);
      if (hasteCaster) u=hasteInEffect(hasteCaster,snapshot.initiative,round,index)
        ? {...u,haste:'active'} : removeHasteBonus(u);
      return { ...onMageShieldTurn(removeDefenses(removeProne(u))), hasMoved: stands, hasActed: false };
    }) },
    events: [...hazardEvents, { type: 'turnEnded', unitId: outgoingUnitId,...(outgoing.hp===0?{defeated:true as const}:{}) },
      ...(tauntedBy!==undefined?[{type:'tauntExpired' as const,unitId:outgoingUnitId,sourceId:tauntedBy}]:[]),
      ...(movementBlock!==undefined?[{type:'movementBlockExpired' as const,unitId:outgoingUnitId,...movementBlock}]:[]),
      ...(entangled ? [{type:'entangleExpired' as const,unitId:outgoingUnitId,...entangled}]:[]),
      ...(weakenedBy !== undefined ? [{ type: 'weakenedExpired' as const, unitId: outgoingUnitId, sourceId: weakenedBy }] : []),
      ...(outgoing.frenzyRound && outgoing.frenzyRound<snapshot.round?[{type:'frenzyExpired' as const,unitId:outgoingUnitId}]:[]),
      ...(outgoing.recklessExposure && outgoing.recklessExposure<snapshot.round?[{type:'exposureExpired' as const,unitId:outgoingUnitId}]:[]),
      ...(slowExpired?[{type:'spikeGrowthSlowExpired' as const,unitId:outgoingUnitId}]:[]),
      ...(expired?[{type:'spikeGrowthExpired' as const,unitId:expired.id,
        cells:spikeGrowthCells(catalog.maps[snapshot.mapId],catalog,expired.spikeGrowth!.center)}]:[]),
      ...(expiredFog ? [{type:'solidFogExpired' as const,unitId:expiredFog.casterId,
        cells:solidFogCells(catalog.maps[snapshot.mapId],catalog,expiredFog.center)}] : []),
      ...(expiredStorm ? [{type:'iceStormExpired' as const,unitId:expiredStorm.casterId,
        cells:iceStormCells(catalog.maps[snapshot.mapId],catalog,expiredStorm.center)}] : []),
      ...(expires ? [{ type: 'guardExpired' as const, unitId: next }] : []), { type: 'turnStarted', unitId: next, round },
      ...(stands ? [{type:'stoodFromProne' as const,unitId:next}] : [])] };
}
