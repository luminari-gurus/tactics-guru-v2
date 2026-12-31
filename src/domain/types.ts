import type { AbilityId, CellPosition, DamageResponse, EnemyId, HeroId, MapId, PhysicalDamageType, TerrainHazardTrigger } from '../content/types.ts';
import type { RngState } from './rng.ts';
import type { RNG_VERSION, RULES_VERSION, STATE_FORMAT_VERSION, BASE_REPLAY_FORMAT_VERSION, REPLAY_FORMAT_VERSION, DRAUGHT_REPLAY_FORMAT_VERSION } from './constants.ts';
import type { DraughtLedger } from './draughts.ts';
import type { SolidFogCast } from './solidFog.ts';
import type { IceStormCast } from './iceStorm.ts';
export interface Versions {
  readonly rules: typeof RULES_VERSION;
  readonly rng: typeof RNG_VERSION;
  readonly content: string;
}
export interface MovementBlock {
  readonly sourceId: number;
  readonly abilityId: 'ability:pinning_shot' | 'ability:frost_snare';
}
export interface Entangled {
  readonly sourceId: number;
  readonly effect: 'restrained' | 'slowed';
}
export type UnitState = {
  readonly id: number; readonly cell: CellPosition; readonly hp: number;
  readonly hasMoved: boolean; readonly hasActed: boolean;
  /** Berserker effects refresh separately. Round of application counts as the first owner turn. */
  readonly frenzyStacks?: 1 | 2 | 3;
  readonly frenzyRound?: number;
  readonly recklessExposure?: number;
  /** Guarded Strike is active until this unit's next turn; absence means inactive. */
  readonly guarded?: true;
  /** Scoped Total Defense is active until this Fighter's next turn; absence means inactive. */
  readonly totalDefense?: true;
  /** Scoped Mage cast with its one encounter use, including after expiry. */
  readonly mageShield?: { readonly castRound: number; readonly remaining: 0 | 1 | 2 };
  /** Ranger's one scoped cast, even if the recipient is later defeated. */
  readonly barkskinCastRound?: number;
  /** Living ally's encounter-long natural armor, independent of the caster's survival. */
  readonly barkskinFrom?: number;
  readonly secondWindUsed?: true;
  /** Present only after the one scoped Scorching Ray cast in this encounter. */
  readonly scorchingRayUsed?: true;
  /** The Mage retains the spent cast, even after defeat. Only the recipient carries the active benefit. */
  readonly hasteCast?: { readonly castRound: number; readonly targetId: number };
  readonly haste?: 'active' | 'strikeReady';
  /** Scoped Fireball's spent encounter action, including after caster defeat. */
  readonly fireballCastRound?: number;
  readonly cureLightWoundsCastRound?: number;
  /** Spent even after expiry or caster defeat. Synthetic Ice Storm witness only. */
  readonly dimensionDoorCastRound?: number;
  readonly coneOfColdCastRound?: number;
  readonly iceStorm?: IceStormCast;
  /** Spent even after expiry or caster defeat. Synthetic Solid Fog witness only. */
  readonly solidFog?: SolidFogCast;
  /** Scoped temporary HP remaining; zero retains the spent use until battle ends. */
  readonly falseLifeHp?: number;
  /** Present on Shamans in capped dungeon battles, including when exhausted. */
  readonly healGoblinRemaining?: number;
  /** One living opposing Fighter; expires after this unit's next accepted endTurn. */
  readonly tauntedBy?: number;
  /** One living opposing Ranger; consumed by the next player attack roll. */
  readonly markedBy?: number;
  /** Blocks ordinary movement until this target ends its next turn. */
  readonly movementBlock?: MovementBlock;
  /** Scoped Entangle: independent of Pinning Shot/Frost Snare. */
  readonly entangled?: Entangled;
  readonly entangleUsed?: true;
  /** The exact center and cast turn also retain the spent use after the visible terrain effect expires. */
  readonly spikeGrowth?: { readonly center: CellPosition; readonly castRound: number };
  /** Half normal move until the end of the first own turn after this round's triggering move. */
  readonly spikeSlowRound?: number;
  /** Set after the single scoped attempt, whether won or resisted. */
  readonly trippingStrikeUsed?: true;
  /** Scoped compound sword attack, once per encounter. */
  readonly springAttackUsed?: true;
  /** Enemy is prone until entering its next turn; source death does not undo a completed trip. */
  readonly prone?: { readonly sourceId: number; readonly castRound: number };
  /** One living opposing Shaman; expires at this target's next accepted turn end. */
  readonly weakenedBy?: number;
} & ({ readonly side: 'player'; readonly defId: HeroId } | { readonly side: 'enemy'; readonly defId: EnemyId });
/** Snapshot data only: no duplicated grid/stats or scene references. */
export interface BattleState {
  readonly format: typeof STATE_FORMAT_VERSION; readonly versions: Versions;
  readonly seed: number; readonly rng: RngState; readonly mapId: MapId;
  readonly units: readonly UnitState[]; readonly initiative: readonly number[];
  readonly activeIndex: number; readonly round: number;
  readonly outcome: 'ongoing' | 'playerWin' | 'playerLoss'; readonly commandCount: number;
  readonly draughts?: DraughtLedger;
}
/** Ability identities are syntactic intent; validated content defines available profiles. */
export type { AbilityId } from '../content/types.ts';
export type Command =
  | ({ readonly type: 'springAttack' } & import('./springAttack.ts').SpringAttackIntent)
  | { readonly type: 'move'; readonly unitId: number; readonly to: CellPosition }
  | { readonly type: 'drinkDraught'; readonly unitId: number }
  | { readonly type: 'useAbility'; readonly unitId: number; readonly abilityId: AbilityId;
      readonly hasteStrike?: true;
      readonly target: { readonly unitId: number } | { readonly cell: CellPosition } | { readonly missileTargets: readonly number[] } }
  | { readonly type: 'endTurn'; readonly unitId: number };
