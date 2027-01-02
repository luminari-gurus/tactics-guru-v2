import { floorFourPaths, levelSixJourney } from './fighterSixJourney';
import { combat, pickup, route } from './rankedEarned';
import { attack, end, missile, move, shot, strike } from './partyFloorTwo';
import { manyshotPins } from '../../src/domain/rankedDungeonProductionFeats';
import { MANYSHOT_CANDIDATE } from '../../src/domain/manyshot';
import { POINT_BLANK_SHOT } from '../../src/domain/pointBlankShot';

const heal = attack(1, 'ability:second_wind', 1);
// Keep the 2 HP Ranger alive through the third boss. The first victory
// on floor four earns level five and restores the Ranger to full HP.
const victories = [
  ...route.slice(0, 28),
  { type: 'feat', heroId: 'ranger', earnedTier: 4, candidateId: POINT_BLANK_SHOT.id },
  route[28],
  combat([
    move(3, 4, 9), missile(4), end(3), move(1, 4, 6), strike(4), end(1), move(2, 8, 7),
    shot(5), end(2), move(3, 5, 10), missile(5), end(3), move(1, 3, 3), heal,
    end(1), move(2, 7, 4), shot(4), end(2), move(3, 6, 7), missile(6), end(3),
    move(1, 5, 4), strike(6), end(1), move(2, 9, 3), shot(6), end(2), move(3, 7, 9),
    missile(6),
  ]),
  route[30],
  combat([
    missile(4), end(3), move(1, 4, 8), strike(4), end(1), move(2, 3, 8), shot(4),
    end(2), move(3, 3, 9), missile(4), end(3), move(1, 5, 6), strike(5), end(1),
    move(2, 0, 7), shot(5), end(2), move(3, 2, 7), missile(4), end(3), move(1, 5, 9),
    strike(4), end(1), move(2, 1, 7), shot(5), end(2), move(1, 3, 8), strike(5),
    end(1), move(2, 2, 9), shot(5),
  ]),
  route[33],
  combat([
    move(2, 4, 11), end(2), move(1, 5, 7), strike(4), end(1), shot(4), end(2),
    move(1, 4, 4), heal, end(1), move(2, 8, 11), end(2), move(1, 6, 5), strike(5),
    end(1), move(2, 6, 9), shot(5),
  ]),
  pickup, floorFourPaths[0],
  combat([
    move(1, 5, 5), strike(4), end(1), move(2, 5, 9), shot(4), end(2), move(1, 6, 6),
    strike(5), end(1), move(2, 2, 10), shot(4), end(2), move(1, 7, 4), strike(6),
    end(1), move(2, 4, 10), shot(4), end(2), move(1, 8, 2), strike(6), end(1),
    move(2, 6, 11), shot(4), end(2), move(1, 8, 1), strike(6), end(1), move(2, 3, 11),
    end(2), move(1, 9, 2), strike(5), end(1), move(2, 0, 10), end(2), move(1, 8, 3),
    end(1), move(2, 2, 10), end(2), move(1, 9, 2), strike(5),
  ]),
  floorFourPaths[1],
  combat([
    move(2, 6, 7), shot(5), end(2), move(1, 5, 5), strike(4), end(1), move(2, 8, 5),
    shot(5), end(2), move(1, 4, 4), strike(6), end(1), move(2, 10, 4), shot(6),
    end(2), move(1, 5, 3), strike(4), end(1), move(2, 11, 3), shot(6), end(2),
    move(1, 5, 5), strike(4), end(1), move(2, 9, 5), shot(5), end(2), strike(5),
    end(1), move(2, 8, 2), shot(4), end(2), move(1, 3, 4), heal, end(1),
    move(2, 4, 2), shot(4), end(2), strike(4), end(1), move(2, 7, 2), shot(4),
    end(2), move(1, 3, 3), strike(4),
  ]),
  floorFourPaths[2],
  combat([
    move(2, 7, 10), shot(5), end(2), move(1, 5, 5), end(1), move(2, 8, 7), shot(5),
    end(2), move(1, 4, 2), heal, end(1), move(2, 6, 5), shot(4), end(2),
    move(1, 3, 2), strike(4), end(1), move(2, 2, 5), shot(4), end(2), strike(4),
    end(1), move(2, 2, 3), shot(4), end(2), move(1, 3, 3), end(1), move(2, 2, 1),
    shot(4), end(2), strike(4), end(1), move(2, 0, 2), shot(4), end(2),
    strike(4),
  ]),
];

export const choice = { type: 'feat', heroId: 'ranger', earnedTier: 6, candidateId: MANYSHOT_CANDIDATE } as const;
export const manyshotJourney = levelSixJourney(manyshotPins, choice, victories);
