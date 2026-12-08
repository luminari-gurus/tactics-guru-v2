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
