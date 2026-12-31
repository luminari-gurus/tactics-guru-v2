import type { ENEMY_IDS, FIRST_MAP_TERRAIN_IDS, HERO_IDS, OPTIONAL_ENEMY_IDS, OPTIONAL_TERRAIN_IDS, ORIGINAL_TERRAIN_TEXTURE_SPEC, TERRAIN_HAZARD_TRIGGERS, TERRAIN_TEXTURE_SPEC } from './constants.ts';

// Template prefixes prevent mixing map/unit/asset references without runtime wrappers.
export type MapId = `map:${string}`;
export type AssetId = `asset:${string}`;
export type HeroId = typeof HERO_IDS[number];
export type EnemyId = typeof ENEMY_IDS[number];
export type OptionalEnemyId = typeof OPTIONAL_ENEMY_IDS[number];
export type UnitId = HeroId | EnemyId;
export type AbilityId = `ability:${string}`;
export type PhysicalDamageType = 'piercing' | 'bludgeoning';
export type DamageResponse = 'resistant' | 'vulnerable';
interface AttackFields {
  readonly damageType?: PhysicalDamageType;
  readonly requiredLevel?: number;
  readonly id: AbilityId;
  readonly owners: readonly UnitId[];
  readonly rangeMin: number;
  readonly rangeMax: number;
  readonly baseDamage: number;
  readonly uphillDamage: number;
}
export type AttackAbility = AttackFields & (
  | { readonly kind: 'attack' }
  | { readonly kind: 'shieldBash' }
  | { readonly kind: 'recklessCharge'; readonly minSteps: 3 }
  | { readonly kind: 'powerAttack'; readonly trade: 2 }
  | { readonly kind: 'rapidShot'; readonly attackPenalty: 2 }
  | { readonly kind: 'manyshot'; readonly attackPenalty: 4; readonly arrows: 2 }
  | { readonly kind: 'guardedAttack'; readonly attackPenalty: 2; readonly armorClassBonus: 2 }
);
export interface MagicMissileAbility {
  readonly requiredLevel?: number;
  readonly id: AbilityId; readonly kind: 'magicMissile'; readonly owners: readonly UnitId[];
  readonly casterLevel: number; readonly rangeMin: number; readonly rangeMax: number;
}
export type FighterAbility = {
  readonly id: AbilityId; readonly owners: readonly UnitId[];
} & (
  | { readonly kind: 'secondWind'; readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
      readonly target: 'self'; readonly healBase: 4; readonly usesPerBattle: 1 }
  | { readonly kind: 'taunt'; readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
      readonly target: 'hostile'; readonly duration: 'targetTurnEnd' }
);
export type RangerAbility = {
  readonly id: AbilityId; readonly owners: readonly UnitId[]; readonly requiredLevel: number;
  readonly rangeMin: number; readonly rangeMax: number; readonly target: 'hostile';
} & (
  | { readonly kind: 'markTarget'; readonly accuracyBonus: 2; readonly duration: 'nextPlayerAttackRoll' }
  | { readonly kind: 'pinningShot'; readonly duration: 'targetTurnEnd' }
);
export interface FrostSnareAbility {
  readonly id: AbilityId; readonly kind: 'frostSnare'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly target: 'hostile'; readonly duration: 'targetTurnEnd';
}
export type ShamanAbility = {
  readonly requiredLevel?: number;
  readonly id: AbilityId; readonly owners: readonly UnitId[];
  readonly rangeMin: number; readonly rangeMax: number;
} & (
  | { readonly kind: 'weakeningHex'; readonly target: 'hostile'; readonly duration: 'targetTurnEnd'; readonly accuracyPenalty: 2 }
  | { readonly kind: 'healGoblin'; readonly target: 'allied'; readonly healAmount: 4; readonly targetFilter: 'livingInjuredGoblin' }
);
export interface TotalDefenseAbility {
  readonly id: AbilityId; readonly kind: 'totalDefense'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly target: 'self'; readonly dodgeBonus: 4;
}
export interface MageShieldAbility {
  readonly id: AbilityId; readonly kind: 'mageShield'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly target: 'self'; readonly shieldBonus: 4; readonly turns: 2; readonly usesPerBattle: 1;
}
export interface ScorchingRayAbility {
  readonly id: AbilityId; readonly kind: 'scorchingRay'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly target: 'hostile'; readonly usesPerBattle: 1;
  readonly damageDice: 4; readonly damageDie: 6; readonly damageType: 'fire';
}
export interface HasteAbility {
  readonly id: AbilityId; readonly kind: 'haste'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly target: 'allied'; readonly usesPerBattle: 1; readonly turns: 2;
  readonly movementBonus: 2; readonly attackBonus: 1; readonly armorBonus: 1;
}
export interface FireballAbility {
  readonly id: AbilityId; readonly kind: 'fireball'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly usesPerBattle: 1; readonly radius: 2; readonly damageDice: 4;
  readonly damageDie: 6; readonly damageType: 'fire'; readonly dc: 12;
}
export interface SolidFogAbility {
  readonly id: AbilityId; readonly kind: 'solidFog'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly usesPerBattle: 1; readonly duration: 2;
}
export interface DimensionDoorAbility {
  readonly id: AbilityId; readonly kind: 'dimensionDoor'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number; readonly usesPerBattle: 1;
}
export interface ConeOfColdAbility {
  readonly id: AbilityId; readonly kind: 'coneOfCold'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number; readonly usesPerBattle: 1;
}
export interface IceStormAbility {
  readonly id: AbilityId; readonly kind: 'iceStorm'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number; readonly usesPerBattle: 1;
}
export interface FalseLifeAbility {
  readonly id: AbilityId; readonly kind: 'falseLife'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly target: 'self'; readonly usesPerBattle: 1; readonly die: 10; readonly levelBonusCap: 10;
}
export interface CureLightWoundsAbility {
  readonly id:AbilityId;readonly kind:'cureLightWounds';readonly owners:readonly UnitId[];
  readonly requiredLevel:number;readonly rangeMin:number;readonly rangeMax:number;readonly target:'allied';
  readonly usesPerBattle:1;readonly die:8;readonly bonus:5;
}
export interface BarkskinAbility {
  readonly id: AbilityId; readonly kind: 'barkskin'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly target: 'allied'; readonly naturalArmorBonus: 2; readonly usesPerBattle: 1; readonly duration: 'encounter';
}
export interface SpikeGrowthAbility {
  readonly id: AbilityId; readonly kind: 'spikeGrowth'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly usesPerBattle: 1; readonly die: 4; readonly dc: 12; readonly duration: 2;
}
export interface DrivingBashAbility {
  readonly id: AbilityId; readonly kind: 'drivingBash'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly target: 'hostile'; readonly contest: 'opposedPower';
}
export interface TrippingStrikeAbility {
  readonly id: AbilityId; readonly kind: 'trippingStrike'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number; readonly target: 'hostile';
  readonly usesPerBattle: 1; readonly contest: 'powerVsPowerOrDexterity'; readonly meleeArmorPenalty: 4;
}
export interface EntangleAbility {
  readonly id: AbilityId; readonly kind: 'entangle'; readonly owners: readonly UnitId[];
  readonly requiredLevel: number; readonly rangeMin: number; readonly rangeMax: number;
  readonly radius: 1; readonly dc: 12; readonly usesPerBattle: 1;
  readonly terrain: readonly ['grass','grass_path']; readonly duration: 'targetTurnEnd';
}
export type Ability = AttackAbility | MagicMissileAbility | FighterAbility | RangerAbility | FrostSnareAbility | ShamanAbility | TotalDefenseAbility | MageShieldAbility | ScorchingRayAbility | HasteAbility | FireballAbility | ConeOfColdAbility | DimensionDoorAbility | IceStormAbility | SolidFogAbility | FalseLifeAbility | CureLightWoundsAbility | BarkskinAbility | SpikeGrowthAbility | DrivingBashAbility | TrippingStrikeAbility | EntangleAbility;
export type EffectImmunity = 'weakened' | 'debuff';
/** `void` is open air: never walkable and never drawn (e.g. around the Q*bert pyramid). */
export type TerrainId = typeof FIRST_MAP_TERRAIN_IDS[number] | typeof OPTIONAL_TERRAIN_IDS[number];

