import { classFeatCandidates } from '../content/classFeatCandidates';
import type { DungeonSession } from './DungeonSession';
import type { BattleDialogs } from '../ui/dialogs';
import { openFeatPicker } from '../ui/featPicker';
import type { FeatEntryPort } from '../ui/featPickerEntry';
import type { FeatPickerOffer } from '../ui/featPickerState';
import { fighterFirstFeatCards } from '../ui/fighterFirstFeatCards';

/** Synthetic Continue host only. No route or live account installs this port. */
export function issuedDungeonFeatPicker(session: DungeonSession, dialogs: BattleDialogs): FeatEntryPort {
  function current(heroId: FeatPickerOffer['heroId']): FeatPickerOffer | null {
    const { id, revision } = session.spatialBoundary;
    if (heroId === 'mage') {
      const frost = session.issuedMageOffer?.options.find(option => option.id === 'class-feat:mage:frost-snare');
      if (!frost) return null;
      return { mode: 'issued-dungeon', runId: id, revision, heroId, heroLabel: 'Mage', tier: 2, remaining: 1,
        cards: [{ id: frost.id, label: frost.name, tier: frost.tier, kind: 'Active', timing: 'One action.',
          effect: 'Blocks movement until the enemy ends its next turn. No damage or roll.',
          targeting: 'One enemy 2–4 tiles away in line of sight.', limits: 'Ends early if the Mage or target falls.' }] };
    }
    if (heroId === 'ranger') {
      const mark = session.issuedRangerOffer?.options.find(option => option.id === 'class-feat:ranger:mark-target');
      if (!mark) return null;
      return { mode: 'issued-dungeon', runId: id, revision, heroId, heroLabel: 'Ranger', tier: 2, remaining: 1,
        cards: [{ id: mark.id, label: mark.name, tier: mark.tier, kind: 'Active', timing: 'One action.',
          effect: 'The next player attack roll against this enemy gains +2 accuracy.',
          targeting: 'One enemy 2–5 tiles away in line of sight.', limits: 'Consumed even on a miss.' }] };
    }
    if (heroId !== 'fighter') return null;
    const offer = session.issuedFeatReview?.offer;
    if (!offer || offer.earnedTier !== 2 || !offer.options.every(({ id }) => Object.hasOwn(fighterFirstFeatCards, id))) return null;
    return { mode: 'issued-dungeon', runId: id, revision, heroId: 'fighter', heroLabel: 'Fighter', tier: 2, remaining: 1,
      cards: offer.options.map(({ id, tier, name }) => ({ id, tier, label: name, ...fighterFirstFeatCards[id] })) };
  }
  return {
    issuedDungeon: true,
    learnedLabel(hero) {
      const pick = session.issuedFeatReview?.pick;
      if (!pick) return null;
      const candidate = classFeatCandidates.find(option => option.heroId === hero && option.id === pick.candidateId);
      return candidate ? `Tier ${pick.earnedTier} feat: ${candidate.name}` : null;
    },
    read() {
      const offer = current('fighter');
      const others = [current('ranger'), current('mage')].filter(option => option !== null);
      return offer && { kind: 'issued-dungeon-feats', mode: offer.mode, runId: offer.runId, revision: offer.revision,
        phase: 'ready', offers: [offer, ...others] };
    },
    open(offer, returnFocus) {
      const fresh = current(offer.heroId);
      if (!fresh || fresh.runId !== offer.runId || fresh.revision !== offer.revision) return;
      openFeatPicker(dialogs, fresh, {
        async read() { return current(offer.heroId); },
        async confirm(choice) {
          if (choice.mode !== 'issued-dungeon' || choice.heroId !== fresh.heroId || choice.earnedTier !== 2 ||
              !fresh.cards.some(card => card.id === choice.candidateId)) return 'stale';
          return session.confirmIssuedFeat(choice.runId, choice.revision, choice.candidateId);
        },
      }, returnFocus);
    },
  };
}
