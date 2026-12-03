import { expect, it, vi } from 'vitest';
import { inspectMenuSave } from '../../src/app/menuSaves';
import { BATTLE_STORAGE_KEYS } from '../../src/persistence/battleStorage';
import { RUN_STORAGE_KEYS } from '../../src/persistence/runStorage';
import { createDungeonStorage, resumableDungeonSlot, DUNGEON_KEYS, DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_RECENT_BACKUP_KEY } from '../../src/persistence/dungeonStorage';
import { dungeonEndKey } from '../../src/persistence/dungeonEndReceipt';
import { menuFixture } from '../helpers/menuFixtures';

it.each([false, true])('inspects only dungeon slots with legacy saves present (dungeon backup present: %s)', hasBackup => {
  const data = new Map<string, string>([
    [BATTLE_STORAGE_KEYS.primary, menuFixture('battle')],
    [RUN_STORAGE_KEYS.primary, menuFixture('run')],
    [BATTLE_STORAGE_KEYS.backup, 'damaged battle backup'],
    [RUN_STORAGE_KEYS.backup, 'damaged run backup'],
  ]);
  if (hasBackup) data.set(DUNGEON_KEYS.backup, menuFixture('dungeon'));
  const getItem = vi.fn((key: string) => data.get(key) ?? null);
  const setItem = vi.fn(), removeItem = vi.fn();
  const random = vi.spyOn(Math, 'random').mockImplementation(() => { throw Error('RNG'); });
  try {
    expect(inspectMenuSave(() => ({ getItem, setItem, removeItem }))).toMatchObject({
      primary: 'missing', backup: hasBackup ? 'valid' : 'missing', resumable: hasBackup, fromBackup: hasBackup, needsRecovery: false,
    });
    const backupKeys = hasBackup ? [dungeonEndKey('menu-test'), DUNGEON_BACKUP_CHECKPOINT_KEY, DUNGEON_RECENT_BACKUP_KEY] : [];
    expect(getItem.mock.calls.flat()).toEqual([...Object.values(DUNGEON_KEYS), ...backupKeys]);
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
  } finally { random.mockRestore(); }
});

it('hides an ended dungeon even if both save slots still contain it', () => {
  const text = menuFixture('dungeon');
  const data = new Map([
    [DUNGEON_KEYS.primary, text],
    [DUNGEON_KEYS.backup, text],
    [dungeonEndKey('menu-test'), '1'],
  ]);
  expect(inspectMenuSave(() => ({
    getItem: key => data.get(key) ?? null,
    setItem() { throw Error('unexpected write'); },
    removeItem() { throw Error('unexpected removal'); },
  }))).toMatchObject({ primary: 'missing', backup: 'missing', resumable: false, needsRecovery: false });
});

it('preserves eligibility and warnings for all dungeon slot combinations', () => {
  const states = ['missing', 'valid', 'invalid', 'unavailable'] as const;
  const text = menuFixture('dungeon');
  for (const primary of states) for (const backup of states) {
    const provider = () => ({
      getItem(key: string) {
        if (key !== DUNGEON_KEYS.primary && key !== DUNGEON_KEYS.backup) return null;
        const status = key === DUNGEON_KEYS.primary ? primary : backup;
        if (status === 'unavailable') throw Error('denied');
        return status === 'missing' ? null : status === 'valid' ? text : 'invalid';
      },
      setItem() { throw Error('unexpected write'); },
      removeItem() { throw Error('unexpected removal'); },
    });
    const review = createDungeonStorage(provider).inspect();
    const expectedSlot = primary === 'valid' ? 'primary' : backup === 'valid' ? 'backup' : null;
    expect(resumableDungeonSlot(review)).toBe(expectedSlot);
    const result = inspectMenuSave(provider);
    expect(result).toEqual({
      primary, backup, hasDefeatedSave: false, resumable: primary === 'valid' || backup === 'valid',
      fromBackup: primary !== 'valid' && backup === 'valid',
      needsRecovery: [primary, backup].some(status => status === 'invalid' || status === 'unavailable'),
    });
  }
  expect(inspectMenuSave(() => null)).toMatchObject({ primary: 'unavailable', backup: 'unavailable', resumable: false });
});