export type RejectionReason = 'malformedCommand' | 'invalidState' | 'battleOver' | 'commandLimit' | 'unknownUnit' |
  'unitDefeated' | 'notActiveUnit' | 'alreadyMoved' | 'outOfBounds' | 'sameCell' | 'notWalkable' |
  'occupied' | 'unreachable' | 'unsafePushElevation' | 'alreadyActed' | 'unknownAbility' | 'abilityNotOwned' |
  'wrongTargetKind' | 'missingTarget' | 'targetDefeated' | 'sameSide' | 'outOfRange' | 'blockedLos' | 'noVegetation' | 'noEntangleTargets' | 'blockedBlastCenter' | 'blockedFogCenter' | 'spikeGrowthMoveFirst' | 'terrainHazardMoveFirst' | 'springAttackHazard' | 'springAttackBudget' | 'wrongMissileCount' | 'targetsTooFarApart' |
  'fullHealth' | 'useExhausted' | 'selfTargetRequired' | 'tauntedTargetRequired' | 'alreadyImmobilized' | 'alreadyProne' | 'immobilized' | 'ineligibleAlly' | 'immune' | 'noDraught';
export type Rejection = { readonly ok: false; readonly reason: RejectionReason };
export type CommandPreview = { readonly ok: true; readonly command: Command } | Rejection;
export type AttackModifier = {
  readonly kind: 'guardedStrike' | 'weakened' | 'elevation' | 'mark' | 'formation' | 'opening' | 'bloodFrenzy' |
    'powerAttack' | 'pointBlankShot' | 'haste' | 'rapidShot' | 'manyshot';
  readonly amount: number;
};
export interface AttackBonusBreakdown {
  readonly baseAccuracy: number;
  readonly modifiers: readonly AttackModifier[];
}
/** Events are data contracts, not implementations of combat or turn flow. */
export interface PhysicalDamage {
  readonly type: PhysicalDamageType;
  readonly response?: DamageResponse;
}
export type BattleEvent =
  | { readonly type: 'initiativeRolled'; readonly unitId: number; readonly natural: number; readonly total: number }
  | { readonly type: 'turnStarted'; readonly unitId: number; readonly round: number }
  | { readonly type: 'turnEnded'; readonly unitId: number; readonly defeated?:true }
  | { readonly type: 'moved'; readonly unitId: number; readonly path: readonly CellPosition[] }
  | { readonly type: 'pushed'; readonly unitId: number; readonly path: readonly [CellPosition, CellPosition] }
  | { readonly type: 'moveUndone'; readonly unitId: number; readonly path: readonly CellPosition[] }
  | { readonly type: 'abilityUsed'; readonly unitId: number; readonly abilityId: AbilityId; readonly target: Extract<Command, {type:'useAbility'}>['target'] }
  | { readonly type: 'attackRolled'; readonly unitId: number; readonly targetId: number; readonly natural: number; readonly bonus: number; readonly total: number; readonly armorClass: number; readonly result: 'miss' | 'hit' | 'critical'; readonly manyshot?: true; readonly bonusBreakdown?: AttackBonusBreakdown }
  | { readonly type: 'saveRolled'; readonly unitId: number; readonly natural: number; readonly modifier: number; readonly total: number; readonly dc: number; readonly saved: boolean; readonly saveKind?: 'reflex' }
  | { readonly type: 'pushContested'; readonly unitId:number; readonly targetId:number; readonly attack:number;
      readonly defense:number; readonly attackerPower:number; readonly defenderPower:number; readonly won:boolean }
  | { readonly type: 'tripContested'; readonly unitId:number; readonly targetId:number; readonly attack:number;
      readonly defense:number; readonly attackerPower:number; readonly defenderModifier:number; readonly won:boolean }
  | { readonly type: 'stoodFromProne'; readonly unitId:number }
  | { readonly type: 'weakened' | 'weakenedExpired'; readonly unitId: number; readonly sourceId: number }
  | { readonly type: 'missileRolled'; readonly unitId: number; readonly targetId: number; readonly missile: number; readonly natural: number; readonly damage: number }
  | { readonly type: 'missileBlocked'; readonly unitId: number; readonly targetId: number; readonly missile: number }
  | { readonly type: 'temporaryHpGained'; readonly unitId: number; readonly amount: number; readonly natural: number; readonly levelBonus: number }
  | { readonly type: 'temporaryHpAbsorbed'; readonly unitId: number; readonly amount: number; readonly remaining: number }
  | { readonly type: 'damaged'; readonly unitId: number; readonly damage: number; readonly hp: number; readonly physical?: PhysicalDamage; readonly damageType?: 'fire' | 'cold' }
  | { readonly type: 'defeated'; readonly unitId: number }
  | { readonly type: 'bloodFrenzy'; readonly unitId: number; readonly stacks: 1 | 2 | 3 }
  | { readonly type: 'recklessExposure' | 'exposureExpired' | 'frenzyExpired'; readonly unitId: number }
  | { readonly type: 'guarded' | 'guardExpired'; readonly unitId: number }
  | { readonly type: 'barkskinApplied'; readonly unitId: number; readonly sourceId: number; readonly naturalArmorBonus: 2 }
  | { readonly type: 'healed'; readonly unitId: number; readonly healing: number; readonly hp: number }
  | { readonly type: 'taunted' | 'tauntExpired'; readonly unitId: number; readonly sourceId: number }
  | { readonly type: 'marked' | 'markConsumed' | 'markExpired'; readonly unitId: number; readonly sourceId: number }
  | { readonly type: 'movementBlocked' | 'movementBlockExpired'; readonly unitId: number; readonly sourceId: number; readonly abilityId: MovementBlock['abilityId'] }
  | ({ readonly type: 'entangled' | 'entangleExpired'; readonly unitId: number } & Entangled)
  | { readonly type: 'solidFogCast' | 'solidFogExpired'; readonly unitId:number; readonly cells:readonly CellPosition[] }
  | { readonly type: 'dimensionDoorLanded'; readonly unitId:number; readonly from:CellPosition; readonly to:CellPosition }
  | { readonly type: 'coneOfColdBurst'; readonly unitId:number; readonly cells:readonly CellPosition[]; readonly dice:readonly number[]; readonly damage:number }
  | { readonly type: 'iceStormBurst'; readonly unitId:number; readonly cells:readonly CellPosition[]; readonly dice:readonly number[]; readonly bludgeoning:number; readonly cold:number }
  | { readonly type: 'iceStormExpired'; readonly unitId:number; readonly cells:readonly CellPosition[] }
  | { readonly type: 'fireballBurst'; readonly unitId:number; readonly cells:readonly CellPosition[]; readonly dice:readonly number[]; readonly damage:number }
  | { readonly type: 'spikeGrowthCast' | 'spikeGrowthExpired'; readonly unitId: number; readonly cells: readonly CellPosition[] }
  | { readonly type: 'spikeGrowthTriggered'; readonly unitId: number; readonly cell: CellPosition; readonly natural: number }
  | { readonly type: 'spikeGrowthSlowed' | 'spikeGrowthSlowExpired'; readonly unitId: number }
  | { readonly type: 'terrainHazardTriggered'; readonly unitId: number; readonly cell: CellPosition; readonly trigger: TerrainHazardTrigger; readonly damage: number }
  | { readonly type: 'battleEnded'; readonly outcome: Exclude<BattleState['outcome'], 'ongoing'> };
export type CommandResult = { readonly ok: true; readonly state: BattleState; readonly events: readonly BattleEvent[] } | Rejection;
export type ReplayCommand = Command | {readonly type:'undoMove';readonly unitId:number};
/** Initial boundary + accepted intents; replayBattle (turns.ts) re-executes them. */
export interface Replay {
  readonly format: typeof BASE_REPLAY_FORMAT_VERSION | typeof REPLAY_FORMAT_VERSION | typeof DRAUGHT_REPLAY_FORMAT_VERSION; readonly versions: Versions;
  readonly initial: BattleState; readonly commands: readonly ReplayCommand[];
}
