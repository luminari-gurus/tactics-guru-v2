import { rankedDungeonProductionFeats as pins } from '../../src/domain/rankedDungeonProductionFeats';
import { productionFeatVersions } from '../../src/domain/rankedProductionBuild';
import type { Command } from '../../src/domain/types';
import opening from '../fixtures/replays/ranked-dungeon-v2-vault.json';
import { partyElite } from './issuedPartyElite';
import { attack, end, floorTwoBoss, floorTwoElite, missile, move, shot, strike } from './partyFloorTwo';

const { runId, seed } = opening;
export const window = { runId, seed, createdAt: 1, opensAt: 0, closesAt: 2, finishBy: 4 };
export const record = (inputs: unknown[]) => JSON.stringify({
  runId, seed, version: 3, rulesetId: pins.id, encounterPolicy: pins.encounterPolicy, versions: productionFeatVersions, inputs,
});
const walk = (cells: number[]) => ({ type: 'walk', cells });
export const combat = (decisions: (Command | { type: 'reload' })[]) => ({ type: 'combat', decisions });

const [vaultPath, vault, charm, equip, elitePath,, loot, patrolPath, patrol, kit, revive, bossPath, boss,
  reward, reviveAgain, aim, stairs, secondPath] = opening.inputs;
export const route = [
  // The issued party's first six victories, including both recorded Mage revivals.
  vaultPath, vault,
  { type: 'feat', heroId: 'mage', earnedTier: 2, candidateId: 'class-feat:mage:frost-snare' },
  { type: 'feat', heroId: 'fighter', earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' },
  { type: 'feat', heroId: 'ranger', earnedTier: 2, candidateId: 'class-feat:ranger:mark-target' },
  charm, elitePath, combat(partyElite), loot, patrolPath, patrol, kit, revive, bossPath, boss,
  reward, reviveAgain, stairs, secondPath, combat(floorTwoElite),
  walk([127, 151, 150, 149, 173, 197, 221, 245, 269, 293, 317, 341, 365, 389, 413, 437, 461, 485, 509, 510, 511, 512]),
  combat(floorTwoBoss),

  // Defer Tier 4. Equip the collected charms and fight without Power Attack, Rapid Shot or Scorching Ray.
  { type: 'item', choice: { ...equip.choice, heroId: 'mage' } }, aim,
  walk([512, 513, 489]),
  combat([
    { type: 'drinkDraught', unitId: 3 }, end(3), move(1, 4, 6), strike(4), end(1), shot(4), end(2),
    missile(5), end(3), move(1, 5, 5), strike(4), end(1), shot(4), end(2), missile(5), end(3), strike(6),
    end(1), move(2, 5, 6), shot(6), end(2), move(3, 5, 7), missile(6),
  ]),
  walk([514, 515, 516, 517, 541, 97, 125, 153, 152, 151, 150, 149, 148, 147, 146, 145, 173]),
  combat([
    shot(5), end(2), missile(4), end(3), move(1, 5, 8), strike(4), end(1), shot(6), end(2), missile(6),
    end(3), move(1, 5, 7), strike(6), end(1), shot(5), end(2), missile(6), end(3), move(1, 6, 6),
    strike(5),
  ]),
  walk([173, 201, 229, 257, 285, 313, 341, 369, 397, 425, 453, 452, 480, 508, 536, 564, 592]),
  combat([
    move(3, 4, 9), missile(4), end(3), move(1, 4, 6), strike(4), end(1),
    attack(2, 'ability:basic_attack', 5), end(2), missile(4), end(3),
    attack(1, 'ability:second_wind', 1), end(1), attack(2, 'ability:basic_attack', 5), end(2),
    missile(5), end(3), move(1, 5, 8), strike(6), end(1), attack(2, 'ability:basic_attack', 6), end(2),
    missile(6), end(3), strike(6),
  ]),
  walk([565, 566, 567, 595, 623, 624, 625, 626, 627, 628, 629, 630, 631, 632, 633, 661, 662, 663]),
  combat([
    strike(4), end(1), missile(5), end(3), move(1, 6, 9), strike(4), end(1), missile(5), end(3),
    strike(4), end(1), missile(4), end(3), strike(4), end(1), missile(4), end(3), strike(4), end(1),
    strike(4), end(1), strike(4), end(1), attack(1, 'ability:second_wind', 1), end(1), strike(4),
  ]),

  // Only the Fighter survives the third boss. Spend the deferred pick on an earlier option.
  { type: 'feat', heroId: 'fighter', earnedTier: 4, candidateId: 'class-feat:fighter:taunt' },
  walk([663, 664, 665, 666, 667, 695, 723, 34, 35, 36, 68, 100, 132, 164, 196, 228, 260, 292, 291, 290, 258]),
];
export const paused = [strike(4), end(1), attack(1, 'ability:second_wind', 1), { type: 'reload' } as const];
export const finish = [end(1), strike(4), end(1), move(1, 5, 6), strike(5)];
export const pickup = walk([258]);
export const full = [...route, combat([...paused, ...finish]), pickup];
