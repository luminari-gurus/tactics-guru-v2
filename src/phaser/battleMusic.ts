import type { BattlefieldSource } from '../content/battlefieldTypes';
import type { MapId } from '../content/types';
import { landscapeFor } from './skyBelow';

/** Use the renderer's biome for generated boards and legacy patrols.
 * Named locations have their own themes even when they share scenery. */
export function battleMusic(mapId: MapId, source?: BattlefieldSource) {
  if (source?.kind === 'generated') return source.biome;
  switch (mapId) {
    case 'map:woodland_crossing':
    case 'map:hobgoblin_formation': return 'woodland-crossing';
    case 'map:ruined_approach': return 'ruined-approach';
    case 'map:qbert_pyramid': return 'pyramid';
  }
  const landscape = landscapeFor(mapId, source);
  return landscape === 'valley' ? 'forest-ruins' : landscape ?? null;
}
