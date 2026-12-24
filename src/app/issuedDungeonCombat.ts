import { acceptDungeonBattle, dungeonBattle } from '../domain/dungeon';
import { rankedDungeonReplayLimits, replayFirstDungeonCombatPrefix } from '../domain/rankedDungeonReplay';
import type { Command, ReplayCommand } from '../domain/types';
import { acceptBattleStats, dungeonProgressStats } from '../domain/runStats';
import { issuedDecision, issuedEncounterEntry } from '../domain/issuedDungeonEncounter';

import { BattleSession } from './BattleSession';
import type { DungeonSession } from './DungeonSession';

// Keep both stores at rest during synthetic play. Only a complete, replayed
// second encounter can advance them. The earlier local prefix remains read-only.
function encounter(session: DungeonSession, cells: readonly number[]) {
  const pick = session.issuedFeatReview?.pick;
  if (!pick || pick.earnedTier !== 2 || !cells.length || cells.length > rankedDungeonReplayLimits.inputs) return null;
  const checkpoint = session.snapshot;
  const wins = dungeonProgressStats(checkpoint).battlesWon;
  if (wins > 1 || (wins === 0 && checkpoint.party.some(hero => hero.level !== (hero.heroId === 'fighter' ? 2 : 1)))) return null;
  const entry = issuedEncounterEntry(checkpoint, cells, pick.candidateId);
  return entry && { entry, pick };
}

export function openIssuedDungeonCombat(session: DungeonSession, path: readonly number[]) {
  const cells = [...path];
  const opened = encounter(session, cells);
  if (!opened) return null;
  const source = dungeonBattle(opened.entry);
  if (!source) return null;
  const checkpoint = session.spatialBoundary;
  const current = () => session.spatialBoundary.id === checkpoint.id &&
    session.spatialBoundary.revision === checkpoint.revision && session.issuedFeatReview?.pick?.candidateId === opened.pick.candidateId;
  const decisions: ReplayCommand[] = [];
  let live = opened.entry;
  const battleNumber = dungeonProgressStats(live).battlesWon;
  const battle = new BattleSession(source.catalog, source.state, source.state.seed,
    (state, batch, decision) => {
      if (decision) decisions.push(decision);
      if (battleNumber !== 1) return;
      const next = acceptDungeonBattle(live, state);
      if (next.ok) live = { ...next.state, stats: acceptBattleStats(live.stats!, battleNumber, batch) };
    }, true, source.battlefield);
  return {
    get state() { return battle.state; },
    get active() { return battle.active; },
    act(command?: Command) {
      if (!current() || (command && !issuedDecision(command, opened.pick.candidateId))) return false;
      const result = command ? battle.prepare(command).ok && battle.confirm() : battle.nextEnemy();
      if (!result) return false;
      battle.finishPresentation(result.token);
      return true;
    },
    async finish() {
      if (!current() || battleNumber !== 1 || battle.state.outcome === 'ongoing' ||
          live.phase !== (battle.state.outcome === 'playerWin' ? 'ready' : 'defeat')) return 'refused';
      return session.saveIssuedEncounter(checkpoint, live, [
        ...cells.map(destination => ({ type: 'walk' as const, destination })),
        ...decisions.map(decision => ({ type: 'combat' as const, decision })),
      ]);
    },
    replay() {
      if (!current()) return null;
      const rebuilt = encounter(session, cells);
      if (!rebuilt) return null;
      return replayFirstDungeonCombatPrefix(rebuilt.entry, decisions);
    },
  };
}
