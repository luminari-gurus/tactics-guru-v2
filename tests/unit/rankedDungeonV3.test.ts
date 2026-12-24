import { runFixture } from './rankedDungeonReplayFixture';
import { assert, describe, expect, it } from 'vitest';
import { currentFloor, DUNGEON_GATHERING, DUNGEON_MATERIAL_LOOT, DUNGEON_VICTORY_RECOVERY, dungeonGatherNodes, freshDungeon, freshRankedDungeon,
  type DungeonState } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon, GATHERING_SAVE_FORMAT } from '../../src/domain/dungeonSaveEnvelope';
import { hashJson } from '../../src/domain/contentIdentity';
import { matchesRankedRuleset } from '../../src/domain/rankedDungeon';
import { isRankedDungeonAdmission } from '../../src/domain/rankedDungeonAdmission';
import { verifyRankedDungeonReplay } from '../../src/domain/rankedDungeonReplay';
import { rankedDungeonRuleset, rankedDungeonV1, rankedDungeonV2, rankedDungeonV3 } from '../../src/domain/rankedDungeonVersions';
import craftingFixture from '../fixtures/replays/ranked-dungeon-v3-crafting.json';
import vaultFixture from '../fixtures/replays/ranked-dungeon-v2-vault.json';

const runId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', playerId = 'fixture-player';

