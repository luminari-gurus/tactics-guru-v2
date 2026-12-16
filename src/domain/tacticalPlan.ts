import type { ContentCatalog } from '../content/types';
import { previewAbility } from './combat';
import { previewMovePosition, type MovePreview } from './grid';
import type { BattleState, Command } from './types';

type Move = Extract<Command, { type: 'move' }>;
type Ability = Extract<Command, { type: 'useAbility' }>;

/** A move that can damage the actor must be reviewed and resolved separately
 * before the player chooses an ability from the actual surviving state. */
export function planMoveHazardReason(preview: MovePreview) {
  return preview.spikeCells?.length ? 'spikeGrowthMoveFirst' as const :
    preview.hazardHits?.length ? 'terrainHazardMoveFirst' as const : null;
}

/** Check both components against one snapshot without changing it or drawing RNG. */
export function previewTacticalPlan(state: BattleState, move: Move, ability: Ability, catalog: ContentCatalog) {
  if (move.unitId !== ability.unitId) return { ok: false, reason: 'notActiveUnit' } as const;
  const moved = previewMovePosition(state, move, catalog);
  if (!moved.ok) return moved;
  const reason = planMoveHazardReason(moved.preview);
  if (reason) return {ok:false,reason} as const;
  const preview = previewAbility(moved.projectedState, ability, catalog);
  if (!preview.ok) return preview;
  return { ok: true, move, ability, preview } as const;
}
