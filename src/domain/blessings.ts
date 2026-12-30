import { blessingCatalog, type BlessingDef, type BlessingId } from '../content/blessings';
import { HERO_IDS } from '../content/constants';
import type { ItemOwnership } from '../content/itemTypes';
import type { ContentCatalog } from '../content/types';
import { isDenseArray } from './validation';

const isBlessing = (id: unknown): id is BlessingId => typeof id === 'string' && Object.hasOwn(blessingCatalog, id);

/** Each blessing once per run, and never more blessings than guardians beaten. */
export function readBlessings(value: unknown, guardians: number): readonly BlessingId[] | null {
  if (!isDenseArray(value, Math.min(guardians, Object.keys(blessingCatalog).length))) return null;
  const blessings: BlessingId[] = [];
  for (const id of value) {
    if (!isBlessing(id) || blessings.includes(id)) return null;
    blessings.push(id);
  }
  return blessings;
}
export function blessingsOnOffer(taken: readonly BlessingId[], guardians: number, hurt: boolean): BlessingDef[] {
  return taken.length >= guardians ? [] : Object.values(blessingCatalog).filter(({ id, stat }) => !taken.includes(id) && (stat || hurt));
}
/** Remove one consumable (by item ID) or one unworn piece of equipment (by instance ID). Null when neither is owned. */
export function payWithItem(ownership: ItemOwnership, payment: string): ItemOwnership | null {
  if (ownership.consumables.some(stack => stack.itemId === payment)) return { ...ownership, consumables: ownership.consumables.flatMap(stack =>
    stack.itemId !== payment ? [stack] : stack.quantity > 1 ? [{ ...stack, quantity: stack.quantity - 1 }] : []) };
  if (!ownership.equipment.some(item => item.instanceId === payment) || ownership.assignments.some(item => item.instanceId === payment)) return null;
  return { ...ownership, equipment: ownership.equipment.filter(item => item.instanceId !== payment) };
}
/** Project from the authored catalog each time, so nothing accumulates. */
export function projectBlessings(catalog: ContentCatalog, blessings: readonly BlessingId[] = []): ContentCatalog {
  const raised = blessings.flatMap(id => blessingCatalog[id].stat ?? []);
  if (!raised.length) return catalog;
  const heroes = { ...catalog.heroes };
  for (const heroId of HERO_IDS) {
    const stats = { ...heroes[heroId].stats };
    for (const stat of raised) stats[stat]++;
    heroes[heroId] = { ...heroes[heroId], stats };
  }
  return { ...catalog, heroes };
}
