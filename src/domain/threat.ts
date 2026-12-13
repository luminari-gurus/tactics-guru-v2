import { scopedHasteProfile } from './haste';
import type { ContentCatalog } from '../content/types';
import { readBattleState } from './battle';
import { previewAbility } from './combat';
import { previewMovePosition, previewMovement } from './grid';
import { scopedSolidFogProfile } from './solidFog';
import { scopedIceStormProfile } from './iceStorm';
import { scopedFireballProfile } from './fireball';
import { scopedSpikeGrowthProfile } from './spikeGrowth';
import { advanceBattleTurn } from './turnTransition';
import { RULE_BOUNDS } from './constants';
import type { BattleState, Rejection } from './types';

export type Threat = { readonly targetId: number; readonly enemyIds: readonly number[] };

/** Passive forecast in real initiative order. Do not accept or record waits:
 * only simulate their deterministic timing, not future actions or dice. */
function passiveThreatTurns(state:BattleState,catalog:ContentCatalog) {
  const turns=new Map<number,BattleState>();
  let current=state;
  for(let i=0;i<state.initiative.length && current.commandCount<RULE_BOUNDS.commandCount.max;i++){
    const outgoing=current.initiative[current.activeIndex];
    const next=advanceBattleTurn(current,outgoing,current.commandCount+1,catalog);
    if(!next.ok)break;
    current=next.state;
    const id=current.initiative[current.activeIndex];
    if(current.units.find(u=>u.id===id)?.side==='enemy' && !turns.has(id)) turns.set(id,current);
    if(id===state.initiative[state.activeIndex])break;
  }
  return turns;
}

/** Present-state potential attacks against living heroes, not a prediction of AI choice. */
export function enemyThreats(input: BattleState, catalog: ContentCatalog): { readonly ok: true; readonly targets: readonly number[]; readonly threats: readonly Threat[] } | Rejection {
  const checked = readBattleState(input, catalog);
  if (!checked.ok) return checked;
  const state = checked.state;
  if (state.outcome !== 'ongoing') return { ok: true, targets: [], threats: [] } as const;
  const byTarget = new Map<number, Set<number>>();
  // Rewinding activeIndex can put an already-spent cast in a future slot.
  const timed=state.units.some(u=>u.frenzyStacks || u.recklessExposure) || scopedHasteProfile(catalog) || scopedSpikeGrowthProfile(catalog) || scopedFireballProfile(catalog) || scopedIceStormProfile(catalog) || scopedSolidFogProfile(catalog)
    ? passiveThreatTurns(state,catalog) : null;
  for (const enemy of state.units) {
    if (enemy.side !== 'enemy' || enemy.hp === 0) continue;
    // Starting the next turn refreshes this enemy’s action and movement budgets.
    // Pins and taunts expire at the end of the affected turn, so they remain in force.
    // No other future actions are predicted.
    const index = state.initiative.indexOf(enemy.id);
    if (index < 0) continue;
    const hypothetical: BattleState | undefined = timed ? timed.get(enemy.id) : { ...state, activeIndex: index,
      units: state.units.map(u => u.id === enemy.id ? {...u,hasMoved:false,hasActed:false} : u) };
    if (!hypothetical) continue;
    const positions = [hypothetical];
    const reach = previewMovement(hypothetical, enemy.id, catalog);
    if (reach.ok) for (const {cell, cost} of reach.cells) {
      if (!cost) continue;
      const result = previewMovePosition(hypothetical, {type:'move', unitId:enemy.id, to:cell}, catalog);
      if (!result.ok) continue;
      const spikes=result.preview.spikeCells?.length ?? 0;
      // Minimum one per tile after resistance; vulnerability doubles a natural 1.
      // Only exclude impossible attacks, never look ahead at the RNG.
      if(spikes){
        const minPerTile=catalog.enemies[enemy.defId].damageTraits?.piercing==='vulnerable'?2:1;
        if(spikes*minPerTile>=enemy.hp+(enemy.falseLifeHp??0))continue;
      }
      positions.push(result.projectedState);
    }
    const abilities = Object.values(catalog.abilities).filter(a => (a.kind === 'attack' || a.kind === 'shieldBash' || a.kind === 'weakeningHex') && a.owners.includes(enemy.defId));
    for (const position of positions) for (const hero of state.units) {
      if (hero.side !== 'player' || hero.hp === 0 || byTarget.get(hero.id)?.has(enemy.id)) continue;
      if (abilities.some(ability => previewAbility(position, {type:'useAbility', unitId:enemy.id, abilityId:ability.id, target:{unitId:hero.id}}, catalog).ok)) {
        const enemies = byTarget.get(hero.id) ?? new Set<number>();
        enemies.add(enemy.id);
        byTarget.set(hero.id, enemies);
      }
    }
  }
  const threats = [...byTarget].sort(([a],[b]) => a-b).map(([targetId,enemies]) =>
    ({targetId,enemyIds:[...enemies].sort((a,b) => a-b)}));
  return { ok: true, targets: threats.map(threat => threat.targetId), threats } as const;
}
