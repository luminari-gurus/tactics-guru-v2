import { bothDungeonSlotsMissing, resumableDungeonSlot, sameDungeonSlot, type DungeonInspection, type DungeonSlot, type ReviewedDungeonSlot } from '../persistence/dungeonStorage';

export type MenuDungeonReview = Partial<Record<DungeonSlot, ReviewedDungeonSlot>>;

export function captureMenuDungeonReview(review: DungeonInspection): MenuDungeonReview {
  const capture = (slot: DungeonInspection[DungeonSlot]): ReviewedDungeonSlot => ({
    status: slot.status, text: slot.text, checkpoint: slot.status === 'valid' ? slot.checkpoint : undefined,
  });
  return { primary: capture(review.primary), backup: capture(review.backup) };
}

export function newDungeonEntryAction(current: DungeonInspection, approved: MenuDungeonReview | null) {
  const matches = sameDungeonSlot(current.primary, approved?.primary) && sameDungeonSlot(current.backup, approved?.backup);
  if (matches || bothDungeonSlotsMissing(current)) return 'replace';
  if (approved || resumableDungeonSlot(current)) return 'confirm';
  // Preserve unreadable saves when starting without a replacement review.
  if (Object.values(current).some(slot => slot.status === 'invalid' || slot.status === 'unavailable')) return 'unsaved';
  return 'replace';
}

export function workshopReminder(review: DungeonInspection) {
  const slot = resumableDungeonSlot(review);
  const save = slot && review[slot];
  return save?.status === 'valid' && save.state.workshops && !save.state.profileStash
    ? 'Continue first to collect any undelivered workshop item. Starting a new game or signing in can lose it.' : '';
}
