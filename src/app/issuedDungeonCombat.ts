import { dungeonBattle, stepDungeon } from '../domain/dungeon';
import { rankedDungeonReplayLimits, replayFirstDungeonCombatPrefix } from '../domain/rankedDungeonReplay';
import type { Command, ReplayCommand } from '../domain/types';
import { dungeonContent } from '../content/dungeon';
import { projectClassFeatHero } from '../domain/classFeatHeroProjection';
import { fighterSecondWindAction } from '../domain/classFeatL10PlaytestProjection';

import { BattleSession } from './BattleSession';
import type { DungeonSession } from './DungeonSession';

// The issued journal and primary remain at the resting checkpoint. Only the
// synthetic host can supply the issued policy. No ordinary admission or save.
function encounter(session: DungeonSession, cells: readonly number[]) {
  const pick = session.issuedFeatReview?.pick;
  const action = pick && fighterSecondWindAction(pick.candidateId);
  if (!action || pick.earnedTier !== 2 || !cells.length ||
      cells.length > rankedDungeonReplayLimits.inputs) return null;
  let entry = session.snapshot;
  if (!entry.stats || entry.floors.some(floor => floor.completed) ||
      entry.party.some(hero => hero.level !== (hero.heroId === 'fighter' ? 2 : 1))) return null;
  for (const destination of cells) {
    const next = stepDungeon(entry, { id: entry.id, revision: entry.revision, depth: entry.depth, destination });
    if (!next.ok) return null;
    entry = next.state;
  }
  if (entry.phase !== 'battle' || !entry.activeBattle) return null;
  // Rebuild Fighter from the starter pair and the issued choice. Legacy
  // learned[] already grants Second Wind at L2 and cannot authorize it here.
  const fighter = entry.party.find(hero => hero.heroId === 'fighter');
  if (!fighter || !fighter.hp) return null;
  const { heroId, xp, hp } = fighter;
  const projected = projectClassFeatHero({ heroId, xp, hp }, heroId, dungeonContent.catalog);
  if (!projected || projected.level !== fighter.level || projected.maxHp !== fighter.maxHp) return null;
  const learned = [...projected.initialAbilities, action].sort();
  entry = { ...entry, party: entry.party.map(hero => hero.heroId === heroId ? { ...hero, learned } : hero) };
  return { entry, pick };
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
  const battle = new BattleSession(source.catalog, source.state, source.state.seed,
    (_, __, decision) => { if (decision) decisions.push(decision); }, true, source.battlefield);
  return {
    get state() { return battle.state; },
    get active() { return battle.active; },
    act(command?: Command) {
      if (!current()) return false;
      const result = command ? battle.prepare(command).ok && battle.confirm() : battle.nextEnemy();
      if (!result) return false;
      battle.finishPresentation(result.token);
      return true;
    },
    replay() {
      if (!current()) return null;
      const rebuilt = encounter(session, cells);
      if (!rebuilt) return null;
      return replayFirstDungeonCombatPrefix(rebuilt.entry, decisions);
    },
  };
}
