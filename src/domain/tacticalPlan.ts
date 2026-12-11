import type { ContentCatalog } from '../content/types';
import { previewAbility } from './combat';
import { previewMovePosition } from './grid';
import type { BattleState, Command } from './types';

type Move = Extract<Command, { type: 'move' }>;
type Ability = Extract<Command, { type: 'useAbility' }>;

/** Check both components against one snapshot without changing it or drawing RNG. */
export function previewTacticalPlan(state: BattleState, move: Move, ability: Ability, catalog: ContentCatalog) {
  if (move.unitId !== ability.unitId) return { ok: false, reason: 'notActiveUnit' } as const;
  const moved = previewMovePosition(state, move, catalog);
  if (!moved.ok) return moved;
  if (moved.preview.spikeCells) return {ok:false,reason:'spikeGrowthMoveFirst'} as const;
  const preview = previewAbility(moved.projectedState, ability, catalog);
  if (!preview.ok) return preview;
  return { ok: true, move, ability, preview } as const;
}