describe('ranked-dungeon-v3', () => {
  it('captures a v3 finish through reload without granting account materials', async () => {
    await runFixture('v3 crafting', craftingFixture);
  }, 60_000);

  it('pins crafting on top of v2 and leaves v1 and v2 unchanged', () => {
    expect(rankedDungeonV3).toEqual({ ...rankedDungeonV2, id: 'ranked-dungeon-v3',
      materialLoot: DUNGEON_MATERIAL_LOOT, gathering: DUNGEON_GATHERING });
    expect(rankedDungeonRuleset('ranked-dungeon-v3')).toBe(rankedDungeonV3);
    for (const ruleset of [rankedDungeonV1, rankedDungeonV2]) {
      expect(Object.keys(ruleset)).not.toContain('materialLoot');
      expect(freshRankedDungeon(runId, 64, ruleset)).toEqual(freshDungeon(runId, 64, ruleset.encounterPolicy, true));
    }
  });

  it('starts with seeded material loot and gathering nodes, but no victory recovery', () => {
    const start = freshRankedDungeon(runId, 10, rankedDungeonV3), floor = currentFloor(start);
    expect(start).toMatchObject({ materialLoot: DUNGEON_MATERIAL_LOOT, gathering: DUNGEON_GATHERING, encounterPolicy: rankedDungeonV3.encounterPolicy });
    expect(start.victoryRecovery).toBeUndefined();
    expect(floor.nodes).toEqual(dungeonGatherNodes(runId, 10, floor.descriptor));
    expect(freshRankedDungeon(runId, 10, rankedDungeonV3)).toEqual(start);
    expect(() => freshRankedDungeon(runId, 10, { ...rankedDungeonV1, gathering: DUNGEON_GATHERING })).toThrow(RangeError);
  });

  it('saves as format 22 under its own identity, distinct from local dungeons', () => {
    const start = freshRankedDungeon(runId, 10, rankedDungeonV3), saved = encodeDungeon(start); assert(saved.ok);
    const envelope = JSON.parse(saved.text);
    expect(envelope.format).toBe(GATHERING_SAVE_FORMAT);
    expect(decodeDungeon(saved.text)).toEqual({ ok: true, state: start });
    const local = encodeDungeon({ ...start, victoryRecovery: DUNGEON_VICTORY_RECOVERY }); assert(local.ok);
    expect(JSON.parse(local.text).identity).not.toBe(envelope.identity);
    // A local identity cannot carry a ranked (no-recovery) payload, nor the reverse.
    const resign = (identity: string, payload: DungeonState) => {
      const body = { kind: envelope.kind, format: envelope.format, identity, payload };
      return JSON.stringify({ ...body, digest: hashJson(body) });
    };
    expect(decodeDungeon(resign(JSON.parse(local.text).identity, start)).ok).toBe(false);
    expect(decodeDungeon(resign(envelope.identity, JSON.parse(local.text).payload)).ok).toBe(false);
  });

  it('verifies the crafting fixture deterministically with the v2 score and a crafting state', () => {
    const verify = (source: typeof craftingFixture) => {
      const { expected: _, ...fixture } = source;
      return verifyRankedDungeonReplay(JSON.stringify(fixture), { playerId, runId: fixture.runId, seed: fixture.seed,
        rulesetId: fixture.rulesetId, status: 'open' }, playerId);
    };
    const v3 = verify(craftingFixture), v2 = verify(vaultFixture);
    assert(v3.ok && v2.ok);
    expect(v3.score).toEqual(craftingFixture.expected.score);
    expect(v3.score).toEqual(v2.score);
    expect(v3.stateHash).toBe('sha256:f096fb43a2792963de0ed712ab301be9902df6bc7c1a755fad793b354fdd533a');
    // Crafting never changes legal inputs: the same inputs verify under v2, but as a different (crafting-free) run.
    const plain = verify({ ...craftingFixture, rulesetId: rankedDungeonV2.id }); assert(plain.ok);
    expect(plain.score).toEqual(v3.score);
    expect(plain.stateHash).not.toBe(v3.stateHash);
  }, 60_000);

  it('matches dungeon flags to ruleset pins exactly', () => {
    const v3 = freshRankedDungeon(runId, 10, rankedDungeonV3), v2 = freshRankedDungeon(runId, 10, rankedDungeonV2);
    expect(matchesRankedRuleset(v3, rankedDungeonV3)).toBe(true);
    expect(matchesRankedRuleset({ ...v3, victoryRecovery: DUNGEON_VICTORY_RECOVERY }, rankedDungeonV3)).toBe(false);
    expect(matchesRankedRuleset(v2, rankedDungeonV2)).toBe(true);
    expect(matchesRankedRuleset(v2, { ...rankedDungeonV2, materialLoot: null, gathering: null })).toBe(true);
    expect(matchesRankedRuleset(v3, rankedDungeonV2)).toBe(false);
    expect(matchesRankedRuleset(v2, rankedDungeonV3)).toBe(false);
    expect(matchesRankedRuleset({ ...v3, gathering: undefined }, rankedDungeonV3)).toBe(false);
  });

  it('admits v3 only with its crafting pins, and never accepts crafting pins on v2', () => {
    const admission = (ruleset: object, rulesetId: string = rankedDungeonV3.id) => ({ playerId, runId, seed: 10, status: 'open', createdAt: 1, rulesetId,
      ruleset: { ...ruleset, opensAt: 0, closesAt: 2, finishBy: 3 } });
    expect(isRankedDungeonAdmission(admission(rankedDungeonV3), playerId)).toBe(true);
    const { materialLoot: _, ...noLoot } = rankedDungeonV3;
    expect(isRankedDungeonAdmission(admission(noLoot), playerId)).toBe(false);
    expect(isRankedDungeonAdmission(admission({ ...rankedDungeonV3, gathering: 'gathering-v2' }), playerId)).toBe(false);
    expect(isRankedDungeonAdmission(admission(rankedDungeonV2, rankedDungeonV2.id), playerId)).toBe(true);
    expect(isRankedDungeonAdmission(admission({ ...rankedDungeonV2, materialLoot: null, gathering: null }, rankedDungeonV2.id), playerId)).toBe(true);
    expect(isRankedDungeonAdmission(admission({ ...rankedDungeonV2, materialLoot: DUNGEON_MATERIAL_LOOT }, rankedDungeonV2.id), playerId)).toBe(false);
  });
});
