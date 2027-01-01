import { qualifiedL10Offers } from '../domain/classFeatL10Qualification';
import { dungeonFeatJourney } from '../domain/dungeonFeatJourney';
import { shortFeatJourney } from '../domain/shortFeatJourney';
import { createFeatPlaytestStore, type FeatMode, type FeatReview, type WriteResult } from '../persistence/featPlaytestStore';
import type { LocalGame } from './featPlaytestPicker';

type DungeonAction = Parameters<typeof dungeonFeatJourney.next>[1];
type ShortAction = Parameters<typeof shortFeatJourney.next>[1];
type Action = Extract<ShortAction, { type: 'turn' | 'pick' }> |
  { type: 'dungeon'; action: DungeonAction } | { type: 'run'; action: ShortAction };

export function featPlaytestSession(mode: FeatMode, permission: 'start' | 'resume') {
  let live = true;
  let current: FeatReview<LocalGame> | null = null;
  let busy = false;
  const rules = mode === 'short-run' ? shortFeatJourney : dungeonFeatJourney;
  const store = createFeatPlaytestStore<LocalGame, Action>({
    ...rules,
    async next(state, action) {
      if ('view' in state) return action.type === 'run' ? null :
        dungeonFeatJourney.next(state, action.type === 'dungeon' ? action.action : action);
      return action.type === 'dungeon' ? null :
        shortFeatJourney.next(state, action.type === 'run' ? action.action : action);
    },
  }, () => live ? permission : 'closed');
  const game = () => current?.status === 'current' ? current.state : null;

  async function refresh() {
    const next = await store.review();
    if (!live || busy) return;
    current = next;
  }
  async function change(operation: (pair: FeatReview<LocalGame>) => Promise<WriteResult>): Promise<WriteResult> {
    if (busy || !live || !current) return 'stale';
    busy = true;
    try {
      const result = await operation(current);
      if (result === 'failed') return result;
      const checked = await store.review();
      current = live ? checked : null;
      if (result === 'committed' && (!current || current.status !== 'current' || !store.wasPublished(current)))
        return 'uncertain';
      return result;
    } catch {
      current = null;
      return 'uncertain';
    } finally { busy = false; }
  }
  return {
    refresh, game,
    review: () => current,
    get busy() { return busy; },
    dispose() { live = false; current = null; },
    start: () => change(pair => store.start(pair, crypto.randomUUID(), crypto.getRandomValues(new Uint32Array(1))[0])),
    recover: () => change(store.recover),
    apply: (action: Action) => change(pair => store.advance(pair, action)),
  };
}

export function gainedPick(before: LocalGame, after: LocalGame) {
  return before.battle && !after.battle && !after.ended && before.id === after.id && before.revision + 1 === after.revision &&
    after.ledgers.some((hero, i) => qualifiedL10Offers(hero).pending > qualifiedL10Offers(before.ledgers[i]).pending);
}
