import { CURE_LIGHT_WOUNDS } from '../domain/cureLightWounds';
import type { ContentCatalog } from '../content/types';
import { DRIVING_BASH, scopedDrivingBashProfile } from '../domain/drivingBash';
import { SCORCHING_RAY } from '../domain/scorchingRay';
import { movementBlockSource } from '../domain/effects';
import type { BattleEvent, UnitState } from '../domain/types';

export function showsSnareBadge(unit: UnitState, units: readonly UnitState[]): boolean {
  return unit.movementBlock?.abilityId === 'ability:frost_snare' && !!movementBlockSource(unit, units);
}

export type SignatureKind = 'guarded_strike' | 'high_shot' | 'magic_missile' | 'scorching_ray';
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
    } else if (event.type==='temporaryHpAbsorbed' && event.unitId===targetId && arrows.length>0) {
      arrows[arrows.length-1]+=` · ${event.amount} absorbed`;
    } else if (event.type === 'damaged' && event.unitId === targetId) {
      arrows[arrows.length - 1] += ` −${event.damage}`;
    }
  }
  return `Arrow ${arrows.join(' / ')}`;
}

function attackText(attack: Extract<BattleEvent,{type:'attackRolled'}>, events: readonly BattleEvent[], rapidShot: boolean) {
  if (rapidShot) return rapidShotText(events, attack.targetId);
  const absorbed=events.reduce((sum,event)=>event.type==='temporaryHpAbsorbed' && event.unitId===attack.targetId ? sum+event.amount : sum,0);
  const absorptionText=absorbed ? ` · ${absorbed} absorbed (False Life)` : '';
  if (attack.manyshot) {
    const amount=events.reduce((sum,event)=>event.type==='damaged' && event.unitId===attack.targetId ? sum+event.damage : sum,0);
    const volley=attack.result==='critical' ? 'First arrow critical' : 'Both arrows hit';
    return amount || absorbed ? `${volley}${amount?` · −${amount} total`:''}${absorptionText}` : 'Both arrows miss';
  }
  const damage = events.find((e): e is Extract<BattleEvent,{type:'damaged'}> => e.type === 'damaged' && e.unitId === attack.targetId);
  return attackLabels[attack.result] + (damage ? ` · −${damage.damage}` : '') + absorptionText;
}

