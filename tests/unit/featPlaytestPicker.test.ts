import { BattleSession } from '../../src/app/BattleSession';
import { ownedAbilities } from '../../src/ui/battleActions';
import { battleAbilityProgressionHints } from '../../src/ui/hud';
import { ownsSpringAttackCatalog } from '../../src/domain/springAttackScope';
import { assert, expect, it } from 'vitest';
import { localPicks, learnedPassives } from '../../src/app/featPlaytestPicker';
import { dungeonFeatJourney } from '../../src/domain/dungeonFeatJourney';
import { qualifiedL10Ids } from '../../src/domain/classFeatL10Qualification';
import { encodeClassFeatL10PlaytestSave } from '../../src/domain/classFeatL10PlaytestSave';
import { encodeClassFeatSave } from '../../src/domain/classFeatSaveEnvelope';
import { CLASS_FEAT_PROGRESSION_VERSION } from '../../src/domain/classFeatProgression';
import { scopedMageShieldProfile } from '../../src/domain/mageShield';
import { scopedFarShotHighShot } from '../../src/domain/farShot';

it('uses all 15 complete pairs, shows learned passives only and keeps higher entitlements dormant', async () => {
  const origin = await dungeonFeatJourney.read(dungeonFeatJourney.fresh('picker', 73)!); assert(origin);
  const party = origin.save.party.map(hero => ({ ...hero, xp: 4200 }));
  const ledgers = origin.ledgers.map(hero => ({ ...hero, xp: 4200 }));
  const encoded = encodeClassFeatSave(ledgers, { mode: 'local-dungeon', policy: CLASS_FEAT_PROGRESSION_VERSION,
    runId: origin.id, revision: 0, party: party.map(({ heroId, xp }) => ({ heroId, xp })) });
  assert(encoded.ok);
  const staged = encodeClassFeatL10PlaytestSave({ ...origin.save, party, featText: encoded.text }); assert(staged);
  const cards = new Set<string>();
  for (const side of [0,1]) {
    let state = await dungeonFeatJourney.read(staged); assert(state);
    for (let tier = 2; tier <= 10; tier += 2) {
      for (const hero of party) {
        const offer = localPicks(state)?.offers.find(row => row.heroId === hero.heroId); assert(offer);
        expect(offer.remaining).toBe(6 - tier / 2);
        const pair = offer.cards.filter(card => card.tier === tier);
        expect(pair).toHaveLength(2);
        for (const card of pair) {
          expect(card.effect && card.timing && card.label).toBeTruthy();
          cards.add(card.id);
        }
        const selected = pair[side];
        const text = await dungeonFeatJourney.next(state, { type: 'pick', heroId: hero.heroId,
          earnedTier: tier, candidateId: selected.id }); assert(text);
        state = await dungeonFeatJourney.read(text); assert(state);
        const details = learnedPassives(state, hero.heroId).join(' ');
        expect(details.includes(selected.effect)).toBe(selected.kind === 'Passive');
        expect(details).not.toContain(pair[1-side].effect);
      }
    }
    expect(localPicks(state)?.offers).toEqual([]);
    for (const destination of [25,26,46,66]) {
      const text = await dungeonFeatJourney.next(state, { type: 'step', command: {
        id: state.id, revision: state.revision, depth: 1, destination,
      } }); assert(text);
      state = await dungeonFeatJourney.read(text); assert(state);
    }
    assert(state.battle);
    expect(localPicks(state)).toBeNull();
    const { catalog } = state.battle;
    expect(Boolean(scopedMageShieldProfile(catalog))).toBe(side === 1);
    expect(Boolean(scopedFarShotHighShot(catalog))).toBe(side === 0);
    const session = new BattleSession(catalog, state.battle.state, state.battle.state.seed);
    expect(ownsSpringAttackCatalog(catalog)).toBe(side === 1);
    for (const hero of state.view.party) {
      const actor = session.state.units.find(unit => unit.defId === hero.heroId)!;
      const actions = ownedAbilities(session, hero.heroId);
      expect(actions.map(row => row.id)).toEqual(hero.learned.filter(id => id !== 'ability:basic_attack'));
      expect(battleAbilityProgressionHints(catalog, actor, actions, actions.at(-1))).toEqual({
        level: '', progression: ' · When you earn a class feat choice, make it in Party between battles',
      });
      for (const ability of hero.learned) expect(catalog.abilities[ability]).toBeDefined();
    }
  }
  expect([...cards].sort()).toEqual([...qualifiedL10Ids].sort());
});
