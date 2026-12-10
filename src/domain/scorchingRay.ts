import type { ContentCatalog, ScorchingRayAbility } from '../content/types.ts';
import { hasShape } from './validation.ts';

export const SCORCHING_RAY_CANDIDATE = 'class-feat:mage:scorching-ray';
export const SYNTHETIC_SCORCHING_RAY = 'synthetic-scorching-ray-combat-preview-v1';
export const SCORCHING_RAY = Object.freeze({
  id:'ability:scorching_ray', kind:'scorchingRay', owners:Object.freeze(['mage'] as const), requiredLevel:4,
  rangeMin:1, rangeMax:4, target:'hostile', usesPerBattle:1, damageDice:4, damageDie:6, damageType:'fire',
} as const satisfies ScorchingRayAbility);

const issued = new WeakSet<ContentCatalog>();

/** The exact selected synthetic ledger projection is the only issuer. */
export function bindScorchingRayCatalog(catalog: ContentCatalog) {
  if (!Object.isFrozen(catalog) || !Object.isFrozen(catalog.abilities) || !Object.hasOwn(catalog.abilities,SCORCHING_RAY.id) ||
      catalog.abilities[SCORCHING_RAY.id]!==SCORCHING_RAY) return;
  const {classFeatBattle} = catalog as ContentCatalog & { readonly classFeatBattle?: unknown };
  if (Object.isFrozen(classFeatBattle) && hasShape(classFeatBattle,['version','mode','runId','revision','checkpointDigest']) &&
      classFeatBattle.version===SYNTHETIC_SCORCHING_RAY && classFeatBattle.mode==='local-dungeon' &&
      typeof classFeatBattle.checkpointDigest==='string' && /^sha256:[a-f0-9]{64}$/.test(classFeatBattle.checkpointDigest)) issued.add(catalog);
}

export function scopedScorchingRayProfile(catalog: ContentCatalog): ScorchingRayAbility | null {
  return issued.has(catalog) ? SCORCHING_RAY : null;
}
