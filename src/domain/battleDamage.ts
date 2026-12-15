import { clearDimensionDoor } from './dimensionDoor';
import { clearConeOfCold } from './coneOfCold';
import { clearCureLightWounds } from './cureLightWounds';
import { expireBerserkerEffects } from './effects';
import { clearHaste } from './haste';
import { clearSpringAttackUse } from './springAttackScope';
import { clearSolidFog } from './solidFog';
import { clearIceStorm } from './iceStorm';
import { clearFireball } from './fireball';
import { clearBarkskin } from './barkskin';
import { RULE_BOUNDS } from './constants';
import { removeFalseLife } from './falseLife';
import { removeMageShield } from './mageShield';
import { clearSpikeGrowth } from './spikeGrowth';
import { removeTrippingStrikeUse } from './trippingStrike';
import type { BattleEvent, BattleState, PhysicalDamage, UnitState } from './types';

type DamageTarget={readonly targetId:number} & (
  {readonly physical?:PhysicalDamage; readonly damageType?:never} | {readonly damageType:'fire'|'cold'; readonly physical?:never});

function damageEvent(preview: DamageTarget, damage: number, hp: number): BattleEvent {
  return { type:'damaged', unitId:preview.targetId, damage, hp, ...(preview.physical ? { physical:preview.physical } : {}),
    ...(preview.damageType ? {damageType:preview.damageType} : {}) };
}
/** Apply one landed packet after attack, Shield, and damage modifiers. The raw
 * amount still determines hit effects such as push, not normal HP loss. */
export function absorbDamage(target: UnitState, rawDamage: number) {
  const pool=target.falseLifeHp ?? 0, absorbed=Math.min(pool,rawDamage), damage=rawDamage-absorbed;
  const absorption=absorbed>0 ? {amount:absorbed,remaining:pool-absorbed} : null;
  return { absorption, damage, health:{hp:Math.max(RULE_BOUNDS.hp.min,target.hp-damage),
    ...(absorption ? {falseLifeHp:absorption.remaining} : {})} };
}

export function appendDamage(events: BattleEvent[], preview: DamageTarget, packet: ReturnType<typeof absorbDamage>) {
  if (packet.absorption) events.push({type:'temporaryHpAbsorbed',unitId:preview.targetId,...packet.absorption});
  if (packet.damage>0) events.push(damageEvent(preview,packet.damage,packet.health.hp));
}

export function releaseTerminalScopedEffects(units:UnitState[],outcome:BattleState['outcome']) {
  return outcome!=='ongoing' && units.some(unit=>unit.frenzyStacks || unit.recklessExposure || unit.mageShield || unit.falseLifeHp!==undefined || unit.trippingStrikeUsed || unit.springAttackUsed ||
    unit.cureLightWoundsCastRound!==undefined || unit.hasteCast || unit.barkskinCastRound!==undefined || unit.fireballCastRound!==undefined || unit.coneOfColdCastRound!==undefined || unit.dimensionDoorCastRound!==undefined || unit.iceStorm || unit.solidFog || unit.spikeGrowth || unit.spikeSlowRound!==undefined)
    ? units.map(unit=>clearDimensionDoor(clearConeOfCold(clearCureLightWounds(clearSpringAttackUse(clearSolidFog(clearIceStorm(clearHaste(clearFireball(clearSpikeGrowth(clearBarkskin(removeTrippingStrikeUse(removeFalseLife(removeMageShield(expireBerserkerEffects(unit))))))))))))))) : units;
}
