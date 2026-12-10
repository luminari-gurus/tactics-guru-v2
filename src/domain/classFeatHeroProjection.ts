import { HERO_PROGRESSION } from '../content/progression';
import type { AbilityId, ContentCatalog, HeroId } from '../content/types';
import { classFeatLevel } from './classFeatProgression';
import { progressHero } from './progression';
import { hasShape } from './validation';

export interface ClassFeatHeroRow { readonly heroId: HeroId; readonly xp: number; readonly hp: number }
export interface ClassFeatProjectedHero extends ClassFeatHeroRow {
  readonly level: number; readonly maxHp: number; readonly initialAbilities: readonly AbilityId[];
}

/** Project only starting actions from the immutable baseline. Picks are not executable grants. */
export function projectClassFeatHero(row: unknown, heroId: HeroId, catalog: ContentCatalog): ClassFeatProjectedHero | null {
  if (!hasShape(row, ['heroId','xp','hp']) || row.heroId !== heroId || typeof row.xp !== 'number' || typeof row.hp !== 'number') return null;
  const level = classFeatLevel(row.xp);
  if (level === null) return null;
  const baseline = progressHero(heroId, 0, 0, catalog);
  const maxHp = baseline.maxHp + (level - 1) * HERO_PROGRESSION.hpPerLevel[heroId];
  if (!Number.isSafeInteger(row.hp) || row.hp < 0 || row.hp > maxHp) return null;
  return { heroId, xp: row.xp, hp: row.hp, level, maxHp, initialAbilities: baseline.learned };
}
