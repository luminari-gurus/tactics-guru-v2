import { assert, expect, it } from 'vitest';
import { BattleSession } from '../../src/app/BattleSession';
import { HERO_IDS } from '../../src/content/constants';
import { projectClassFeatBattle } from '../../src/domain/classFeatBattle';
import { CLASS_FEAT_PROGRESSION_VERSION, freshClassFeatLedger } from '../../src/domain/classFeatProgression';
import { encodeClassFeatSave, type ClassFeatSaveContext } from '../../src/domain/classFeatSaveEnvelope';
import { ownedAbilities } from '../../src/ui/battleActions';
import { battleAbilityProgressionHints } from '../../src/ui/hud';
import { runContext } from '../helpers/runItemFixtures';

const base = runContext.catalog;
const map = 'map:forest_ruins';
const progression = ' · When you earn a class feat choice, make it in Party between battles';
const choices = [
  ['fighter', 'taunt', 'ability:guarded_strike', 'ability:taunt', ' · Second Wind unlocks at level 2; Taunt at level 3'],
  ['ranger', 'pinning-shot', 'ability:high_shot', 'ability:pinning_shot', ' · Mark Target unlocks at level 2; Pinning Shot at level 3'],
  ['mage', 'frost-snare', 'ability:magic_missile', 'ability:frost_snare', ' · Arc Bolt consolidated into Magic Missile (level 1); Frost Snare unlocks at level 3'],
] as const;

function projectedBattle(mode:ClassFeatSaveContext['mode'], selected:boolean, xp=selected?60:0) {
  const checkpoint='test-reviewed-entry';
  const party=HERO_IDS.map(heroId=>({heroId,xp,hp:base.heroes[heroId].stats.maxHp}));
  const context:ClassFeatSaveContext={mode,policy:CLASS_FEAT_PROGRESSION_VERSION,runId:'hud-progression',revision:3,
    party:party.map(({heroId,xp})=>({heroId,xp}))};
  const ledgers=party.map(({heroId,xp})=>{
    const pick=choices.find(([id])=>id===heroId)![1];
    return {...freshClassFeatLedger(heroId),xp,picks:selected?[{earnedTier:2 as const,candidateId:`class-feat:${heroId}:${pick}`}]:[]};
  });
  const encoded=encodeClassFeatSave(ledgers,context); assert(encoded.ok);
  const view=projectClassFeatBattle({...context,checkpoint},
    {context,checkpoint,phase:mode==='local-dungeon'?'ready':'preparation',party,featText:encoded.text,hasActiveBattle:false},base);
  assert(view);
  // Early encounter handoff clones the trusted catalog; this must not depend on object identity.
  return new BattleSession(structuredClone(view.catalog),map,17);
}

it.each(choices)('guides a fresh or previously picked %s to Party without promising automatic unlocks',
  (heroId,_pick,initial,learned)=>{
    for (const [xp,selected] of [[0,false],[60,false],[60,true]] as const) {
      const session=projectedBattle('local-dungeon',selected,xp);
      const actor=session.state.units.find(u=>u.defId===heroId); assert(actor);
      const abilities=ownedAbilities(session,heroId);
      expect(abilities.map(ability=>ability.id)).toEqual([initial,...(selected?[learned]:[])].sort());
      const chosen=abilities.find(ability=>ability.id===(selected?learned:initial)); assert(chosen);
      if (selected) expect(chosen.requiredLevel).toBe(2);
      expect(battleAbilityProgressionHints(session.catalog,actor,abilities,chosen)).toEqual({level:'',progression});
    }
  });

it.each(choices)('retains the original guidance for %s outside the local Dungeon feat scope',
  (heroId,_pick,_initial,learned,legacy)=>{
    const untagged=new BattleSession(base,map,17);
    const shortRun=projectedBattle('short-run',false);
    for (const session of [untagged,shortRun]) {
      const actor=session.state.units.find(u=>u.defId===heroId); assert(actor);
      const abilities=ownedAbilities(session,heroId);
      const chosen=abilities.find(ability=>ability.id===learned);
      if (session===untagged) { assert(chosen); expect(chosen.requiredLevel).toBe(3); }
      expect(battleAbilityProgressionHints(session.catalog,actor,abilities,chosen)).toEqual({
        level:chosen?' · unlock level 3':'',progression:legacy,
      });
    }
  });
