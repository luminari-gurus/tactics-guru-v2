import { HERO_IDS } from '../content/constants';
import { dungeonContent } from '../content/dungeon';
import { HERO_PROGRESSION } from '../content/progression';
import { CLASS_FEAT_PROGRESSION_VERSION, CLASS_FEAT_XP_THRESHOLDS } from './classFeatProgression';
import { projectClassFeatHero, type ClassFeatHeroRow } from './classFeatHeroProjection';
import { CLASS_FEAT_L10_PLAYTEST_POLICY, readClassFeatL10PlaytestLedger, readClassFeatL10PlaytestPolicy } from './classFeatL10PlaytestPolicy';
import { CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID } from './classFeatL10PlaytestProjection';
import { decodeClassFeatSave, type ClassFeatSaveContext } from './classFeatSaveEnvelope';
import { canonical, hashCanonical, hashJson } from './contentIdentity';
import { RNG_VERSION, RULES_VERSION } from './constants';
import { readDungeon, SURVIVOR_VICTORY_RECOVERY, type DungeonState } from './dungeon';
import { OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY, optionalVaultDungeonRulesIdentity } from './dungeonEncounters';
import { DUNGEON_SAVE_MAX_BYTES, utf8Bytes } from './dungeonSaveEnvelope';
import { itemCatalogIdentity } from './rewards';
import { progressHero } from './progression';
import { hasShape, isDenseArray, isPlainRecord } from './validation';

// Same tagged family as the isolated format 1; neither is an ordinary Dungeon
// save. No storage key, admission, flag or writer is defined here.
const KIND='tactics-guru:local-dungeon-class-feats';
const FORMAT=2;

export const CLASS_FEAT_L10_PLAYTEST_SAVE_PINS=Object.freeze({
  cohort:'opt-in-local-l10-v1',
  policy:CLASS_FEAT_L10_PLAYTEST_POLICY,
  rules:hashJson({combat:RULES_VERSION,rng:RNG_VERSION, progression:CLASS_FEAT_PROGRESSION_VERSION,
    levels:CLASS_FEAT_XP_THRESHOLDS,hpPerLevel:HERO_PROGRESSION.hpPerLevel, recovery:SURVIVOR_VICTORY_RECOVERY,
    encounterPolicy:OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY}),
  catalog:hashJson({encounters:optionalVaultDungeonRulesIdentity(), items:itemCatalogIdentity(dungeonContent.items),
    selectedMechanics:CLASS_FEAT_L10_PLAYTEST_MECHANICS_ID}),
} as const);

type NoncombatWorld=Omit<DungeonState,'party'|'phase'|'activeBattle'|'battlefield'> & {
  readonly phase:'ready'|'reward'|'defeat';
  readonly activeBattle:null;
  readonly battlefield:null;
};
export interface ClassFeatL10PlaytestSave {
  readonly pins:typeof CLASS_FEAT_L10_PLAYTEST_SAVE_PINS;
  readonly world:NoncombatWorld;
  readonly party:readonly ClassFeatHeroRow[];
  readonly featText:string;
}

function readNoncombat(value:unknown):ClassFeatL10PlaytestSave|null {
  if (!hasShape(value,['pins','world','party','featText']) || !isDenseArray(value.party,HERO_IDS.length) ||
      value.party.length!==HERO_IDS.length || typeof value.featText!=='string') return null;
  const {world,pins}=value, expected=CLASS_FEAT_L10_PLAYTEST_SAVE_PINS;
  if (!hasShape(pins,['cohort','policy','rules','catalog']) || pins.cohort!==expected.cohort ||
      !readClassFeatL10PlaytestPolicy(pins.policy) || pins.rules!==expected.rules || pins.catalog!==expected.catalog)
    return null;
  if (!isPlainRecord(world) || !hasShape(world,Object.keys(world)) || Object.hasOwn(world,'party') ||
      !(world.phase==='ready' || world.phase==='reward' || world.phase==='defeat') ||
      world.activeBattle!==null || world.battlefield!==null ||
      world.encounterPolicy!==OPTIONAL_VAULT_DUNGEON_ENCOUNTER_POLICY || world.victoryRecovery!==SURVIVOR_VICTORY_RECOVERY ||
      !Object.hasOwn(world,'stats')) return null;

  const party:ClassFeatHeroRow[]=[];
  for (const [index,row] of value.party.entries()) {
    const hero=projectClassFeatHero(row,HERO_IDS[index],dungeonContent.catalog);
    if (!hero) return null;
    const {heroId,xp,hp}=hero;
    party.push({heroId,xp,hp});
  }
  // Away from combat the existing world validator needs liveness, not the
  // feat XP or abilities. This synthetic party is never returned or stored.
  const liveness=party.map(h=>progressHero(h.heroId,0,h.hp>0?1:0,dungeonContent.catalog));
  const checked=readDungeon({...world,party:liveness});
  if (!checked.ok) return null;
  const {party:_,...rest}=checked.state;
  const context:ClassFeatSaveContext={mode:expected.policy.mode,policy:expected.policy.progression,
    runId:rest.id,revision:rest.revision,party:party.map(({heroId,xp})=>({heroId,xp}))};
  const saved=decodeClassFeatSave(value.featText,context);
  if (!saved.ok || !saved.ledgers.every(ledger=>readClassFeatL10PlaytestLedger(expected.policy,ledger))) return null;
  return {pins:expected,world:{...rest,phase:world.phase,activeBattle:null,battlefield:null},party,featText:value.featText};
}

function serialize(payload:ClassFeatL10PlaytestSave) {
  const body=canonical({kind:KIND,format:FORMAT,payload});
  return '{"digest":'+JSON.stringify(hashCanonical(body))+','+body.slice(1);
}

/** Local validity only; not proof of progression or permission to write. */
export function encodeClassFeatL10PlaytestSave(snapshot:unknown):string|null {
  try {
    const save=readNoncombat(snapshot);
    if (!save) return null;
    const text=serialize(save);
    return utf8Bytes(text)<=DUNGEON_SAVE_MAX_BYTES ? text : null;
  } catch {return null;}
}

/** Strict tagged-reader contract. Never call the legacy reader as fallback.
 * Active versions must wait for the actual composite catalog and replay proof. */
export function decodeClassFeatL10PlaytestSave(text:unknown):ClassFeatL10PlaytestSave|null {
  if (typeof text!=='string' || text.length>DUNGEON_SAVE_MAX_BYTES || utf8Bytes(text)>DUNGEON_SAVE_MAX_BYTES) return null;
  try {
    const body:unknown=JSON.parse(text);
    if (!hasShape(body,['kind','format','payload','digest']) || body.kind!==KIND || body.format!==FORMAT ||
        typeof body.digest!=='string') return null;
    const save=readNoncombat(body.payload);
    // Equality also rejects duplicate or shadowed keys and normalized payloads.
    return save && serialize(save)===text ? save : null;
  } catch {return null;}
}
