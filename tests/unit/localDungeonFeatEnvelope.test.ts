import { readFileSync } from 'node:fs';
import { assert, describe, expect, it } from 'vitest';
import { HERO_IDS } from '../../src/content/constants';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { acceptDungeonBattle, DUNGEON_VICTORY_RECOVERY, freshLocalDungeon, startDungeonBattle, SURVIVOR_VICTORY_RECOVERY } from '../../src/domain/dungeon';
import { OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, HAZARD_ENCOUNTER_POLICY } from '../../src/domain/dungeonEncounters';
import { decodeDungeon, DUNGEON_SAVE_MAX_BYTES } from '../../src/domain/dungeonSaveEnvelope';
import { decodeLocalDungeonFeatSnapshot as read, encodeLocalDungeonFeatSnapshot as write,
  freshLocalDungeonFeatSnapshot } from '../../src/domain/localDungeonFeatEnvelope';
import { atEncounter, checkedDungeon } from '../helpers/dungeonFixtures';

const scope = { mode: 'local-dungeon', policy: CLASS_FEAT_PROGRESSION_VERSION, runId: 'opt-in-only' } as const;
const fresh = () => freshLocalDungeonFeatSnapshot(scope.runId, 17);
const legacy = readFileSync('tests/fixtures/saves/issue-726/legacy-capped-active-dungeon.json', 'utf8');
const sign = (text: string, changes: Record<string, unknown>) => {
  const {digest: _digest, ...unsigned} = JSON.parse(text);
  const body = { ...unsigned, ...changes };
  return canonical({ ...body, digest: hashJson(body) });
};

function advanced() {
  const s = fresh();
  const world = { ...s.world, revision: 71 };
  const party = HERO_IDS.map((heroId, i) => ({ heroId, xp: 4200, hp: [132, 101, 0][i] }));
  const ledgers = HERO_IDS.map(heroId => ({ ...freshClassFeatLedger(heroId), xp: 4200,
    picks: heroId === 'fighter' ? [{ earnedTier: 2, candidateId: 'class-feat:fighter:second-wind' }] : [] }));
  const component = encodeClassFeatSave(ledgers, { ...scope, revision: world.revision, party: party.map(({ heroId, xp }) => ({ heroId, xp })) });
  assert(component.ok);
  return { world, party, featText: component.text };
}

