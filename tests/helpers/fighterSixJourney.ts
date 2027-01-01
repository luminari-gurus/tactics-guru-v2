import type { OfferPins, RankedFeatDecision } from '../../src/domain/rankedDungeonProductionFeats';
import { combat, record, full, window } from './rankedEarned';
import { attack, end, move, strike } from './partyFloorTwo';

const walk = (cells: number[]) => ({ type: 'walk', cells });
const heal = attack(1, 'ability:second_wind', 1);
export const floorFourPaths = [
  walk([259, 260, 261, 293, 325, 357, 358, 359, 360, 361, 393, 425, 457, 489, 490, 491, 492, 493, 494, 495, 496, 464, 432, 433, 434]),
  walk([434, 435, 436, 468, 500, 532, 564, 596, 628, 629, 630, 631, 632, 633, 634, 635]),
  walk([635, 636, 637, 669, 701, 702, 734]),
];

// Finish floor four with the surviving Fighter. Three victories take 625 XP to 840.
const prefix = [
  ...full,
  floorFourPaths[0],
  combat([
    move(1, 5, 5), strike(4), end(1), move(1, 7, 5), strike(5), end(1), strike(4),
    end(1), move(1, 5, 5), strike(5), end(1), move(1, 4, 5), heal, end(1),
    move(1, 6, 4), strike(6), end(1), move(1, 5, 2), strike(6), end(1), strike(4),
  ]),
  floorFourPaths[1],
  combat([
    heal, end(1), strike(4), end(1), end(1), strike(6), end(1),
    move(1, 5, 11), strike(6), end(1), strike(5), end(1), move(1, 6, 11), end(1),
    strike(4), end(1), strike(4), end(1), move(1, 7, 10), strike(5), end(1),
    strike(5),
  ]),
  floorFourPaths[2],
  combat([
    move(1, 7, 10), heal, end(1), move(1, 8, 9), strike(5), end(1), move(1, 7, 7),
    strike(4), end(1), move(1, 6, 4), end(1), move(1, 7, 2), end(1), move(1, 8, 2),
    strike(4), end(1), move(1, 6, 2), strike(5), end(1), strike(4), end(1),
    move(1, 7, 1), strike(4), end(1), strike(4),
  ]),
];
const approachFloorFive = walk([
  734, 766, 798, 797, 796, 795, 794, 793, 792, 791, 790, 789, 788, 820,
  819, 818, 817, 816, 815, 814, 813, 812, 811, 810, 809, 841, 873, 905,
  937, 969, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49,
  50, 51, 52, 53, 54, 55, 56, 92, 128, 164, 200, 236, 272, 271,
]);

export function fighterSixJourney(pins: OfferPins, choice: RankedFeatDecision) {
  return levelSixJourney(pins, choice, prefix);
}

export function levelSixJourney(pins: OfferPins, choice: RankedFeatDecision, victories: readonly unknown[]) {
  const inputs = [...victories, choice, approachFloorFive];
  const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const issued = { ...window, runId, rulesetId: pins.id };
  function recording(inputs: unknown[], policy: OfferPins = pins) {
    const base = JSON.parse(record(inputs).replaceAll(window.runId, runId));
    return JSON.stringify({ ...base, rulesetId: policy.id, versions: { ...base.versions,
      mechanics: policy.mechanicsVersion, progression: policy.progressionVersion } });
  }
  return { inputs, runId, issued, recording };
}
