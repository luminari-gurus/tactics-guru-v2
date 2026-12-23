import type { CellPosition, ContentCatalog, MapRecord, TerrainHazard, TerrainHazardTrigger } from '../content/types';

/** One resolved hazard hook: the tile, the lifecycle trigger that fired, and its fixed damage. */
export type TerrainHazardHit = {
  readonly cell: CellPosition;
  readonly trigger: TerrainHazardTrigger;
  readonly damage: number;
};

const tileKey = (cell: CellPosition): string => `${cell.x},${cell.y}`;
type HazardIndex = ReadonlyMap<string, TerrainHazard>;
type MapHazards = WeakMap<MapRecord, HazardIndex | null>;
// Content is immutable (as required by contentVersion). Key by both terrain
// dictionary and map identity, not map ID: projections can reuse a map while
// changing terrain definitions, or reuse an ID for a different layout.
// Weak keys let discarded battle catalogs/maps be collected.
const hazardIndexes = new WeakMap<ContentCatalog['terrains'], MapHazards | null>();

function hazardsOnMap(map: MapRecord, catalog: ContentCatalog): HazardIndex | null {
  const { terrains } = catalog;
  let maps = hazardIndexes.get(terrains);
  if (maps === undefined) {
    maps = Object.values(terrains).some(terrain => terrain.hazard !== undefined) ? new WeakMap() : null;
    hazardIndexes.set(terrains, maps);
  }
  // Ordinary catalogs do not carry any hazard metadata, so never scan tiles.
  if (maps === null) return null;
  let index = maps.get(map);
  if (index === undefined) {
    const hits = new Map<string, TerrainHazard>();
    for (const cell of map.cells) {
      const hazard = terrains[cell.terrainId].hazard;
      if (hazard) hits.set(tileKey(cell), hazard);
    }
    // Cache the absence of hazards too, including unused optional terrain.
    index = hits.size ? hits : null;
    maps.set(map, index);
  }
  return index;
}

/**
 * Crossing and entry hooks for an accepted move path, in path order. Every
 * intermediate hazard cell fires `crossing` once and the destination fires
 * `entry` once; the origin never fires and a destination is never also crossed.
 * A hazard-free path yields an empty list.
 */
export function pathHazardHits(path: readonly CellPosition[], map: MapRecord, catalog: ContentCatalog): TerrainHazardHit[] {
  if (path.length < 2) return [];
  const hazards = hazardsOnMap(map, catalog);
  if (!hazards) return [];
  const hits: TerrainHazardHit[] = [];
  for (let index = 1; index < path.length; index++) {
    const hazard = hazards.get(tileKey(path[index]));
    const trigger: TerrainHazardTrigger = index === path.length - 1 ? 'entry' : 'crossing';
    if (hazard?.triggers.includes(trigger)) hits.push({ cell: { ...path[index] }, trigger, damage: hazard.damage });
  }
  return hits;
}

/** Deterministic damage summary for previews and warnings. Pure data; never
 * resolves triggers, consumes RNG, or mutates state. */
export function summarizeTerrainHazardHits(hits: readonly TerrainHazardHit[]) {
  let total = 0, crossing = 0, entry = 0;
  for (const hit of hits) {
    total += hit.damage;
    if (hit.trigger === 'crossing') crossing++;
    else if (hit.trigger === 'entry') entry++;
  }
  return { total, crossing, entry };
}

/** The end-of-turn hook for a living unit occupying a hazard cell, or null when inert. */
export function endOfTurnHazard(unit: { readonly cell: CellPosition; readonly hp: number },
  map: MapRecord, catalog: ContentCatalog): TerrainHazardHit | null {
  if (unit.hp <= 0) return null;
  const hazard = hazardsOnMap(map, catalog)?.get(tileKey(unit.cell));
  return hazard?.triggers.includes('endOfTurn') ? { cell: { ...unit.cell }, trigger: 'endOfTurn', damage: hazard.damage } : null;
}

/** Preview a landing/turn-end burn after fixed path damage and temporary HP
 * absorption. No burn is possible if the actor cannot survive the path. */
export type TurnEndHazardPreview = { readonly damage: number; readonly lethal: boolean };
export function previewTurnEndHazard(unit: {readonly hp:number; readonly falseLifeHp?:number}, cell:CellPosition,
  map:MapRecord, catalog:ContentCatalog, pathDamage=0): TurnEndHazardPreview | undefined {
  const remaining=unit.hp+(unit.falseLifeHp??0)-pathDamage;
  if (unit.hp<=0 || remaining<=0) return undefined;
  const hit=endOfTurnHazard({cell,hp:remaining},map,catalog);
  return hit ? {damage:hit.damage,lethal:remaining<=hit.damage} : undefined;
}
