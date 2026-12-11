import { readFileSync } from 'node:fs';
import { assert, describe, expect, it } from 'vitest';
import { authoredRun, runCatalog } from '../../src/content/encounters';
import { itemCatalog, previousItemCatalog } from '../../src/content/items';
import type { ItemId } from '../../src/content/itemTypes';
import { createRun, deriveRunSeed, runBoundaryId, transitionRun, type RunState } from '../../src/domain/run';
import { rewardOffer } from '../../src/domain/rewards';
import { readRunItems, validShortRunEquipment } from '../../src/domain/items';
import { decodeRunSave, encodeRunSave } from '../../src/domain/runSaveEnvelope';
import { hashJson } from '../../src/domain/contentIdentity';
import { preparedSnapshot, rewardSnapshot, runContext } from '../helpers/runItemFixtures';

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

  it('honors the v1-era ordinal when the current catalog re-validates a legacy instance', () => {
    const run = runAtEncounter(1);
    // previousItemCatalog offers [aiming_charm, warding_charm], so a v1 claim of aiming_charm keeps
    // ordinal 0 even though seed 123's reward:0 exposes warding_charm at option 1 under itemCatalog.
    const [, second] = seededOptions(run, 0);
    expect(second).toBe('item:warding_charm');
    const legacy = [{ instanceId: `${run.id}:reward:0:option:0`, itemId: 'item:aiming_charm' as ItemId }];
    expect(validShortRunEquipment(legacy, run, itemCatalog)).toBe(true);
    expect(validShortRunEquipment(legacy, run, previousItemCatalog)).toBe(true);
    // An item no catalog exposes at the claimed ordinal stays rejected under both.
    expect(validShortRunEquipment([{ instanceId: `${run.id}:reward:0:option:0`, itemId: 'item:warding_charm' }],
      run, itemCatalog)).toBe(false);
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

describe('readRunItems admission', () => {
  const items = (run: RunState, equipment: { readonly instanceId: string; readonly itemId: ItemId }[]) =>
    ({ run, ownership: { consumables: [], equipment, assignments: [] }, offer: null, itemRevision: 0 });

  it('admits valid claimed equipment from an acknowledged reward', () => {
    const run = runAtEncounter(1);
    const [, second] = seededOptions(run, 0);
    expect(readRunItems(items(run, [{ instanceId: `${run.id}:reward:0:option:1`, itemId: second }]),
      authoredRun, runCatalog, itemCatalog).ok).toBe(true);
  });

  it('admits legacy equipment with a content-equivalent current catalog', () => {
    const run = runAtEncounter(1);
    const cloned = structuredClone(itemCatalog);
    expect(cloned).not.toBe(itemCatalog);
    const legacy = [{ instanceId: `${run.id}:reward:0:option:0`, itemId: 'item:aiming_charm' as ItemId }];
    const invalid = [{ instanceId: `${run.id}:reward:0:option:0`, itemId: 'item:warding_charm' as ItemId }];
    expect(readRunItems(items(run, legacy), authoredRun, runCatalog, cloned).ok).toBe(true);
    expect(readRunItems(items(run, invalid), authoredRun, runCatalog, cloned)).toEqual({ ok: false, reason: 'invalidOwnership' });
  });

  it('rejects a still-pending reward instance', () => {
    const run = runAtEncounter(0);
    const [, second] = seededOptions(run, 0);
    expect(readRunItems(items(run, [{ instanceId: `${run.id}:reward:0:option:1`, itemId: second }]),
      authoredRun, runCatalog, itemCatalog)).toEqual({ ok: false, reason: 'invalidOwnership' });
  });

  it('rejects a future reward instance', () => {
    const run = runAtEncounter(1);
    const [first] = seededOptions(run, 1);
    expect(readRunItems(items(run, [{ instanceId: `${run.id}:reward:1:option:0`, itemId: first }]),
      authoredRun, runCatalog, itemCatalog)).toEqual({ ok: false, reason: 'invalidOwnership' });
  });

  it('rejects a mismatched seeded option', () => {
    const run = runAtEncounter(1);
    const [, second] = seededOptions(run, 0);
    // The instance claims option 0 but carries the item the offer exposes at option 1.
    expect(readRunItems(items(run, [{ instanceId: `${run.id}:reward:0:option:0`, itemId: second }]),
      authoredRun, runCatalog, itemCatalog)).toEqual({ ok: false, reason: 'invalidOwnership' });
  });

  it('rejects competing selections for the same reward', () => {
    // Seed 3 exposes two equipment items at reward:0, so both entries pass shape and kind checks.
    const run = runAtEncounter(1, 3);
    const [first, second] = seededOptions(run, 0);
    expect(readRunItems(items(run, [
      { instanceId: `${run.id}:reward:0:option:0`, itemId: first },
      { instanceId: `${run.id}:reward:0:option:1`, itemId: second },
    ]), authoredRun, runCatalog, itemCatalog)).toEqual({ ok: false, reason: 'invalidOwnership' });
  });
});

describe('decodeRunSave admission', () => {
  /** Rebuilds a digest-valid envelope around a tampered payload, so rejection proves admission, not corruption. */
  function resealed(payload: unknown): string {
    const encoded = encodeRunSave(rewardSnapshot(), runContext); assert(encoded.ok);
    const { digest: _digest, ...body } = JSON.parse(encoded.text);
    return JSON.stringify({ ...body, payload, digest: hashJson({ ...body, payload }) });
  }

  it('admits the legal envelope and rejects a mismatched seeded option', () => {
    const encoded = encodeRunSave(preparedSnapshot(), runContext); assert(encoded.ok);
    expect(decodeRunSave(encoded.text, runContext).ok).toBe(true);
    const payload: any = structuredClone(preparedSnapshot());
    payload.items.ownership.equipment[0].itemId = 'item:aiming_charm'; // reward:0 option 1 seeds warding_charm
    expect(decodeRunSave(resealed(payload), runContext)).toEqual({ ok: false, reason: 'invalidState' });
  });

  it('rejects a still-pending reward instance inside an otherwise legal envelope', () => {
    const payload: any = structuredClone(rewardSnapshot());
    // reward:0 is still pending at encounter index 0, so no instance of it can be owned yet.
    payload.items.ownership.equipment = [{ instanceId: 'item-fixture:reward:0:option:1', itemId: 'item:warding_charm' }];
    expect(decodeRunSave(resealed(payload), runContext)).toEqual({ ok: false, reason: 'invalidState' });
  });
});