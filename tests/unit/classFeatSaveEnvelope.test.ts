import { readFileSync } from 'node:fs';
import { assert, describe, expect, it } from 'vitest';
import { dungeonContent } from '../../src/content/dungeon';
import { HERO_IDS } from '../../src/content/constants';
import { awardClassFeatXp, chooseClassFeatCandidate, CLASS_FEAT_PROGRESSION_VERSION,
  freshClassFeatLedger, nextClassFeatOffer, type ClassFeatLedger } from '../../src/domain/classFeatProgression';
import { CLASS_FEAT_SAVE_MAX_CODE_UNITS, decodeClassFeatSave, encodeClassFeatSave,
  type ClassFeatSaveContext } from '../../src/domain/classFeatSaveEnvelope';
import { canonical, hashJson } from '../../src/domain/contentIdentity';
import { dungeonBattle } from '../../src/domain/dungeon';
import { decodeDungeon, encodeDungeon } from '../../src/domain/dungeonSaveEnvelope';
import { awardHero } from '../../src/domain/progression';
import { decodeRunSave } from '../../src/domain/runSaveEnvelope';
import { runContext } from '../helpers/runItemFixtures';

const root = 'tests/fixtures/saves/issue-726';
const optIn = readFileSync(`${root}/class-feats-local-dungeon-v1.json`, 'utf8');
const legacy = readFileSync(`${root}/legacy-capped-active-dungeon.json`, 'utf8');

// In integration this projection must come from the validated *outer* run snapshot,
// not from the inner bytes. Fixture anchors are deliberately independent of JSON.parse.
const party = [{ heroId: 'fighter', xp: 4200 }, { heroId: 'ranger', xp: 59 }, { heroId: 'mage', xp: 360 }] as const;
const context: ClassFeatSaveContext = {
  policy: CLASS_FEAT_PROGRESSION_VERSION, mode: 'local-dungeon', runId: 'class-feat-codec-test', revision: 42, party,
};
interface FixtureBody {
  kind: string;
  format: number;
  payload: { mode: string; runId: string; revision: number; ledgers: readonly ClassFeatLedger[] };
}
const readFixtureBody = (): FixtureBody => {
  const { kind, format, payload } = JSON.parse(optIn);
  return { kind, format, payload };
};
const sign = (body: FixtureBody) => canonical({ ...body, digest: hashJson(body) });

