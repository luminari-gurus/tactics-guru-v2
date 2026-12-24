import { dungeonContent } from '../content/dungeon';
import { projectClassFeatHero } from './classFeatHeroProjection';
import { issuedFeatAction } from './classFeatL10PlaytestProjection';
import { stepDungeon, type DungeonState } from './dungeon';
import { isPlainRecord } from './validation';

export function issuedEncounterEntry(entry: DungeonState, cells: readonly number[], candidateId: string) {
  const action = issuedFeatAction(candidateId);
  if (!action || !entry.stats || entry.party.some(hero => hero.level > 2)) return null;
  for (const destination of cells) {
    const next = stepDungeon(entry, { id: entry.id, revision: entry.revision, depth: entry.depth, destination });
    if (!next.ok) return null;
    entry = next.state;
  }
  if (entry.phase !== 'battle' || !entry.activeBattle) return null;
  // Rebuild the selected hero from the starter pair and the issued choice. Legacy
  // learned[] already grants these actions at L2 and cannot authorize them here.
  const owner = action === 'ability:mark_target' ? 'ranger' : 'fighter';
  const selected = entry.party.find(hero => hero.heroId === owner);
  if (!selected || !selected.hp) return null;
  const { heroId, xp, hp } = selected;
  const projected = projectClassFeatHero({ heroId, xp, hp }, heroId, dungeonContent.catalog);
  if (!projected || projected.level !== selected.level || projected.maxHp !== selected.maxHp) return null;
  const learned = [...projected.initialAbilities, action].sort();
  entry = { ...entry, party: entry.party.map(hero => hero.heroId === heroId ? { ...hero, learned } : hero) };
  return entry;
}

// Other heroes may have earned offers too. Never authorize their automatic
// legacy unlocks while this slice supports just one issued pick.
export function issuedDecision(input: unknown, candidateId: string) {
  if (!isPlainRecord(input)) return false;
  if (input.type !== 'useAbility') return input.type === 'move' || input.type === 'endTurn' || input.type === 'drinkDraught';
  return ['ability:basic_attack', 'ability:guarded_strike', 'ability:high_shot', 'ability:magic_missile',
    issuedFeatAction(candidateId)].some(id => id === input.abilityId);
}
