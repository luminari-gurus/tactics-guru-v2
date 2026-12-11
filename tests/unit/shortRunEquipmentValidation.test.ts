import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authoredRun, runCatalog } from '../../src/content/encounters';
import { itemCatalog, previousItemCatalog } from '../../src/content/items';
import type { ItemId } from '../../src/content/itemTypes';
import { createRun, deriveRunSeed, runBoundaryId, transitionRun, type RunState } from '../../src/domain/run';
import { rewardOffer } from '../../src/domain/rewards';
import { validShortRunEquipment } from '../../src/domain/items';

const runId = 'unit-run';
const seed = 123;

/** Builds a run advanced to the requested encounter index by winning each prior battle and acknowledging its reward. */
function runAtEncounter(target: number, atSeed = seed): RunState {
  let read = createRun(runId, atSeed, authoredRun, runCatalog);
  if (!read.ok) throw new Error('fixture: createRun failed');
  let state: RunState = read.state;
  while (state.encounterIndex < target) {
    const won = transitionRun(state, {
      runId: state.id, revision: state.revision, encounterId: state.encounters[state.encounterIndex],
      boundaryId: runBoundaryId(state), type: 'completeBattle', outcome: 'victory',
      party: state.party.map(h => ({ ...h, hp: h.heroId === 'mage' ? 0 : 4 })),
    }, authoredRun, runCatalog);
    if (!won.ok) throw new Error('fixture: completeBattle failed');
    state = won.state;
    const ack = transitionRun(state, {
      runId: state.id, revision: state.revision, encounterId: state.encounters[state.encounterIndex],
      boundaryId: runBoundaryId(state), type: 'acknowledgeReward',
    }, authoredRun, runCatalog);
    if (!ack.ok) throw new Error('fixture: acknowledgeReward failed');
    state = ack.state;
  }
  return state;
}

/** The seeded offer a given reward boundary exposes, recomputed independently of the helper under test. */
function seededOptions(run: RunState, rewardIndex: number): readonly [ItemId, ItemId] {
  const offer = rewardOffer({ id: `${run.id}:reward:${rewardIndex}`, seed: deriveRunSeed(run.seed, 'reward', rewardIndex) }, itemCatalog);
  if (!offer) throw new Error('fixture: rewardOffer returned no offer');
  return [offer.options[0].itemId, offer.options[1].itemId];
}

describe('validShortRunEquipment', () => {
  it('accepts equipment that matches the seeded option of an already-acknowledged reward', () => {
    const run = runAtEncounter(1);
    const [first] = seededOptions(run, 0);
    const equipment = [{ instanceId: `${run.id}:reward:0:option:0`, itemId: first }];
    expect(validShortRunEquipment(equipment, run, itemCatalog)).toBe(true);
  });

  it('rejects a reward boundary that has not been acknowledged yet', () => {
    // At encounter index 0 the reward for that boundary is still pending, so no equipment can be valid.
    const run = runAtEncounter(0);
    const [first] = seededOptions(run, 0);
    const equipment = [{ instanceId: `${run.id}:reward:0:option:0`, itemId: first }];
    expect(validShortRunEquipment(equipment, run, itemCatalog)).toBe(false);
  });

  it('rejects a future reward boundary beyond the current encounter', () => {
    const run = runAtEncounter(1);
    const [first] = seededOptions(run, 1);
    const equipment = [{ instanceId: `${run.id}:reward:1:option:0`, itemId: first }];
    expect(validShortRunEquipment(equipment, run, itemCatalog)).toBe(false);
  });

  it('rejects an item that does not match the seeded option at the claimed ordinal', () => {
    const run = runAtEncounter(1);
    const [, second] = seededOptions(run, 0);
    // Claim option 0 but supply the item the offer exposes at option 1.
    const equipment = [{ instanceId: `${run.id}:reward:0:option:0`, itemId: second }];
    expect(validShortRunEquipment(equipment, run, itemCatalog)).toBe(false);
  });

  it('rejects competing selections for the same reward', () => {
    const run = runAtEncounter(1);
    const [first, second] = seededOptions(run, 0);
    const equipment = [
      { instanceId: `${run.id}:reward:0:option:0`, itemId: first },
      { instanceId: `${run.id}:reward:0:option:1`, itemId: second },
    ];
    expect(validShortRunEquipment(equipment, run, itemCatalog)).toBe(false);
  });
});

/**
 * Historical save fixtures hard-code a warding_charm equipment instance at option 0, but the seeded
 * offer for reward:0 at seed 123 exposes a different item at that ordinal under both the current and
 * the previous catalog. The helper therefore rejects these fixtures as-is; this block documents that
 * incompatibility without touching the saved bytes.
 */
describe('historical fixture compatibility', () => {
  const historicalFixtures = ['issue-165/run.json', 'issue-166/run.json', 'issue-172/run-active.json'];

  function loadHistoricalItems(path: string) {
    const payload = JSON.parse(readFileSync(path, 'utf8')) as { payload: { items: { run: RunState; ownership: { equipment: { instanceId: string; itemId: ItemId }[] } } } };
    return payload.payload.items;
  }

  it.each(historicalFixtures)(
    'rejects the hard-coded equipment from %s under the current catalog', (fixture) => {
      const { run, ownership } = loadHistoricalItems(`tests/fixtures/saves/${fixture}`);
      expect(validShortRunEquipment(ownership.equipment, run, itemCatalog)).toBe(false);
    },
  );

  it.each(historicalFixtures)(
    'rejects the hard-coded equipment from %s under the previous catalog', (fixture) => {
      const { run, ownership } = loadHistoricalItems(`tests/fixtures/saves/${fixture}`);
      expect(validShortRunEquipment(ownership.equipment, run, previousItemCatalog)).toBe(false);
    },
  );
});