describe('isolated class feat save component', () => {
  it('round-trips the pinned opt-in fixture without granting an ability or spending a banked pick', () => {
    const restored = decodeClassFeatSave(optIn, context);
    assert(restored.ok);
    expect(restored.ledgers.map(({ heroId, xp }) => ({ heroId, xp }))).toEqual(party);
    expect(restored.ledgers.map(ledger => nextClassFeatOffer(ledger)?.earnedTier)).toEqual([4, undefined, 4]);
    expect(restored.ledgers.map(ledger => ledger.picks.map(pick => pick.candidateId))).toEqual([
      ['class-feat:fighter:second-wind'], [], ['class-feat:mage:shield'],
    ]);
    expect(encodeClassFeatSave(restored.ledgers, context)).toEqual({ ok: true, text: optIn });
    expect(optIn).not.toContain('ability:');
    expect(decodeDungeon(optIn).ok).toBe(false);
    expect(decodeRunSave(optIn, runContext).ok).toBe(false);
  });

  it('requires independently matched hero IDs, XP, policy, mode, run ID and revision', () => {
    const designed = readFixtureBody().payload.ledgers;
    const short = { ...context, mode: 'short-run' as const };
    const encoded = encodeClassFeatSave(designed, short);
    assert(encoded.ok);
    expect(decodeClassFeatSave(encoded.text, short)).toEqual({ ok: true, ledgers: designed });
    for (const other of [short, { ...context, runId: 'unrelated' }, { ...context, revision: 43 }])
      expect(decodeClassFeatSave(optIn, other)).toEqual({ ok: false, reason: 'incompatible' });
    expect(decodeClassFeatSave(encoded.text, context)).toEqual({ ok: false, reason: 'incompatible' });
    const forgedXp = { ...context, party: [{ ...party[0], xp: 4199 }, party[1], party[2]] };
    expect(decodeClassFeatSave(optIn, forgedXp)).toEqual({ ok: false, reason: 'invalidState' });
    expect(encodeClassFeatSave(designed, forgedXp)).toEqual({ ok: false, reason: 'invalidState' });
    for (const invalid of [{ ...context, policy: 'legacy' }, { ...context, mode: 'ranked-dungeon' },
      { ...context, runId: 'x'.repeat(65) }, { ...context, revision: -1 }, { ...context, revision: Infinity },
      { ...context, party: [party[0], party[0], party[2]] }, { ...context, party: [party[1], party[0], party[2]] },
      { ...context, party: [{ ...party[0], xp: 4201 }, party[1], party[2]] }]) {
      expect(decodeClassFeatSave(optIn, invalid as ClassFeatSaveContext)).toEqual({ ok: false, reason: 'invalidContext' });
    }
  });

  it('rejects re-signed wrong versions, duplicate heroes/picks, foreign IDs and malformed ledgers', () => {
    const body = readFixtureBody();
    expect(decodeClassFeatSave(sign({ ...body, format: 2 }), context)).toEqual({ ok: false, reason: 'incompatible' });
    expect(decodeClassFeatSave(sign({ ...body, kind: 'tactics-guru:dungeon' }), context)).toEqual({ ok: false, reason: 'incompatible' });
    expect(decodeClassFeatSave(sign({ ...body, payload: { ...body.payload, mode: 'ranked-dungeon' } }), context))
      .toEqual({ ok: false, reason: 'incompatible' });
    const [fighter, ranger, mage] = body.payload.ledgers;
    for (const rows of [[fighter, ranger], [fighter, fighter, mage], [ranger, fighter, mage],
      [{ ...fighter, candidateVersion: 'class-feat-candidates-v999' }, ranger, mage],
      [{ ...fighter, version: 'class-feat-progression-v999' }, ranger, mage],
      [{ ...fighter, picks: [fighter.picks[0], { ...fighter.picks[0], earnedTier: 4 }] }, ranger, mage],
      [{ ...fighter, picks: [{ ...fighter.picks[0], candidateId: 'class-feat:mage:shield' }] }, ranger, mage],
      [{ ...fighter, picks: [{ ...fighter.picks[0], candidateId: 'ability:second_wind' }] }, ranger, mage],
      [{ ...fighter, picks: [{ ...fighter.picks[0], earnedTier: 4 }] }, ranger, mage],
      [fighter, { ...ranger, picks: [{ earnedTier: 2, candidateId: 'class-feat:ranger:mark-target' }] }, mage],
      [{ ...fighter, hp: 3 }, ranger, mage],
    ]) {
      const data = { ...body, payload: { ...body.payload, ledgers: rows } };
      expect(decodeClassFeatSave(sign(data as FixtureBody), context)).toEqual({ ok: false, reason: 'invalidState' });
      expect(encodeClassFeatSave(rows, context)).toEqual({ ok: false, reason: 'invalidState' });
    }
  });

  it('checks length before parsing and distinguishes invalid envelopes from corruption', () => {
    expect(decodeClassFeatSave(' '.repeat(CLASS_FEAT_SAVE_MAX_CODE_UNITS + 1), context))
      .toEqual({ ok: false, reason: 'tooLarge' });
    expect(decodeClassFeatSave('['.repeat(CLASS_FEAT_SAVE_MAX_CODE_UNITS), context))
      .toEqual({ ok: false, reason: 'invalidJson' });
    expect(decodeClassFeatSave({}, context)).toEqual({ ok: false, reason: 'invalidJson' });
    expect(decodeClassFeatSave('{}', context)).toEqual({ ok: false, reason: 'invalidEnvelope' });
    expect(decodeClassFeatSave(optIn.replace(/sha256:[0-9a-f]{64}/, 'sha256:' + '0'.repeat(64)), context))
      .toEqual({ ok: false, reason: 'corrupt' });
  });

  it('rejects noncanonical bytes that JSON parsing would otherwise silently discard', () => {
    const shadowedRevision = optIn.replace('"revision":42', '"revision":999,"revision":42');
    const shadowedXp = optIn.replace('"xp":4200', '"xp":-1,"xp":4200');
    for (const text of [shadowedRevision, shadowedXp, ' ' + optIn]) {
      expect(text).not.toBe(optIn);
      expect(decodeClassFeatSave(text, context)).toEqual({ ok: false, reason: 'invalidEnvelope' });
    }
  });

  it('fits three capped heroes and thirty spent picks within the encoded bound', () => {
    const ledgers = HERO_IDS.map(heroId => {
      const award = awardClassFeatXp(freshClassFeatLedger(heroId), Number.MAX_SAFE_INTEGER, true);
      assert(award.ok);
      let ledger = award.ledger;
      for (let i = 0; i < 10; i++) {
        const offer = nextClassFeatOffer(ledger);
        assert(offer);
        const longest = offer.options.reduce((a, b) => a.id.length > b.id.length ? a : b);
        const result = chooseClassFeatCandidate(ledger, { heroId, earnedTier: offer.earnedTier, candidateId: longest.id });
        assert(result.ok);
        ledger = result.ledger;
      }
      expect(ledger.picks).toHaveLength(10);
      return ledger;
    });
    const full = { ...context, revision: Number.MAX_SAFE_INTEGER, runId: 'x'.repeat(64),
      party: ledgers.map(({ heroId, xp }) => ({ heroId, xp })) };
    const saved = encodeClassFeatSave(ledgers, full);
    assert(saved.ok);
    expect(saved.text.length).toBeLessThan(CLASS_FEAT_SAVE_MAX_CODE_UNITS);
    expect(decodeClassFeatSave(saved.text, full)).toEqual({ ok: true, ledgers });
  });

  it('does not claim an intact, structurally legal save proves a player chose that option', () => {
    const data = readFixtureBody();
    const [fighter, ranger, mage] = data.payload.ledgers;
    const changed = { ...fighter, picks: [{ ...fighter.picks[0], candidateId: 'class-feat:fighter:taunt' as const }] };
    const reprised = sign({ ...data, payload: { ...data.payload, ledgers: [changed, ranger, mage] } });
    expect(decodeClassFeatSave(reprised, context)).toEqual({ ok: true, ledgers: [changed, ranger, mage] });
    // An outer authoritative session/replay, not the checksum, adjudicates the accepted player transition.
  });
});

