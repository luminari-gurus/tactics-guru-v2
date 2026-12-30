import { assert, expect, it } from 'vitest';
import { rankedOffers } from '../../src/app/rankedDungeonFeatPicker';
import { playerFeatPins, rangerL4Pins as pins } from '../../src/domain/rankedDungeonProductionFeats';
import { replayProductionFeats, decodeProductionFeatReplay } from '../../src/domain/rankedProductionFeatReplay';
import { ownsScopedPointBlankShot, POINT_BLANK_SHOT, pointBlankShotBonus } from '../../src/domain/pointBlankShot';
import { RAPID_SHOT, RAPID_SHOT_CANDIDATE, ownsScopedRapidShot } from '../../src/domain/rapidShot';
import { productionBattle, stepProductionWorld, encodeProductionWorld, decodeProductionWorld } from '../../src/domain/rankedProductionSave';
import { isPlayableDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { rangerL4Board } from '../../src/domain/rankedDungeonVersions';
import { verifyProductionFeatFinish } from '../../src/server/leaderboard/productionFeatFinish';
import { LeaderboardStore } from '../../src/server/leaderboard/store';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { temporaryLeaderboardDirectory } from '../helpers/temporaryLeaderboardDirectory';
import { combat, record, route, window } from '../helpers/rankedEarned';
import { attack, end, move, strike } from '../helpers/partyFloorTwo';

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const issued = { ...window, runId, rulesetId: pins.id };
function recording(inputs: unknown[]) {
  const base = JSON.parse(record(inputs).replaceAll(window.runId, runId));
  return JSON.stringify({ ...base, rulesetId: pins.id, versions: { ...base.versions,
    mechanics: pins.mechanicsVersion, progression: pins.progressionVersion } });
}
// Six earned victories, then prepare for encounter seven.
const prefix = route.slice(0, 24);
const choice = { type: 'feat', heroId: 'ranger', earnedTier: 4, candidateId: RAPID_SHOT_CANDIDATE } as const;
const actions = [end(3), move(1, 4, 6), strike(4), end(1), attack(2, RAPID_SHOT.id, 4), { type: 'reload' } as const];

it('adds only Rapid Shot at tier four and keeps the issued seven-choice board isolated', () => {
  const earned = replayProductionFeats(recording(prefix), issued, 3);
  assert(earned);
  const { dungeon, party } = earned;
  const ranger = party.find(hero => hero.heroId === 'ranger')!;
  expect(ranger.xp).toBe(390);
  const cards = (hero: typeof ranger, policy: typeof pins | typeof playerFeatPins) =>
    rankedOffers([hero], runId, dungeon.revision, policy)[0]?.cards.map(card => card.label);
  expect(cards({ ...ranger, picks: [] }, pins)).toEqual(['Mark Target', 'Pinning Shot']);
  expect(cards({ ...ranger, xp: 359 }, pins)).toBeUndefined();
  expect(cards(ranger, playerFeatPins)).toEqual(['Pinning Shot', 'Point Blank Shot']);
  expect(cards(ranger, pins)).toEqual(['Pinning Shot', 'Point Blank Shot', 'Rapid Shot']);
  const chosen = replayProductionFeats(recording([...prefix, choice]), issued, 3);
  assert(chosen);
  const save = encodeProductionWorld(chosen.dungeon, chosen.party, pins);
  assert(save);
  expect(decodeProductionWorld(save, playerFeatPins)).toBeNull();
  expect(encodeProductionWorld(chosen.dungeon, chosen.party, playerFeatPins)).toBeNull();
  const restored = decodeProductionWorld(save, pins);
  assert(restored);
  expect(restored.party).toEqual(chosen.party);
  const path = route[24];
  assert('cells' in path && path.cells);
  let state = restored.state;
  for (const cell of path.cells) {
    const step = stepProductionWorld(state, restored.party, cell, pins);
    assert(step.ok);
    state = step.state;
  }
  const battle = productionBattle(state, restored.party, pins);
  assert(battle);
  expect(ownsScopedRapidShot(battle.catalog)).toBe(true);
  expect(battle.catalog.abilities[RAPID_SHOT.id]).toEqual(RAPID_SHOT);
  expect(ownsScopedPointBlankShot(battle.catalog)).toBe(false);

  // Projection-only check for spending a later entitlement on the other bow option.
  const levelSix = restored.party.map(hero => hero.heroId === 'ranger' ? { ...hero, xp: 840 } : hero);
  expect(cards(levelSix[1], pins)).toEqual(['Pinning Shot', 'Point Blank Shot']);
  const paired = levelSix.map(hero => hero.heroId === 'ranger' ? { ...hero, picks: [...hero.picks,
    { earnedTier: 6, candidateId: POINT_BLANK_SHOT.id } as const] } : hero);
  const combined = productionBattle({ ...state, party: state.party.map(hero =>
    hero.heroId === 'ranger' ? { ...hero, xp: 840 } : hero) }, paired, pins);
  assert(combined);
  const actor = combined.initial.units.find(unit => unit.defId === 'ranger')!;
  expect(pointBlankShotBonus(combined.catalog, actor, RAPID_SHOT.id, RAPID_SHOT, 3)).toBe(1);
  expect(pointBlankShotBonus(combined.catalog, actor, RAPID_SHOT.id, RAPID_SHOT, 4)).toBe(0);

  const live = { ...issued, rulesetId: playerFeatPins.id };
  const mixed = recording([...prefix, choice]).replace(pins.id, live.rulesetId);
  expect(decodeProductionFeatReplay(mixed, live, 3)).toBeNull();
  expect(decodeProductionFeatReplay(mixed.replace(pins.mechanicsVersion, playerFeatPins.mechanicsVersion)
    .replace(pins.progressionVersion, playerFeatPins.progressionVersion), live, 3)).toBeNull();
});

it('fires Rapid Shot, restores the active encounter and settles a fictional successor once', ({ onTestFinished }) => {
  const dir = temporaryLeaderboardDirectory('ranger-l4-');
  const file = join(dir, 'fixture.sqlite');
  const store = new LeaderboardStore(file);
  const sql = new DatabaseSync(file);
  onTestFinished(() => { sql.close(); store.close(); rmSync(dir, { recursive: true }); });
  const { opensAt, closesAt, finishBy, seed } = window;
  store.publishRuleset({ ...rangerL4Board, opensAt, closesAt, finishBy });
  const owner = 'aaabaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  sql.prepare("INSERT INTO player_profiles (id, issuer, subject, created_at) VALUES (?, 'fixture', 'robin', 0)").run(owner);
  sql.prepare(`INSERT INTO ranked_attempts (run_id, player_id, start_key, ruleset_id, seed, status, created_at, run_alias)
    VALUES (?, ?, 'start', ?, ?, 'open', 1, 'Robin')`).run(runId, owner, pins.id, seed);
  expect(isPlayableDungeonAdmission(store.getAttempt(owner, runId), owner)).toBe(false);

  // Pass after the shot until the enemies win. Use only internal, board-specific claims.
  const passes = [2,3,1, 2,3,1, 2,3,1, 2,3,1, 2,3,1, 2,3,1, 2,3,1, 2,3, 2,3].map(end);
  const replay = recording([...prefix, choice, route[24], combat([...actions, ...passes])]);
  const enqueue = (now: number) => store.finishes.enqueue(owner, runId, replay, undefined, now);
  expect(enqueue(3)).toEqual({ runId, status: 'pending' });
  const key = Buffer.alloc(32, 1);
  expect(store.finishes.claimForWorker(4)).toBeUndefined();
  expect(store.finishes.claim(4)).toBeUndefined();
  const start = store.finishes.claimRuleset(pins.id, 4)!;
  const pending = verifyProductionFeatFinish(start, key);
  assert(pending.status === 'pending');
  const body = JSON.parse(Buffer.from(pending.checkpoint.split('.')[0], 'base64url').toString());
  const restored = decodeProductionWorld(body.world, pins);
  assert(restored?.state.activeBattle);
  const source = productionBattle(restored.state, restored.party, pins);
  assert(source);
  expect(ownsScopedRapidShot(source.catalog)).toBe(true);
  expect(source.roster.find(hero => hero.heroId === 'ranger')?.learned).toContain(RAPID_SHOT.id);
  expect(restored.state.activeBattle.units.find(unit => unit.id === 2)).toMatchObject({ hasMoved: true, hasActed: true });
  expect(store.finishes.complete(start, pending, 5)).toBe(true);
  const next = store.finishes.claimRuleset(pins.id, 6)!;
  const result = verifyProductionFeatFinish(next, key);
  expect(result).toMatchObject({ status: 'verified', score: { floorsCleared: 1, battlesWon: 6 } });
  expect(store.finishes.complete(next, result, 7)).toBe(true);
  expect(store.finishes.complete(next, result, 8)).toBe(false);
  expect(enqueue(9)).toEqual({ runId, status: 'verified' });
  expect(sql.prepare('SELECT run_id, ruleset_id FROM ranked_results').all()).toEqual([{ run_id: runId, ruleset_id: pins.id }]);
});
