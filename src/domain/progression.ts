import { CLASS_STAT_GAINS, HERO_PROGRESSION as rules } from '../content/progression.ts';
import { HERO_IDS } from '../content/constants.ts';
import type { AbilityId, ContentCatalog, HeroId } from '../content/types.ts';
import { hasShape, isDenseArray } from './validation.ts';
import { isIntegerIn } from './rng.ts';

export interface ProgressHero {
  readonly heroId: HeroId; readonly hp: number; readonly xp: number;
  /** `maxHp` is the level's HP plus any from worn equipment. */
  readonly level: number; readonly maxHp: number; readonly learned: readonly AbilityId[];
}
export function progressHero(heroId: HeroId, xp: number, hp: number, catalog: ContentCatalog): ProgressHero {
  const level = rules.thresholds.filter(t => xp >= t).length;
  const maxHp = catalog.heroes[heroId].stats.maxHp + (level - 1) * rules.hpPerLevel[heroId];
  const learned = Object.values(catalog.abilities).filter(a => a.owners.includes(heroId) && (a.requiredLevel ?? 1) <= level).map(a => a.id).sort();
  return { heroId, hp, xp, level, maxHp, learned };
}
export function readProgressHero(input: unknown, heroId: HeroId, catalog: ContentCatalog, wornHp = 0): ProgressHero | null {
  if (!hasShape(input, ['heroId','hp','xp','level','maxHp','learned']) || input.heroId !== heroId ||
      !isIntegerIn(input.xp,{min:0,max:600}) || !isDenseArray(input.learned,64)) return null;
  const base = progressHero(heroId,input.xp,0,catalog), expected = { ...base, maxHp: base.maxHp + wornHp };
  if (!isIntegerIn(input.hp,{min:0,max:expected.maxHp}) || input.level !== expected.level || input.maxHp !== expected.maxHp ||
      input.learned.length !== expected.learned.length || input.learned.some((id,i) => id !== expected.learned[i])) return null;
  return { ...expected, hp: input.hp };
}
export function awardHero(hero: ProgressHero, amount: number, catalog: ContentCatalog): ProgressHero {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new RangeError('Invalid XP award');
  if (hero.hp === 0) return { ...hero, learned: [...hero.learned] };
  const base = progressHero(hero.heroId, Math.min(600, hero.xp + Math.min(amount,600)), hero.hp, catalog);
  const wornHp = hero.maxHp - progressHero(hero.heroId, hero.xp, 0, catalog).maxHp;
  const next = { ...base, maxHp: base.maxHp + wornHp };
  return next.level > hero.level ? { ...next, hp: next.maxHp } : next;
}
/** Always project from the immutable baseline, before equipment. */
export function projectProgression(party: readonly ProgressHero[], base: ContentCatalog): ContentCatalog {
  const heroes = { ...base.heroes }, abilities = { ...base.abilities };
  for (const hero of party) heroes[hero.heroId] = { ...heroes[hero.heroId], stats: { ...heroes[hero.heroId].stats, maxHp: hero.maxHp } };
  for (const a of Object.values(abilities)) {
    const owners = a.owners.filter(id => !HERO_IDS.includes(id as HeroId) || party.find(h => h.heroId === id)?.learned.includes(a.id));
    if (!owners.length) { delete abilities[a.id]; continue; }
    abilities[a.id] = { ...a, owners, ...(a.kind === 'magicMissile' && a.owners.includes('mage') ? { casterLevel: party.find(h => h.heroId === 'mage')!.level } : {}) };
  }
  return { ...base, heroes, abilities };
}
/** Raise accuracy and Will by class level. Read from the level each time, so nothing accumulates. */
export function projectClassStats(party: readonly Pick<ProgressHero, 'heroId' | 'level'>[], base: ContentCatalog): ContentCatalog {
  const heroes = { ...base.heroes };
  for (const { heroId, level } of party) {
    const { stats } = heroes[heroId], gains = CLASS_STAT_GAINS[heroId];
    heroes[heroId] = { ...heroes[heroId], stats: { ...stats, accuracy: stats.accuracy + gains.accuracy[level - 1], will: stats.will + gains.will[level - 1] } };
  }
  return { ...base, heroes };
}
export function progressionLabel(hero: ProgressHero, thresholds: readonly number[] = rules.thresholds): string {
  return `Level ${hero.level} · ${hero.level >= thresholds.length ? 'MAX' : `XP ${hero.xp}/${thresholds[hero.level]}`} · Learned: ${hero.learned.map(id => id.replace('ability:','').replaceAll('_',' ')).join(', ')}`;
}
/** `classStats` also names the accuracy and Will gained, for dungeons that use that rule. */
export function levelUpFeedback(before: readonly ProgressHero[], after: readonly ProgressHero[], classStats = false): string {
  return after.flatMap((h, i) => {
    const was = before[i], gains = CLASS_STAT_GAINS[h.heroId];
    if (h.level <= was.level) return [];
    const stats = classStats ? ([['accuracy', gains.accuracy], ['Will', gains.will]] as const)
      .flatMap(([label, gain]) => gain[h.level - 1] > gain[was.level - 1] ? [`; ${label} +${gain[h.level - 1] - gain[was.level - 1]}`] : []) : [];
    const learned = h.learned.filter(id => !was.learned.includes(id))
      .map(id => `; learned ${id.replace(/^ability:/, '').replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase())}`);
    return [`${h.heroId} reached level ${h.level}: healed to ${h.maxHp} HP${[...stats, ...learned].join('')}`];
  }).join('. ');
}
