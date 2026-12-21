import { classFeatCandidates } from '../content/classFeatCandidates';
import type { DungeonSession } from './DungeonSession';
import type { BattleDialogs } from '../ui/dialogs';
import { openFeatPicker } from '../ui/featPicker';
import type { FeatEntryPort } from '../ui/featPickerEntry';
import type { FeatPickerOffer } from '../ui/featPickerState';
import { fighterFirstFeatCards } from '../ui/fighterFirstFeatCards';

/** Synthetic Continue host only. No route or live account installs this port. */
export function issuedDungeonFeatPicker(session: DungeonSession, dialogs: BattleDialogs): FeatEntryPort {
  function current(): FeatPickerOffer | null {
    const offer = session.issuedFeatReview?.offer;
    if (!offer || offer.earnedTier !== 2 || !offer.options.every(({ id }) => Object.hasOwn(fighterFirstFeatCards, id))) return null;
    const { id, revision } = session.spatialBoundary;
    return { mode: 'issued-dungeon', runId: id, revision, heroId: 'fighter', heroLabel: 'Fighter', tier: 2, remaining: 1,
      cards: offer.options.map(({ id, tier, name }) => ({ id, tier, label: name, ...fighterFirstFeatCards[id] })) };
  }
  return {
    issuedDungeon: true,
    learnedLabel(hero) {
      const pick = hero === 'fighter' && session.issuedFeatReview?.pick;
      const candidate = pick && classFeatCandidates.find(option => option.id === pick.candidateId);
      return candidate ? `Tier 2 feat: ${candidate.name}` : null;
    },
    read() {
      const offer = current();
      return offer && { kind: 'issued-dungeon-feats', mode: offer.mode, runId: offer.runId, revision: offer.revision,
        phase: 'ready', offers: [offer] };
    },
    open(offer, returnFocus) {
      const fresh = current();
      if (!fresh || fresh.runId !== offer.runId || fresh.revision !== offer.revision) return;
      openFeatPicker(dialogs, fresh, {
        async read() { return current(); },
        async confirm(choice) {
          if (choice.mode !== 'issued-dungeon' || choice.heroId !== 'fighter' || choice.earnedTier !== 2) return 'stale';
          return session.confirmIssuedFeat(choice.runId, choice.revision, choice.candidateId);
        },
      }, returnFocus);
    },
  };
}
