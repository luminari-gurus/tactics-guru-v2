import { classFeatCandidates } from '../content/classFeatCandidates';
import { allowsPick, playerFeatPins, type rangerL4Pins } from '../domain/rankedDungeonProductionFeats';
import { chooseQualifiedL10Candidate, qualifiedL10Ids, qualifiedL10Offers } from '../domain/classFeatL10Qualification';
import type { ClassFeatLedger } from '../domain/classFeatProgression';
import { productionLedgers } from '../domain/rankedProductionSave';
import { openFeatPicker } from '../ui/featPicker';
import type { BattleDialogs } from '../ui/dialogs';
import type { FeatEntryPort } from '../ui/featPickerEntry';
import type { FeatPickerOffer } from '../ui/featPickerState';
import { rankedFeatCards } from '../ui/rankedFeatCards';
import type { DungeonSession } from './DungeonSession';

type OfferPins = typeof playerFeatPins | typeof rangerL4Pins;

// Earlier options stay eligible, so any legal pick consumes exactly one
// distinct option from every later tier. Walk one path, at most five picks.
function spendablePicks(hero: ClassFeatLedger, pins: OfferPins) {
  let count = 0;
  while (count < pins.offerThrough / 2) {
    const { offer } = qualifiedL10Offers(hero);
    if (!offer || offer.earnedTier > pins.offerThrough) break;
    const option = offer.options.find(row => allowsPick(pins, row.id, offer.earnedTier));
    if (!option) break;
    const choice = chooseQualifiedL10Candidate(hero, {
      heroId: hero.heroId, earnedTier: offer.earnedTier, candidateId: option.id,
    });
    if (!choice.ok) break;
    hero = choice.ledger;
    count++;
  }
  return count;
}

export function rankedOffers(party: readonly ClassFeatLedger[], runId: string, revision: number, pins: OfferPins = playerFeatPins): FeatPickerOffer[] {
  return party.flatMap(hero => {
    const { offer } = qualifiedL10Offers(hero);
    if (!offer || offer.earnedTier > pins.offerThrough) return [];
    const cards = offer.options.filter(option => allowsPick(pins, option.id, offer.earnedTier))
      .map(({ id, name, tier }) => ({ id, label: name, tier, ...rankedFeatCards[id] }));
    const { heroId } = hero;
    return cards.length ? [{ mode: 'issued-dungeon', runId, revision, heroId,
      heroLabel: heroId[0].toUpperCase() + heroId.slice(1), tier: offer.earnedTier,
      remaining: spendablePicks(hero, pins), cards }] : [];
  });
}

export function rankedDungeonFeatPicker(session: DungeonSession, dialogs: BattleDialogs): FeatEntryPort {
  function offers() {
    const { id, revision } = session.spatialBoundary;
    return rankedOffers(session.rankedFeatParty ?? [], id, revision);
  }
  return {
    issuedDungeon: true, ranked: true,
    read() {
      const available = offers(), first = available[0];
      return first ? { kind: 'issued-dungeon-feats', mode: first.mode, runId: first.runId,
        revision: first.revision, phase: 'ready', offers: available } : null;
    },
    learnedLabel(hero) {
      const picks = productionLedgers(session.snapshot)?.find(row => row.heroId === hero)?.picks;
      return picks?.map(pick => classFeatCandidates.find(option => option.id === pick.candidateId)?.name).join(' · ') || null;
    },
    open(offer, returnFocus) {
      // A pick consumes an entitlement but no spatial step. Give the picker a
      // monotonic cursor even when several deferred tiers are spent in place.
      const current = () => {
        const fresh = offers().find(row => row.heroId === offer.heroId && row.runId === offer.runId &&
          row.revision === offer.revision);
        return fresh ? { ...fresh, revision: fresh.revision + fresh.tier / 2 } : null;
      };
      openFeatPicker(dialogs, current(), {
        async read() { return current(); },
        async confirm(choice) {
          const fresh = current();
          const candidateId = qualifiedL10Ids.find(id => id === choice.candidateId);
          const earnedTier = choice.earnedTier;
          if (!fresh || choice.revision !== fresh.revision || !candidateId ||
              !fresh.cards.some(card => card.id === candidateId) || fresh.tier !== earnedTier ||
              !(earnedTier === 2 || earnedTier === 4 || earnedTier === 6 || earnedTier === 8 || earnedTier === 10)) return 'stale';
          return session.chooseRankedFeat(offer.runId, offer.revision,
            { type: 'feat', heroId: offer.heroId, earnedTier, candidateId });
        },
      }, returnFocus);
    },
  };
}
