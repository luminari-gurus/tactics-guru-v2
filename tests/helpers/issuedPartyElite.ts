import type { Command } from '../../src/domain/types';
import opening from '../fixtures/replays/ranked-dungeon-v2-vault.json';
import { mageElite } from './issuedMage';
import { rangerElite } from './issuedRanger';

// Keep Second Wind, then snare and mark the turtle. Mage survives to cast a second missile.
export const partyElite = [
  ...(opening.inputs[5].decisions as Command[]).slice(0, 21), ...mageElite.slice(20, 24), rangerElite[23],
  ...mageElite.slice(25, 34), mageElite[28],
];
