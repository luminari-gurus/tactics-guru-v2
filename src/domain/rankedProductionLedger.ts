import { HERO_PROGRESSION } from '../content/progression';
import { chooseQualifiedL10Candidate } from './classFeatL10Qualification';
import { awardClassFeatXp, type ClassFeatLedger } from './classFeatProgression';
import type { RankedFeatDecision } from './rankedDungeonProductionFeats';

type Party = readonly ClassFeatLedger[];

/** Pure ledger transitions. Victory events are internal evidence from completed combat, never replay inputs. */
export function reduceProductionFeats(party: Party, event: RankedFeatDecision | {
  type: 'victory'; kind: keyof typeof HERO_PROGRESSION.awards; survivors: readonly ClassFeatLedger['heroId'][];
}): Party | null {
  if (event.type === 'victory') {
    const award = HERO_PROGRESSION.awards[event.kind];
    const next: ClassFeatLedger[] = [];
    for (const hero of party) {
      const result = awardClassFeatXp(hero, award, event.survivors.includes(hero.heroId));
      if (!result.ok) return null;
      next.push(result.ledger);
    }
    return next;
  }
  const { heroId, earnedTier, candidateId } = event;
  const hero = party.find(entry => entry.heroId === heroId);
  if (!hero) return null;
  const choice = chooseQualifiedL10Candidate(hero, { heroId, earnedTier, candidateId });
  return choice.ok ? party.map(entry => entry === hero ? choice.ledger : entry) : null;
}
