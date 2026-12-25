import { issuedBattleLimit, rankedDungeonReplayLimits, replayFirstDungeonCombatPrefix } from '../domain/rankedDungeonReplay';
import type { Command, ReplayCommand } from '../domain/types';
import { acceptBattleStats, dungeonProgressStats } from '../domain/runStats';
import { issuedDecision, issuedEncounterEntry, type IssuedStep } from '../domain/issuedDungeonEncounter';

import { BattleSession } from './BattleSession';
import type { DungeonSession } from './DungeonSession';

// Keep both stores at rest during synthetic play. Only a complete, replayed
// encounter can advance them. The earlier local prefix remains read-only.
function encounter(session: DungeonSession, steps: readonly IssuedStep[]) {
  const pick = session.issuedFeatReview?.pick;
  if (!pick || pick.earnedTier !== 2 || !steps.length || steps.length > rankedDungeonReplayLimits.inputs) return null;
  const checkpoint = session.snapshot;
  const wins = dungeonProgressStats(checkpoint).battlesWon;
  const ids = session.issuedCandidates;
  if (wins >= issuedBattleLimit || (wins >= 2 && ids.length !== 3) ||
      (wins === 0 && checkpoint.party.some(hero => hero.level !== (hero.heroId === 'fighter' ? 2 : 1)))) return null;
  const entry = issuedEncounterEntry(checkpoint, steps, ids);
  return entry && { ...entry, pick, ids };
}

export function openIssuedDungeonCombat(session: DungeonSession, path: readonly IssuedStep[]) {
  const steps = [...path];
  const opened = encounter(session, steps);
  if (!opened) return null;
  const { source } = opened;
  const checkpoint = session.spatialBoundary;
  const current = () => session.spatialBoundary.id === checkpoint.id &&
    session.spatialBoundary.revision === checkpoint.revision && session.issuedFeatReview?.pick?.candidateId === opened.pick.candidateId;
  const decisions: ReplayCommand[] = [];
  let live: typeof session.snapshot = opened.entry;
  const battleNumber = dungeonProgressStats(live).battlesWon;
  const battle = new BattleSession(source.catalog, source.state, source.state.seed,
    (state, batch, decision) => {
      if (decision) decisions.push(decision);
      if (battleNumber === 0) return;
      const next = opened.accept(live, state);
      if (next.ok) live = { ...next.state, stats: acceptBattleStats(live.stats!, battleNumber, batch) };
    }, true, source.battlefield);
  return {
    get state() { return battle.state; },
    get events() { return battle.events; },
    get active() { return battle.active; },
    act(command?: Command) {
      if (!current() || (command && !issuedDecision(command, opened.ids))) return false;
      const result = command ? battle.prepare(command).ok && battle.confirm() : battle.nextEnemy();
      if (!result) return false;
      battle.finishPresentation(result.token);
      return true;
    },
    async finish() {
      if (!current() || battleNumber === 0 || battle.state.outcome === 'ongoing' ||
          live.phase !== (battle.state.outcome === 'playerWin' ? 'ready' : 'defeat')) return 'refused';
      return session.saveIssuedEncounter(checkpoint, live, [
        ...steps.map(destination => typeof destination === 'number' ? { type: 'walk' as const, destination } : destination),
        ...decisions.map(decision => ({ type: 'combat' as const, decision })),
      ]);
    },
    replay() {
      if (!current()) return null;
      const rebuilt = encounter(session, steps);
      if (!rebuilt) return null;
      return replayFirstDungeonCombatPrefix(rebuilt.entry, decisions);
    },
  };
}