it('keeps the legacy capped active dungeon byte-identical with its original HP and abilities', () => {
  const restored = decodeDungeon(legacy);
  assert(restored.ok && restored.state.activeBattle);
  const { state } = restored;
  expect(state.party.map(hero => ({
    heroId: hero.heroId, xp: hero.xp, level: hero.level, hp: hero.hp, maxHp: hero.maxHp, learned: hero.learned,
  }))).toEqual([
    { heroId: 'fighter', xp: 600, level: 5, hp: 9, maxHp: 42,
      learned: ['ability:basic_attack', 'ability:guarded_strike', 'ability:second_wind', 'ability:taunt'] },
    { heroId: 'ranger', xp: 600, level: 5, hp: 7, maxHp: 32,
      learned: ['ability:basic_attack', 'ability:high_shot', 'ability:mark_target', 'ability:pinning_shot'] },
    { heroId: 'mage', xp: 600, level: 5, hp: 4, maxHp: 27,
      learned: ['ability:basic_attack', 'ability:frost_snare', 'ability:magic_missile'] },
  ]);
  expect(state.activeBattle!.units.filter(unit => unit.side === 'player').map(unit => [unit.defId, unit.hp]))
    .toEqual([['fighter', 9], ['ranger', 7], ['mage', 4]]);
  const battle = dungeonBattle(state);
  assert(battle);
  expect(battle.catalog.abilities['ability:magic_missile']).toMatchObject({ casterLevel: 5 });
  for (const hero of state.party) {
    expect(awardHero(hero, 90, dungeonContent.catalog)).toEqual(hero);
    expect(hero).not.toHaveProperty('picks');
  }
  expect(decodeClassFeatSave(legacy, context).ok).toBe(false);
  expect(encodeDungeon(state)).toEqual({ ok: true, text: legacy });
});
