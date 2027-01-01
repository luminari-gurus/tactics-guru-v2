import { dungeonContent } from '../content/dungeon';
import { prepareClassFeatL10BattleRecipe } from './classFeatBattle';
import { projectClassFeatHero } from './classFeatHeroProjection';
import { projectClassFeatL10PlaytestRoster } from './classFeatL10PlaytestProjection';
import { decodeClassFeatL10PlaytestSave } from './classFeatL10PlaytestSave';
import type { ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { canonical, hashCanonical } from './contentIdentity';
import { initializeDungeonBattle, resolveDungeonEncounterGeometry } from './dungeon';
import { encounterBattleCatalog } from './dungeonEncounters';
import { readBattleState } from './battle';
import { hasShape } from './validation';

/** Unwired synthetic proof. A real app must additionally prove checkpoint
 * ownership, phase and encounter contact before it can initialize or resume. */
export function prepareL10PlaytestCatalogProof(request:unknown) {
  if (!hasShape(request,['kind','text','descriptor','slot']) || request.kind!=='isolated-l10-battle-proof' ||
      typeof request.text!=='string' || !hasShape(request.descriptor,['runId','revision','cohort','rules','catalog','checkpoint','slot']) ||
      typeof request.slot!=='number' || !Number.isSafeInteger(request.slot) || request.slot<0) return null;
  const read=decodeClassFeatL10PlaytestSave(request.text), expected=request.descriptor;
  if (!read) return null;
  const checkpoint=hashCanonical(request.text);
  if (expected.slot!==request.slot || expected.checkpoint!==checkpoint || read.world.phase!=='ready' || expected.runId!==read.world.id || expected.revision!==read.world.revision ||
      expected.cohort!==read.pins.cohort || expected.rules!==read.pins.rules || expected.catalog!==read.pins.catalog) return null;
  const {world,party,pins}=read;
  const plan=world.floors[world.depth-1]?.descriptor.encounters[request.slot];
  if (!plan || plan.selection.policy!==world.encounterPolicy) return null;
  const heroes=party.map(row=>projectClassFeatHero(row,row.heroId,dungeonContent.catalog));
  if (!heroes.every(hero=>hero!==null)) return null;
  const geometry=resolveDungeonEncounterGeometry({seed:world.seed,depth:world.depth,slot:request.slot,plan,party:heroes});
  if (!geometry) return null;
  const {map,baseline,seed,selection}=geometry;
  const context:ClassFeatSaveContext={mode:pins.policy.mode,policy:pins.policy.progression,runId:world.id,revision:world.revision,
    party:party.map(({heroId,xp})=>({heroId,xp}))};
  const authored=encounterBattleCatalog(selection);
  const base={...authored,maps:{...authored.maps,[map.id]:map},enemies:baseline.enemies};
  const roster=projectClassFeatL10PlaytestRoster(pins.policy,context,read.featText,party,base);
  if (!roster) return null;
  const prepared=prepareClassFeatL10BattleRecipe(roster,context,checkpoint,base,
    {ownership:world.ownership,items:dungeonContent.items},{cohort:pins.cohort,rules:pins.rules,catalog:pins.catalog});
  if (!prepared || roster.some(hero=>hero.selected.some(choice=>
    (choice.kind==='action' || choice.kind==='starter-replacement') &&
    (!Object.hasOwn(prepared.catalog.abilities,choice.profile.id) ||
      canonical(prepared.catalog.abilities[choice.profile.id])!==canonical(choice.profile))))) return null;
  return {
    catalog:prepared.catalog,
    encounter:{slot:request.slot,mapId:map.id,seed} as const,
    finish() {
      prepared.bind();
      const initial=initializeDungeonBattle(map.id,seed,prepared.catalog,roster,world.ownership,true);
      return initial && readBattleState(initial,prepared.catalog).ok ? {initial,catalog:prepared.catalog,roster,battlefield:geometry.battlefield}:null;
    },
  };
}
