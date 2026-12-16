import { ownsL10PlaytestCatalog } from './classFeatL10PlaytestScope.ts';
import { attackAbilities } from '../content/abilities.ts';
import type { AttackAbility, ContentCatalog } from '../content/types.ts';
import { LOCAL_CLASS_FEAT_BATTLE_PREVIEW } from './fighterL4Scope.ts';
import { hasShape } from './validation.ts';

const bow = attackAbilities['ability:high_shot'];
export const MANYSHOT_CANDIDATE = 'class-feat:ranger:manyshot';
export const MANYSHOT = Object.freeze({
  id:'ability:manyshot', kind:'manyshot', owners:Object.freeze(['ranger'] as const),
  requiredLevel:6, rangeMin:bow.rangeMin, rangeMax:3, arrows:2,
  baseDamage:bow.baseDamage, uphillDamage:0, attackPenalty:4,
} as const satisfies AttackAbility);

const issued = new WeakSet<ContentCatalog>();

/** Only the selected-ledger local projection issues this exact immutable catalog. */
export function bindManyshotCatalog(catalog: ContentCatalog & { readonly classFeatBattle?: unknown }) {
  const scope=catalog.classFeatBattle;
  if (Object.isFrozen(catalog) && Object.isFrozen(catalog.abilities) && Object.hasOwn(catalog.abilities,MANYSHOT.id) &&
      catalog.abilities[MANYSHOT.id]===MANYSHOT && Object.isFrozen(scope) &&
      hasShape(scope,['version','mode','runId','revision']) &&
      (scope.version===LOCAL_CLASS_FEAT_BATTLE_PREVIEW || ownsL10PlaytestCatalog(catalog)) && scope.mode==='local-dungeon') issued.add(catalog);
}

export function scopedManyshotProfile(catalog: ContentCatalog) {
  return issued.has(catalog) ? MANYSHOT : null;
}
