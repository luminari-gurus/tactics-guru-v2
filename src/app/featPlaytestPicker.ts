import { SPRING_ATTACK_CANDIDATE } from '../domain/springAttackScope';
import { classFeatCandidates } from '../content/classFeatCandidates';
import type { HeroId } from '../content/types';
import { qualifiedL10Offers } from '../domain/classFeatL10Qualification';
import type { DungeonFeatRest } from '../domain/dungeonFeatJourney';
import type { Choice, Journey } from '../domain/featJourney';
import type { ShortFeatRest } from '../domain/shortFeatJourney';
import type { WriteResult } from '../persistence/featPlaytestStore';
import type { BattleDialogs } from '../ui/dialogs';
import { openFeatPicker } from '../ui/featPicker';
import type { FeatEntryProjection, ShortRunFeatEntryPort } from '../ui/featPickerEntry';
import type { FeatPickerOffer } from '../ui/featPickerState';
import { previewCards, fighterL10Cards, mageL10Cards, rangerL10Cards, passiveDetail } from '../ui/localFeatCards';

export type LocalGame = Journey<DungeonFeatRest> | Journey<ShortFeatRest>;
const cards = { ...previewCards, ...fighterL10Cards, ...mageL10Cards, ...rangerL10Cards };

export function localPicks(state: LocalGame): FeatEntryProjection | null {
  if (state.battle || state.ended) return null;
  const mode = 'view' in state ? 'local-dungeon' : 'short-run';
  const phase = 'view' in state ? state.save.world.phase : state.save.phase;
  if (phase === 'defeat') return null;
  const { id: runId, revision } = state;
  const offers: FeatPickerOffer[] = [];
  for (const ledger of state.ledgers) {
    const { offer, pending } = qualifiedL10Offers(ledger);
    if (!offer || !offer.options.every(row => cards[row.id])) continue;
    const { heroId } = ledger;
    offers.push({ mode, runId, revision, heroId, heroLabel: heroId[0].toUpperCase() + heroId.slice(1),
      tier: offer.earnedTier, remaining: pending,
      cards: offer.options.map(({ id, name, tier }) => ({ id, label: name, tier, ...cards[id] })) });
  }
  return { kind: 'opt-in-local-feats', mode, runId, revision, phase, offers };
}

export function learnedPassives(state: LocalGame, hero: HeroId) {
  return state.ledgers.find(row => row.heroId === hero)?.picks.flatMap(({ candidateId }) => {
    const card = cards[candidateId];
    const option = classFeatCandidates.find(row => row.id === candidateId);
    return option && card?.kind === 'Passive' ? [passiveDetail(option.name, card)] : [];
  }) ?? [];
}

export function featPlaytestPicker(dialogs: BattleDialogs, current: () => LocalGame | null,
  commit: (choice: Choice) => Promise<WriteResult>, refresh: () => Promise<void>): ShortRunFeatEntryPort {
  function read() {
    const state = current();
    return state && localPicks(state);
  }
  return {
    read,
    learnedLabel(hero) {
      // Spring Attack is a compound command, so it has no ordinary ability ID.
      const learned = current()?.ledgers.find(row => row.heroId === hero)?.picks;
      return learned?.some(pick => pick.candidateId === SPRING_ATTACK_CANDIDATE)
        ? 'Spring Attack · ' + cards[SPRING_ATTACK_CANDIDATE].effect : null;
    },
    readBoundary() {
      const state = current();
      if (!state || !('snapshot' in state) || state.battle || state.ended) return null;
      return { mode: 'short-run', runId: state.id, seed: state.seed, revision: state.revision,
        encounterIndex: state.save.encounterIndex, phase: state.save.phase };
    },
    open(offer, focus) {
      const latest = () => read()?.offers.find(row => row.heroId === offer.heroId && row.runId === offer.runId &&
        row.mode === offer.mode) ?? null;
      if (latest()?.revision !== offer.revision) return;
      openFeatPicker(dialogs, offer, {
        async read() { await refresh(); return latest(); },
        async confirm({ mode, runId, revision, heroId, earnedTier, candidateId }) {
          const active = latest();
          if (!active || active.mode !== mode || active.runId !== runId || active.revision !== revision ||
              active.heroId !== heroId || active.tier !== earnedTier || !active.cards.some(c => c.id === candidateId)) return 'stale';
          const result = await commit({ type: 'pick', heroId, earnedTier, candidateId });
          return result === 'committed' ? 'saved' : result === 'failed' ? 'refused' : result;
        },
      }, focus);
    },
  };
}
