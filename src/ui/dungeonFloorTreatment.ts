import { hashJson } from '../domain/contentIdentity';

/** This version belongs to presentation. Saved layout and encounter identities use their own versions. */
export function floorPatchSeed(floorSeed: number, biomeVersion: string): number {
  return Number.parseInt(hashJson(['dungeon-patches-v1', floorSeed, biomeVersion]).slice(-8), 16);
}

// Hash lattice corners directly so sparse floors can be sampled in any order.
function corner(seed: number, x: number, y: number): number {
  const key = seed ^ Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77);
  const mixed = Math.imul(key ^ (key >>> 16), 0x21f0aaad);
  return ((mixed ^ (mixed >>> 15)) >>> 0) / 0x100000000;
}

export function floorPatch(seed: number, x: number, y: number): 'shade' | 'plain' | 'highlight' {
  const col = Math.floor(x / 4), row = Math.floor(y / 4);
  const u = (x % 4) / 4, v = (y % 4) / 4;
  const top = corner(seed, col, row) * (1 - u) + corner(seed, col + 1, row) * u;
  const bottom = corner(seed, col, row + 1) * (1 - u) + corner(seed, col + 1, row + 1) * u;
  const tone = top * (1 - v) + bottom * v;
  if (tone < 0.40) return 'shade';
  return tone > 0.60 ? 'highlight' : 'plain';
}