describe('opt-in local Dungeon resting snapshot', () => {
  it('round trips the whole fresh local world as one document that the legacy reader will not load', () => {
    const snapshot = fresh();
    const text = write(snapshot, scope); assert(text);
    const decoded = read(text, scope); assert(decoded);
    expect(decoded.snapshot).toEqual(snapshot);
    expect(decoded.snapshot.world).toMatchObject({ encounterPolicy: OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY,
      victoryRecovery: SURVIVOR_VICTORY_RECOVERY });
    const ordinary = freshLocalDungeon(scope.runId, 17);
    // The class-feat snapshot world stays pinned to its optional-vault policy;
    // only the ordinary fresh local world follows the current hazard opt-in.
    expect(ordinary).toMatchObject({ encounterPolicy: HAZARD_ENCOUNTER_POLICY, victoryRecovery: DUNGEON_VICTORY_RECOVERY });
    expect(write(decoded.snapshot, scope)).toBe(text);
    expect(JSON.parse(text).digest).toMatchInlineSnapshot(`"sha256:e689c74bf76aa35141bff352809ec3b1811555591d10cf91474c3e57aad2bc79"`);
    expect(decoded.heroes.map(h => [h.level,h.maxHp,h.hp])).toEqual([[1,18,18],[1,12,12],[1,11,11]]);
    expect(snapshot.world).not.toHaveProperty('party');
    expect(decoded.heroes.map(h => h.initialAbilities)).toEqual(freshLocalDungeon(scope.runId, 17).party.map(h => h.learned));
    expect(decodeDungeon(text).ok).toBe(false);
    expect(decodeDungeon(legacy).ok).toBe(true);
    expect(read(legacy, scope)).toBeNull();
  });

  it('projects level 20 without clamping to legacy bounds or making candidate picks executable', () => {
    const s = advanced(), text = write(s, scope); assert(text);
    const result = read(text, scope); assert(result);
    expect(result.snapshot).toEqual(s);
    expect(result.heroes.map(h => [h.level,h.maxHp,h.hp])).toEqual([[20,132,132],[20,107,101],[20,87,0]]);
    expect(result.heroes.map(h => h.initialAbilities)).toEqual(freshLocalDungeon(scope.runId, 17).party.map(h => h.learned));
    expect(result.heroes[0].initialAbilities).not.toContain('ability:second_wind');
    expect(JSON.parse(result.snapshot.featText).payload.ledgers[0].picks).toEqual([{ candidateId:'class-feat:fighter:second-wind', earnedTier:2 }]);
  });

  it('retains an offered reward and its legal floor and ownership without resuming a battle', () => {
    const data = fresh();
    const entry = checkedDungeon(startDungeonBattle(atEncounter({ ...data.world, party: freshLocalDungeon(scope.runId, 17).party })));
    const battle = entry.activeBattle!;
    const {party: _legacy, ...rest} = checkedDungeon(acceptDungeonBattle(entry, { ...battle, outcome:'playerWin',
      units:battle.units.map(u => u.side === 'enemy' ? {...u,hp:0} : u) }));
    assert(rest.phase === 'reward');
    const ledgers = HERO_IDS.map(freshClassFeatLedger);
    const cmp = encodeClassFeatSave(ledgers, { ...scope, revision:rest.revision, party:ledgers.map(({heroId,xp})=>({heroId,xp})) });
    assert(cmp.ok);
    const text = write({ ...data, world:rest, featText:cmp.text }, scope); assert(text);
    expect(read(text, scope)?.snapshot.world).toEqual(rest);
    expect(write({ ...data, world: { ...rest, offer:null }, featText:cmp.text }, scope)).toBeNull();
  });

  it('refuses mismatched scope, forged party, malformed world or component even if re-signed', () => {
    const s = advanced(), text = write(s, scope); assert(text);
    for (const bad of [{ ...scope, runId:'another' }, { ...scope,mode:'ranked-dungeon' }, { ...scope,policy:'legacy' }])
      expect(read(text, bad as typeof scope)).toBeNull();
    const [f,r,m] = s.party;
    for (const party of [[f,f,m],[m,r,f],[{...f,xp:4199},r,m],[{...f,hp:133},r,m],[f,r,{...m,hp:-1}],
      [f,r,{...m,hp:1.5}],[{...f,learned:[]},r,m],s.party.map(h=>({...h,hp:0}))]) {
      // A noninteger cannot even be serialized by the canonical encoder.
      expect(write({...s,party},scope)).toBeNull();
    }
    for (const patch of [{id:'other'},{revision:72},{depth:2},{phase:'battle'},{phase:'defeat'}, {activeBattle:{}},
      {battlefield:{}},{party:s.party},{victoryRecovery:'unknown'},{encounterPolicy:'legacy'},{ownership:{}},{ranked:true}]) {
      expect(read(sign(text,{payload:{...s,world:{...s.world,...patch}}}),scope)).toBeNull();
    }
    const withGetter = { ...s.world, get phase(): never { throw new Error('must not invoke accessor'); } };
    expect(write({ ...s, world:withGetter },scope)).toBeNull();
    expect(read(sign(text,{payload:{...s,featText:fresh().featText}}),scope)).toBeNull();
    expect(read(sign(text,{kind:'tactics-guru:dungeon'}),scope)).toBeNull();
    expect(read(sign(text,{format:2}),scope)).toBeNull();
    expect(read(sign(text,{identity:'stale'}),scope)).toBeNull();
  });

  it('rejects corrupted, duplicate-key, noncanonical, or oversized input', () => {
    const text = write(fresh(),scope); assert(text);
    expect(read(text.replace(/sha256:[0-9a-f]{64}/,'sha256:'+'0'.repeat(64)),scope)).toBeNull();
    expect(read(text.replace('"revision":0','"revision":9,"revision":0'),scope)).toBeNull();
    expect(read(' '+text,scope)).toBeNull();
    expect(read('a'.repeat(DUNGEON_SAVE_MAX_BYTES+1),scope)).toBeNull();
    expect(read('é'.repeat(DUNGEON_SAVE_MAX_BYTES / 2+1),scope)).toBeNull();
  });
});
