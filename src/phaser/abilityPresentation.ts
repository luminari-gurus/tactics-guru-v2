import type { ContentCatalog } from '../content/types';
import { movementBlockSource } from '../domain/effects';
import type { BattleEvent, UnitState } from '../domain/types';

export function showsSnareBadge(unit: UnitState, units: readonly UnitState[]): boolean {
  return unit.movementBlock?.abilityId === 'ability:frost_snare' && !!movementBlockSource(unit, units);
}

export type SignatureKind = 'guarded_strike' | 'high_shot' | 'magic_missile';
export interface CombatFeedback {
  unitId: number;
  text: string;
  kind: 'result' | 'defeat' | 'guard';
}

const attackLabels = { hit: 'Hit', critical: 'Critical', miss: 'Miss' } as const;

function rapidShotText(events: readonly BattleEvent[], targetId: number): string {
  const arrows: string[] = [];
  for (const event of events) {
    if (event.type === 'attackRolled' && event.targetId === targetId) {
      arrows.push(`${arrows.length + 1}: ${attackLabels[event.result]}`);
    } else if (event.type === 'damaged' && event.unitId === targetId) {
      arrows[arrows.length - 1] += ` −${event.damage}`;
    }
  }
  return `Arrow ${arrows.join(' / ')}`;
}

/** The catalog identifies the ability. All displayed outcomes come from accepted events. */
export function abilityPresentation(events: readonly BattleEvent[], catalog: ContentCatalog) {
  const used = events.find(e => e.type === 'abilityUsed');
  const attack = events.find(e => e.type === 'attackRolled');
  const missile = events.find(e => e.type === 'missileRolled');
  const kind: SignatureKind | null = used?.abilityId === 'ability:guarded_strike' ? 'guarded_strike'
    : used?.abilityId === 'ability:high_shot' ? 'high_shot'
    : used?.abilityId === 'ability:magic_missile' ? 'magic_missile' : null;
  const resolved = attack ?? missile;
  const signature = kind && used && resolved ? {
    kind, actorId: used.unitId, targetId: resolved.targetId,
    missed: attack?.result === 'miss',
    guarded: events.some(e => e.type === 'guarded' && e.unitId === used.unitId),
  } : null;
  const feedback: CombatFeedback[] = [];
  if (attack) {
    if (used && catalog.abilities[used.abilityId]?.kind === 'rapidShot') {
      feedback.push({unitId: attack.targetId, kind: 'result', text: rapidShotText(events, attack.targetId)});
    } else if (attack.manyshot) {
      const amount=events.reduce((sum,event)=>event.type==='damaged' && event.unitId===attack.targetId ? sum+event.damage : sum,0);
      const volley=attack.result==='critical' ? 'First arrow critical' : 'Both arrows hit';
      feedback.push({unitId:attack.targetId,kind:'result',text:amount ? `${volley} · −${amount} total` : 'Both arrows miss'});
    } else {
      const damage = events.find((e): e is Extract<BattleEvent,{type:'damaged'}> => e.type === 'damaged' && e.unitId === attack.targetId);
      feedback.push({unitId: attack.targetId, kind: 'result', text: attackLabels[attack.result] + (damage ? ` · −${damage.damage}` : '')});
    }
  }
  for (const event of events) {
    if (event.type === 'damaged' && event.unitId !== attack?.targetId)
      feedback.push({unitId: event.unitId, kind: 'result', text: `−${event.damage}`});
    if (event.type === 'defeated') feedback.push({unitId: event.unitId, kind: 'defeat', text: 'Defeated'});
    if (event.type === 'guarded') feedback.push({unitId: event.unitId, kind: 'guard', text: 'Guarded'});
    if (event.type === 'healed') feedback.push({unitId:event.unitId,kind:'result',text:`+${event.healing} HP`});
    if (event.type === 'saveRolled') feedback.push({unitId:event.unitId,kind:'result',text:`${event.saveKind==='reflex'?'Reflex':'Will'} save ${event.saved?'succeeds':'fails'}`});
    if (event.type === 'weakened') feedback.push({unitId:event.unitId,kind:'guard',text:'Weakened · −2 accuracy'});
    if (event.type === 'taunted') feedback.push({unitId:event.unitId,kind:'guard',text:'Taunted'});
    if (event.type === 'marked') feedback.push({unitId:event.unitId,kind:'guard',text:'Marked'});
    if (event.type === 'entangled') feedback.push({unitId:event.unitId,kind:'guard',text:event.effect==='restrained'?'Restrained':'Slowed'});
    if (event.type === 'movementBlocked') feedback.push({unitId:event.unitId,kind:'guard',text:event.abilityId === 'ability:frost_snare' ? 'Snared' : 'Pinned'});
  }
  return {signature, feedback};
}
