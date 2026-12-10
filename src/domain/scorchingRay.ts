import type { ContentCatalog, ScorchingRayAbility } from '../content/types.ts';
import { matchesMageL4Grant } from './mageL4Scope.ts';

export const SCORCHING_RAY_CANDIDATE = 'class-feat:mage:scorching-ray';
export const SCORCHING_RAY = Object.freeze({
  id:'ability:scorching_ray', kind:'scorchingRay', owners:Object.freeze(['mage'] as const), requiredLevel:4,
  rangeMin:1, rangeMax:4, target:'hostile', usesPerBattle:1, damageDice:4, damageDie:6, damageType:'fire',
} as const satisfies ScorchingRayAbility);

const issued = new WeakSet<ContentCatalog>();

/** Only the exact selected ledger projection is an issuer. */
export function bindScorchingRayCatalog(catalog: ContentCatalog) {
  if (Object.hasOwn(catalog.abilities,SCORCHING_RAY.id) && catalog.abilities[SCORCHING_RAY.id]===SCORCHING_RAY &&
      matchesMageL4Grant(catalog,SCORCHING_RAY.id)) issued.add(catalog);
}

export function scopedScorchingRayProfile(catalog: ContentCatalog): ScorchingRayAbility | null {
  return issued.has(catalog) ? SCORCHING_RAY : null;
}
