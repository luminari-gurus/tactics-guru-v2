import { describe, expect, it } from 'vitest';
import { dungeonSaveFeedback } from '../../src/ui/dungeonSaveFeedback';

const ranked = 'Ranked dungeon. Replay inputs are being saved on this device.';
describe('dungeon save feedback placement', () => {
  it.each([
    'Saving dungeon…', 'Dungeon saved on this device', 'Exploration saved on this device',
    'Travel saved on this device', 'Continued saved dungeon',
  ])('places routine feedback outside the header: %s', message => {
    expect(dungeonSaveFeedback(message)).toBe('local');
    expect(dungeonSaveFeedback(message + '. ' + ranked)).toBe('ranked');
  });

  it.each([
    'Movement not published. ' + ranked,
    'Victory! Encounter cleared. Dungeon saved on this device. ' + ranked,
    'Progress unsaved: quota. Open Save recovery to retry or export. ' + ranked,
    'Dungeon saved on this device. ' + ranked + '. History could not be saved.',
    'Continued backup; some progress may be lost. ' + ranked,
    'Ranked attempt abandoned. This journey now continues locally.',
    'Progress has not been saved. ' + ranked,
  ])('keeps warnings and progression in the header: %s', message => {
    expect(dungeonSaveFeedback(message)).toBe('header');
  });
});