/** The catalog identifies the ability. All displayed outcomes come from accepted events. */
export function abilityPresentation(events: readonly BattleEvent[], catalog: ContentCatalog) {
  const used = events.find(e => e.type === 'abilityUsed');
  const attack = events.find(e => e.type === 'attackRolled');
  const missile = events.find(e => e.type === 'missileRolled');
  const kind: SignatureKind | null = used?.abilityId === 'ability:guarded_strike' ? 'guarded_strike'
    : used?.abilityId === 'ability:high_shot' ? 'high_shot'
    : used?.abilityId === 'ability:magic_missile' ? 'magic_missile'
    : used?.abilityId === SCORCHING_RAY.id ? 'scorching_ray' : null;
  const resolved = attack ?? missile;
  const signature = kind && used && resolved ? {
    kind, actorId: used.unitId, targetId: resolved.targetId,
    missed: attack?.result === 'miss',
    guarded: events.some(e => e.type === 'guarded' && e.unitId === used.unitId),
  } : null;
  const feedback: CombatFeedback[] = [];
  const displayed = new Set<number>();
  const shieldBlocks = new Map<number, number>();
  const crossedSpikes=events.find(event=>event.type==='spikeGrowthTriggered');
  for (const event of events) {
    // Rapid Shot rolls twice on one target. A second distinct target is Cleave.
    if (event.type==='attackRolled' && !displayed.has(event.targetId)) {
      displayed.add(event.targetId);
      const prefix=event!==attack?'Cleave · ':kind==='scorching_ray'?'Scorching Ray · ':'';
      const rapidShot=used!==undefined && catalog.abilities[used.abilityId]?.kind==='rapidShot';
      feedback.push({unitId:event.targetId,kind:'result',text:prefix+attackText(event,events,rapidShot)});
    }
    if (event.type==='missileBlocked') shieldBlocks.set(event.targetId,(shieldBlocks.get(event.targetId)??0)+1);
    if (event.type==='temporaryHpGained') feedback.push({unitId:event.unitId,kind:'guard',text:`+${event.amount} temporary HP`});
    if (event.type==='temporaryHpAbsorbed' && !displayed.has(event.unitId)) {
      displayed.add(event.unitId);
      const absorbed=events.reduce((sum,item)=>item.type==='temporaryHpAbsorbed' && item.unitId===event.unitId ? sum+item.amount : sum,0);
      const damage=events.reduce((sum,item)=>item.type==='damaged' && item.unitId===event.unitId ? sum+item.damage : sum,0);
      feedback.push({unitId:event.unitId,kind:'result',text:`${damage?`−${damage} HP · `:''}${absorbed} absorbed (False Life)`});
    }
    if (event.type === 'damaged' && !displayed.has(event.unitId))
      feedback.push({unitId: event.unitId, kind: 'result', text: `−${event.damage}`});
    if (event.type === 'defeated') feedback.push({unitId: event.unitId, kind: 'defeat', text: 'Defeated'});
    if (event.type==='spikeGrowthTriggered' && crossedSpikes===event) feedback.push({unitId:event.unitId,kind:'guard',text:'Spike Growth'});
    if (event.type==='spikeGrowthSlowed') feedback.push({unitId:event.unitId,kind:'guard',text:'Slowed · next move'});
    if (event.type === 'barkskinApplied') feedback.push({unitId:event.unitId,kind:'guard',text:`Barkskin · +${event.naturalArmorBonus} AC`});
    if (event.type === 'guarded') feedback.push({unitId: event.unitId, kind: 'guard', text: 'Guarded'});
    if (event.type === 'healed') feedback.push({unitId:event.unitId,kind:'result',
      text:used?.abilityId===CURE_LIGHT_WOUNDS.id ? `Cure Light Wounds · +${event.healing} HP` : `+${event.healing} HP`});
    if (event.type === 'saveRolled') feedback.push({unitId:event.unitId,kind:'result',text:`${event.saveKind==='reflex'?'Reflex':'Will'} save ${event.saved?'succeeds':'fails'}`});
    if (event.type === 'weakened') feedback.push({unitId:event.unitId,kind:'guard',text:'Weakened · −2 accuracy'});
    if (event.type==='pushContested' && !event.won && used?.abilityId===DRIVING_BASH.id &&
        scopedDrivingBashProfile(catalog) && event.unitId===used.unitId &&
        'unitId' in used.target && event.targetId===used.target.unitId)
      feedback.push({unitId:event.targetId,kind:'result',text:'Resists Driving Bash'});
    if (event.type==='tripContested') feedback.push({unitId:event.targetId,kind:event.won?'guard':'result',text:event.won?'Prone · −4 melee AC':'Resists trip'});
    if (event.type==='stoodFromProne') feedback.push({unitId:event.unitId,kind:'guard',text:'Stands · movement spent'});
    if (event.type === 'taunted') feedback.push({unitId:event.unitId,kind:'guard',text:'Taunted'});
    if (event.type === 'marked') feedback.push({unitId:event.unitId,kind:'guard',text:'Marked'});
    if (event.type === 'entangled') feedback.push({unitId:event.unitId,kind:'guard',text:event.effect==='restrained'?'Restrained':'Slowed'});
    if (event.type === 'movementBlocked') feedback.push({unitId:event.unitId,kind:'guard',text:event.abilityId === 'ability:frost_snare' ? 'Snared' : 'Pinned'});
  }
  // One explicit cue per protected target; only resolved blocks count.
  for (const [unitId, count] of shieldBlocks)
    feedback.push({unitId,kind:'result',text:`Shield blocked ${count} missile${count===1?'':'s'}`});
  return {signature, feedback};
}
