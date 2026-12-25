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
      const offer = session.issuedMageOffer;
      if (offer?.earnedTier !== 2) return null;
      const frost = offer.options.find(option => option.id === 'class-feat:mage:frost-snare');
      if (!frost) return null;
      return { mode: 'issued-dungeon', runId: id, revision, heroId, heroLabel: 'Mage', tier: 2, remaining: 1,
        cards: [{ id: frost.id, label: frost.name, tier: frost.tier, kind: 'Active', timing: 'One action.',
          effect: 'Blocks movement until the enemy ends its next turn. No damage or roll.',
          targeting: 'One enemy 2–4 tiles away in line of sight.', limits: 'Ends early if the Mage or target falls.' }] };
    }
    if (heroId === 'ranger') {
      const offer = session.issuedRangerOffer;
      if (offer?.earnedTier !== 2) return null;
      const mark = offer.options.find(option => option.id === 'class-feat:ranger:mark-target');
      if (!mark) return null;
      return { mode: 'issued-dungeon', runId: id, revision, heroId, heroLabel: 'Ranger', tier: 2, remaining: 1,
        cards: [{ id: mark.id, label: mark.name, tier: mark.tier, kind: 'Active', timing: 'One action.',
          effect: 'The next player attack roll against this enemy gains +2 accuracy.',
          targeting: 'One enemy 2–5 tiles away in line of sight.', limits: 'Consumed even on a miss.' }] };
    }
    if (heroId !== 'fighter') return null;
    const offer = session.issuedFighterOffer;
    if (offer?.earnedTier !== 2) return null;
    const wind = offer.options.find(option => option.id === 'class-feat:fighter:second-wind');
    if (!wind) return null;
    return { mode: 'issued-dungeon', runId: id, revision, heroId: 'fighter', heroLabel: 'Fighter', tier: 2, remaining: 1,
      cards: [{ id: wind.id, tier: wind.tier, label: wind.name, ...fighterFirstFeatCards[wind.id] }] };
  }
  return {
    issuedDungeon: true,
    learnedLabel(hero) {
      const ids = session.issuedCandidates;
      const learned = classFeatCandidates.filter(option => option.heroId === hero && ids.includes(option.id));
      return learned.map(option => `Tier ${option.tier} feat: ${option.name}`).join(' · ') || null;
    },
    read() {
      const offers = [current('fighter'), current('ranger'), current('mage')].filter(option => option !== null);
      const first = offers[0];
      return first ? { kind: 'issued-dungeon-feats', mode: first.mode, runId: first.runId, revision: first.revision,
        phase: 'ready', offers } : null;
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