/** Immutable baseline stats, not mutable battle HP. All numbers obey CONTENT_BOUNDS. */
export interface UnitStats {
  readonly maxHp: number;
  readonly move: number;
  readonly jump: number;
  readonly accuracy: number;
  readonly armorClass: number;
  readonly power: number;
  readonly dexterity: number;
  readonly will: number;
}
export interface UnitArt {
  readonly spriteAssetId: AssetId;
  readonly portraitAssetId: AssetId;
}
interface UnitTraits {
  readonly damageTraits?: Readonly<Partial<Record<PhysicalDamageType, DamageResponse>>>;
  readonly immunities?: readonly EffectImmunity[];
}
/** Learned for one run and projected onto the battle catalog; authored heroes have none. */
export type HeroTactic = 'formationFighting' | 'exploitOpening';
export interface HeroRecord extends UnitArt, UnitTraits {
  readonly id: HeroId;
  readonly kind: 'hero';
  readonly stats: UnitStats;
  readonly tactics?: readonly HeroTactic[];
}
export interface EnemyRecord extends UnitArt, UnitTraits {
  readonly id: EnemyId;
  readonly kind: 'enemy';
  readonly stats: UnitStats;
}
export interface CellPosition { readonly x: number; readonly y: number }
export interface MapCell extends CellPosition {
  readonly elevation: number;
  readonly terrainId: TerrainId;
  readonly propAssetId?: AssetId;
}
export type SpawnRecord = CellPosition & { readonly id: number } & (
  | { readonly side: 'heroes'; readonly unitId: HeroId }
  | { readonly side: 'enemies'; readonly unitId: EnemyId }
);
export interface MapRecord {
  readonly id: MapId;
  readonly width: number;
  readonly height: number;
  readonly cells: readonly MapCell[];
  readonly spawns: readonly SpawnRecord[];
}
export type TerrainHazardTrigger = typeof TERRAIN_HAZARD_TRIGGERS[number];
/** Damage-bearing tile hazard; damage obeys CONTENT_BOUNDS.hazardDamage and triggers stay in canonical order. */
export interface TerrainHazard {
  readonly triggers: readonly TerrainHazardTrigger[];
  readonly damage: number;
}
export interface TerrainRecord {
  readonly id: TerrainId;
  readonly surfaceAssetId: AssetId;
  readonly moveCost: number;
  readonly walkable: boolean;
  readonly blocksLineOfSight: boolean;
  readonly hazard?: TerrainHazard;
}
export interface AssetMetadata {
  readonly id: AssetId;
  readonly sourcePath: string;
  readonly runtimePath: string;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly runtimeWidth: number;
  readonly runtimeHeight: number;
  readonly format: 'png';
  readonly provenance: AssetProvenance;
}
export type AssetProvenance =
  | { readonly origin: 'canonical'; readonly repository: string; readonly revision: string;
      readonly originalPath: string; readonly sourceSha256: string; readonly rightsNote: string;
      readonly productionNotes: string }
  | { readonly origin: 'generated'; readonly tool: string; readonly generatedAt: string;
      readonly prompt: string; readonly referenceAssetIds: readonly AssetId[];
      readonly sourceSha256: string; readonly rightsNote: string; readonly productionNotes: string };
export type AssetRecord = AssetMetadata & (
  | { readonly kind: 'terrain-surface'; readonly provenance: Extract<AssetProvenance, { origin: 'generated' }>;
      readonly textureSpec: typeof TERRAIN_TEXTURE_SPEC | typeof ORIGINAL_TERRAIN_TEXTURE_SPEC }
  | { readonly kind: 'unit-sprite' | 'prop'; readonly anchor: { readonly x: number; readonly y: number } }
  | { readonly kind: 'portrait' }
);
/** Complete keyed catalogs can be checked with `satisfies`; unknown input must pass validateContent. */
export interface ContentCatalog {
  readonly abilities: Readonly<Record<AbilityId, Ability>>;
  readonly maps: Readonly<Record<MapId, MapRecord>>;
  readonly heroes: Readonly<Record<HeroId, HeroRecord>>;
  readonly enemies: Readonly<Record<string, EnemyRecord> & Record<Exclude<EnemyId, OptionalEnemyId>, EnemyRecord>>;
  readonly terrains: Readonly<Record<string, TerrainRecord>>;
  readonly assets: Readonly<Record<AssetId, AssetRecord>>;
}
