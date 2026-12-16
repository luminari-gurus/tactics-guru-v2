import type { Presentation } from '../../../src/app/BattleSession';
import { DungeonSession } from '../../../src/app/DungeonSession';
import { hashJson } from '../../../src/domain/contentIdentity';
import { dungeonBoundary, freshRankedDungeon } from '../../../src/domain/dungeon';
import { rankedDungeonRuleset } from '../../../src/domain/rankedDungeonVersions';
import type { DungeonEncounterPolicy } from '../../../src/domain/dungeonEncounters';
import { utf8Bytes } from '../../../src/domain/dungeonSaveEnvelope';
import { verifyRankedDungeonReplay, type RankedDungeonReplay } from '../../../src/domain/rankedDungeonReplay';
import { dungeonProgressStats } from '../../../src/domain/runStats';
import { createDungeonStorage, serializeBrowserDungeonWrite } from '../../../src/persistence/dungeonStorage';
import type { RankedDungeonAttempt } from '../../../src/domain/rankedDungeon';

export function verifyInBrowser(fixture: RankedDungeonReplay, attempt: RankedDungeonAttempt) {
  return verifyRankedDungeonReplay(JSON.stringify(fixture), attempt, attempt.playerId);
}

function requireAccepted<T>(value: T, message: string): asserts value is NonNullable<T> {
  if (!value) throw Error(message);
}

/** Drive the production owners with real browser storage, stopping at the fixture reload marker. */
export async function playInBrowser(fixture: RankedDungeonReplay & { encounterPolicy: DungeonEncounterPolicy },
  stage: 'beforeReload' | 'afterReload' | 'uninterrupted') {
  const storage = createDungeonStorage();
  const ruleset = rankedDungeonRuleset(fixture.rulesetId);
  if (!ruleset || ruleset.encounterPolicy !== fixture.encounterPolicy) throw Error(`Unknown fixture ruleset ${fixture.rulesetId}`);
  const start = freshRankedDungeon(fixture.runId, fixture.seed, ruleset);
  const session = new DungeonSession(start, storage, null, () => 0, serializeBrowserDungeonWrite);
  const battles = [];
  let firstGroup = 0, firstDecision = 0;
  try {
    const needsResume = stage === 'afterReload';
    if (needsResume) {
      firstGroup = fixture.inputs.findIndex(input => input.type === 'combat' && input.decisions.some(d => d.type === 'reload'));
      const group = fixture.inputs[firstGroup];
      if (group?.type !== 'combat') throw Error('Missing fixture reload marker');
      firstDecision = group.decisions.findIndex(d => d.type === 'reload') + 1;
      requireAccepted(session.continue(session.inspect(), 'primary'), session.status);
    } else {
      requireAccepted(await session.save(), session.status);
    }
    const resumedStateHash = needsResume ? hashJson(session.snapshot) : null;

    for (let i = firstGroup; i < fixture.inputs.length; i++) {
      const input = fixture.inputs[i];
      if (input.type === 'walk') {
        for (const destination of input.cells) {
          requireAccepted(await session.step({ ...session.spatialBoundary, destination }), session.status);
        }
      } else if (input.type === 'item') {
        requireAccepted(await session.dispatch({ ...dungeonBoundary(session.snapshot), ...input.choice }), session.status);
      } else {
        const battle = await session.startEncounter();
        requireAccepted(battle, session.status);
        if (battle.resumed !== (needsResume && i === firstGroup)) throw Error('Unexpected battle resume mode');
        const advanceEnemies = () => {
          while (battle.phase === 'enemy') {
            const next = battle.nextEnemy();
            requireAccepted(next, battle.error ?? 'Enemy turn stalled');
            battle.finishPresentation(next.token);
          }
        };
        for (const decision of input.decisions.slice(i === firstGroup ? firstDecision : 0)) {
          advanceEnemies();
          if (battle.phase !== 'player') throw Error('Expected a player decision');
          if (decision.type === 'reload') {
            if (stage === 'uninterrupted') continue;
            await session.flushPlaytime();
            const text = storage.lastSavedText();
            requireAccepted(text, session.status);
            return { battles, checkpoint: { stateHash: hashJson(session.snapshot), bytes: utf8Bytes(text) } };
          }
          if (decision.unitId !== battle.active.id) throw Error('Unexpected active unit');
          if (decision.type !== 'undoMove' && !battle.prepare(decision).ok) throw Error('Player decision rejected');
          const accepted: Presentation | null = decision.type === 'undoMove' ? battle.undoMove() : battle.confirm();
          requireAccepted(accepted, 'Player decision not confirmed');
          battle.finishPresentation(accepted.token);
          await session.flushPlaytime();
        }
        advanceEnemies();
        await session.flushPlaytime();
        if (battle.state.outcome === 'ongoing') throw Error('Incomplete battle');
        const completed = session.completedBattle as { selection: { kind: string } } | null;
        requireAccepted(completed, session.status);
        battles.push({ depth: session.snapshot.depth, kind: completed.selection.kind, outcome: battle.state.outcome,
          stateHash: hashJson(battle.state), ...dungeonProgressStats(session.snapshot) });
      }
    }
    const terminal = session.snapshot;
    return { battles, resumedStateHash, outcome: terminal.phase, depth: terminal.depth,
      score: dungeonProgressStats(terminal), stateHash: hashJson(terminal) };
  } finally {
    session.dispose();
  }
}
