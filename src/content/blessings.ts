export type BlessingId = 'blessing:field_medicine' | 'blessing:aim' | 'blessing:warding';
export interface BlessingDef {
  readonly id: BlessingId;
  readonly label: string;
  readonly effect: string;
  /** Raised by 1 on every hero for the rest of the run. Absent for a blessing that heals at once. */
  readonly stat?: 'accuracy' | 'armorClass';
}
/** One run-only reward per beaten guardian, paid for with an owned item (#174). */
export const blessingCatalog: Readonly<Record<BlessingId, BlessingDef>> = {
  'blessing:field_medicine': { id: 'blessing:field_medicine', label: 'Field Medicine', effect: 'Restore every hero to full HP now, including defeated heroes.' },
  'blessing:aim': { id: 'blessing:aim', label: 'Blessing of Aim', effect: '+1 accuracy for every hero for the rest of the run.', stat: 'accuracy' },
  'blessing:warding': { id: 'blessing:warding', label: 'Blessing of Warding', effect: '+1 armor class for every hero for the rest of the run.', stat: 'armorClass' },
};
