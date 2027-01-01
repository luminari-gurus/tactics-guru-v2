import type { BattlefieldDescriptor } from './battlefield';
import type { RunStats } from './runStats';
import type { ContentCatalog, HeroId } from '../content/types';
import { readReplay } from './battle';
import { chooseQualifiedL10Candidate, qualifiedL10Offers } from './classFeatL10Qualification';
import type { ClassFeatLedger } from './classFeatProgression';
import type { ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { DRAUGHT_REPLAY_FORMAT_VERSION, REPLAY_FORMAT_VERSION } from './constants';
import { canonical, hashJson } from './contentIdentity';
import { utf8Bytes } from './dungeonSaveEnvelope';
import { replayCommandSequence } from './turns';
import type { BattleState, ReplayCommand } from './types';
import { hasShape } from './validation';

export interface Rest {
  id: string;
  seed: number;
  revision: number;
  ended: boolean;
  text: string;
  ledgers: readonly ClassFeatLedger[];
}
export type Choice = { type: 'pick'; heroId: HeroId; earnedTier: number; candidateId: string };
interface Entry {
  initial: BattleState;
  battlefield: BattlefieldDescriptor;
  catalog: ContentCatalog;
  tracking?: { origin: RunStats; battle: number };
}
export type JourneyAction<A> = A | Choice | { type: 'turn'; command: ReplayCommand };
export type Journey<T extends Rest> = T & {
  battle: (Entry & { destination: number | null; commands: readonly ReplayCommand[]; state: BattleState; stats?: RunStats }) | null;
};
interface Adapter<T extends Rest, A> {
  mode: ClassFeatSaveContext['mode'];
  limit: number;
  fresh(id: string, seed: number): string | null;
  readRest(text: string): T | null;
  pick(rest: T, ledgers: readonly ClassFeatLedger[]): string | null;
  prepare(rest: T, action: A): string | { destination: number | null } | null;
  enter(rest: T, destination: number | null): Promise<Entry | null>;
  terminal?(rest: T, final: BattleState): boolean;
  settle(rest: T, destination: number | null, final: BattleState, revision: number, stats?: RunStats): string | null;
}

/** An active record contains the complete resting origin and accepted inputs.
 * Rebuild the encounter and roster on every read. No saved catalog, RNG, HP
 * or screen state can override replay. Each command advances the slot once. */
export function featJourney<T extends Rest, A extends { type: 'step' | 'begin' | 'item' }>(adapter: Adapter<T, A>) {
  const kind = 'tactics-guru:' + adapter.mode + ':feat-encounter';
  function encode(origin: string, destination: number | null, initial: BattleState, commands: readonly ReplayCommand[]) {
    const body = { kind, format: 1, origin, destination, entry: hashJson(initial), commands };
    const text = canonical({ ...body, digest: hashJson(body) });
    return utf8Bytes(text) <= adapter.limit ? text : null;
  }
  function replay({ initial, catalog, tracking }: Entry, commands: unknown) {
    const format = initial.draughts ? DRAUGHT_REPLAY_FORMAT_VERSION : REPLAY_FORMAT_VERSION;
    const record = readReplay({ format, versions: initial.versions, initial, commands }, catalog);
    if (!record.ok) return null;
    const result = replayCommandSequence(initial, record.replay.commands, catalog, tracking);
    return result.ok ? { state: result.state, stats: result.stats, commands: record.replay.commands } : null;
  }
  async function read(text: string): Promise<Journey<T> | null> {
    if (text.length > adapter.limit || utf8Bytes(text) > adapter.limit) return null;
    try {
      const raw: unknown = JSON.parse(text);
      if (!hasShape(raw, ['kind','format','origin','destination','entry','commands','digest']) || raw.kind !== kind) {
        const rest = adapter.readRest(text);
        return rest && { ...rest, battle: null };
      }
      const { origin, destination } = raw;
      if (typeof origin !== 'string' || destination !== null && typeof destination !== 'number') return null;
      const rest = adapter.readRest(origin);
      if (!rest || rest.ended) return null;
      const entry = await adapter.enter(rest, destination);
      if (!entry) return null;
      const result = replay(entry, raw.commands);
      if (!result || encode(origin, destination, entry.initial, result.commands) !== text) return null;
      const revision = rest.revision + 1 + result.commands.length;
      if (!Number.isSafeInteger(revision)) return null;
      const ended = result.state.outcome !== 'ongoing';
      if (ended && !adapter.terminal?.(rest, result.state)) return null;
      return { ...rest, revision, ended, battle: { ...entry, destination, ...result } };
    } catch { return null; }
  }
  async function next(current: Journey<T>, action: JourneyAction<A>): Promise<string | null> {
    if (current.ended || !Number.isSafeInteger(current.revision + 1)) return null;
    const { battle, text } = current;
    if (battle) {
      if (action.type !== 'turn') return null;
      const result = replay(battle, [...battle.commands, action.command]);
      if (!result) return null;
      if (result.state.outcome === 'ongoing' || adapter.terminal?.(current, result.state)) return encode(text, battle.destination, battle.initial, result.commands);
      const rest = adapter.readRest(text);
      return rest && adapter.settle(rest, battle.destination, result.state, current.revision + 1, result.stats);
    }
    if (action.type === 'turn') return null;
    if (action.type === 'pick') {
      const ledgers = [...current.ledgers];
      const index = ledgers.findIndex(row => row.heroId === action.heroId);
      if (index < 0 || !qualifiedL10Offers(ledgers[index]).pending) return null;
      const { heroId, earnedTier, candidateId } = action;
      const pick = chooseQualifiedL10Candidate(ledgers[index], { heroId, earnedTier, candidateId });
      if (!pick.ok) return null;
      ledgers[index] = pick.ledger;
      return adapter.pick(current, ledgers);
    }
    const result = adapter.prepare(current, action);
    if (!result || typeof result === 'string') return result;
    const entry = await adapter.enter(current, result.destination);
    return entry && encode(text, result.destination, entry.initial, []);
  }
  return { mode: adapter.mode, fresh: adapter.fresh, read, next };
}
